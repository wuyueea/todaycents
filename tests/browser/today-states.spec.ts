import { expect, test, type Page, type Request } from '@playwright/test';

const DAY = '2026-11-21T12:00:00+08:00';
const SQL = '**/__e2e/sql';
const todayLoading = '正在加载今天的记录…';
const todayEmpty = '今天还没有一笔';
const incomeInk = 'rgb(197, 74, 0)';

function pauseRequest() {
  let release!: () => void;
  const promise = new Promise<void>(resolve => { release = resolve; });
  return { promise, release };
}

function isMonthRead(request: Request) {
  const { op, sql } = request.postDataJSON();
  return op === 'all' && sql.includes('t.occurred_date >= ? AND t.occurred_date <= ?');
}

async function runFixtureSql(page: Page, sql: string) {
  await page.evaluate(async statement => {
    const response = await fetch('/__e2e/sql', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Test-Session': sessionStorage.getItem('todaycents-e2e-session')!,
      },
      body: JSON.stringify({ op: 'exec', sql: statement }),
    });
    if (!response.ok) throw new Error(await response.text());
  }, sql);
}

async function recordExpense(page: Page, note: string) {
  await page.getByRole('link', { name: '记一笔' }).click();
  const entry = page.getByRole('dialog', { name: '随手记' });
  await entry.locator('.entry-key[data-key="1"]').click();
  await entry.getByRole('button', { name: '饮食', exact: true }).click();
  await entry.getByLabel('备注', { exact: true }).fill(note);
  await entry.getByRole('button', { name: '保存', exact: true }).click();
  await expect(entry).toHaveCount(0);
}

test.beforeEach(async ({ page }) => {
  page.on('pageerror', error => { throw error; });
  await page.clock.setFixedTime(new Date(DAY));
});

test('shows a single opening notice, then a single Today read notice, then the read error', async ({ page }) => {
  test.setTimeout(45_000);
  const open = pauseRequest();
  const read = pauseRequest();
  await page.route(SQL, async route => {
    if (route.request().postDataJSON().sql === 'BEGIN') await open.promise;
    if (!isMonthRead(route.request())) return route.continue();
    await read.promise;
    await route.fulfill({ status: 503, json: { error: 'Synthetic Today read failure' } });
  });

  try {
    await page.goto('/');
    const status = page.getByRole('status').filter({ hasText: /正在/ });
    const totals = page.getByRole('group', { name: '当天收支' }).locator('.num');
    const income = page.locator('.today-summary__amount--income');
    const dividerInset = () => page.locator('.today-summary__amount--income').evaluate(async element => {
      await document.fonts.ready;
      return innerWidth - element.getBoundingClientRect().left -
        parseFloat(getComputedStyle(element, '::before').left);
    });
    await expect(status).toHaveText('正在打开账本…');
    await expect(totals).toHaveText(['—', '—']);
    await expect(income).toHaveCSS('color', incomeInk);
    expect(await dividerInset()).toBeCloseTo(95, 0);
    await expect(page.getByText(todayLoading, { exact: true })).toHaveCount(0);
    open.release();
    // A fresh database runs all migrations before the first read can start.
    await expect(status).toHaveText(todayLoading, { timeout: 20_000 });
    await expect(totals).toHaveText(['—', '—']);
    await expect(income).toHaveCSS('color', incomeInk);
    expect(await dividerInset()).toBeCloseTo(95, 0);
    await expect(page.getByText('正在加载数据…', { exact: true })).toHaveCount(0);
    read.release();
    await expect(page.getByRole('alert')).toContainText('今天的记录暂时打不开');
    await expect(totals).toHaveText(['—', '—']);
    await expect(income).toHaveCSS('color', incomeInk);
    expect(await dividerInset()).toBeCloseTo(87, 0);
    await expect(page.getByRole('heading', { name: todayEmpty })).toHaveCount(0);
  } finally {
    open.release();
    read.release();
    await page.unrouteAll({ behavior: 'wait' });
  }
});

test('surfaces a database opening failure on Today and on the other tabs', async ({ page }) => {
  await page.route(SQL, route => route.fulfill({ status: 503, json: { error: 'Synthetic open failure' } }));
  await page.goto('/');
  await expect(page.getByRole('alert')).toContainText('账本暂时打不开');
  await expect(page.getByText('数据层未就绪', { exact: true })).toHaveCount(0);
  const dock = page.getByRole('navigation', { name: '主导航' });
  await dock.getByRole('link', { name: '报表' }).click();
  await expect(page.getByRole('alert')).toContainText('账本暂时打不开');
  await expect(page.getByText('数据层未就绪', { exact: true })).toHaveCount(0);
  await dock.getByRole('link', { name: '流水' }).click();
  await expect(page.getByRole('alert')).toHaveText('账本暂时打不开请重新打开应用后再试。');
  await expect(page.getByText('数据层未就绪', { exact: true })).toHaveCount(0);
  await dock.getByRole('link', { name: '设置' }).click();
  await expect(page.getByRole('alert')).toHaveText('账本暂时打不开');
  await expect(page.getByText('数据层未就绪', { exact: true })).toHaveCount(0);
});

