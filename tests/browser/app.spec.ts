import { test, expect, type Locator, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { readZipStrict } from '../export/zipReader';

function expectSpendingSummary(bytes: Uint8Array) {
  const parts = readZipStrict(bytes);
  const readPart = (name: string) => new TextDecoder().decode(parts.find(part => part.name === name)?.data);
  expect(readPart('xl/workbook.xml')).toContain('<sheet name="支出汇总"');
  expect(readPart('xl/worksheets/sheet2.xml')).toContain('>支出总计<');
}

async function sql<T>(page: Page, statement: string, params: (string | number | null)[] = []): Promise<T[]> {
  return page.evaluate(async ({ statement, params }) => {
    const response = await fetch('/__e2e/sql', {
      method: 'POST', headers: {
        'Content-Type': 'application/json',
        'X-Test-Session': sessionStorage.getItem('todaycents-e2e-session')!,
      }, body: JSON.stringify({ op: 'all', sql: statement, params }),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error);
    return result.value;
  }, { statement, params });
}

async function openEntry(page: Page, amount = '12.50') {
  await page.getByRole('link', { name: '记一笔', exact: true }).click();
  await expect(page.getByRole('button', { name: '饮食', exact: true })).toBeVisible();
  for (const key of amount) await page.locator(`.entry-key[data-key="${key}"]`).click();
  await page.getByRole('button', { name: '饮食', exact: true }).click();
}

async function noHorizontalOverflow(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
}

async function seedEditReturnRows(page: Page, date: string, projectId: string | null = null) {
  await sql(page, `
    WITH RECURSIVE rows(n) AS (VALUES (1) UNION ALL SELECT n + 1 FROM rows WHERE n < 24)
    INSERT INTO txn (id, occurred_date, account_id, amount_cents, direction, category_id,
                     project_id, note, created_at)
    SELECT 'edit-return-' || n, ?, account.id, -100, 'expense',
           (SELECT id FROM category WHERE name = '饮食'), ?,
           '样本流水 ' || n, printf('2026-01-01T00:00:%02dZ', n)
      FROM rows CROSS JOIN account WHERE account.name = '微信'
  `, [date, projectId]);
}

async function openScrolledTxn(page: Page, row: Locator) {
  const position = await row.evaluate(element => {
    element.scrollIntoView({ block: 'center', behavior: 'instant' });
    return { rowTop: element.getBoundingClientRect().top, scrollY: window.scrollY };
  });
  expect(position.scrollY).toBeGreaterThan(0);
  await row.click();
  await expect(page.getByRole('heading', { name: '编辑流水', exact: true })).toBeInViewport();
  return position;
}

async function expectRestoredRow(row: Locator, originalTop: number) {
  await expect(row).toBeFocused();
  await expect.poll(async () => Math.abs(await row.evaluate(element => element.getBoundingClientRect().top) - originalTop))
    .toBeLessThanOrEqual(2);
}

test.beforeEach(async ({ page }) => {
  // Fail even if an error is otherwise hidden behind a successful assertion.
  page.on('pageerror', error => { throw error; });
  // Keep dates deterministic without freezing timers. Jan 1 also makes the
  // previous-day arrow exercise both a month and a year boundary on every run.
  await page.clock.setFixedTime(new Date('2026-01-01T12:00:00+08:00'));
  await page.goto('/');
  await expect(page.getByRole('heading', { name: '今天还没有一笔', exact: true })).toBeVisible();
  await expect(page.getByText('正在加载数据…', { exact: true })).toHaveCount(0);
});

test('records an expense through the real UI, survives reload and appears in ledger', async ({ page }) => {
  await openEntry(page);
  await page.getByLabel('备注', { exact: true }).fill('浏览器午餐');
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await expect(page.locator('.today-card')).toContainText('浏览器午餐');
  await expect(page.locator('.today-card')).toContainText('−12.50');
  expect(await sql(page, 'SELECT amount_cents, direction FROM txn')).toEqual([{ amount_cents: -1250, direction: 'expense' }]);
  await page.reload();
  await expect(page.locator('.today-card')).toContainText('浏览器午餐');
  await page.getByRole('link', { name: '流水', exact: true }).click();
  await expect(page.locator('.ledger-screen')).toContainText('浏览器午餐');
  await noHorizontalOverflow(page);
});

test('expands quick-entry categories and reveals the selected parent and child when collapsed', async ({ page }) => {
  await sql(page, `
    INSERT INTO category (id, parent_id, name, kind, sort, archived_at) VALUES
      ('picker-parent', NULL, '日常采购', 'expense', 40, NULL),
      ('picker-archived-parent', NULL, '已归档一级', 'expense', 41, '2025-12-31T00:00:00Z'),
      ('picker-archived-child', 'picker-parent', '已归档细分', 'expense', 12, '2025-12-31T00:00:00Z');
  `);
  await sql(page, `
    WITH RECURSIVE n(i) AS (VALUES (1) UNION ALL SELECT i + 1 FROM n WHERE i < 8)
    INSERT INTO category (id, parent_id, name, kind, sort)
    SELECT 'picker-child-' || i, 'picker-parent', '家庭日用品 ' || i, 'expense', i FROM n;
  `);
  await sql(page, `
    INSERT INTO txn (id, occurred_date, account_id, amount_cents, direction, category_id, created_at)
    SELECT 'picker-history', '2025-12-30', id, -500, 'expense', 'picker-child-8', '2025-12-30T00:00:00Z'
    FROM account WHERE name = '微信';
  `);

  const open = page.getByRole('link', { name: '记一笔', exact: true });
  const entry = page.getByRole('dialog', { name: '随手记', exact: true });
  const more = entry.getByRole('button', { name: '全部分类', exact: true });
  const less = entry.getByRole('button', { name: '收起分类', exact: true });
  const top = entry.locator('#entry-top-categories');
  const children = entry.locator('#entry-sub-categories');
  const parent = top.getByRole('button', { name: '日常采购', exact: true });
  const lastChild = children.getByRole('button', { name: '家庭日用品 8', exact: true });
  const newChild = children.getByRole('button', { name: '家庭日用品 7', exact: true });
  const note = entry.getByLabel('备注', { exact: true });

  await open.click();
  await expect(more).toBeInViewport({ ratio: 1 });
  expect((await more.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await expect(more).toHaveAttribute('aria-expanded', 'false');
  await expect(parent).toHaveAttribute('aria-pressed', 'true');
  await expect(lastChild).toHaveAttribute('aria-pressed', 'true');
  // Scroll offsets are rounded to device pixels in Chromium.
  await expect(parent).toBeInViewport({ ratio: 0.99 });
  await expect(lastChild).toBeInViewport({ ratio: 0.99 });

  for (const key of '6.5') await entry.locator(`.entry-key[data-key="${key}"]`).click();
  await entry.getByRole('button', { name: '前一天', exact: true }).click();
  await note.fill('分类展开草稿');
  await more.click();
  await expect(less).toHaveAttribute('aria-expanded', 'true');
  for (const row of [top, children]) {
    expect(await row.evaluate(element => {
      const first = element.firstElementChild!.getBoundingClientRect();
      const last = element.lastElementChild!.getBoundingClientRect();
      return element.scrollWidth === element.clientWidth && last.top > first.top;
    })).toBe(true);
  }
  await expect(top.getByRole('button').last()).toHaveText('未分类');
  await expect(entry.getByRole('button', { name: /已归档/ })).toHaveCount(0);
  await noHorizontalOverflow(page);
  await newChild.click();
  await expect(newChild).toHaveAttribute('aria-pressed', 'true');
  await less.click();
  await expect(more).toHaveAttribute('aria-expanded', 'false');
  await expect(newChild).toBeInViewport({ ratio: 0.99 });

  await entry.getByRole('button', { name: '收入', exact: true }).click();
  await expect(more).toBeVisible();
  await expect(parent).toHaveCount(0);
  await entry.getByRole('button', { name: '转账', exact: true }).click();
  await expect(more).toHaveCount(0);
  await entry.getByRole('button', { name: '支出', exact: true }).click();
  await entry.getByRole('button', { name: '收起', exact: true }).click();
  await page.getByRole('button', { name: '保留草稿', exact: true }).click();
  await expect(entry).toHaveCount(0);
  await open.click();
  await expect(parent).toBeInViewport({ ratio: 0.99 });
  await expect(newChild).toBeInViewport({ ratio: 0.99 });
  await expect(parent).toHaveAttribute('aria-pressed', 'true');
  await expect(newChild).toHaveAttribute('aria-pressed', 'true');
  await expect(note).toHaveValue('分类展开草稿');
  await entry.getByRole('button', { name: '保存', exact: true }).click();
  await expect(entry).toHaveCount(0);
  expect(await sql(page, 'SELECT category_id, amount_cents, occurred_date, note FROM txn WHERE id <> ?', ['picker-history']))
    .toEqual([{ category_id: 'picker-child-7', amount_cents: -650, occurred_date: '2025-12-31', note: '分类展开草稿' }]);
});

test('explains both keypad limits in quick entry and saves the retained amount', async ({ page }) => {
  await openEntry(page, '1234567');
  const entry = page.getByRole('dialog', { name: '随手记', exact: true });
  await entry.getByRole('button', { name: '金额 −1,234,567', exact: true }).tap();
  const keypad = entry.getByRole('group', { name: '数字键盘', exact: true });
  const limit = keypad.getByRole('status');
  const press = (key: string) => keypad.locator(`[data-key="${key}"]`).click();

  await expect(limit).toBeEmpty();
  await press('8');
  await expect(limit).toHaveText('整数最多 7 位');
  await expect(entry.getByRole('button', { name: '金额 −1,234,567', exact: true })).toBeInViewport();

  await press('.');
  await expect(limit).toBeEmpty();
  for (const key of ['8', '9', '0']) await press(key);
  await expect(limit).toHaveText('小数最多 2 位');
  await expect(limit).toBeInViewport();
  const amount = entry.getByRole('button', { name: '金额 −1,234,567.89', exact: true });
  await expect(amount).toBeInViewport();
  await page.evaluate(async () => { await document.fonts.ready; });
  expect(await amount.evaluate(element => {
    const range = document.createRange();
    range.selectNodeContents(element);
    const text = range.getBoundingClientRect();
    const button = element.getBoundingClientRect();
    return text.left >= button.left && text.right <= button.right;
  })).toBe(true);
  await noHorizontalOverflow(page);

  await entry.getByRole('button', { name: '保存', exact: true }).click();
  await expect(page.locator('.today-card')).toContainText('−1,234,567.89');
  expect(await sql(page, 'SELECT amount_cents FROM txn')).toEqual([{ amount_cents: -123456789 }]);
});

test('keeps the allowed zero and resets the limit message in the edit keypad', async ({ page }) => {
  await openEntry(page, '27.89');
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await page.locator('a.today-card').click();
  await page.getByRole('button', { name: '金额 27.89', exact: true }).click();
  const keypad = page.getByRole('dialog', { name: '金额键盘', exact: true });
  const amount = keypad.locator('.txn-keypad-head strong');
  const limit = keypad.getByRole('status');
  const press = (key: string) => keypad.locator(`[data-key="${key}"]`).click();
  const done = keypad.getByRole('button', { name: '完成', exact: true });

  await press('2');
  await expect(amount).toHaveText('2');
  await expect(limit).toBeEmpty();
  for (const key of ['.', '5', '00']) await press(key);
  await expect(amount).toHaveText('2.50');
  await expect(limit).toHaveText('小数最多 2 位');
  await press('del');
  await expect(amount).toHaveText('2.5');
  await expect(limit).toBeEmpty();
  await press('1');
  await press('0');
  await expect(limit).toHaveText('小数最多 2 位');

  await done.click();
  await page.getByRole('button', { name: '金额 2.51', exact: true }).click();
  await expect(limit).toBeEmpty();
  await expect(amount).toHaveText('2.51');
  await done.click();
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await expect(page.locator('.today-card')).toContainText('−2.51');
  expect(await sql(page, 'SELECT amount_cents FROM txn')).toEqual([{ amount_cents: -251 }]);
});

test('touches the edit pencil centers and keeps a seven-digit amount on one line at 150% text', async ({ page }) => {
  const { width } = page.viewportSize()!;
  await page.setViewportSize({ width, height: 804 });
  await sql(page, `
    WITH fixture(id, account, amount, direction, pair) AS (VALUES
      ('pencil-expense','微信',-999999999,'expense',NULL),
      ('pencil-income','银行卡',999999999,'income',NULL),
      ('pencil-out','银行卡',-999999999,'transfer','pencil-pair'),
      ('pencil-in','支付宝',999999999,'transfer','pencil-pair'))
    INSERT INTO txn (id, occurred_date, account_id, amount_cents, direction, transfer_group_id, created_at)
    SELECT fixture.id, '2026-01-01', account.id, amount, direction, pair, '2026-01-01T03:00:00Z'
    FROM fixture JOIN account ON account.name = fixture.account
  `);

  async function touchPencil(row: Locator) {
    const icon = (await row.locator('.entry-icon').last().boundingBox())!;
    await page.touchscreen.tap(icon.x + icon.width / 2, icon.y + icon.height / 2);
  }

  for (const id of ['expense', 'income', 'out']) {
    await page.goto(`/?verify-edit=${id}#/txn/pencil-${id}`);
    const card = page.locator('.txn-edit-basics');
    const amountRow = card.locator('.txn-edit-line--amount');
    const amount = amountRow.getByRole('button', { name: '金额 9,999,999.99', exact: true });
    const noteRow = card.locator('.txn-edit-note');
    const note = noteRow.getByRole('textbox', { name: '备注', exact: true });
    const save = page.getByRole('button', { name: id === 'out' ? '保存修改' : '保存', exact: true });
    const keypad = page.getByRole('dialog', { name: '金额键盘', exact: true });
    await expect(amount).toBeVisible();
    await page.evaluate(() => document.fonts.ready.then(() => true));

    for (const scale of [100, 150]) {
      const css = await page.addStyleTag({ content: `html { font-size: ${scale}%; }` });
      expect(await amount.evaluate(button => {
        const range = document.createRange();
        range.selectNodeContents(button);
        const value = range.getBoundingClientRect();
        const icon = button.parentElement!.querySelector('svg')!.getBoundingClientRect();
        return {
          lines: range.getClientRects().length,
          fits: value.left >= button.getBoundingClientRect().left && value.right < icon.left,
        };
      })).toEqual({ lines: 1, fits: true });
      await expect(card.locator('button, input, [tabindex]')).toHaveCount(2);
      await touchPencil(amountRow);
      await expect(keypad).toHaveCount(1);
      await keypad.getByRole('button', { name: '完成', exact: true }).tap();
      await expect(keypad).toHaveCount(0);
      await touchPencil(noteRow);
      await expect(note).toBeFocused();
      await expect(save).toBeInViewport({ ratio: 1 });
      await note.blur();
      await css.evaluate(style => style.parentNode?.removeChild(style));
    }
    await noHorizontalOverflow(page);
  }
});

test('opens the date picker on the first tap and fits the enlarged date between both arrows', async ({ page }) => {
  await openEntry(page, '8.25');
  const entry = page.getByRole('dialog', { name: '随手记' });
  const date = entry.getByLabel('日期', { exact: true });
  const note = entry.getByLabel('备注', { exact: true });
  const amount = entry.getByRole('button', { name: '金额 −8.25', exact: true });
  const keypad = entry.getByRole('group', { name: '数字键盘', exact: true });
  await note.fill('日期复验草稿');
  await amount.click();
  await expect(keypad).toBeVisible();
  await expect(date).toHaveAttribute('max', '2026-01-01');

  await date.evaluate(input => {
    const dateRow = input.closest('.entry-date-pill')!;
    for (const element of dateRow.querySelectorAll<HTMLElement>('button, .entry-date-value > span')) {
      element.style.fontSize = `${parseFloat(getComputedStyle(element).fontSize) * 1.3}px`;
    }
    (input as HTMLInputElement).showPicker = function () {
      this.dataset.pickerCalls = String(Number(this.dataset.pickerCalls ?? 0) + 1);
      this.dataset.pickerActivated = String(navigator.userActivation.isActive);
      this.dataset.pickerKeypadVisible = String(document.querySelector('.entry-keypad') !== null);
    };
  });
  await date.scrollIntoViewIfNeeded();
  await expect(date).toBeInViewport();
  const fits = await date.evaluate(input => {
    const dateField = input as HTMLInputElement;
    const dateRow = dateField.closest('.entry-date-pill')!;
    const dateBounds = dateField.getBoundingClientRect();
    const [previous, next] = [...dateRow.querySelectorAll('button')].map(button => button.getBoundingClientRect());
    const display = dateField.previousElementSibling!;
    return previous.right <= dateBounds.left && next.left >= dateBounds.right &&
      display.scrollWidth <= display.clientWidth && dateBounds.height >= 44;
  });
  expect(fits).toBe(true);
  await noHorizontalOverflow(page);

  await date.tap();
  await expect(date).toHaveAttribute('data-picker-calls', '1');
  await expect(date).toHaveAttribute('data-picker-activated', 'true');
  await expect(date).toHaveAttribute('data-picker-keypad-visible', 'true');
  await expect(keypad).toHaveCount(0);
  await expect(date).toHaveValue('2026-01-01');
  await expect(note).toHaveValue('日期复验草稿');
  await expect(amount).toBeVisible();

  await date.fill('2025-11-29');
  await expect(date).toHaveValue('2025-11-29');
  await amount.click();
  await expect(keypad).toBeVisible();
  await entry.getByRole('button', { name: '保存', exact: true }).click();
  await expect(entry).toHaveCount(0);
  expect(await sql(page, 'SELECT occurred_date, amount_cents, note FROM txn')).toEqual([
    { occurred_date: '2025-11-29', amount_cents: -825, note: '日期复验草稿' },
  ]);
});

test('switches directly from the quick-entry amount to browsing in all three entry types', async ({ page }) => {
  await sql(page, "INSERT INTO tag (id,name) VALUES ('browse-tag','复验标签')");
  await sql(page, "INSERT INTO project (id,name,created_at) VALUES ('browse-project','复验项目','2026-01-01T01:00:00Z')");
  const { width } = page.viewportSize()!;
  await page.setViewportSize({ width, height: 804 });
  await page.getByRole('link', { name: '记一笔', exact: true }).tap();
  const entry = page.getByRole('dialog', { name: '随手记' });
  const form = entry.locator('form');
  const keypad = entry.getByRole('group', { name: '数字键盘', exact: true });
  const amount = entry.getByRole('button', { name: /^金额 / });
  const note = entry.getByRole('textbox', { name: '备注', exact: true });
  await expect(form).toHaveAttribute('data-keyboard', 'amount');
  for (const digit of ['1', '2']) await keypad.getByRole('button', { name: digit, exact: true }).tap();
  await expect(amount).toHaveAccessibleName('金额 −12');
  await expect(keypad).toHaveCount(1);

  for (const direction of ['支出', '收入', '转账']) {
    await entry.getByRole('button', { name: direction, exact: true }).tap();
    await amount.tap();
    await expect(keypad).toHaveCount(1);
    const account = direction === '转账'
      ? entry.locator('[data-from-account-id]').filter({ hasText: '银行卡' })
      : entry.getByRole('button', { name: '银行卡', exact: true });
    await account.tap();
    await expect(account).toHaveAttribute('aria-pressed', 'true');
    await expect(form).toHaveAttribute('data-keyboard', 'idle');
    await expect(keypad).toHaveCount(0);
    await expect(note).toHaveValue('');

    const browse = direction === '转账' ? [
      entry.locator('[data-to-account-id]').filter({ hasText: '支付宝' }),
    ] : [
      entry.locator('#entry-top-categories button').first(),
      entry.locator('button[aria-controls="quick-entry-tags"]'),
      entry.getByRole('button', { name: '复验标签', exact: true }),
      entry.locator('button[aria-controls="quick-entry-tags"]'),
      entry.locator('button[aria-controls="quick-entry-projects"]'),
      entry.locator('#quick-entry-projects').getByRole('button', { name: '复验项目', exact: true }),
    ];
    for (const control of [...browse, entry.getByRole('button', { name: '前一天', exact: true })]) {
      await amount.tap();
      await expect(keypad).toHaveCount(1);
      await control.tap();
      await expect(form).toHaveAttribute('data-keyboard', 'idle');
      await expect(keypad).toHaveCount(0);
    }
    await expect(amount).toHaveAccessibleName(direction === '支出' ? '金额 −12' : '金额 12');
    await expect(entry.getByRole('button', { name: '保存', exact: true })).toBeInViewport({ ratio: 1 });
  }

  await amount.tap();
  await entry.getByRole('button', { name: '支出', exact: true }).tap();
  await expect(form).toHaveAttribute('data-keyboard', 'idle');
  await amount.tap();
  await page.setViewportSize({ width, height: 550 });
  const fields = entry.locator('.entry-fields');
  await fields.evaluate(element => element.scrollTop = 0);
  const box = (await fields.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, 350);
  await expect.poll(() => fields.evaluate(element => element.scrollTop)).toBeGreaterThan(0);
  await expect(form).toHaveAttribute('data-keyboard', 'amount');
  await keypad.getByRole('button', { name: '3', exact: true }).tap();
  await expect(amount).toHaveAccessibleName('金额 −123');
});

test('switches the quick-entry keyboards on touch and exposes only the date capsule', async ({ page }) => {
  const { width } = page.viewportSize()!;
  await page.setViewportSize({ width, height: 804 });
  await page.getByRole('link', { name: '记一笔', exact: true }).tap();
  const entry = page.getByRole('dialog', { name: '随手记' });
  const form = entry.locator('form');
  const note = entry.getByRole('textbox', { name: '备注', exact: true });
  const amount = entry.getByRole('button', { name: /^金额 / });
  const keypad = entry.getByRole('group', { name: '数字键盘', exact: true });
  const save = entry.getByRole('button', { name: '保存', exact: true });
  const date = entry.getByLabel('日期', { exact: true });

  for (const direction of ['支出', '收入', '转账']) {
    await entry.getByRole('button', { name: direction, exact: true }).tap();
    await amount.tap();
    await expect(keypad).toHaveCount(1);
    await expect(form).toHaveAttribute('data-keyboard', 'amount');
    await note.tap();
    await expect(note).toBeFocused();
    await note.fill('键盘切换复核');
    await expect(keypad).toHaveCount(0);
    await expect(form).toHaveAttribute('data-keyboard', 'text');
    const selection = direction === '转账'
      ? entry.locator('[data-from-account-id]').first()
      : entry.getByRole('button', { name: '银行卡', exact: true });
    await selection.tap();
    await expect(form).toHaveAttribute('data-keyboard', 'idle');
    await expect(note).toHaveValue('键盘切换复核');
    await expect(save).toBeInViewport({ ratio: 1 });
    await entry.locator('.entry-fields').evaluate(element => { element.scrollTop = element.scrollHeight; });
    await expect(date).toBeInViewport();
    expect(await entry.ariaSnapshot()).not.toMatch(/快捷日期|记错了|button "(?:今天|昨天|前天)"/);
    await expect(entry.getByRole('link', { name: /去流水里改/ })).toHaveCount(0);
    await date.focus();
    for (let step = 0; step < 5 && !(await save.evaluate(button => document.activeElement === button)); step += 1) {
      await page.keyboard.press('Tab');
      expect(await page.evaluate(() => document.activeElement?.closest('.entry-date-value, .entry-savebar') !== null)).toBe(true);
    }
    await expect(save).toBeFocused();
    await amount.tap();
    await expect(keypad).toHaveCount(1);
    await note.tap();
    await expect(keypad).toHaveCount(0);
    await expect(note).toBeFocused();
    await noHorizontalOverflow(page);
  }

  await entry.getByRole('button', { name: '收起', exact: true }).tap();
  const draft = page.getByRole('dialog', { name: '保留这笔草稿？' });
  await expect(draft).toBeVisible();
  await draft.getByRole('button', { name: '继续填写' }).tap();
  await expect(form).toHaveAttribute('data-keyboard', 'idle');
  await expect(note).toHaveValue('键盘切换复核');
});

test('returns an untouched quick entry to its source and writes selected tags and project once', async ({ page }) => {
  await sql(page, "INSERT INTO tag (id,name) VALUES ('entry-test-tag','课程资料')");
  await sql(page, "INSERT INTO project (id,name,created_at) VALUES ('entry-test-project','课程项目','2026-01-01T01:00:00Z')");
  await page.getByRole('link', { name: '流水', exact: true }).click();
  const trigger = page.getByRole('link', { name: '记一笔', exact: true });
  const entry = page.getByRole('dialog', { name: '随手记' });
  await trigger.click();
  await expect(page.locator('.ledger-screen')).toBeVisible();
  await entry.getByRole('button', { name: '收起', exact: true }).click();
  await expect(entry).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await expect(page.locator('.ledger-screen')).toBeVisible();

  await openEntry(page, '16.50');
  await entry.getByLabel('备注', { exact: true }).fill('随手记字段复核');
  await entry.getByRole('button', { name: '添加标签', exact: true }).click();
  await entry.getByRole('button', { name: '课程资料', exact: true }).click();
  await entry.getByRole('button', { name: '选择项目', exact: true }).click();
  await entry.getByRole('button', { name: '课程项目', exact: true }).click();
  await entry.getByRole('button', { name: '保存', exact: true }).evaluate(button => {
    const form = (button as HTMLButtonElement).form!;
    form.requestSubmit();
    form.requestSubmit();
  });
  await expect(entry).toHaveCount(0);
  await expect(page.locator('.today-card')).toContainText('随手记字段复核');
  expect(await sql(page, 'SELECT amount_cents, occurred_date, project_id FROM txn')).toEqual([
    { amount_cents: -1650, occurred_date: '2026-01-01', project_id: 'entry-test-project' },
  ]);
  expect(await sql(page, 'SELECT tag_id FROM txn_tag')).toEqual([{ tag_id: 'entry-test-tag' }]);
});

test('prefills from the last saved expense even when it was backdated', async ({ page }) => {
  const open = page.getByRole('link', { name: '记一笔', exact: true });
  const entry = page.getByRole('dialog', { name: '随手记', exact: true });
  const save = entry.getByRole('button', { name: '保存', exact: true });
  await openEntry(page, '10');
  await save.click();
  await expect(entry).toHaveCount(0);

  await open.click();
  await expect(entry.getByRole('button', { name: '饮食', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(entry.getByRole('button', { name: '微信', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await entry.locator('.entry-key[data-key="7"]').click();
  await entry.getByRole('button', { name: '交通', exact: true }).click();
  await entry.getByRole('button', { name: '支付宝', exact: true }).click();
  await entry.getByRole('button', { name: '前一天', exact: true }).click();
  await save.click();
  await expect(entry).toHaveCount(0);

  expect(await sql(page, `
    SELECT t.occurred_date, c.name AS category, a.name AS account, t.amount_cents
    FROM txn t JOIN category c ON c.id = t.category_id JOIN account a ON a.id = t.account_id
    ORDER BY t.rowid
  `)).toEqual([
    { occurred_date: '2026-01-01', category: '饮食', account: '微信', amount_cents: -1000 },
    { occurred_date: '2025-12-31', category: '交通', account: '支付宝', amount_cents: -700 },
  ]);
  await open.click();
  await expect(entry.getByRole('button', { name: '交通', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(entry.getByRole('button', { name: '支付宝', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(entry.getByLabel('日期', { exact: true })).toHaveValue('2026-01-01');
});

test('backdates one day with the date arrow without changing the today page', async ({ page }) => {
  await openEntry(page, '8');
  const today = await page.getByLabel('日期', { exact: true }).inputValue();
  expect(today).toBe('2026-01-01');
  await page.getByRole('button', { name: '前一天', exact: true }).click();
  const yesterday = await page.getByLabel('日期', { exact: true }).inputValue();
  expect(yesterday).toBe('2025-12-31');
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await expect(page.getByRole('dialog', { name: '随手记', exact: true })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: '今天还没有一笔', exact: true })).toBeVisible();
  expect(await sql(page, 'SELECT occurred_date, amount_cents FROM txn')).toEqual([{ occurred_date: yesterday, amount_cents: -800 }]);
  await page.getByRole('link', { name: '流水', exact: true }).click();
  if (yesterday.slice(0, 7) !== today.slice(0, 7)) {
    await page.getByRole('button', { name: '上个月', exact: true }).click();
  }
  await expect(page.locator('.ledger-screen')).toContainText('−8.00');
});

test('refreshes Today and the open entry date at local midnight across a year boundary', async ({ page }) => {
  await page.clock.install({ time: new Date('2025-12-31T23:59:00+08:00') });
  await page.reload();
  const day = page.locator('.today-header time');
  const open = page.getByRole('link', { name: '记一笔', exact: true });
  const entry = page.getByRole('dialog', { name: '随手记', exact: true });
  const date = entry.getByLabel('日期', { exact: true });
  await expect(day).toHaveAttribute('datetime', '2025-12-31');

  await openEntry(page, '12');
  await entry.getByLabel('备注', { exact: true }).fill('去年最后一笔');
  await entry.getByRole('button', { name: '保存', exact: true }).click();
  await expect(page.locator('.today-card')).toContainText('去年最后一笔');
  await open.click();
  await expect(date).toHaveValue('2025-12-31');

  await page.clock.fastForward(61_000);
  await expect(day).toHaveAttribute('datetime', '2026-01-01');
  await expect(day).toHaveText('1月1日 周四');
  await expect(page.locator('.today-card')).toHaveCount(0);
  await expect(date).toHaveValue('2026-01-01');
  await expect(date).toHaveAttribute('max', '2026-01-01');

  await entry.getByRole('button', { name: '收起', exact: true }).click();
  await expect(entry).toHaveCount(0);
  await expect(page.getByRole('dialog', { name: '保留这笔草稿？' })).toHaveCount(0);
  await openEntry(page, '25');
  await entry.getByLabel('备注', { exact: true }).fill('新年第一笔');
  await entry.getByRole('button', { name: '保存', exact: true }).click();
  await expect(page.locator('.today-card')).toHaveText(/新年第一笔/);
  expect(await sql(page, 'SELECT occurred_date, note FROM txn ORDER BY occurred_date')).toEqual([
    { occurred_date: '2025-12-31', note: '去年最后一笔' },
    { occurred_date: '2026-01-01', note: '新年第一笔' },
  ]);
});

test('refreshes on foreground events and preserves a chosen date in the retained draft', async ({ page }) => {
  const day = page.locator('.today-header time');
  const open = page.getByRole('link', { name: '记一笔', exact: true });
  const entry = page.getByRole('dialog', { name: '随手记', exact: true });
  const date = entry.getByLabel('日期', { exact: true });
  const note = entry.getByLabel('备注', { exact: true });
  await openEntry(page, '16');
  await note.fill('保留的补记');
  await expect(date).toHaveValue('2026-01-01');

  await page.clock.setFixedTime(new Date('2026-01-02T12:00:00+08:00'));
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(day).toHaveAttribute('datetime', '2026-01-02');
  await expect(date).toHaveValue('2026-01-02');
  await expect(note).toHaveValue('保留的补记');
  await entry.getByRole('button', { name: '前一天', exact: true }).click();
  await expect(date).toHaveValue('2026-01-01');

  await page.clock.setFixedTime(new Date('2026-01-03T12:00:00+08:00'));
  await page.evaluate(() => document.dispatchEvent(new Event('todaycents:resume')));
  await expect(day).toHaveAttribute('datetime', '2026-01-03');
  await expect(date).toHaveAttribute('max', '2026-01-03');
  await expect(date).toHaveValue('2026-01-01');

  await entry.getByRole('button', { name: '收起', exact: true }).click();
  await page.getByRole('button', { name: '保留草稿', exact: true }).click();
  await expect(entry).toHaveCount(0);
  await open.click();
  await expect(date).toHaveValue('2026-01-01');
  await expect(note).toHaveValue('保留的补记');
  await entry.getByRole('button', { name: '保存', exact: true }).click();
  await expect(entry).toHaveCount(0);
  await expect(page.getByRole('heading', { name: '今天还没有一笔', exact: true })).toBeVisible();
  expect(await sql(page, 'SELECT occurred_date, amount_cents, note FROM txn')).toEqual([
    { occurred_date: '2026-01-01', amount_cents: -1600, note: '保留的补记' },
  ]);
});

test('downloads the xlsx directly in a browser without a native cache list', async ({ page }) => {
  await page.getByRole('link', { name: '报表', exact: true }).click();
  const downloaded = page.waitForEvent('download');
  await page.getByRole('button', { name: '导出这个月为表格（.xlsx）', exact: true }).click();
  const file = await downloaded;
  expect(file.suggestedFilename()).toBe('记账本-2026-01.xlsx');
  expectSpendingSummary(await readFile(await file.path()));
  const result = page.getByRole('region', { name: '导出结果' });
  await expect(result).toContainText(file.suggestedFilename());
  await expect(result.getByRole('button')).toHaveCount(0);
  await expect(page.getByText('应用缓存中的报表', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('preserves January’s budget when changing and clearing the account budget in February', async ({ page }) => {
  const setBudget = async (amount: string) => {
    await page.getByRole('link', { name: '设置', exact: true }).click();
    await page.getByRole('link', { name: '账户', exact: true }).click();
    const row = page.getByRole('button', { name: /^微信/ });
    const account = page.getByRole('listitem').filter({ has: row });
    await row.click();
    await account.getByRole('button', { name: '编辑', exact: true }).click();
    const editor = page.locator('form.accounts-edit');
    await expect(editor.getByText('从本月起生效，留空表示不设额度。', { exact: true })).toBeVisible();
    await editor.getByRole('button', { name: /^月度额度 / }).click();
    const keypad = page.getByRole('dialog', { name: '月度额度键盘' });
    if (amount === '') {
      await keypad.getByRole('button', { name: '清空', exact: true }).click();
    } else {
      for (const digit of amount) await keypad.getByRole('button', { name: digit, exact: true }).click();
    }
    await keypad.getByRole('button', { name: '完成', exact: true }).click();
    await editor.getByRole('button', { name: '保存', exact: true }).click();
    await expect(page.getByText('账户已更新', { exact: true })).toBeVisible();
    await page.getByRole('link', { name: '返回设置', exact: true }).click();
  };
  const report = page.getByRole('link', { name: '报表', exact: true });
  const comparison = page.getByRole('region', { name: '预算对实际' });
  const readMonth = (value: string) => expect(comparison.getByText(value, { exact: true })).toBeVisible();
  const previousMonth = page.getByRole('button', { name: '上个月', exact: true });
  const addExpense = (date: string, cents: number) => sql(page, `
    INSERT INTO txn (id, occurred_date, account_id, amount_cents, direction, created_at)
    SELECT 'budget-' || ?, ?, account.id, ?, 'expense', ? || 'T00:00:00Z'
      FROM account WHERE account.name = '微信'
  `, [date, date, -cents, date]);

  await page.clock.setFixedTime(new Date('2026-01-31T23:55:00+08:00'));
  await setBudget('100');
  await addExpense('2026-01-30', 1225);
  await report.click();
  await readMonth('12.25 / 100.00');

  await page.clock.setFixedTime(new Date('2026-02-01T00:05:00+08:00'));
  await setBudget('200');
  await addExpense('2026-02-01', 2000);
  await report.click();
  await readMonth('20.00 / 200.00');
  await previousMonth.click();
  await readMonth('12.25 / 100.00');

  await setBudget('');
  await report.click();
  await expect(comparison.getByText('该月未设置账户额度。', { exact: true })).toBeVisible();
  await page.reload();
  await previousMonth.click();
  await readMonth('12.25 / 100.00');
  await noHorizontalOverflow(page);
});

test('opens the displayed month’s year report and restores that month after browsing years', async ({ page }) => {
  await sql(page, `
    WITH samples(id, date, amount) AS (
      VALUES ('report-dec', '2025-12-20', -1250),
             ('report-feb', '2025-02-01', -2500),
             ('report-2024', '2024-12-20', -9000)
    )
    INSERT INTO txn (id, occurred_date, account_id, amount_cents, direction, category_id, created_at)
    SELECT samples.id, date, account.id, amount, 'expense',
           (SELECT id FROM category WHERE name = '饮食'), '2026-01-01T00:00:00Z'
      FROM samples CROSS JOIN account WHERE account.name = '微信'
  `);
  await page.getByRole('link', { name: '报表', exact: true }).click();
  const period = page.locator('.reports-period__label');
  const total = page.locator('.reports-total strong');
  const month = page.getByRole('button', { name: '月', exact: true });
  const year = page.getByRole('button', { name: '年', exact: true });
  await expect(period).toHaveText('2026年1月');
  await page.getByRole('button', { name: '上个月', exact: true }).click();
  await expect(period).toHaveText('2025年12月');
  await expect(total).toHaveText('12.50');

  await year.click();
  await expect(period).toHaveText('2025 年');
  await expect(total).toHaveText('37.50');
  const downloaded = page.waitForEvent('download');
  await page.getByRole('button', { name: '导出全年为表格（.xlsx）', exact: true }).click();
  const file = await downloaded;
  expect(file.suggestedFilename()).toBe('记账本-2025.xlsx');
  expectSpendingSummary(await readFile(await file.path()));

  await page.getByRole('button', { name: '上一年', exact: true }).click();
  await expect(period).toHaveText('2024 年');
  await expect(total).toHaveText('90.00');
  await year.click();
  await expect(period).toHaveText('2024 年');
  await month.click();
  await expect(period).toHaveText('2025年12月');
  await expect(total).toHaveText('12.50');
  await year.click();
  await expect(period).toHaveText('2025 年');
  await expect(total).toHaveText('37.50');
});

test('checks monthly and annual spending details against the category rankings', async ({ page }) => {
  await sql(page, `
    INSERT INTO category (id, parent_id, name, kind, sort, archived_at)
    SELECT 'report-lunch', id, '旧午餐', 'expense', 80, '2025-12-31T00:00:00Z'
      FROM category WHERE name = '饮食'
  `);
  await sql(page, `
    WITH RECURSIVE older(n) AS (VALUES (1) UNION ALL SELECT n + 1 FROM older WHERE n < 12),
    samples(id, date, category_id, amount, note) AS (
      SELECT 'report-food-root', '2025-12-05', id, -1200, '一级样本' FROM category WHERE name = '饮食'
      UNION ALL SELECT 'report-food-child', '2025-12-31', 'report-lunch', -1800, '细分样本'
      UNION ALL SELECT 'report-earlier-' || n, '2025-02-01', 'report-lunch', -100, '旧月样本 ' || n FROM older
      UNION ALL SELECT 'report-uncat-null', '2025-12-28', NULL, -300, '无分类样本'
      UNION ALL SELECT 'report-uncat-system', '2025-12-21', id, -200, '系统未分类样本' FROM category WHERE name = '未分类'
    )
    INSERT INTO txn (id, occurred_date, category_id, account_id, amount_cents, direction, note, created_at)
    SELECT samples.id, date, category_id, account.id, amount, 'expense', note, '2026-01-01T00:00:00Z'
      FROM samples CROSS JOIN account WHERE account.name = '微信'
  `);
  await page.getByRole('link', { name: '报表', exact: true }).click();
  await page.getByRole('button', { name: '上个月', exact: true }).click();
  const period = page.locator('.reports-period__label');
  const rankings = page.getByRole('region', { name: '分类排行' });
  const food = rankings.getByRole('button', { name: /^饮食/ });
  const uncat = rankings.getByRole('button', { name: /^未分类/ });
  const detail = page.getByRole('dialog', { name: '饮食支出明细', exact: true });
  const close = detail.getByRole('button', { name: '关闭', exact: true });
  const total = detail.locator('.reports-detail__total');
  await expect(food).toContainText('30.00');
  await food.tap();
  await expect(close).toBeFocused();
  await expect(detail).toContainText('2025年12月');
  await expect(total).toHaveText('2 笔支出合计30.00');
  const rows = detail.getByRole('listitem');
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toContainText('旧午餐 · 微信');
  await expect(rows.first()).toContainText('细分样本');
  await expect(rows.last()).toContainText('一级样本');
  await expect(detail.getByRole('button')).toHaveCount(1);
  await expect(detail.getByRole('link')).toHaveCount(0);
  expect(await page.evaluate(() => window.__todaycentsBack?.())).toBe(1);
  await expect(detail).toHaveCount(0);
  await expect(food).toBeFocused();
  await expect(period).toHaveText('2025年12月');

  await expect(uncat).toContainText('5.00');
  await uncat.click();
  const uncatDetail = page.getByRole('dialog', { name: '未分类支出明细', exact: true });
  await expect(uncatDetail.locator('.reports-detail__total')).toHaveText('2 笔支出合计5.00');
  await expect(uncatDetail.getByRole('listitem')).toHaveCount(2);
  await uncatDetail.getByRole('button', { name: '关闭', exact: true }).click();
  await expect(uncat).toBeFocused();

  await page.getByRole('button', { name: '年', exact: true }).click();
  await expect(food).toContainText('42.00');
  await food.click();
  await expect(detail).toContainText('2025 年');
  await expect(total).toHaveText('14 笔支出合计42.00');
  await expect(rows).toHaveCount(14);
  const list = detail.getByRole('region', { name: '支出流水' });
  expect(await list.evaluate(element => element.scrollHeight > element.clientHeight)).toBe(true);
  await page.keyboard.press('Tab');
  await expect(list).toBeFocused();
  await page.keyboard.press('End');
  await expect.poll(() => list.evaluate(element => element.scrollTop)).toBeGreaterThan(0);
  await expect(close).toBeInViewport();
  await expect(total).toBeInViewport();
  await noHorizontalOverflow(page);
  await page.keyboard.press('Escape');
  await expect(food).toBeFocused();
  await expect(period).toHaveText('2025 年');
});

test('keeps the first confirmed backup and shows both restore times after reimport', async ({ page }) => {
  await openEntry(page);
  await page.getByLabel('备注', { exact: true }).fill('备份测试午餐');
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await expect(page.locator('.today-card')).toContainText('备份测试午餐');
  await sql(page, 'UPDATE txn SET deleted_at = ? WHERE note = ?', ['2026-01-01T04:00:00.000Z', '备份测试午餐']);
  await page.getByRole('link', { name: '记一笔', exact: true }).click();
  await page.getByRole('button', { name: '转账', exact: true }).click();
  await page.getByRole('button', { name: /^金额 / }).click();
  await page.locator('.entry-key[data-key="2"]').click();
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await expect(page.locator('.today-card[data-direction="transfer"]')).toHaveCount(2);
  await page.getByRole('link', { name: '流水', exact: true }).click();
  await expect(page.locator('.ledger-month__count')).toHaveText('1 笔');

  const rowCountNote = '每笔转账的转出和转入各计 1 行，已删除的流水也计入。';
  await page.getByRole('link', { name: '设置', exact: true }).click();
  await page.getByRole('link', { name: '存储与数据', exact: true }).click();
  await page.getByRole('button', { name: '清除所有数据', exact: true }).click();
  const reset = page.getByRole('dialog', { name: '清除所有数据' });
  await expect(reset.locator('dd').first()).toHaveText('3 行');
  await expect(reset).toContainText('转账按两行计，含已删除流水。');
  await reset.getByRole('button', { name: '取消', exact: true }).click();
  await page.getByRole('link', { name: '返回设置' }).click();
  const backupLink = page.getByRole('link', { name: '备份与恢复' });
  await backupLink.click();
  const confirmed = page.getByRole('region', { name: '最近一次确认备份' });
  await expect(confirmed).toContainText('还没有确认保存的备份');

  const downloaded = page.waitForEvent('download');
  await page.getByRole('button', { name: '导出到文件' }).click();
  const file = await downloaded;
  const buffer = await readFile(await file.path());
  const result = page.getByRole('region', { name: '导出结果' });
  await expect(result).toContainText(file.suggestedFilename());
  await expect(result.getByRole('button')).toHaveCount(0);
  await expect(confirmed).toContainText('刚刚');
  await expect(confirmed).toContainText('3 行流水记录');
  await expect(confirmed).toContainText(rowCountNote);
  expect(JSON.parse(buffer.toString('utf8')).counts.txn).toBe(3);

  await page.clock.setFixedTime(new Date('2026-01-02T12:00:00+08:00'));
  await page.getByLabel('选择备份文件').setInputFiles({
    name: file.suggestedFilename(),
    mimeType: 'application/octet-stream',
    buffer,
  });
  const dialog = page.getByRole('dialog', { name: '从文件导入' });
  await expect(dialog).toContainText('本机现在有 3 行流水记录，备份文件有 3 行流水记录。');
  await expect(dialog).toContainText(rowCountNote);
  await dialog.getByRole('button', { name: '覆盖并导入' }).click();
  await expect(page.getByRole('heading', { name: '设置', exact: true })).toBeVisible();
  await expect(page.getByText(/已导入.*3 行流水记录/)).toBeVisible();
  await backupLink.click();
  await page.reload();

  await expect(confirmed).toContainText('昨天 12:00');
  await expect(confirmed).toContainText('3 行流水记录');
  const restored = page.getByRole('region', { name: '最近一次恢复' });
  await expect(restored).toContainText('刚刚');
  await expect(restored).toContainText('源文件生成时间 · 昨天 12:00');
  expect(await sql(page, 'SELECT amount_cents, direction, deleted_at FROM txn ORDER BY amount_cents')).toEqual([
    { amount_cents: -1250, direction: 'expense', deleted_at: '2026-01-01T04:00:00.000Z' },
    { amount_cents: -200, direction: 'transfer', deleted_at: null },
    { amount_cents: 200, direction: 'transfer', deleted_at: null },
  ]);
  await noHorizontalOverflow(page);
});

test('distinguishes same-named backups with the same row count by their transaction dates', async ({ page }) => {
  await openEntry(page);
  await page.getByLabel('备注', { exact: true }).fill('本机流水');
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await expect(page.locator('.today-card')).toContainText('本机流水');
  await page.getByRole('link', { name: '设置', exact: true }).click();
  await page.getByRole('link', { name: '备份与恢复' }).click();
  const downloaded = page.waitForEvent('download');
  await page.getByRole('button', { name: '导出到文件' }).click();
  const file = await downloaded;
  const backup = JSON.parse(await readFile(await file.path(), 'utf8')) as {
    tables: { txn: Array<{ occurred_date: string }> };
  };

  const dialog = page.getByRole('dialog', { name: '从文件导入' });
  for (const date of ['2025-11-07', '2025-12-09']) {
    backup.tables.txn[0].occurred_date = date;
    await page.getByLabel('选择备份文件').setInputFiles({
      name: '同名备份.ledger',
      mimeType: 'application/octet-stream',
      buffer: Buffer.from(JSON.stringify(backup)),
    });
    await expect(dialog.getByText('同名备份.ledger', { exact: true })).toBeVisible();
    await expect(dialog).toContainText('备份文件有 1 行流水记录。');
    await expect(dialog.getByText(`流水日期 · ${date}`, { exact: true })).toBeInViewport();
    await expect(dialog.getByText('未归档账户 · 3 个', { exact: true })).toBeInViewport();
    const cancel = dialog.getByRole('button', { name: '取消', exact: true });
    await expect(cancel).toBeFocused();
    await noHorizontalOverflow(page);
    await cancel.click();
    await expect(dialog).toHaveCount(0);
  }

  expect(await sql(page, 'SELECT occurred_date, note FROM txn')).toEqual([
    { occurred_date: '2026-01-01', note: '本机流水' },
  ]);
});

test('long-press touch drop stages an expense and only writes after the undo window', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-01-01T12:00:00+08:00') });
  await openEntry(page);
  await page.getByRole('button', { name: '保存', exact: true }).click();
  const row = page.locator('.today-card');
  await expect(row).toBeVisible();
  await page.clock.pauseAt(new Date('2026-01-01T12:01:00+08:00'));
  const zone = page.locator('.txn-drop-zone');
  const undo = page.getByRole('button', { name: '撤销', exact: true });
  const cdp = await page.context().newCDPSession(page);
  const box = (await row.boundingBox())!;
  const point = { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) };
  const dbRows = () => sql(page, 'SELECT deleted_at FROM txn');
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ ...point, y: point.y - 90 }] });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await page.clock.runFor(500);
  await expect(zone).toHaveCount(0);

  async function press() {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
    await page.clock.runFor(500);
    await expect(zone).toBeVisible();
    await expect(page.locator('.txn-drag-chip')).toHaveText('已选中：流水 −12.50');
    await expect(page.getByRole('navigation', { name: '主导航' })).toBeHidden();
    // Android can blur the row and send contextmenu during the same hold.
    await row.evaluate(el => el.dispatchEvent(new FocusEvent('blur')));
    expect(await zone.evaluate(el => el.dispatchEvent(new MouseEvent('contextmenu', {
      bubbles: true, cancelable: true,
    })))).toBe(false);
    await expect(zone).toBeVisible();
  }
  await press();
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await expect(zone).toHaveCount(0);
  await expect(row).toBeVisible();
  expect(await dbRows()).toEqual([{ deleted_at: null }]);

  async function drop() {
    await press();
    const target = (await zone.boundingBox())!;
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchMove', touchPoints: [{ x: Math.round(target.x + target.width / 2), y: Math.round(target.y + 25) }],
    });
    await expect(zone).toHaveAttribute('data-over', 'true');
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await expect(undo).toBeVisible();
    await expect(row).toBeHidden();
  }
  await drop();
  await page.clock.runFor(3000);
  expect(await dbRows()).toEqual([{ deleted_at: null }]);
  await undo.click();
  await expect(row).toBeVisible();
  await page.clock.runFor(5000);
  expect(await dbRows()).toEqual([{ deleted_at: null }]);

  await drop();
  await page.clock.runFor(5050);
  await expect(page.getByText('已删除这笔流水', { exact: true })).toBeVisible();
  expect(await dbRows()).toEqual([{ deleted_at: expect.any(String) }]);
  await expect(row).toHaveCount(0);
  await page.getByRole('link', { name: '流水', exact: true }).click();
  await expect(page.getByText('本月还没有流水', { exact: true })).toBeVisible();
});

test('opens either transfer leg, previews balance changes and saves or rolls back the pair', async ({ page }) => {
  await sql(page, `UPDATE account SET initial_balance_cents = CASE name
    WHEN '微信' THEN 10000 WHEN '支付宝' THEN 20000 WHEN '银行卡' THEN 30000 END`);
  const accountIds = await sql<{ id: string; name: string }>(page, 'SELECT id, name FROM account');
  const id = (name: string) => accountIds.find(account => account.name === name)!.id;
  await page.getByRole('link', { name: '记一笔', exact: true }).click();
  const entry = page.getByRole('dialog', { name: '随手记', exact: true });
  await entry.getByRole('button', { name: '转账', exact: true }).click();
  await entry.locator('[data-from-account-id]').filter({ hasText: '微信' }).click();
  await entry.locator('[data-to-account-id]').filter({ hasText: '支付宝' }).click();
  await entry.getByRole('button', { name: /^金额 / }).click();
  for (const key of '12.50') await entry.locator(`.entry-key[data-key="${key}"]`).click();
  await entry.getByLabel('备注', { exact: true }).fill('原转账');
  await entry.getByRole('button', { name: '保存', exact: true }).click();
  await expect(entry).toHaveCount(0);

  const history = () => sql<{
    id: string; transfer_group_id: string; occurred_date: string; created_at: string;
    account_id: string; amount_cents: number; note: string;
  }>(page, `SELECT id, transfer_group_id, occurred_date, created_at, account_id, amount_cents, note
    FROM txn ORDER BY amount_cents`);
  const before = await history();
  expect(before).toHaveLength(2);
  const outgoing = page.locator(`a.today-card[data-txn-id="${before[0].id}"]`);
  const title = page.getByRole('heading', { name: '转账详情', exact: true });
  const from = page.getByLabel('转出账户', { exact: true });
  const to = page.getByLabel('转入账户', { exact: true });
  const note = page.getByLabel('备注', { exact: true });
  const save = page.getByRole('button', { name: '保存修改', exact: true });
  const preview = page.getByRole('region', { name: '账户余额变化', exact: true });
  await outgoing.click();
  await expect(title).toBeVisible();
  await expect(from).toHaveValue(id('微信'));
  await expect(to).toHaveValue(id('支付宝'));
  await expect(note).toHaveValue('原转账');
  await expect(page.locator('time[datetime="2026-01-01"]')).toBeVisible();
  await expect(page.locator('input[type="date"]')).toHaveCount(0);
  await expect(preview).toHaveCount(0);

  await from.selectOption(id('银行卡'));
  await to.selectOption(id('银行卡'));
  await expect(page.getByRole('alert')).toContainText('必须使用不同账户');
  await save.click();
  expect(await history()).toEqual(before);
  await to.selectOption(id('微信'));
  await page.getByRole('button', { name: '金额 12.50', exact: true }).click();
  const keypad = page.getByRole('dialog', { name: '金额键盘', exact: true });
  for (const key of '7.5') await keypad.locator(`[data-key="${key}"]`).click();
  await keypad.getByRole('button', { name: '完成', exact: true }).click();
  await note.fill('修正账户与金额');
  for (const balance of [
    ['微信', '当前 87.50', '保存后 107.50'],
    ['支付宝', '当前 212.50', '保存后 200.00'],
    ['银行卡', '当前 300.00', '保存后 292.50'],
  ]) {
    const line = preview.locator('dl > div').filter({ hasText: balance[0] });
    await expect(line).toContainText(balance[1]);
    await expect(line).toContainText(balance[2]);
  }
  await noHorizontalOverflow(page);

  await sql(page, `CREATE TRIGGER skip_incoming_leg BEFORE UPDATE ON txn WHEN OLD.amount_cents > 0
    BEGIN SELECT RAISE(IGNORE); END`);
  await save.click();
  await expect(page.getByRole('alert')).toContainText('未能完整保存');
  expect(await history()).toEqual(before);
  await expect(note).toHaveValue('修正账户与金额');
  await expect(from).toHaveValue(id('银行卡'));
  await expect(to).toHaveValue(id('微信'));
  await sql(page, 'DROP TRIGGER skip_incoming_leg');
  await save.click();
  await expect(outgoing).toBeFocused();
  const expected = [
    { ...before[0], account_id: id('银行卡'), amount_cents: -750, note: '修正账户与金额' },
    { ...before[1], account_id: id('微信'), amount_cents: 750, note: '修正账户与金额' },
  ];
  expect(await history()).toEqual(expected);

  await sql(page, `UPDATE account SET archived_at = '2026-01-01T12:01:00Z'
    WHERE name IN ('支付宝', '银行卡')`);
  await page.getByRole('link', { name: '流水', exact: true }).click();
  const incoming = page.locator(`a.ledger-row[data-txn-id="${before[1].id}"]`);
  await incoming.click();
  await expect(title).toBeVisible();
  await expect(from).toHaveValue(id('银行卡'));
  await expect(from.getByRole('option', { name: '银行卡（已归档）', exact: true })).toHaveCount(1);
  await expect(to.getByRole('option', { name: /已归档/ })).toHaveCount(0);
  await expect(to).toHaveValue(id('微信'));
  await expect(note).toHaveValue('修正账户与金额');
  await note.fill('只改备注');
  await expect(preview).toHaveCount(0);
  await save.click();
  await expect(incoming).toBeFocused();
  expect(await history()).toEqual(expected.map(leg => ({ ...leg, note: '只改备注' })));
  await expect(page.getByLabel('本月合计').locator('.num')).toHaveText(['0.00', '0.00']);
});

test('either transfer leg stages both legs and navigating away cancels the request', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-01-01T12:00:00+08:00') });
  await page.getByRole('link', { name: '记一笔', exact: true }).click();
  await page.getByRole('button', { name: '转账', exact: true }).click();
  await page.getByRole('button', { name: /^金额 / }).click();
  await page.locator('.entry-key[data-key="2"]').click();
  await page.getByRole('button', { name: '保存', exact: true }).click();
  const legs = page.locator('.today-card[data-direction="transfer"]');
  await expect(legs).toHaveCount(2);
  const history = () => sql<{ amount_cents: number; account_id: string; deleted_at: string | null }>(
    page, 'SELECT amount_cents, account_id, deleted_at FROM txn ORDER BY amount_cents'
  );
  const before = await history();
  const action = page.getByRole('button', { name: '删除转账，转账 · 2.00', exact: true });
  const otherLeg = page.getByRole('button', { name: '删除转账，转账 · −2.00', exact: true });
  const dialog = page.getByRole('dialog');
  const keep = page.getByRole('button', { name: '撤销', exact: true });
  await action.focus();
  expect((await action.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await page.keyboard.press('Enter');
  await expect(dialog).toHaveCount(0);
  await expect(keep).toBeFocused();
  await expect(page.locator('.today-list')).toBeHidden();
  await expect(page.locator('.today-summary .num')).toHaveText(['0.00', '0.00']);
  await page.keyboard.press('Escape');
  await expect(action).toBeFocused();
  await otherLeg.press('Enter');
  await expect(keep).toBeFocused();
  await expect(legs.first()).toBeHidden();
  await expect(legs.last()).toBeHidden();
  expect(await history()).toEqual(before);
  await page.getByRole('link', { name: '流水', exact: true }).click();
  await expect(keep).toHaveCount(0);
  await expect(page.locator('.ledger-row[data-direction="transfer"]')).toHaveCount(2);
  await page.clock.runFor(5050);
  expect(await history()).toEqual(before);
  await page.getByRole('link', { name: '今天', exact: true }).click();
  await expect(page.getByText('离开页面时已取消删除这笔流水', { exact: true })).toBeVisible();
  await expect(legs).toHaveCount(2);
  await action.press('Enter');
  await page.clock.runFor(5050);
  await expect(page.getByText('已删除这笔流水', { exact: true })).toBeVisible();
  const rows = await history();
  expect(rows).toEqual(before.map(row => ({ ...row, deleted_at: expect.any(String) })));
  expect(rows[0].deleted_at).toBe(rows[1].deleted_at);
  await expect(page.getByText('今天还没有一笔')).toBeVisible();
});

test('shows the five-second delete countdown, cancels in background and updates totals after the write', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-01-01T12:00:00+08:00') });
  await openEntry(page);
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await expect(page.locator('.today-card')).toBeVisible();
  await page.getByRole('link', { name: '流水', exact: true }).click();
  const row = page.locator('.ledger-row');
  const total = page.getByLabel('本月合计').locator('.num').first();
  const feedback = page.locator('.txn-list-feedback');
  const countdown = feedback.locator('#txn-delete-countdown');
  const undo = feedback.getByRole('button', { name: '撤销', exact: true });
  const cancelled = page.getByText('切到后台时已取消删除这笔流水', { exact: true });
  const stored = () => sql(page, 'SELECT deleted_at FROM txn');
  await expect(row).toBeVisible();
  await expect(total).toHaveText('12.50');
  await page.clock.pauseAt(new Date('2026-01-01T12:01:00+08:00'));

  async function stage() {
    await page.getByRole('button', { name: /^删除流水，/ }).press('Enter');
    await expect(row).toBeHidden();
    await expect(countdown).toHaveText('剩 5 秒');
    await expect(total).toHaveText('12.50');
  }

  await stage();
  await expect(feedback).toContainText('离开本页或切到后台会取消删除。');
  await expect(page.locator('.ledger-day__total--expense')).toHaveText('出 12.50');
  expect((await undo.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await noHorizontalOverflow(page);
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await page.clock.runFor(5050);
  expect(await stored()).toEqual([{ deleted_at: null }]);
  await expect(cancelled).toHaveCount(0);
  await page.evaluate(() => {
    Reflect.deleteProperty(document, 'visibilityState');
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect(cancelled).toBeVisible();
  await expect(row).toBeVisible();

  let release!: () => void;
  let entered!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const started = new Promise<void>(resolve => { entered = resolve; });
  await page.route('**/__e2e/sql', async route => {
    const body = route.request().postDataJSON();
    if (body.op === 'run' && /UPDATE txn SET deleted_at/.test(body.sql)) {
      entered();
      await held;
    }
    await route.continue();
  });
  try {
    await stage();
    await page.clock.runFor(1000);
    await expect(countdown).toHaveText('剩 4 秒');
    await page.clock.runFor(3999);
    await expect(countdown).toHaveText('剩 1 秒');
    await expect(undo).toBeVisible();
    expect(await stored()).toEqual([{ deleted_at: null }]);
    await page.clock.runFor(1);
    await started;
    await expect(feedback).toContainText('正在写入删除');
    await expect(undo).toHaveCount(0);
    await expect(total).toHaveText('12.50');
    await expect(page.locator('.ledger-day__total--expense')).toHaveText('出 12.50');
  } finally {
    release();
  }

  await expect(page.getByText('已删除这笔流水', { exact: true })).toBeVisible();
  await expect(total).toHaveText('0.00');
  await expect(row).toHaveCount(0);
  expect(await stored()).toEqual([{ deleted_at: expect.any(String) }]);
});

test('cancels pending deletion on a quick Android background round trip without WebView visibility events', async ({ page }) => {
  type AndroidPage = Window & {
    androidForegroundSession?: number;
    TodayCentsForeground?: { currentSession(): number };
  };
  await page.clock.install({ time: new Date('2026-01-01T12:00:00+08:00') });
  await page.evaluate(() => {
    const android = window as AndroidPage;
    android.androidForegroundSession = 1;
    android.TodayCentsForeground = { currentSession: () => android.androidForegroundSession ?? 0 };
  });
  await openEntry(page);
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await expect(page.locator('.today-card')).toBeVisible();
  await page.getByRole('link', { name: '流水', exact: true }).click();
  const row = page.locator('.ledger-row');
  const cancelled = page.getByText('切到后台时已取消删除这笔流水', { exact: true });
  const stored = () => sql(page, 'SELECT deleted_at FROM txn');
  await page.clock.pauseAt(new Date('2026-01-01T12:01:00+08:00'));

  async function foreground(session: number, event?: string) {
    await page.evaluate(({ session, event }) => {
      const android = window as AndroidPage;
      android.androidForegroundSession = session;
      if (event) document.dispatchEvent(new Event(event));
    }, { session, event });
  }

  async function stage() {
    await page.getByRole('button', { name: /^删除流水，/ }).press('Enter');
    await expect(row).toBeHidden();
    await expect(page.locator('#txn-delete-countdown')).toHaveText('剩 5 秒');
  }

  await stage();
  await foreground(0);
  await page.clock.runFor(500);
  await foreground(2, 'todaycents:resume');
  await expect(cancelled).toBeVisible();
  await expect(row).toBeVisible();
  await page.clock.runFor(5000);
  expect(await stored()).toEqual([{ deleted_at: null }]);

  // Both notification callbacks can arrive after the deadline callback.
  await stage();
  await foreground(0);
  await page.clock.runFor(700);
  await foreground(3);
  await page.clock.runFor(4300);
  await expect(cancelled).toBeVisible();
  await expect(row).toBeVisible();
  expect(await stored()).toEqual([{ deleted_at: null }]);

  await stage();
  await foreground(0, 'todaycents:pause');
  await expect(row).toBeVisible();
  await expect(cancelled).toHaveCount(0);
  await foreground(4, 'todaycents:resume');
  await expect(cancelled).toBeVisible();
  expect(await stored()).toEqual([{ deleted_at: null }]);

  await stage();
  await foreground(4, 'todaycents:pause');
  await foreground(4, 'todaycents:resume');
  expect(await page.evaluate(() => document.visibilityState)).toBe('visible');
  await expect(row).toBeHidden();
  await page.clock.runFor(5000);
  await expect(row).toHaveCount(0);
  expect(await stored()).toEqual([{ deleted_at: expect.any(String) }]);
});

test('restores a staged row when soft deletion fails', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-01-01T12:00:00+08:00') });
  await openEntry(page);
  await page.getByRole('button', { name: '保存', exact: true }).click();
  const row = page.locator('.today-card');
  await expect(row).toBeVisible();
  await sql(page, "CREATE TRIGGER block_delete BEFORE UPDATE OF deleted_at ON txn BEGIN SELECT RAISE(ABORT, 'test failure'); END");
  await page.getByRole('button', { name: /^删除流水，/ }).press('Enter');
  await expect(row).toBeHidden();
  await page.clock.runFor(5050);
  await expect(page.getByRole('alert')).toContainText('账本暂时无法写入，流水记录已恢复。');
  await expect(row).toBeVisible();
  expect(await sql(page, 'SELECT deleted_at FROM txn')).toEqual([{ deleted_at: null }]);
});

test('ellipsis keeps the shared row compact and preserves the full note for editing', async ({ page }) => {
  const note = '超市采购大米牛奶蔬菜，核对家庭餐费和日常用品。'.repeat(5);
  await seedEditReturnRows(page, '2026-01-01');
  await sql(page, "INSERT INTO project (id, name, created_at) VALUES ('layout-project', '家庭账本', '2026-01-01T00:00:00Z')");
  await sql(page, "UPDATE txn SET category_id = NULL, note = ?, project_id = 'layout-project' WHERE id IN ('edit-return-24', 'edit-return-23')", [note]);
  await sql(page, "UPDATE txn SET amount_cents = -999999999 WHERE id = 'edit-return-23'");
  await page.reload();
  const sample = page.locator('[data-txn-id="edit-return-24"]');
  const extreme = page.locator('[data-txn-id="edit-return-23"]');

  async function checkRows() {
    await expect(sample.locator('.uncat')).toHaveText('未分类');
    await expect(sample.locator('[data-project-id="layout-project"]')).toContainText('家庭账本');
    await expect(sample.locator('.txn-list-meta')).toContainText(note);
    await expect(sample.locator('.amount-text')).toHaveText('−1.00');
    await expect(extreme.locator('.amount-text')).toHaveText('−9,999,999.99');
    await page.evaluate(() => document.fonts.ready.then(() => true));
    for (const row of [sample, extreme]) {
      expect(await row.evaluate(element => {
        const box = element.getBoundingClientRect();
        const title = element.querySelector<HTMLElement>('.txn-list-category')!;
        const meta = element.querySelector<HTMLElement>('.txn-list-meta')!;
        const amount = element.querySelector('.amount-text')!;
        const range = document.createRange();
        range.selectNodeContents(amount);
        const number = range.getBoundingClientRect();
        return {
          height: box.height,
          singleLine: [title, meta].every(line =>
            Math.abs(line.getBoundingClientRect().height - parseFloat(getComputedStyle(line).lineHeight)) < 1),
          truncated: meta.scrollWidth > meta.clientWidth && getComputedStyle(meta).textOverflow === 'ellipsis',
          amountFits: range.getClientRects().length === 1 && number.left >= box.left && number.right <= box.right,
        };
      })).toEqual({ height: 50, singleLine: true, truncated: true, amountFits: true });
    }
  }

  await checkRows();
  await sample.click();
  await expect(page.getByRole('textbox', { name: '备注', exact: true })).toHaveValue(note);
  await page.getByRole('link', { name: /^返回/ }).click();
  await expect(sample).toBeFocused();
  await page.getByRole('link', { name: '流水', exact: true }).click();
  await checkRows();
  await page.addStyleTag({ content: 'html { font-size: 200%; }' });
  const grown = await extreme.evaluate(element => {
    const body = element.querySelector('.txn-list-content')!.getBoundingClientRect();
    const money = element.querySelector('.amount-text')!;
    const range = document.createRange();
    range.selectNodeContents(money);
    const number = range.getBoundingClientRect();
    const row = element.getBoundingClientRect();
    return {
      fontSize: getComputedStyle(money).fontSize,
      separateLine: money.getBoundingClientRect().top >= body.bottom,
      amountFits: range.getClientRects().length === 1 && number.left >= row.left && number.right <= row.right,
    };
  });
  expect(grown).toEqual({ fontSize: '30px', separateLine: true, amountFits: true });
  const monthExpense = page.getByRole('group', { name: '本月合计' }).locator('.num').first();
  await expect(monthExpense).toHaveText('10,000,022.99');
  expect(await monthExpense.evaluate(element => {
    const range = document.createRange();
    range.selectNodeContents(element);
    const number = range.getBoundingClientRect();
    const card = element.closest('.ledger-sum__cell')!.getBoundingClientRect();
    return range.getClientRects().length === 1 && number.left >= card.left && number.right <= card.right;
  })).toBe(true);
  expect(await page.evaluate(() => innerWidth)).toBe(page.viewportSize()!.width);
});

test('keeps the last Ledger row clear of the pending deletion feedback', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-01-01T12:00:00+08:00') });
  await seedEditReturnRows(page, '2026-01-01');
  await sql(page, "UPDATE txn SET amount_cents = -123459039 WHERE id = 'edit-return-24'");
  await sql(page, "UPDATE txn SET amount_cents = 876543210, direction = 'income', category_id = NULL WHERE id = 'edit-return-23'");
  await page.getByRole('link', { name: '流水', exact: true }).click();
  const rows = page.locator('.ledger-row');
  await expect(rows).toHaveCount(24);
  const totals = page.getByLabel('本月合计').locator('.num');
  await expect(totals).toHaveText(['1,234,612.39', '8,765,432.10']);
  await page.evaluate(() => document.fonts.ready.then(() => true));
  expect(await totals.evaluateAll(elements => elements.map(el => {
    const range = document.createRange();
    range.selectNodeContents(el);
    const number = range.getBoundingClientRect();
    const card = el.closest('.ledger-sum__cell')!.getBoundingClientRect();
    return range.getClientRects().length === 1 && number.left >= card.left && number.right <= card.right;
  }))).toEqual([true, true]);
  expect(await page.evaluate(() => innerWidth)).toBe(page.viewportSize()!.width);
  await page.clock.pauseAt(new Date('2026-01-01T12:01:00+08:00'));

  await page.getByRole('button', { name: /^删除流水，/ }).first().press('Enter');
  const feedback = page.locator('.txn-list-feedback');
  await expect(feedback).toContainText('流水待删除');
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  const last = (await rows.last().boundingBox())!;
  const prompt = (await feedback.boundingBox())!;
  expect(prompt.y - (last.y + last.height)).toBeGreaterThanOrEqual(8);
  await noHorizontalOverflow(page);
});

test('keeps valid transfer pairs distinct from incomplete groups and protects whole-group writes', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-11-21T12:00:00+08:00') });
  await sql(page, `
    WITH fixture(id, account, amount, group_id) AS (VALUES
      ('round2-out', '银行卡', -20000, 'round2-pair'), ('round2-in', '支付宝', 20000, 'round2-pair'),
      ('round2-out-b', '支付宝', -1000, 'round2-pair-b'), ('round2-in-b', '微信', 1000, 'round2-pair-b'),
      ('round2-one', '微信', -400, 'round2-single'), ('round2-loose', '微信', -500, NULL),
      ('round2-unequal-out', '支付宝', -600, 'round2-unequal'),
      ('round2-unequal-in', '银行卡', 700, 'round2-unequal'))
    INSERT INTO txn (id, occurred_date, account_id, amount_cents, direction, transfer_group_id, created_at)
    SELECT fixture.id, '2026-11-21', account.id, amount, 'transfer', group_id, '2026-11-21T03:00:00Z'
    FROM fixture JOIN account ON account.name = fixture.account
  `);
  await page.reload();
  const pairedRows = page.locator('[data-transfer-position]');
  await expect(pairedRows).toHaveCount(4);
  const pair = page.locator('[data-transfer-group="round2-pair"]');
  await expect(pair.locator('.amount-text')).toHaveText(['−200.00', '+200.00']);
  const loose = page.locator('li').filter({ has: page.locator('[data-txn-id="round2-loose"]') });
  await expect(loose.locator('[data-txn-delete-action]')).toHaveCount(0);
  await page.locator('[data-txn-id="round2-unequal-out"]').click();
  await expect(page.getByRole('button', { name: '保存', exact: true })).toHaveCount(0);
  await page.goBack();
  await expect(pairedRows).toHaveCount(4);

  const deleted = () => sql(page, 'SELECT id, deleted_at FROM txn WHERE deleted_at IS NOT NULL ORDER BY id');
  await sql(page, `CREATE TRIGGER abort_round2_pair BEFORE UPDATE OF deleted_at ON txn
    WHEN OLD.id = 'round2-in' BEGIN SELECT RAISE(ABORT, 'synthetic pair write failure'); END`);
  await pair.first().locator('[data-txn-delete-action]').press('Enter');
  await expect(pair.first()).toBeHidden();
  await expect(pair.last()).toBeHidden();
  const otherAction = page.locator('[data-transfer-group="round2-pair-b"] [data-txn-delete-action]').first();
  await expect(otherAction).toHaveAttribute('aria-disabled', 'true');
  await otherAction.press('Enter');
  await expect(page.locator('[data-transfer-group="round2-pair-b"]').first()).toBeVisible();
  expect(await deleted()).toEqual([]);

  await page.clock.runFor(5050);
  await expect(page.getByRole('alert')).toContainText('删除失败');
  await expect(pair.first()).toBeVisible();
  await expect(pair.last()).toBeVisible();
  expect(await deleted()).toEqual([]);
  await expect(page.locator('.today-summary .num')).toHaveText(['0.00', '0.00']);
});

test('traps focus in reset confirmation and closes by cancel, Escape and scrim', async ({ page }) => {
  await page.getByRole('link', { name: '设置', exact: true }).click();
  await page.getByRole('link', { name: '存储与数据', exact: true }).click();
  const reset = page.getByRole('button', { name: '清除所有数据', exact: true });
  await reset.click();
  const dialog = page.getByRole('dialog');
  const cancel = dialog.getByRole('button', { name: '取消', exact: true });
  await expect(cancel).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(dialog.getByRole('button', { name: '确认清除', exact: true })).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(cancel).toBeFocused();
  await cancel.click();
  await expect(dialog).toHaveCount(0);
  await expect(reset).toBeFocused();
  await reset.click();
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await reset.click();
  await page.locator('.sheet__scrim').click({ position: { x: 5, y: 5 } });
  await expect(dialog).toHaveCount(0);
  expect(await sql<{ n: number }>(page, 'SELECT COUNT(*) n FROM account')).toEqual([{ n: 3 }]);
  await noHorizontalOverflow(page);
});

test('blocks sheet dismissals until the actual save commits', async ({ page }) => {
  await openEntry(page);
  let release!: () => void;
  let entered!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const started = new Promise<void>(resolve => { entered = resolve; });
  await page.route('**/__e2e/sql', async route => {
    const body = route.request().postDataJSON();
    if (body.op === 'run' && /INSERT INTO txn/.test(body.sql)) {
      entered();
      await held;
    }
    await route.continue();
  });
  try {
    await page.getByRole('button', { name: '保存', exact: true }).click();
    await started;
    await expect(page.getByRole('button', { name: '保存中…', exact: true })).toBeDisabled();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('button', { name: '收起', exact: true })).toBeDisabled();
    await page.locator('.entry-scrim').click({ position: { x: 2, y: 2 }, force: true });
    await expect(page).toHaveURL(/#\/add$/);
    await expect(page.locator('.entry-layer')).toBeVisible();
    expect(await page.evaluate(() => window.__todaycentsBack?.())).toBe(1);
  } finally {
    release();
  }
  await expect(page.locator('.today-card')).toContainText('−12.50');
  expect(await sql<{ n: number }>(page, 'SELECT COUNT(*) n FROM txn')).toEqual([{ n: 1 }]);
});

test('shows a failed write and can retry without losing the draft', async ({ page }) => {
  await openEntry(page);
  await page.route('**/__e2e/sql', async route => {
    const body = route.request().postDataJSON();
    if (body.op === 'run' && /INSERT INTO txn/.test(body.sql)) {
      await route.fulfill({ status: 500, json: { error: '模拟磁盘写入失败' } });
    } else await route.continue();
  });
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('模拟磁盘写入失败');
  await expect(page.getByRole('button', { name: '保存', exact: true })).toBeEnabled();
  expect(await sql(page, 'SELECT id FROM txn')).toEqual([]);
  await page.unroute('**/__e2e/sql');
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await expect(page.locator('.today-card')).toContainText('−12.50');
});

test('keeps quick-entry fields across exits and discards a retained draft when asked', async ({ page }) => {
  await sql(page, "INSERT INTO tag (id, name) VALUES ('draft-tag', '草稿标签')");
  await sql(page, "INSERT INTO project (id, name, created_at) VALUES ('draft-project', '草稿项目', '2025-12-01T12:00:00Z')");
  const open = page.getByRole('link', { name: '记一笔', exact: true });
  const entry = page.getByRole('dialog', { name: '随手记', exact: true });
  const decision = page.getByRole('dialog', { name: '保留这笔草稿？', exact: true });
  const close = entry.getByRole('button', { name: '收起', exact: true });
  const tags = entry.locator('#quick-entry-tags');
  const projects = entry.locator('#quick-entry-projects');
  const tagPicker = entry.locator('[aria-controls="quick-entry-tags"]');
  const projectPicker = entry.locator('[aria-controls="quick-entry-projects"]');
  await open.click();
  await close.click();
  await expect(entry).toHaveCount(0);
  await expect(decision).toHaveCount(0);

  await openEntry(page, '26.40');
  await entry.getByRole('button', { name: '支付宝', exact: true }).click();
  await tagPicker.click();
  await tags.getByRole('button', { name: '草稿标签', exact: true }).click();
  await projectPicker.click();
  await projects.getByRole('button', { name: '草稿项目', exact: true }).click();
  await entry.getByRole('button', { name: '前一天', exact: true }).click();
  await entry.getByLabel('备注', { exact: true }).fill('未记的午餐');

  await page.locator('.entry-scrim').click({ position: { x: 5, y: 5 } });
  await expect(decision.getByRole('button', { name: '继续填写' })).toBeFocused();
  await expect(entry).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(decision).toHaveCount(0);
  await expect(entry.getByLabel('备注', { exact: true })).toHaveValue('未记的午餐');
  expect(await page.evaluate(() => window.__todaycentsBack?.())).toBe(1);
  await decision.getByRole('button', { name: '保留草稿' }).click();
  await expect(entry).toHaveCount(0);
  expect(await sql(page, 'SELECT id FROM txn')).toEqual([]);

  await open.click();
  await expect(entry.getByRole('button', { name: '金额 −26.40', exact: true })).toBeVisible();
  for (const value of ['饮食', '支付宝']) {
    await expect(entry.getByRole('button', { name: value, exact: true })).toHaveAttribute('aria-pressed', 'true');
  }
  await tagPicker.click();
  await expect(tags.getByRole('button', { name: '草稿标签', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await projectPicker.click();
  await expect(projects.getByRole('button', { name: '草稿项目', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(entry.getByLabel('日期', { exact: true })).toHaveValue('2025-12-31');
  await expect(entry.getByLabel('备注', { exact: true })).toHaveValue('未记的午餐');
  await entry.getByRole('button', { name: '收起', exact: true }).click();
  await expect(decision).toBeVisible();
  await noHorizontalOverflow(page);
  await decision.getByRole('button', { name: '放弃草稿' }).click();
  await expect(page.getByRole('heading', { name: '今天还没有一笔' })).toBeVisible();

  await open.click();
  await expect(entry.getByRole('button', { name: '金额 0.00', exact: true })).toBeVisible();
  await expect(entry.getByLabel('备注', { exact: true })).toHaveValue('');
  await expect(entry.getByLabel('日期', { exact: true })).toHaveValue('2026-01-01');
  await tagPicker.click();
  await expect(tags.getByRole('button', { name: '草稿标签', exact: true })).toHaveAttribute('aria-pressed', 'false');
  await close.click();
  await expect(entry).toHaveCount(0);
  await expect(decision).toHaveCount(0);
});

test('keeps manual accounts separate for expense and income through a saved draft', async ({ page }) => {
  await sql(page, `
    WITH history(direction, account_name, category_name, amount_cents) AS (
      VALUES ('expense', '微信', '饮食', -500), ('income', '银行卡', '生活费', 500)
    )
    INSERT INTO txn (id, occurred_date, account_id, amount_cents, direction, category_id, created_at)
    SELECT 'account-history-' || h.direction, '2025-12-30', a.id, h.amount_cents, h.direction, c.id, '2025-12-30T00:00:00Z'
    FROM history h JOIN account a ON a.name = h.account_name
    JOIN category c ON c.kind = h.direction AND c.name = h.category_name;
  `);
  const open = page.getByRole('link', { name: '记一笔', exact: true });
  const entry = page.getByRole('dialog', { name: '随手记', exact: true });
  const expense = entry.getByRole('button', { name: '支出', exact: true });
  const income = entry.getByRole('button', { name: '收入', exact: true });
  const account = (name: string) => entry.locator('[data-account-id]').filter({ hasText: name });

  await open.click();
  await expect(account('微信')).toHaveAttribute('aria-pressed', 'true');
  await account('支付宝').click();
  await income.click();
  await expect(account('银行卡')).toHaveAttribute('aria-pressed', 'true');
  await account('微信').click();

  await entry.getByRole('button', { name: '转账', exact: true }).click();
  await entry.locator('[data-from-account-id]').filter({ hasText: '银行卡' }).click();
  await entry.locator('[data-to-account-id]').filter({ hasText: '支付宝' }).click();
  await expense.click();
  await expect(account('支付宝')).toHaveAttribute('aria-pressed', 'true');
  await entry.getByRole('button', { name: '收起', exact: true }).click();
  await page.getByRole('button', { name: '保留草稿', exact: true }).click();
  await expect(entry).toHaveCount(0);
  await open.click();
  await expect(account('支付宝')).toHaveAttribute('aria-pressed', 'true');
  await income.click();
  await expect(account('微信')).toHaveAttribute('aria-pressed', 'true');
  await expect(entry.getByRole('button', { name: '生活费', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await entry.getByRole('button', { name: /^金额 / }).click();
  await entry.locator('.entry-key[data-key="7"]').click();
  await entry.getByRole('button', { name: '保存', exact: true }).click();
  await expect(entry).toHaveCount(0);
  expect(await sql(page, `
    SELECT a.name, t.direction, t.amount_cents FROM txn t JOIN account a ON a.id = t.account_id
    WHERE t.id NOT LIKE 'account-history-%'
  `)).toEqual([{ name: '微信', direction: 'income', amount_cents: 700 }]);
  await open.click();
  await expect(account('微信')).toHaveAttribute('aria-pressed', 'true');
});

test('offers to keep a draft when only the inactive direction has a manual account', async ({ page }) => {
  const open = page.getByRole('link', { name: '记一笔', exact: true });
  const entry = page.getByRole('dialog', { name: '随手记', exact: true });
  const income = entry.getByRole('button', { name: '收入', exact: true });
  const expense = entry.getByRole('button', { name: '支出', exact: true });
  const close = entry.getByRole('button', { name: '收起', exact: true });
  const account = entry.getByRole('button', { name: '支付宝', exact: true });

  await open.click();
  await income.click();
  await account.click();
  await expense.click();
  await expect(entry.getByRole('button', { name: '微信', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await close.click();
  await page.getByRole('button', { name: '保留草稿', exact: true }).click();
  await expect(entry).toHaveCount(0);
  await open.click();
  await income.click();
  await expect(account).toHaveAttribute('aria-pressed', 'true');
  await expense.click();
  await close.click();
  await page.getByRole('button', { name: '放弃草稿', exact: true }).click();
  await expect(entry).toHaveCount(0);
  await open.click();
  await income.click();
  await expect(account).toHaveAttribute('aria-pressed', 'false');
});

test('keeps both transfer sides through a failed save and clears the kept entry after retry', async ({ page }) => {
  const open = page.getByRole('link', { name: '记一笔', exact: true });
  const entry = page.getByRole('dialog', { name: '随手记', exact: true });
  const decision = page.getByRole('dialog', { name: '保留这笔草稿？', exact: true });
  await open.click();
  await entry.getByRole('button', { name: '转账', exact: true }).click();
  await entry.getByRole('button', { name: /^金额 / }).click();
  await entry.locator('.entry-key[data-key="8"]').click();
  const from = entry.locator('[data-from-account-id]').filter({ hasText: '支付宝' });
  const to = entry.locator('[data-to-account-id]').filter({ hasText: '微信' });
  await from.click();
  await to.click();
  await entry.getByLabel('备注', { exact: true }).fill('未提交的转账');
  await entry.getByRole('button', { name: '收起', exact: true }).click();
  await decision.getByRole('button', { name: '保留草稿' }).click();
  await expect(entry).toHaveCount(0);
  await open.click();
  await expect(from).toHaveAttribute('aria-pressed', 'true');
  await expect(to).toHaveAttribute('aria-pressed', 'true');
  await expect(entry.getByRole('button', { name: '金额 8', exact: true })).toBeVisible();

  await sql(page, "CREATE TRIGGER block_draft_transfer BEFORE INSERT ON txn WHEN NEW.amount_cents > 0 BEGIN SELECT RAISE(ABORT, '模拟写入失败'); END");
  await entry.getByRole('button', { name: '保存', exact: true }).click();
  await expect(entry.getByRole('alert')).toContainText('模拟写入失败');
  expect(await sql(page, 'SELECT id FROM txn')).toEqual([]);
  await expect(entry.getByLabel('备注', { exact: true })).toHaveValue('未提交的转账');
  await expect(from).toHaveAttribute('aria-pressed', 'true');
  await expect(to).toHaveAttribute('aria-pressed', 'true');

  await sql(page, 'DROP TRIGGER block_draft_transfer');
  await entry.getByRole('button', { name: '保存', exact: true }).click();
  await expect(entry).toHaveCount(0);
  expect(await sql(page, `
    SELECT a.name, t.amount_cents FROM txn t JOIN account a ON a.id = t.account_id ORDER BY t.amount_cents
  `)).toEqual([{ name: '支付宝', amount_cents: -800 }, { name: '微信', amount_cents: 800 }]);
  await open.click();
  await expect(entry.getByRole('button', { name: '支出', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(entry.getByLabel('备注', { exact: true })).toHaveValue('');
  await expect(entry.getByRole('button', { name: '金额 0.00', exact: true })).toBeVisible();
});

test('blocks an archived draft account and clears the draft with a ledger reset', async ({ page }) => {
  await openEntry(page, '12');
  const open = page.getByRole('link', { name: '记一笔', exact: true });
  const entry = page.getByRole('dialog', { name: '随手记', exact: true });
  const decision = page.getByRole('dialog', { name: '保留这笔草稿？', exact: true });
  await entry.getByRole('button', { name: '支付宝', exact: true }).click();
  await entry.getByRole('button', { name: '收起', exact: true }).click();
  await decision.getByRole('button', { name: '保留草稿' }).click();
  await expect(entry).toHaveCount(0);
  await sql(page, "UPDATE account SET archived_at = '2026-01-01T00:00:00Z' WHERE name = '支付宝'");
  await open.click();
  await expect(entry.getByRole('button', { name: '饮食', exact: true })).toBeVisible();
  await entry.getByRole('button', { name: '保存', exact: true }).click();
  await expect(entry.getByRole('alert')).toContainText('账户');
  expect(await sql(page, 'SELECT id FROM txn')).toEqual([]);
  await entry.getByRole('button', { name: '收起', exact: true }).click();
  await decision.getByRole('button', { name: '保留草稿' }).click();
  await expect(page.getByRole('heading', { name: '今天还没有一笔' })).toBeVisible();
  await page.getByRole('link', { name: '设置', exact: true }).click();
  await page.getByRole('link', { name: '存储与数据', exact: true }).click();
  await page.getByRole('button', { name: '清除所有数据', exact: true }).click();
  await page.evaluate(() => sessionStorage.setItem('todaycents-e2e-copy-mode', 'cache'));
  await page.getByRole('button', { name: '确认清除', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByRole('link', { name: '查看自动副本' })).toBeVisible();
  await page.getByRole('link', { name: '返回设置' }).click();
  await open.click();
  await expect(entry.getByRole('button', { name: '金额 0.00', exact: true })).toBeVisible();
  await entry.getByRole('button', { name: '收起', exact: true }).click();
  await expect(entry).toHaveCount(0);
  await expect(decision).toHaveCount(0);
});

test('restores a second transfer account and keeps the amount, date and note', async ({ page }) => {
  await sql(page, 'UPDATE account SET archived_at = ? WHERE name <> ?',
    ['2026-01-01T00:00:00Z', '微信']);
  await page.getByRole('link', { name: '记一笔', exact: true }).click();
  const entry = page.getByRole('dialog', { name: '随手记' });
  await entry.getByRole('button', { name: '转账', exact: true }).click();
  const prompt = entry.getByText('转账需要两个可用账户。目前只有一个。', { exact: true });
  await expect(prompt).toBeInViewport();
  const save = entry.getByRole('button', { name: '保存', exact: true });
  await expect(save).toBeDisabled();
  await expect(entry.locator('[data-from-account-id], [data-to-account-id]')).toHaveCount(0);
  await noHorizontalOverflow(page);

  await entry.getByRole('button', { name: /^金额 / }).click();
  for (const key of ['1', '2', '.', '3']) await entry.locator(`.entry-key[data-key="${key}"]`).click();
  await entry.getByRole('button', { name: '前一天', exact: true }).click();
  await entry.getByLabel('备注', { exact: true }).fill('恢复账户时保留的草稿');
  await expect(save).toBeDisabled();
  expect(await sql(page, 'SELECT id FROM txn')).toEqual([]);

  const restoreLink = entry.getByRole('link', { name: '恢复已归档账户', exact: true });
  await entry.getByRole('button', { name: /^金额 / }).tap();
  await expect(entry.locator('form')).toHaveAttribute('data-keyboard', 'amount');
  expect((await restoreLink.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await restoreLink.click();
  await expect(page.getByRole('checkbox', { name: '显示已归档' })).toBeChecked();
  await page.getByRole('button', { name: /^支付宝/ }).click();
  await page.getByRole('button', { name: '恢复', exact: true }).click();
  await expect(page.getByText(/^已恢复「支付宝」/)).toBeVisible();
  await page.getByRole('link', { name: '返回记账', exact: true }).click();

  await expect(prompt).toHaveCount(0);
  await expect(entry.locator('form')).toHaveAttribute('data-keyboard', 'idle');
  await expect(entry.getByRole('button', { name: '金额 12.3', exact: true })).toBeVisible();
  await expect(entry.getByLabel('日期', { exact: true })).toHaveValue('2025-12-31');
  await expect(entry.getByLabel('备注', { exact: true })).toHaveValue('恢复账户时保留的草稿');
  await entry.locator('[data-from-account-id]').filter({ hasText: '微信' }).click();
  await entry.locator('[data-to-account-id]').filter({ hasText: '支付宝' }).click();
  await expect(save).toBeEnabled();
  await save.click();
  await expect(entry).toHaveCount(0);

  const legs = await sql<{ transfer_group_id: string }>(page, `SELECT a.name, t.amount_cents, t.occurred_date, t.note, t.transfer_group_id
    FROM txn t JOIN account a ON a.id = t.account_id ORDER BY t.amount_cents`);
  expect(legs).toEqual([
    { name: '微信', amount_cents: -1230, occurred_date: '2025-12-31', note: '恢复账户时保留的草稿', transfer_group_id: expect.any(String) },
    { name: '支付宝', amount_cents: 1230, occurred_date: '2025-12-31', note: '恢复账户时保留的草稿', transfer_group_id: expect.any(String) },
  ]);
  expect(legs[0]?.transfer_group_id).toBe(legs[1]?.transfer_group_id);
});

test('opens account creation directly from a single-account transfer draft', async ({ page }) => {
  await sql(page, 'DELETE FROM account WHERE name <> ?', ['微信']);
  await openEntry(page, '6.25');
  const entry = page.getByRole('dialog', { name: '随手记' });
  await entry.getByRole('button', { name: '转账', exact: true }).click();
  await expect(entry.getByText('转账需要两个可用账户。目前只有一个。', { exact: true })).toBeVisible();
  await expect(entry.getByRole('link', { name: '恢复已归档账户', exact: true })).toHaveCount(0);
  await entry.getByRole('link', { name: '新增账户', exact: true }).click();
  await expect(page.getByRole('heading', { name: '新增账户', exact: true })).toBeInViewport();
  await page.getByRole('link', { name: '返回记账', exact: true }).click();
  await expect(entry.getByRole('button', { name: '金额 6.25', exact: true })).toBeVisible();
  await expect(entry.getByRole('button', { name: '保存', exact: true })).toBeDisabled();

  await entry.getByRole('link', { name: '新增账户', exact: true }).click();
  await page.getByLabel('名称', { exact: true }).fill('备用现金');
  await page.getByRole('button', { name: '新增账户', exact: true }).click();
  await expect(page.getByText('已新增账户', { exact: true })).toBeVisible();
  await page.getByRole('link', { name: '返回记账', exact: true }).click();
  await expect(entry.getByRole('button', { name: '金额 6.25', exact: true })).toBeVisible();
  await expect(entry.locator('[data-to-account-id]').filter({ hasText: '备用现金' })).toBeVisible();
  await expect(entry.getByRole('button', { name: '保存', exact: true })).toBeEnabled();
  await noHorizontalOverflow(page);
});

test('adds an account from the empty-account state and keeps the entry draft', async ({ page }) => {
  await sql(page, 'UPDATE account SET archived_at = ?', [new Date().toISOString()]);
  await openEntry(page, '12.3');
  await page.getByLabel('备注', { exact: true }).fill('未丢的草稿');
  const entry = page.getByRole('link', { name: '还没有账户，先去添加一个' });
  const target = await entry.boundingBox();
  expect(target!.height).toBeGreaterThanOrEqual(44);
  await entry.click();
  await page.getByRole('button', { name: '＋ 新增账户', exact: true }).click();
  await page.getByLabel('名称', { exact: true }).fill('浏览器现金');
  await page.getByRole('button', { name: '新增账户', exact: true }).click();
  await expect(page.getByText('已新增账户', { exact: true })).toBeVisible();
  await page.getByRole('link', { name: '返回记账' }).click();
  await expect(page.getByLabel('备注', { exact: true })).toHaveValue('未丢的草稿');
  await expect(page.getByRole('button', { name: '浏览器现金', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await expect(page.locator('.today-card')).toContainText('未丢的草稿');
  expect(await sql(page, 'SELECT amount_cents FROM txn')).toEqual([{ amount_cents: -1230 }]);
});

test('inserts a held account, remembers its order, and shares the order with quick entry', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-01-01T12:00:00+08:00') });
  await page.getByRole('link', { name: '设置', exact: true }).click();
  await page.getByRole('link', { name: '账户', exact: true }).click();
  const rows = page.locator('.accounts-row');
  const names = rows.locator('.accounts-row__name');
  const firstOrder = ['微信', '支付宝', '银行卡'];
  await expect(names).toHaveText(firstOrder);
  const bank = rows.filter({ hasText: '银行卡' });
  const preview = page.locator('.reorder-preview');
  const insertion = page.locator('[data-reorder-drop-edge="before"]');
  const cdp = await page.context().newCDPSession(page);

  const dragToFirst = async () => {
    const source = (await bank.boundingBox())!;
    const first = (await rows.first().boundingBox())!;
    const x = Math.round(source.x + source.width / 2);
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [{ x, y: Math.round(source.y + source.height / 2) }],
    });
    await page.clock.runFor(500);
    await expect(preview).toHaveText('银行卡');
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [{ x, y: Math.round(first.y + 6) }],
    });
    await expect(insertion).toContainText('微信');
  };

  await dragToFirst();
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] });
  await expect(preview).toHaveCount(0);
  await expect(names).toHaveText(firstOrder);
  await dragToFirst();
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await expect(names).toHaveText(['银行卡', '微信', '支付宝']);
  await expect(page.getByRole('button', { name: '下移', exact: true })).toHaveCount(0);
  await page.reload();
  await expect(names).toHaveText(['银行卡', '微信', '支付宝']);

  await bank.click();
  await page.getByRole('button', { name: '下移', exact: true }).click();
  const savedOrder = ['微信', '银行卡', '支付宝'];
  await expect(names).toHaveText(savedOrder);
  await expect(bank).toBeFocused();
  await page.getByRole('link', { name: '返回设置', exact: true }).click();
  await page.getByRole('link', { name: '今天', exact: true }).click();
  await page.getByRole('link', { name: '记一笔', exact: true }).click();
  const entry = page.getByRole('dialog', { name: '随手记', exact: true });
  await expect(entry.locator('[data-account-id]')).toHaveText(savedOrder);
  await entry.getByRole('button', { name: '收入', exact: true }).click();
  await expect(entry.locator('[data-account-id]')).toHaveText(savedOrder);
  await entry.getByRole('button', { name: '转账', exact: true }).click();
  await expect(entry.locator('[data-from-account-id]')).toHaveText(savedOrder);
  await expect(entry.locator('[data-to-account-id]')).toHaveText(savedOrder);
  await noHorizontalOverflow(page);
});

test('scrolls a long account list during a held drag', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-01-01T12:00:00+08:00') });
  await sql(page, `
    WITH RECURSIVE samples(n) AS (VALUES (1) UNION ALL SELECT n + 1 FROM samples WHERE n < 20)
    INSERT INTO account (id, name, type, sort, created_at)
    SELECT 'sort-sample-' || n, printf('测试账户 %02d', n), 'cash', 20 + n, '2025-12-01T00:00:00Z'
      FROM samples
  `);
  await page.getByRole('link', { name: '设置', exact: true }).click();
  await page.getByRole('link', { name: '账户', exact: true }).click();
  const rows = page.locator('.accounts-row');
  await expect(rows).toHaveCount(23);
  const source = (await rows.first().boundingBox())!;
  const x = Math.round(source.x + source.width / 2);
  const bottom = page.viewportSize()!.height;
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.dispatchTouchEvent', {
    type: 'touchStart',
    touchPoints: [{ x, y: Math.round(source.y + source.height / 2) }],
  });
  await page.clock.runFor(500);
  await expect(page.locator('.reorder-preview')).toHaveText('微信');
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: bottom - 16 }] });
  await page.clock.runFor(2200);
  await expect(rows.last()).toBeInViewport();
  expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(400);
  const last = (await rows.last().boundingBox())!;
  await cdp.send('Input.dispatchTouchEvent', {
    type: 'touchMove',
    touchPoints: [{ x, y: Math.min(bottom - 2, Math.round(last.y + last.height * .75)) }],
  });
  await expect(page.locator('[data-reorder-drop-edge="after"]')).toContainText('测试账户 20');
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await expect(rows.last()).toContainText('微信');
});

test('sorts category siblings by touch and shares their order with both entry screens', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-02-01T12:00:00+08:00') });
  await sql(page, "DELETE FROM category WHERE id <> 'uncategorized'");
  await sql(page, `
    INSERT INTO category (id, parent_id, name, kind, sort, archived_at) VALUES
      ('order-food', NULL, '饮食', 'expense', 0, NULL),
      ('order-daily', NULL, '日用', 'expense', 1, NULL),
      ('order-home', NULL, '居住', 'expense', 2, NULL),
      ('order-breakfast', 'order-food', '早餐', 'expense', 0, NULL),
      ('order-lunch', 'order-food', '午餐', 'expense', 1, NULL),
      ('order-paper', 'order-daily', '纸品', 'expense', 0, NULL),
      ('order-rent', 'order-home', '房租', 'expense', 0, NULL),
      ('order-income-1', NULL, '工资', 'income', 0, NULL),
      ('order-income-2', NULL, '奖金', 'income', 1, NULL),
      ('order-archived', NULL, '旧分类', 'expense', 3, '2026-01-10T00:00:00Z')
  `);
  await sql(page, `
    INSERT INTO txn (id, occurred_date, account_id, amount_cents, direction, category_id, created_at)
    SELECT 'category-order-txn', '2026-01-30', id, -1500, 'expense', 'order-breakfast', '2026-01-30T00:00:00Z'
      FROM account WHERE name = '微信'
  `);
  await page.getByRole('link', { name: '设置', exact: true }).click();
  await page.getByRole('link', { name: '分类', exact: true }).click();
  const expenses = page.locator('[aria-labelledby="categories-expense-title"]');
  const income = page.locator('[aria-labelledby="categories-income-title"]');
  const row = (id: string) => page.locator(`.category-row[data-category-id="order-${id}"]`);
  const names = expenses.locator('.category-row__name');
  const original = ['饮食', '早餐', '午餐', '日用', '纸品', '居住', '房租'];
  await expect(names).toHaveText(original);
  await expect(row('archived')).not.toHaveAttribute('data-reorder-handle');
  await expect(page.locator('[data-category-id="uncategorized"]')).not.toHaveAttribute('data-reorder-handle');

  const cdp = await page.context().newCDPSession(page);
  const point = async (id: string, fraction: number) => {
    const box = (await row(id).boundingBox())!;
    return { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height * fraction) };
  };
  const begin = async (id: string, label: string) => {
    await row(id).scrollIntoViewIfNeeded();
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [await point(id, .5)] });
    await page.clock.runFor(500);
    await expect(page.locator('.reorder-preview')).toHaveText(label);
  };
  const move = async (id: string, fraction: number) => {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [await point(id, fraction)] });
  };
  const drop = () => cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });

  await begin('lunch', '午餐');
  await expect(page.locator('.categories-add')).toBeHidden();
  await move('paper', .5);
  await expect(page.locator('[data-reorder-drop-edge]')).toHaveCount(0);
  await drop();
  await expect(names).toHaveText(original);
  await expect(page.locator('.categories-add')).toBeVisible();
  await begin('lunch', '午餐');
  await move('breakfast', .2);
  await expect(row('breakfast')).toHaveAttribute('data-reorder-drop-edge', 'before');
  await drop();
  await expect(names).toHaveText(['饮食', '午餐', '早餐', '日用', '纸品', '居住', '房租']);
  await begin('food', '饮食');
  await expect(page.getByRole('status').filter({ hasText: '已更新分类顺序' })).toHaveCSS('position', 'static');
  await expect(row('lunch')).toHaveAttribute('data-reorder-dragging', 'true');
  await move('rent', .8);
  await expect(row('rent')).toHaveAttribute('data-reorder-drop-edge', 'after');
  await drop();
  await expect(names).toHaveText(['日用', '纸品', '居住', '房租', '饮食', '午餐', '早餐']);
  await page.reload();
  await expect(names).toHaveText(['日用', '纸品', '居住', '房租', '饮食', '午餐', '早餐']);
  await row('food').getByRole('button', { name: '饮食的菜单' }).click();
  await page.getByRole('button', { name: '上移', exact: true }).click();
  await expect(names).toHaveText(['日用', '纸品', '饮食', '午餐', '早餐', '居住', '房租']);

  await page.getByRole('button', { name: '收入', exact: true }).click();
  await expect(income.locator('.category-row__name')).toHaveText(['工资', '奖金']);
  await begin('income-2', '奖金');
  await move('income-1', .1);
  await drop();
  await expect(income.locator('.category-row__name')).toHaveText(['奖金', '工资']);
  await page.getByRole('link', { name: '返回设置' }).click();
  await page.getByRole('link', { name: '今天', exact: true }).click();
  await page.getByRole('link', { name: '记一笔', exact: true }).click();
  const entry = page.getByRole('dialog', { name: '随手记', exact: true });
  await expect(entry.locator('[data-category-id]')).toHaveText(['日用', '饮食', '居住', '未分类']);
  await entry.getByRole('button', { name: '饮食', exact: true }).click();
  await expect(entry.locator('[data-subcategory-id]')).toHaveText(['不细分', '午餐', '早餐']);
  await entry.getByRole('button', { name: '收入', exact: true }).click();
  await expect(entry.locator('[data-category-id]')).toHaveText(['奖金', '工资']);

  await page.goto('/#/txn/category-order-txn');
  await expect(page.locator('[data-category-id]')).toHaveText(['日用', '饮食', '居住', '未分类']);
  await expect(page.locator('[data-subcategory-id]')).toHaveText(['不细分', '午餐', '早餐']);
  await expect(page.locator('[data-subcategory-id="order-breakfast"]')).toHaveAttribute('aria-pressed', 'true');
  expect(await sql(page, "SELECT category_id FROM txn WHERE id='category-order-txn'"))
    .toEqual([{ category_id: 'order-breakfast' }]);
  await noHorizontalOverflow(page);
});

test('deletes unused active and archived accounts after confirmation and protects history', async ({ page }) => {
  await sql(page, `
    INSERT INTO account (id, name, type, initial_balance_cents, archived_at, created_at) VALUES
      ('unused-live', '删除样本活跃', 'cash', 1234, NULL, '2025-12-01T00:00:00Z'),
      ('unused-archived', '删除样本归档', 'cash', 0, '2025-12-31T00:00:00Z', '2025-12-01T00:00:00Z'),
      ('used-account', '删除样本流水历史', 'cash', 0, NULL, '2025-12-01T00:00:00Z'),
      ('template-account', '删除样本旧模板', 'cash', 0, NULL, '2025-12-01T00:00:00Z')
  `);
  await sql(page, `
    INSERT INTO txn (id, occurred_date, account_id, amount_cents, direction, deleted_at, created_at)
    VALUES ('account-old-txn', '2025-12-20', 'used-account', -100, 'expense',
            '2025-12-28T00:00:00Z', '2025-12-20T00:00:00Z')
  `);
  await sql(page, `
    INSERT INTO template (id, slot_key, label, default_account_id, active)
    VALUES ('account-ref', 'account-ref', '旧模板', 'template-account', 0)
  `);
  await page.getByRole('link', { name: '设置', exact: true }).click();
  await page.getByRole('link', { name: '账户', exact: true }).click();
  const row = (name: string) => page.getByRole('button', { name: new RegExp('^' + name) });
  const remove = page.getByRole('button', { name: '删除账户', exact: true });
  const sheet = page.getByRole('dialog', { name: '删除账户', exact: true });
  const cancel = sheet.getByRole('button', { name: '取消', exact: true });
  const confirm = sheet.getByRole('button', { name: '确认删除', exact: true });
  const total = page.getByRole('region', { name: '账户余额', exact: true }).locator('.num');
  await expect(total).toHaveText('12.34');
  await row('删除样本活跃').click();
  await noHorizontalOverflow(page);
  await remove.click();
  await expect(cancel).toBeFocused();
  await expect(sheet).toContainText('12.34');
  await cancel.click();
  await expect(remove).toBeFocused();
  await expect(total).toHaveText('12.34');
  await remove.click();
  await confirm.click();
  await expect(row('删除样本活跃')).toHaveCount(0);
  await expect(total).toHaveText('0.00');
  await expect(page.getByRole('status').filter({ hasText: '已删除账户' })).toBeVisible();

  await row('删除样本流水历史').click();
  await expect(remove).toHaveCount(0);
  await row('删除样本旧模板').click();
  await expect(remove).toHaveCount(0);
  await page.getByRole('checkbox', { name: '显示已归档', exact: true }).check();
  await row('删除样本归档').click();
  await remove.click();
  await confirm.click();
  await expect(row('删除样本归档')).toHaveCount(0);
  expect(await sql(page, "SELECT id FROM account WHERE id LIKE 'unused-%'")).toEqual([]);
  expect(await sql(page, "SELECT id FROM txn WHERE id = 'account-old-txn'")).toEqual([{ id: 'account-old-txn' }]);
  expect(await sql(page, "SELECT default_account_id FROM template WHERE id = 'account-ref'"))
    .toEqual([{ default_account_id: 'template-account' }]);
  await noHorizontalOverflow(page);
});

test('reconciles an account only after an explicit balance and shows the delta before saving', async ({ page }) => {
  await sql(page, 'UPDATE account SET initial_balance_cents = ? WHERE name = ?', [10000, '微信']);
  await sql(page, 'UPDATE account SET initial_balance_cents = ?, archived_at = ? WHERE name = ?',
    [4500, '2026-01-01T00:00:00Z', '支付宝']);
  await page.getByRole('link', { name: '设置', exact: true }).click();
  await page.getByRole('link', { name: '账户', exact: true }).click();
  const balance = page.getByRole('region', { name: '账户余额', exact: true });
  await expect(balance.getByText('仅合计未归档账户的余额', { exact: true })).toBeInViewport();
  await expect(balance.locator('.num')).toHaveText('100.00');
  await page.getByRole('checkbox', { name: '显示已归档', exact: true }).check();
  await expect(page.getByRole('button', { name: /^支付宝/ })).toContainText('45.00');
  await expect(balance.locator('.num')).toHaveText('100.00');

  const accountButton = page.getByRole('button', { name: /^微信/ });
  const account = page.getByRole('listitem').filter({ has: accountButton });
  await accountButton.click();

  const open = account.getByRole('button', { name: '对账', exact: true });
  const confirm = account.getByRole('button', { name: '确认对账', exact: true });
  const field = account.getByRole('button', { name: '对账金额 输入实际余额' });
  const preview = account.locator('.accounts-reconcile__preview dd');
  const readTransactions = () => sql(page, 'SELECT amount_cents, direction FROM txn');
  const enterBalance = async (amount: string) => {
    await field.click();
    const keypad = page.getByRole('dialog', { name: '对账金额键盘' });
    await expect(keypad.getByText('待输入', { exact: true })).toBeVisible();
    for (const key of amount) await keypad.getByRole('button', { name: key, exact: true }).click();
    await keypad.getByRole('button', { name: '完成', exact: true }).click();
  };

  await open.click();
  await expect(preview).toHaveText(['100.00', '—', '—']);
  await confirm.click();
  await expect(account.getByRole('alert')).toHaveText('请输入实际余额。');
  await expect(field).toHaveAttribute('aria-invalid', 'true');
  expect(await readTransactions()).toEqual([]);

  await enterBalance('100');
  await expect(preview).toHaveText(['100.00', '100.00', '0.00']);
  await confirm.click();
  await expect(page.getByText('余额一致，无需调整', { exact: true })).toBeVisible();
  expect(await readTransactions()).toEqual([]);

  await open.click();
  await enterBalance('0');
  await expect(preview).toHaveText(['100.00', '0.00', '−100.00']);
  await noHorizontalOverflow(page);
  await confirm.click();
  await expect(account.locator('.accounts-row__balance')).toHaveText('0.00');
  await expect(balance.locator('.num')).toHaveText('0.00');
  expect(await readTransactions()).toEqual([{ amount_cents: -10000, direction: 'adjust' }]);

  await page.getByRole('link', { name: '返回设置', exact: true }).click();
  await page.getByRole('link', { name: '流水', exact: true }).click();
  await expect(page.getByLabel('本月合计').locator('.num')).toHaveText(['0.00', '0.00']);
});

test('edits only the note of an account adjustment', async ({ page }) => {
  await page.getByRole('link', { name: '设置', exact: true }).click();
  await page.getByRole('link', { name: '账户', exact: true }).click();
  await page.getByRole('button', { name: /^微信/ }).click();
  await page.getByRole('button', { name: '对账', exact: true }).click();
  await page.getByRole('button', { name: '对账金额 输入实际余额' }).click();
  const keypad = page.getByRole('dialog', { name: '对账金额键盘' });
  for (const key of ['6', '5']) await keypad.getByRole('button', { name: key, exact: true }).click();
  await keypad.getByRole('button', { name: '完成', exact: true }).click();
  await page.getByRole('button', { name: '确认对账', exact: true }).click();
  await expect(page.getByText('已调整「微信」的余额 65.00', { exact: true })).toBeVisible();

  await page.getByRole('link', { name: '返回设置', exact: true }).click();
  await page.getByRole('link', { name: '今天', exact: true }).click();
  await page.locator('a.today-card[data-direction="adjust"]').click();
  const facts = page.getByRole('region', { name: '对账调整' });
  await expect(facts.locator('dd')).toHaveText(['2026-01-01', '微信', '+65.00']);
  await expect(facts).toContainText('对原账户重新对账');
  await expect(page.locator('[data-amount-open], button[data-account-id], [data-category-id], [data-tag-id], [data-project-id]')).toHaveCount(0);
  const note = page.getByRole('textbox', { name: '备注', exact: true });
  await expect(note).toHaveValue('对账差额');
  await noHorizontalOverflow(page);

  await note.fill('余额已复核');
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await expect(page.getByRole('heading', { name: '今天', exact: true })).toBeVisible();
  expect(await sql(page, `
    SELECT a.name, t.amount_cents, t.occurred_date, t.category_id, t.note
    FROM txn t JOIN account a ON a.id = t.account_id
  `)).toEqual([{ name: '微信', amount_cents: 6500, occurred_date: '2026-01-01', category_id: null, note: '余额已复核' }]);
});

test('restores the scrolled Today list after leaving or saving a transaction edit', async ({ page }) => {
  await seedEditReturnRows(page, '2026-01-01');
  await page.reload();
  const row = page.locator('.today-card[data-txn-id="edit-return-12"]');
  await expect(row).toContainText('样本流水 12');
  const beforeBack = await openScrolledTxn(page, row);
  await page.getByRole('link', { name: '返回今天', exact: true }).click();
  await expectRestoredRow(row, beforeBack.rowTop);

  const beforeSave = await openScrolledTxn(page, row);
  await page.getByRole('textbox', { name: '备注', exact: true }).fill('今天已核对');
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await expect(row).toContainText('今天已核对');
  await expectRestoredRow(row, beforeSave.rowTop);
});

test('saves the fixed-cost switch with the note and keeps both edits on failure', async ({ page }) => {
  await openEntry(page);
  await page.getByLabel('备注', { exact: true }).fill('原备注');
  await page.getByRole('button', { name: '保存', exact: true }).click();
  const row = page.locator('a.today-card[data-direction="expense"]');
  const fixed = page.getByRole('switch', { name: '固定支出', exact: true });
  const note = page.getByRole('textbox', { name: '备注', exact: true });
  const save = page.getByRole('button', { name: '保存', exact: true });
  const readStored = () => sql(page, 'SELECT note, is_fixed_cost FROM txn');
  const original = [{ note: '原备注', is_fixed_cost: 0 }];

  await row.click();
  await expect(fixed).not.toBeChecked();
  await fixed.click();
  await note.fill('新备注');
  await expect(fixed).toBeChecked();
  expect(await readStored()).toEqual(original);
  await page.getByRole('link', { name: '返回今天', exact: true }).click();

  await row.click();
  await expect(fixed).not.toBeChecked();
  await expect(note).toHaveValue('原备注');
  await fixed.click();
  await note.fill('新备注');
  await sql(page, `
    CREATE TRIGGER block_fixed_edit BEFORE UPDATE OF is_fixed_cost ON txn
    BEGIN SELECT RAISE(ABORT, '模拟固定支出写入失败'); END
  `);
  await save.click();
  await expect(page.getByRole('alert')).toContainText('模拟固定支出写入失败');
  expect(await readStored()).toEqual(original);
  await expect(fixed).toBeChecked();
  await expect(note).toHaveValue('新备注');

  await sql(page, 'DROP TRIGGER block_fixed_edit');
  await save.click();
  await expect(row).toContainText('新备注');
  expect(await readStored()).toEqual([{ note: '新备注', is_fixed_cost: 1 }]);
  await row.click();
  await expect(fixed).toBeChecked();
  await expect(note).toHaveValue('新备注');

  await fixed.click();
  await save.click();
  await expect(row).toBeVisible();
  expect(await readStored()).toEqual([{ note: '新备注', is_fixed_cost: 0 }]);
});

test('manages fixed cost stops and ignored suggestions without losing manual marks', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-05-10T12:00:00+08:00'));
  await sql(page, `
    WITH bills(month, marked) AS (VALUES ('03', 1), ('04', 0), ('05', 0))
    INSERT INTO txn (id, occurred_date, account_id, amount_cents, direction, category_id,
                     payee, is_fixed_cost, created_at)
    SELECT 'fixed-stop-' || month, '2026-' || month || '-01', account.id, -3990, 'expense',
           (SELECT id FROM category WHERE name = '通讯'), '话费复验', marked, '2026-03-01T00:00:00Z'
      FROM bills CROSS JOIN account WHERE account.name = '微信'
  `);
  const readFlags = () => sql<{ id: string; is_fixed_cost: number }>(page,
    "SELECT id, is_fixed_cost FROM txn WHERE id LIKE 'fixed-stop-%' ORDER BY id");
  const flagsBefore = await readFlags();
  expect(flagsBefore).toHaveLength(3);

  await page.getByRole('link', { name: '设置', exact: true }).click();
  await page.getByRole('link', { name: /^固定支出/ }).click();
  const totals = page.locator('[data-fixed-total]').locator('dd');
  const suggestion = page.getByRole('region', { name: '固定支出候选' });
  const stop = page.getByRole('button', { name: /^停用 话费复验/ });
  const confirmation = page.locator('[data-fixed-confirmed]');
  await expect(totals).toHaveText(['39.90', '39.90']);
  await suggestion.getByRole('button', { name: '确认，是固定支出' }).click();
  await expect(confirmation).toContainText('话费复验 已加入清单');
  expect((await readFlags()).map(row => row.is_fixed_cost)).toEqual([1, 1, 1]);
  await confirmation.getByRole('button', { name: '撤销', exact: true }).click();
  await expect(suggestion).toContainText('话费复验');
  expect(await readFlags()).toEqual(flagsBefore);

  expect((await stop.boundingBox())?.height).toBeGreaterThanOrEqual(44);
  await stop.click();
  await expect(totals).toHaveText(['0.00', '0.00']);
  await expect(suggestion).toHaveCount(0);
  await expect(page.getByRole('status').filter({ hasText: '已停用。' })).toBeFocused();
  expect(await readFlags()).toEqual(flagsBefore);
  await page.reload();
  const stopped = page.getByText('已停用 · 1 项', { exact: true });
  await expect(totals).toHaveText(['0.00', '0.00']);
  await stopped.click();
  await page.getByRole('button', { name: /^恢复启用 话费复验/ }).click();
  await expect(totals).toHaveText(['39.90', '39.90']);
  await expect(stopped).toHaveCount(0);

  await suggestion.getByRole('button', { name: '不是', exact: true }).click();
  await expect(suggestion).toHaveCount(0);
  const ignored = page.getByText('已忽略建议 · 1 项', { exact: true });
  await ignored.click();
  await page.getByRole('button', { name: /^恢复识别 话费复验/ }).click();
  await expect(suggestion).toContainText('话费复验');
  await expect(ignored).toHaveCount(0);
  expect(await readFlags()).toEqual(flagsBefore);
  await noHorizontalOverflow(page);
});

test('shows fixed cost estimates and opens their actual source transactions', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-02-09T12:00:00+08:00'));
  await sql(page, `
    INSERT INTO txn (id, occurred_date, account_id, amount_cents, direction, category_id,
                     note, is_fixed_cost, created_at)
    SELECT 'fixed-january', '2026-01-08', account.id, -4500, 'expense',
           (SELECT id FROM category WHERE name = '饮食'),
           '一月实记', 1, '2026-01-08T00:00:00Z'
      FROM account WHERE account.name = '微信'
  `);

  await page.getByRole('link', { name: '设置', exact: true }).click();
  const fixed = page.getByRole('link', { name: /^固定支出/ });
  const totals = page.locator('[data-fixed-total]');
  const list = page.locator('[data-fixed-list]');
  const source = list.getByRole('link', { name: /查看来源流水/ });
  const note = page.getByRole('textbox', { name: '备注', exact: true });
  await fixed.click();
  await expect(totals.locator('dt')).toHaveText(['本月已记', '预计月额']);
  await expect(totals.locator('dd')).toHaveText(['0.00', '45.00']);
  await expect(list).toContainText('待核对 · 上次实记 2026-01-08');
  await expect(list).not.toContainText('2月8日');
  await expect(source).toHaveAttribute('href', '#/txn/fixed-january');
  await source.click();
  await expect(note).toHaveValue('一月实记');
  await expect(page.getByRole('link', { name: '返回固定支出', exact: true })).toBeVisible();
  expect(await page.evaluate(() => window.__todaycentsBack?.())).toBe(1);
  await expect(source).toBeFocused();
  await noHorizontalOverflow(page);

  await page.getByRole('link', { name: '返回设置', exact: true }).click();
  await page.getByRole('link', { name: '今天', exact: true }).click();
  await openEntry(page, '47');
  await page.getByLabel('备注', { exact: true }).fill('二月实记');
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await expect(page.locator('.today-card')).toContainText('二月实记');

  await page.getByRole('link', { name: '设置', exact: true }).click();
  await fixed.click();
  await expect(totals.locator('dd')).toHaveText(['47.00', '47.00']);
  await expect(list).toContainText('预计下次 3月9日');
  await expect(list).not.toContainText('待核对');
  const [latest] = await sql<{ id: string }>(page, "SELECT id FROM txn WHERE note = '二月实记'");
  await expect(source).toHaveAttribute('href', '#/txn/' + latest.id);
  const originalTop = await source.evaluate(element => element.getBoundingClientRect().top);
  await source.click();
  await expect(note).toHaveValue('二月实记');
  await expect(page.getByRole('switch', { name: '固定支出', exact: true })).toHaveAttribute('aria-checked', 'false');
  await note.fill('二月实记已核对');
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await expectRestoredRow(source, originalTop);
  expect(await sql(page, 'SELECT amount_cents, is_fixed_cost FROM txn ORDER BY occurred_date')).toEqual([
    { amount_cents: -4500, is_fixed_cost: 1 },
    { amount_cents: -4700, is_fixed_cost: 0 },
  ]);
  await sql(page, "UPDATE txn SET deleted_at = '2026-02-09T12:00:00Z' WHERE id = ?", [latest.id]);
  await page.getByRole('link', { name: '返回设置', exact: true }).click();
  await fixed.click();
  await expect(source).toHaveAttribute('href', '#/txn/fixed-january');
  await expect(totals.locator('dd')).toHaveText(['0.00', '45.00']);
  await noHorizontalOverflow(page);
});

test('names ledger day bars by their live records and moves keyboard focus to the selected day', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-05-10T12:00:00+08:00'));
  await sql(page, `
    WITH records(id, day, account, cents, direction, pair, deleted) AS (VALUES
      ('read-adjust', '04', '微信', 500, 'adjust', NULL, NULL),
      ('read-out', '05', '微信', -1000, 'transfer', 'read-pair', NULL),
      ('read-in', '05', '支付宝', 1000, 'transfer', 'read-pair', NULL),
      ('read-expense', '06', '微信', -1250, 'expense', NULL, NULL),
      ('read-income', '06', '微信', 3000, 'income', NULL, NULL),
      ('read-deleted', '07', '微信', 3000, 'income', NULL, '2026-05-08T00:00:00Z')
    )
    INSERT INTO txn (id, occurred_date, account_id, amount_cents, direction, transfer_group_id,
                     deleted_at, created_at)
    SELECT records.id, '2026-05-' || day, account.id, cents, direction, pair, deleted,
           '2026-05-' || day || 'T00:00:00Z'
      FROM records JOIN account ON account.name = records.account
  `);
  await page.getByRole('link', { name: '流水', exact: true }).click();
  const bar = (name: string) => page.getByRole('button', { name, exact: true });
  const adjust = bar('5月4日 无支出，有 1 笔调整');
  const transfer = bar('5月5日 无支出，有 1 笔转账');
  await expect(adjust).toBeEnabled();
  await expect(transfer).toBeEnabled();
  await expect(bar('5月6日 支出 12.50 元，有 1 笔收入')).toBeEnabled();
  await expect(bar('5月7日 无流水')).toBeDisabled();
  await expect(bar('5月8日 无流水')).toBeDisabled();
  await expect(bar('5月11日 未来日期')).toBeDisabled();

  await adjust.focus();
  await page.keyboard.press('Tab');
  await expect(transfer).toBeFocused();
  await adjust.press('Enter');
  await expect(page.getByRole('heading', { name: /^5月4日/, level: 2 })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.locator('[data-txn-id="read-adjust"]')).toBeFocused();
  await transfer.click();
  await expect(page.getByRole('heading', { name: /^5月5日/, level: 2 })).toBeFocused();
});

test('jumps to a month or a specific day from the ledger title', async ({ page }) => {
  await seedEditReturnRows(page, '2024-02-29');
  await page.getByRole('link', { name: '流水', exact: true }).click();
  const monthTitle = (name: string) => page.getByRole('heading', { name, level: 1 }).getByRole('button');
  const calendar = page.getByRole('dialog', { name: '选择日期', exact: true });
  const year = calendar.getByLabel('年份', { exact: true });
  const month = calendar.getByLabel('月份', { exact: true });
  const allMonth = calendar.getByRole('button', { name: '查看整月', exact: true });
  const cancel = calendar.getByRole('button', { name: '取消', exact: true });

  await monthTitle('2026年1月').click();
  await expect(year).toHaveValue('2026');
  await expect(month).toHaveValue('1');
  await expect(month.getByRole('option')).toHaveCount(1);
  await expect(calendar.getByRole('button', { name: '2026年1月2日', exact: true })).toBeDisabled();
  expect((await calendar.getByRole('button', { name: '2026年1月1日', exact: true }).boundingBox())!.height)
    .toBeGreaterThanOrEqual(44);
  await noHorizontalOverflow(page);

  await year.fill('20');
  await expect(month).toBeDisabled();
  await expect(allMonth).toBeDisabled();
  await year.press('Shift+Tab');
  await expect(cancel).toBeFocused();
  await cancel.press('Tab');
  await expect(year).toBeFocused();
  await year.fill('2027');
  await expect(calendar.getByRole('status')).toHaveText('请选择本年或更早的年份。');
  await year.fill('2025');
  await month.selectOption('3');
  await allMonth.click();
  await expect(calendar).toHaveCount(0);
  await expect(monthTitle('2025年3月')).toBeVisible();
  await expect(page.getByText('本月还没有流水', { exact: true })).toBeVisible();

  await monthTitle('2025年3月').click();
  await year.fill('2024');
  await month.selectOption('2');
  await calendar.getByRole('button', { name: '2024年2月29日', exact: true }).click();
  await expect(calendar).toHaveCount(0);
  await expect(monthTitle('2024年2月')).toBeVisible();
  const selectedDay = page.locator('.ledger-day[data-date="2024-02-29"]');
  await expect(selectedDay).toHaveAttribute('data-calendar-selected', 'true');
  const dayHeading = selectedDay.getByRole('heading', { level: 2 });
  await expect(dayHeading).toBeFocused();
  await expect.poll(() => selectedDay.evaluate(element => {
    const inset = document.querySelector('.status-veil')?.getBoundingClientRect().height ?? 0;
    return Math.abs(element.getBoundingClientRect().top - inset - 8);
  })).toBeLessThanOrEqual(2);

  const row = selectedDay.getByRole('link').nth(12);
  const opened = await openScrolledTxn(page, row);
  await page.getByRole('link', { name: '返回流水', exact: true }).click();
  await expect(monthTitle('2024年2月')).toBeVisible();
  await expectRestoredRow(row, opened.rowTop);
  await expect(selectedDay).toHaveAttribute('data-calendar-selected', 'true');

  await monthTitle('2024年2月').click();
  await calendar.getByRole('button', { name: '2024年2月17日', exact: true }).click();
  await expect(page.getByRole('status')).toHaveText('2024年2月17日没有流水。');
  await expect(selectedDay).toBeVisible();
  const openedFromEmptyDay = await openScrolledTxn(page, row);
  expect(await page.evaluate(() => window.__todaycentsBack?.())).toBe(1);
  await expect(page.getByRole('status')).toHaveText('2024年2月17日没有流水。');
  await expectRestoredRow(row, openedFromEmptyDay.rowTop);
  await monthTitle('2024年2月').click();
  await year.fill('2018');
  expect(await page.evaluate(() => window.__todaycentsBack?.())).toBe(1);
  await expect(calendar).toHaveCount(0);
  await expect(monthTitle('2024年2月')).toBeFocused();
});

test('restores the historical Ledger month and row on Android back and on save', async ({ page }) => {
  await seedEditReturnRows(page, '2025-12-20');
  await page.getByRole('link', { name: '流水', exact: true }).click();
  await page.getByRole('button', { name: '上个月', exact: true }).click();
  const month = page.getByRole('heading', { name: '2025年12月', exact: true });
  await expect(month).toBeVisible();
  const row = page.locator('.ledger-row[data-txn-id="edit-return-12"]');
  await expect(row).toContainText('样本流水 12');
  const beforeBack = await openScrolledTxn(page, row);
  await page.getByRole('textbox', { name: '备注', exact: true }).fill('未保存修改');
  expect(await page.evaluate(() => window.__todaycentsBack?.())).toBe(1);
  await expect(month).toBeVisible();
  await expect(row).toContainText('样本流水 12');
  await expectRestoredRow(row, beforeBack.rowTop);

  const beforeSave = await openScrolledTxn(page, row);
  await page.getByRole('textbox', { name: '备注', exact: true }).fill('历史月已核对');
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await expect(month).toBeVisible();
  await expect(row).toContainText('历史月已核对');
  await expectRestoredRow(row, beforeSave.rowTop);
});

test('edits transaction subcategories by parent and retains an archived selection', async ({ page }) => {
  await seedEditReturnRows(page, '2025-12-20');
  await sql(page, `
    INSERT INTO category (id, parent_id, name, kind, sort, archived_at) VALUES
      ('edit-food-other', (SELECT id FROM category WHERE name = '饮食'), '其他细分', 'expense', 90, NULL),
      ('edit-transit-other', (SELECT id FROM category WHERE name = '交通'), '其他细分', 'expense', 90, NULL),
      ('edit-food-retired', (SELECT id FROM category WHERE name = '饮食'), '旧细分', 'expense', 91, '2025-12-31T00:00:00Z')
  `);
  await sql(page, `UPDATE txn SET category_id = 'edit-food-other' WHERE id = 'edit-return-12'`);
  await sql(page, `UPDATE txn SET category_id = 'edit-food-retired' WHERE id = 'edit-return-13'`);
  await page.getByRole('link', { name: '流水', exact: true }).click();
  await page.getByRole('button', { name: '上个月', exact: true }).click();

  const liveRow = page.locator('.ledger-row[data-txn-id="edit-return-12"]');
  const archivedRow = page.locator('.ledger-row[data-txn-id="edit-return-13"]');
  const food = page.getByRole('button', { name: '饮食', exact: true });
  const transport = page.getByRole('button', { name: '交通', exact: true });
  const foodGroup = page.getByRole('group', { name: '细分 · 饮食' });
  const transportGroup = page.getByRole('group', { name: '细分 · 交通' });
  const save = page.getByRole('button', { name: '保存', exact: true });
  const before = await openScrolledTxn(page, liveRow);
  await expect(food).toHaveAttribute('aria-pressed', 'true');
  await food.click();
  await expect(foodGroup.getByRole('button', { name: '其他细分' })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('[data-subcategory-id="edit-transit-other"]')).toHaveCount(0);
  await transport.click();
  await expect(foodGroup).toHaveCount(0);
  await expect(transportGroup.getByRole('button', { name: '不细分' })).toHaveAttribute('aria-pressed', 'true');
  await transportGroup.getByRole('button', { name: '其他细分' }).click();
  await noHorizontalOverflow(page);
  await save.click();
  await expectRestoredRow(liveRow, before.rowTop);
  expect(await sql(page, `SELECT category_id FROM txn WHERE id = 'edit-return-12'`))
    .toEqual([{ category_id: 'edit-transit-other' }]);

  await archivedRow.click();
  await expect(food).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByText('当前分类「饮食 / 旧细分」不可选。不重新选择会保留原分类。')).toBeVisible();
  await expect(foodGroup.getByRole('button', { name: '旧细分' })).toHaveCount(0);
  await page.getByRole('textbox', { name: '备注', exact: true }).fill('保留旧细分');
  await save.click();
  await expect(archivedRow).toContainText('保留旧细分');
  expect(await sql(page, `SELECT category_id FROM txn WHERE id = 'edit-return-13'`))
    .toEqual([{ category_id: 'edit-food-retired' }]);

  await archivedRow.click();
  await foodGroup.getByRole('button', { name: '不细分' }).click();
  await expect(page.getByText('不重新选择会保留原分类。', { exact: false })).toHaveCount(0);
  await save.click();
  await expect(archivedRow).toBeFocused();
  expect(await sql(page, `SELECT category.name FROM txn JOIN category ON txn.category_id = category.id WHERE txn.id = 'edit-return-13'`))
    .toEqual([{ name: '饮食' }]);
});

test('returns to the project and restores its scroll even when the edited row moves out', async ({ page }) => {
  await sql(page, `
    INSERT INTO project (id, name, created_at) VALUES ('return-project', '编辑返回测试项目', '2025-12-01T00:00:00Z')
  `);
  await seedEditReturnRows(page, '2025-12-20', 'return-project');
  await page.getByRole('link', { name: '设置', exact: true }).click();
  await page.getByRole('link', { name: '项目', exact: true }).click();
  await page.getByRole('link').filter({ hasText: '编辑返回测试项目' }).click();
  const project = page.getByRole('heading', { name: '编辑返回测试项目', exact: true });
  const row = page.locator('.project-txn[data-txn-id="edit-return-20"]');
  await expect(row).toBeVisible();
  const beforeBack = await openScrolledTxn(page, row);
  await page.getByRole('link', { name: '返回项目详情', exact: true }).click();
  await expect(project).toBeVisible();
  await expectRestoredRow(row, beforeBack.rowTop);

  const beforeSave = await openScrolledTxn(page, row);
  await page.getByRole('button', { name: '不归项目', exact: true }).click();
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await expect(project).toBeVisible();
  await expect(page.getByRole('region', { name: '最近几笔' }).getByText('样本流水 19', { exact: true })).toBeVisible();
  await expect(row).toHaveCount(0);
  await expect.poll(async () => Math.abs(await page.evaluate(() => window.scrollY) - beforeSave.scrollY))
    .toBeLessThanOrEqual(2);
  expect(await sql(page, `SELECT project_id FROM txn WHERE id = 'edit-return-20'`)).toEqual([{ project_id: null }]);

  const projectRow = page.locator('li').filter({ has: page.locator('[data-txn-id="edit-return-19"]') });
  await projectRow.locator('.txn-delete-action').click();
  const confirmation = page.getByRole('dialog', { name: '删除这笔流水' });
  await expect(confirmation).toBeVisible();
  await confirmation.getByRole('button', { name: '移到垃圾桶', exact: true }).click();
  await expect(projectRow).toBeHidden();
  await page.getByRole('button', { name: '撤销', exact: true }).click();
  await expect(projectRow).toBeVisible();
  expect(await sql(page, "SELECT deleted_at FROM txn WHERE id = 'edit-return-19'")).toEqual([{ deleted_at: null }]);
});

test('opens all project transactions and restores an older row after editing', async ({ page }) => {
  await sql(page, `
    INSERT INTO project (id, name, status, created_at) VALUES
      ('history-project', '跨年项目', 'archived', '2024-11-01T00:00:00Z'),
      ('short-project', '短项目', 'active', '2025-12-01T00:00:00Z')
  `);
  await seedEditReturnRows(page, '2025-12-20', 'history-project');
  await sql(page, `UPDATE txn SET deleted_at = '2025-12-28T00:00:00Z' WHERE id = 'edit-return-24'`);
  await sql(page, `UPDATE txn SET project_id = 'short-project' WHERE id = 'edit-return-23'`);
  await sql(page, `
    INSERT INTO txn (id, occurred_date, account_id, amount_cents, direction, project_id, note, created_at)
    SELECT 'project-refund', '2024-12-01', id, 2500, 'income', 'history-project', '历史报销', '2025-01-01T00:00:00Z'
      FROM account WHERE name = '微信'
  `);
  await page.getByRole('link', { name: '设置', exact: true }).click();
  await page.getByRole('link', { name: '项目', exact: true }).click();
  await page.getByRole('link').filter({ hasText: '短项目' }).click();
  await expect(page.locator('.project-txn')).toHaveCount(1);
  await expect(page.getByRole('link', { name: '查看全部流水', exact: true })).toHaveCount(0);
  await page.getByRole('link', { name: '返回项目', exact: true }).click();
  await page.getByRole('link').filter({ hasText: '跨年项目' }).click();

  const openAll = page.getByRole('link', { name: '查看全部流水', exact: true });
  const heading = page.getByRole('heading', { name: '项目流水', exact: true });
  const preview = page.getByRole('region', { name: '最近几笔' });
  await expect(preview.locator('.project-txn')).toHaveCount(5);
  await expect(page.locator('.project-hero__value')).toHaveText('22.00');
  await openAll.tap();
  await expect(heading).toBeVisible();
  const rows = page.locator('.project-txn');
  await expect(rows).toHaveCount(23);
  await expect(rows.first()).toHaveAttribute('data-txn-id', 'edit-return-22');
  await expect(rows.last()).toContainText('2024-12-01');
  await expect(rows.last()).toContainText('+25.00');
  const oldExpense = page.locator('.project-txn[data-txn-id="edit-return-8"]');
  const refund = page.locator('.project-txn[data-txn-id="project-refund"]');
  await noHorizontalOverflow(page);

  const beforeBack = await openScrolledTxn(page, oldExpense);
  await expect(page.getByRole('link', { name: '返回项目流水', exact: true })).toBeVisible();
  expect(await page.evaluate(() => window.__todaycentsBack?.())).toBe(1);
  await expect(heading).toBeVisible();
  await expectRestoredRow(oldExpense, beforeBack.rowTop);

  const beforeSave = await openScrolledTxn(page, refund);
  await page.getByRole('textbox', { name: '备注', exact: true }).fill('历史报销已核对');
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await expect(refund).toContainText('历史报销已核对');
  await expectRestoredRow(refund, beforeSave.rowTop);
  expect(await sql(page, `SELECT project_id FROM txn WHERE id = 'project-refund'`))
    .toEqual([{ project_id: 'history-project' }]);

  const beforeUnassign = await openScrolledTxn(page, oldExpense);
  await page.getByRole('button', { name: '不归项目', exact: true }).click();
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await expect(rows).toHaveCount(22);
  await expect(oldExpense).toHaveCount(0);
  await expect.poll(async () => Math.abs(await page.evaluate(() => window.scrollY) - beforeUnassign.scrollY))
    .toBeLessThanOrEqual(2);
  expect(await page.evaluate(() => window.__todaycentsBack?.())).toBe(1);
  await expect(page.getByRole('heading', { name: '跨年项目', exact: true })).toBeVisible();
  await expect(preview.locator('.project-txn')).toHaveCount(5);
});

test('deletes an unused project and rechecks its references after the sheet opens', async ({ page }) => {
  await sql(page, `
    INSERT INTO project (id, name, status, created_at) VALUES
      ('unused-project', '待删除测试项目', 'active', '2025-12-01T00:00:00Z'),
      ('archived-project', '待删除归档项目', 'archived', '2025-12-01T00:00:00Z'),
      ('referenced-project', '稍后新增流水', 'active', '2025-12-01T00:00:00Z')
  `);
  await page.getByRole('link', { name: '设置', exact: true }).click();
  await page.getByRole('link', { name: '项目', exact: true }).click();
  const projectLink = (name: string) => page.getByRole('link').filter({ hasText: name });
  const remove = page.getByRole('button', { name: '删除项目', exact: true });
  const sheet = page.getByRole('dialog', { name: '删除项目', exact: true });
  const cancel = sheet.getByRole('button', { name: '取消', exact: true });
  const confirm = sheet.getByRole('button', { name: '确认删除', exact: true });

  await projectLink('待删除测试项目').click();
  await remove.click();
  await expect(cancel).toBeFocused();
  await expect(sheet).toContainText('待删除测试项目');
  await cancel.click();
  await expect(remove).toBeFocused();
  await remove.click();
  await confirm.click();
  await expect(page.getByRole('heading', { name: '项目', exact: true })).toBeFocused();
  await expect(projectLink('待删除测试项目')).toHaveCount(0);
  await expect(page.getByRole('status').filter({ hasText: '已删除项目' })).toBeVisible();

  await projectLink('待删除归档项目').click();
  await remove.click();
  await confirm.click();
  await expect(projectLink('待删除归档项目')).toHaveCount(0);

  await projectLink('稍后新增流水').click();
  await remove.click();
  await sql(page, `
    INSERT INTO txn (id, occurred_date, account_id, amount_cents, direction, project_id, deleted_at, created_at)
    SELECT 'project-old-txn', '2025-12-20', id, -200, 'expense', 'referenced-project',
           '2025-12-28T00:00:00Z', '2025-12-20T00:00:00Z'
      FROM account WHERE name = '微信'
  `);
  await confirm.click();
  await expect(sheet.getByRole('alert')).toContainText('还有 1 笔流水');
  await cancel.click();
  await expect(remove).toHaveCount(0);
  expect(await sql(page, 'SELECT id FROM project ORDER BY id')).toEqual([{ id: 'referenced-project' }]);
  await noHorizontalOverflow(page);
});

test('edits a project with real keypad, scroll and touch targets', async ({ page }) => {
  await page.getByRole('link', { name: '设置', exact: true }).click();
  await page.getByRole('link', { name: '项目', exact: true }).click();
  await page.getByRole('button', { name: '＋ 新建项目', exact: true }).click();
  await page.getByLabel('名称', { exact: true }).fill('浏览器项目');
  await page.getByRole('button', { name: '新建项目', exact: true }).click();
  await page.getByRole('link').filter({ hasText: '浏览器项目' }).click();
  const name = page.getByLabel('名称', { exact: true });
  await name.fill('项目已改名');
  await expect(name).toBeFocused();
  expect((await name.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await page.getByRole('button', { name: /^预算 / }).click();
  const keypad = page.getByRole('dialog');
  for (const key of ['2', '5', '0', '0', '.', '0', '00']) {
    await keypad.locator(`[data-key="${key}"]`).click();
  }
  await expect(keypad.getByRole('status')).toHaveText('小数最多 2 位');
  await expect(keypad.locator('.txn-keypad-head strong')).toHaveText('2,500.00');
  await keypad.getByRole('button', { name: '完成', exact: true }).click();
  await page.getByRole('button', { name: '保存修改', exact: true }).click();
  await expect(page.getByRole('heading', { name: '项目已改名', exact: true })).toBeVisible();
  expect(await sql(page, 'SELECT name, budget_cents FROM project')).toEqual([{ name: '项目已改名', budget_cents: 250000 }]);
  await noHorizontalOverflow(page);
});

test('blocks reset without a copy and restores linked data from a successful before-copy', async ({ page }) => {
  await sql(page, "INSERT INTO tag (id, name) VALUES ('round4-tag', '合成标签')");
  await sql(page, "INSERT INTO project (id, name, created_at) VALUES ('round4-project', '合成项目', '2026-01-01T00:00:00Z')");
  await sql(page, `INSERT INTO txn(id, occurred_date, account_id, category_id, project_id,
    amount_cents, direction, note, deleted_at, created_at)
    SELECT 'round4-expense', '2026-01-01', account.id, (SELECT id FROM category WHERE name='饮食'),
      'round4-project', -1234, 'expense', '合成流水', '2026-01-01T02:00:00Z', '2026-01-01T01:00:00Z'
      FROM account WHERE name='微信'`);
  await sql(page, "INSERT INTO txn_tag (txn_id, tag_id) VALUES ('round4-expense', 'round4-tag')");
  const links = () => sql(page, `SELECT txn.id, amount_cents, project_id, tag_id, deleted_at
      FROM txn JOIN txn_tag ON txn.id=txn_tag.txn_id`);
  const before = await links();
  expect(before).toHaveLength(1);

  await page.getByRole('link', { name: '设置', exact: true }).click();
  await page.getByRole('link', { name: '存储与数据', exact: true }).click();
  const trigger = page.getByRole('button', { name: '清除所有数据' });
  const sheet = page.getByRole('dialog', { name: '清除所有数据' });
  const confirm = sheet.getByRole('button', { name: '确认清除' });
  await page.evaluate(() => sessionStorage.setItem('todaycents-e2e-copy-mode', 'fail'));
  await trigger.click();
  await expect(sheet.locator('dd')).toHaveText(['1 行', '3 个', '12 个', '1 个', '1 个']);
  await confirm.click();
  await expect(page.getByRole('alert')).toContainText('缓存副本写入失败');
  expect(await links()).toEqual(before);

  await page.evaluate(() => sessionStorage.setItem('todaycents-e2e-copy-mode', 'cache'));
  await trigger.click();
  await confirm.evaluate((button: HTMLButtonElement) => { button.click(); button.click(); });
  await expect(page.getByText(/已清除所有数据/)).toBeVisible();
  expect(await links()).toEqual([]);
  expect(await sql(page, 'SELECT name FROM account ORDER BY sort')).toEqual(
    ['微信', '支付宝', '银行卡'].map(name => ({ name })),
  );
  expect(await sql(page, 'SELECT COUNT(*) n FROM category')).toEqual([{ n: 13 }]);
  expect(await sql(page, "SELECT COUNT(*) n FROM category WHERE name='未分类'")).toEqual([{ n: 1 }]);
  await page.getByRole('link', { name: '查看自动副本' }).click();
  const restore = page.getByRole('button', { name: /^恢复 .*before/ });
  await expect(restore).toHaveCount(1);
  await restore.click();
  await expect(page.getByRole('dialog', { name: '从缓存恢复' })).toBeVisible();
  await page.getByRole('button', { name: '覆盖并恢复' }).click();
  await expect(page.getByRole('heading', { name: '设置' })).toBeVisible();
  expect(await links()).toEqual(before);
  expect(await sql(page, 'PRAGMA quick_check')).toEqual([{ quick_check: 'ok' }]);
});

test('lays out both settings groups and keeps reset accessible on the storage page at narrow widths', async ({ page }) => {
  await page.getByRole('link', { name: '设置', exact: true }).click();
  const groups = page.locator('.settings-group');
  await expect(groups).toHaveCount(2);
  await expect(groups.locator('h2')).toHaveText(['记账管理', '数据与备份']);
  const management = page.getByRole('region', { name: '记账管理' });
  await expect(management.getByRole('link').locator('.settings-row__title')).toHaveText([
    '账户', '分类', '标签', '项目', '固定支出',
  ]);
  const dataGroup = page.getByRole('region', { name: '数据与备份' });
  await expect(dataGroup.getByRole('link').locator('.settings-row__title')).toHaveText([
    '备份与恢复', '存储与数据',
  ]);
  await expect(page.getByRole('button', { name: '清除所有数据' })).toHaveCount(0);
  await noHorizontalOverflow(page);
  await page.getByRole('link', { name: '存储与数据', exact: true }).click();
  const reset = page.getByRole('region', { name: '清除数据' })
    .getByRole('button', { name: '清除所有数据', exact: true });
  await expect(reset).toBeInViewport();
  expect((await reset.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await expect(page.getByRole('navigation', { name: '主导航' })).toHaveCount(0);
  await noHorizontalOverflow(page);
});