test('keeps a valid Today snapshot on refresh and clears it immediately after midnight', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: todayEmpty })).toBeVisible();
  const totals = page.getByRole('group', { name: '当天收支' }).locator('.num');
  await expect(totals).toHaveText(['0.00', '0.00']);
  await expect(page.locator('.today-summary__amount--income')).toHaveCSS('color', incomeInk);
  await expect(page.locator('.today-header time')).toHaveCSS('font-weight', '600');
  const rows = page.locator('.today-card');
  await recordExpense(page, '原有流水');
  await expect(rows).toContainText(['原有流水']);
  await expect(totals).toHaveText(['1.00', '0.00']);

  let gate = pauseRequest();
  await page.route(SQL, async route => {
    if (isMonthRead(route.request())) await gate.promise;
    await route.continue();
  });
  try {
    const refresh = page.waitForRequest(request => request.url().endsWith('/__e2e/sql') && isMonthRead(request));
    await recordExpense(page, '刷新新增');
    await refresh;
    await expect(rows).toContainText(['原有流水']);
    await expect(rows).toHaveCount(1);
    await expect(page.getByText(todayLoading)).toHaveCount(0);
    await expect(totals).toHaveText(['1.00', '0.00']);
    gate.release();
    await expect(rows).toHaveCount(2);
    await expect(totals).toHaveText(['2.00', '0.00']);

    gate = pauseRequest();
    await page.clock.setFixedTime(new Date('2026-11-22T00:00:01+08:00'));
    await page.evaluate(() => document.dispatchEvent(new Event('todaycents:resume')));
    await expect(page.locator('.today-header time')).toHaveAttribute('datetime', '2026-11-22');
    await expect(page.getByRole('status').filter({ hasText: todayLoading })).toBeVisible();
    await expect(rows).toHaveCount(0);
    await expect(totals).toHaveText(['—', '—']);
    await expect(page.getByText('正在打开账本…')).toHaveCount(0);
    gate.release();
    await expect(page.getByRole('heading', { name: todayEmpty })).toBeVisible();
    await expect(totals).toHaveText(['0.00', '0.00']);
  } finally {
    gate.release();
    await page.unrouteAll({ behavior: 'wait' });
  }
});

test('aligns daily income with six or one row and keeps both long amounts visible', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 804 });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: todayEmpty })).toBeVisible();
  await runFixtureSql(page, `
    WITH sample(n, day, cents, kind, transfer_id) AS (VALUES
      (1, '2026-11-21', -3280, 'expense', NULL),
      (2, '2026-11-21', 120000, 'income', NULL),
      (3, '2026-11-21', -20000, 'transfer', 'header-transfer'),
      (4, '2026-11-21', 20000, 'transfer', 'header-transfer'),
      (5, '2026-11-21', -1650, 'expense', NULL),
      (6, '2026-11-21', -600, 'expense', NULL),
      (7, '2026-11-22', -123459039, 'expense', NULL),
      (8, '2026-11-22', 876543210, 'income', NULL))
    INSERT INTO txn (id, occurred_date, account_id, amount_cents, direction, transfer_group_id, created_at)
    SELECT 'header-' || n, day, account.id, cents, kind, transfer_id, day || 'T03:21:00Z'
      FROM sample JOIN account
        ON account.name = CASE WHEN n = 4 THEN '支付宝' ELSE '微信' END
  `);
  await page.reload();
  await expect(page.locator('.today-card')).toHaveCount(6);
  const totals = page.getByRole('group', { name: '当天收支' }).locator('.num');
  await expect(totals).toHaveText(['55.30', '1,200.00']);
  await expect(page.locator('.today-summary__amount--income .num')).toHaveCSS('color', incomeInk);
  const incomeRight = () => totals.last().evaluate(async element => {
    await document.fonts.ready;
    return element.getBoundingClientRect().right;
  });
  const sixRowsRight = await incomeRight();
  expect(sixRowsRight).toBeCloseTo(333, 0);

  await runFixtureSql(page, "DELETE FROM txn WHERE id IN ('header-1','header-2','header-3','header-4','header-5')");
  await page.reload();
  await expect(page.locator('.today-card')).toHaveCount(1);
  await expect(totals).toHaveText(['6.00', '0.00']);
  const oneRowRight = await incomeRight();
  expect(oneRowRight).toBeCloseTo(333, 0);
  expect(Math.abs(oneRowRight - sixRowsRight)).toBeLessThanOrEqual(1);

  await page.setViewportSize({ width: 320, height: 760 });
  await page.clock.setFixedTime(new Date('2026-11-22T12:00:00+08:00'));
  await page.evaluate(() => document.dispatchEvent(new Event('todaycents:resume')));
  await expect(totals).toHaveText(['1,234,590.39', '8,765,432.10']);
  const amounts = page.locator('.today-summary__items');
  const fits = () => amounts.evaluate(element => {
    const frame = element.getBoundingClientRect();
    return document.documentElement.scrollWidth <= innerWidth &&
      [...element.querySelectorAll('.num')].every(amount => amount.getBoundingClientRect().right <= frame.right);
  });
  await expect.poll(fits).toBe(true);

  // At this width the second amount wraps and its separator falls outside the clipping edge.
  await page.setViewportSize({ width: 280, height: 760 });
  await expect.poll(fits).toBe(true);
  expect(await amounts.evaluate(element => {
    const [expense, income] = element.querySelectorAll('.today-summary__amount');
    const first = expense.getBoundingClientRect();
    const second = income.getBoundingClientRect();
    const divider = getComputedStyle(income, '::before');
    return second.y > first.y && getComputedStyle(element).overflowX === 'hidden' &&
      second.left + parseFloat(divider.left) + parseFloat(divider.width) <= element.getBoundingClientRect().left;
  })).toBe(true);

  await page.setViewportSize({ width: 320, height: 760 });
  await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
  await expect(totals.last()).toHaveCSS('font-size', '24px');
  expect(await amounts.evaluate(element => {
    const box = element.getBoundingClientRect();
    const range = document.createRange();
    return [...element.querySelectorAll('.num')].map(amount => {
      range.selectNodeContents(amount);
      const text = range.getBoundingClientRect();
      return range.getClientRects().length === 1 && text.left >= box.left && text.right <= box.right;
    });
  })).toEqual([true, true]);
});
