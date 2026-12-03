import { expect, test, type Page, type Request } from '@playwright/test';

const day = new Date('2026-11-21T12:00:00+08:00');
const SQL = '**/__e2e/sql';

function gate() {
  let release!: () => void;
  const promise = new Promise<void>(resolve => { release = resolve; });
  return { promise, release };
}

function readMonth(request: Request) {
  const { op, sql, params } = request.postDataJSON();
  return op === 'all' && sql.includes('t.occurred_date >= ? AND t.occurred_date <= ?')
    ? String(params[0]).slice(0, 7) : null;
}

async function sql(page: Page, statement: string, op = 'exec') {
  return page.evaluate(async ({ statement, op }) => {
    const response = await fetch('/__e2e/sql', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Test-Session': sessionStorage.getItem('todaycents-e2e-session')! },
      body: JSON.stringify({ op, sql: statement }),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error);
    return result.value;
  }, { statement, op });
}

async function seed(page: Page) {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: '今天还没有一笔' })).toBeVisible();
  await sql(page, `
    WITH samples(id,date,amount,direction,pair,deleted,note) AS (VALUES
      ('ledger-daily','2026-11-21',-3280,'expense',NULL,NULL,'洗衣液'),
      ('ledger-other','2026-11-21',-2250,'expense',NULL,NULL,'剩余当天支出'),
      ('ledger-income','2026-11-21',120000,'income',NULL,NULL,'当天收入'),
      ('ledger-tail-a','2026-11-01',-84560,'expense',NULL,NULL,'租住费用'),
      ('ledger-tail-b','2026-11-14',-46950,'expense',NULL,NULL,'学习用品'),
      ('ledger-month-income','2026-11-18',8500,'income',NULL,NULL,'额外收入'),
      ('ledger-adjust','2026-11-18',50000,'adjust',NULL,NULL,'对账'),
      ('ledger-out','2026-11-21',-20000,'transfer','ledger-pair',NULL,''),
      ('ledger-in','2026-11-21',20000,'transfer','ledger-pair',NULL,''),
      ('ledger-deleted','2026-11-21',-55555,'expense',NULL,'2026-11-21T04:00:00Z','应排除的记录'),
      ('ledger-outer','2026-10-31',-13700,'expense',NULL,NULL,'历史月样本'))
    INSERT INTO txn (id,occurred_date,account_id,category_id,amount_cents,direction,
        transfer_group_id,deleted_at,note,created_at)
    SELECT s.id,s.date,a.id,
        CASE WHEN direction='expense' THEN (SELECT id FROM category WHERE name='日用') END,
        s.amount,s.direction,s.pair,s.deleted,s.note,s.date || 'T01:00:00Z'
    FROM samples s JOIN account a ON a.name=CASE WHEN s.id='ledger-in' THEN '支付宝' ELSE '微信' END
  `);
  await page.getByRole('link', { name: '流水', exact: true }).click();
}
const total = (page: Page) => page.getByRole('group', { name: '本月合计' }).locator('.num');
const previous = (page: Page) => page.getByRole('button', { name: '上个月' });
const next = (page: Page) => page.getByRole('button', { name: '下个月' });
const calendar = (page: Page) => page.getByRole('dialog', { name: '选择日期' });
const title = (page: Page, name: string) => page.getByRole('heading', { level: 1, name }).getByRole('button');

test.beforeEach(async ({ page }) => {
  page.on('pageerror', error => { throw error; });
  await page.clock.setFixedTime(day);
});

test('Ledger calendar keeps dates inside their touch cells at enlarged text', async ({ page }) => {
  await seed(page);
  const open = title(page, '2026年11月');
  await open.click();
  const dialog = calendar(page);
  await expect(dialog).toBeVisible();
  await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
  await page.evaluate(() => document.fonts.ready);
  const geometry = await dialog.locator('.ledger-calendar__grid').evaluate(grid => {
    const range = document.createRange();
    const days = [...grid.querySelectorAll('button')];
    return days.map(button => {
      const box = button.getBoundingClientRect();
      range.selectNodeContents(button.firstElementChild!);
      const text = range.getBoundingClientRect();
      return {
        inside: text.left >= box.left && text.right <= box.right,
        centered: Math.abs((text.left + text.right - box.left - box.right) / 2) < 1,
        hasTouchArea: box.width >= 44 && box.height >= 44,
      };
    });
  });
  expect(geometry).toEqual(Array.from({ length: 30 }, () => ({
    inside: true, centered: true, hasTouchArea: true,
  })));

  const year = dialog.getByLabel('年份');
  await year.fill('2027');
  await expect(dialog.getByText('请选择本年或更早的年份。')).toBeVisible();
  await expect(dialog.getByRole('button', { name: '查看整月' })).toBeDisabled();
  await dialog.getByRole('button', { name: '取消' }).click();
  await expect(open).toBeFocused();
});

test('Ledger distinguishes database opening and an empty month with one notice', async ({ page }) => {
  test.setTimeout(45_000);
  const pending = gate();
  await page.route(SQL, async route => {
    if (route.request().postDataJSON().sql === 'BEGIN') await pending.promise;
    await route.continue();
  });
  try {
    await page.goto('/#/ledger');
    await expect(page.getByRole('status')).toHaveText('正在打开账本…');
    await expect(total(page)).toHaveText(['—', '—']);
    await expect(page.locator('.ledger-bars')).toHaveCount(0);
    pending.release();
    await expect(page.getByRole('heading', { name: '本月还没有流水' })).toBeVisible({ timeout: 20_000 });
    await expect(total(page)).toHaveText(['0.00', '0.00']);
    await expect(page.getByRole('status')).toHaveCount(0);
  } finally {
    pending.release();
    await page.unrouteAll({ behavior: 'wait' });
  }
});

test('Ledger drops a late month response and distinguishes read failure from zero', async ({ page }) => {
  await seed(page);
  await expect(total(page)).toHaveText(['1,370.40','1,285.00']);
  await expect(next(page)).toBeDisabled();
  const old = gate();
  let failSeptember = true;
  await page.route(SQL, async route => {
    const month = readMonth(route.request());
    if (month === '2026-10') await old.promise;
    if (month === '2026-09' && failSeptember) {
      await route.fulfill({ status:503, json:{error:'synthetic month read failure'} });
    } else {
      await route.continue();
    }
  });
  try {
    const octRequested = page.waitForRequest(request => readMonth(request) === '2026-10');
    await previous(page).click();
    await octRequested;
    await expect(title(page,'2026年10月')).toBeVisible();
    await expect(page.getByRole('status')).toHaveText('正在加载本月流水…');
    await expect(total(page)).toHaveText(['—', '—']);
    await expect(page.locator('.ledger-row')).toHaveCount(0);
    await previous(page).click();
    await expect(title(page,'2026年9月')).toBeVisible();
    await expect(page.getByRole('alert')).toContainText('本月流水暂时打不开');
    await expect(total(page)).toHaveText(['—', '—']);
    await expect(page.getByRole('heading',{name:'本月还没有流水'})).toHaveCount(0);
    const oldResponse = page.waitForResponse(response => readMonth(response.request()) === '2026-10');
    old.release();
    await (await oldResponse).finished();
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await expect(title(page,'2026年9月')).toBeVisible();
    await expect(page.getByRole('alert')).toHaveCount(1);
    await expect(total(page)).toHaveText(['—', '—']);
    await expect(page.locator('.ledger-row')).toHaveCount(0);

    await next(page).click();
    await expect(total(page)).toHaveText(['137.00', '0.00']);
    await expect(page.locator('.ledger-bars__bar')).toHaveCount(31);
    failSeptember = false;
    await previous(page).click();
    await expect(total(page)).toHaveText(['0.00', '0.00']);
    await expect(page.getByRole('heading',{name:'本月还没有流水'})).toBeVisible();
  } finally {
    old.release();
    await page.unrouteAll({ behavior:'wait' });
  }
});

test('Ledger preserves the selected empty day after its four-second notice and supports year zero', async ({ page }) => {
  await page.clock.install({ time: day });
  await seed(page);
  await expect(total(page)).toHaveText(['1,370.40','1,285.00']);
  await page.clock.pauseAt(new Date(day.getTime() + 60000));
  await title(page,'2026年11月').click();
  const panel = calendar(page);
  await expect(panel.getByRole('button',{name:'2026年11月22日'})).toBeDisabled();
  await panel.getByRole('button',{name:'2026年11月15日'}).click();
  const notice = page.getByRole('status').filter({hasText:'2026年11月15日没有流水。'});
  await expect(notice).toBeVisible();
  await expect(page.locator('.ledger-row')).toHaveCount(9);
  await expect(total(page)).toHaveText(['1,370.40','1,285.00']);
  await page.clock.runFor(3900);
  await expect(notice).toBeVisible();
  await page.clock.runFor(101);
  await expect(notice).toHaveCount(0);
  await title(page,'2026年11月').click();
  await expect(panel.getByRole('button',{name:'2026年11月15日'})).toHaveAttribute('data-selected','true');
  await panel.getByLabel('年份').fill('0000');
  await panel.getByLabel('月份').selectOption('1');
  await panel.getByRole('button',{name:'查看整月'}).click();
  await expect(title(page,'0年1月')).toBeVisible();
  await expect(previous(page)).toBeDisabled();
  await expect(previous(page)).toHaveText('已是最早月份');
  await expect(next(page)).toBeEnabled();
  await expect(total(page)).toHaveText(['0.00','0.00']);
  await page.addStyleTag({content:'html { font-size: 200%; }'});
  await expect(next(page)).toBeInViewport();
  expect(await page.evaluate(() => document.documentElement.scrollWidth === innerWidth)).toBe(true);
});

test('Ledger retains the monthly and daily snapshots through an actual pending write', async ({ page }) => {
  await page.clock.install({ time: day });
  await seed(page);
  await expect(total(page)).toHaveText(['1,370.40','1,285.00']);
  await page.clock.pauseAt(new Date(day.getTime() + 60000));
  const ledgerDay = page.locator('.ledger-day[data-date="2026-11-21"]');
  const bar = page.locator('[data-bar-date="2026-11-21"]');
  const row = ledgerDay.locator('[data-txn-id="ledger-daily"]');
  const write = gate();
  await page.route(SQL, async route => {
    const { op, sql, params } = route.request().postDataJSON();
    if (op === 'run' && /SET deleted_at/.test(sql) && params.includes('ledger-daily')) await write.promise;
    await route.continue();
  });
  try {
    const barBefore = await bar.locator('.ledger-bars__fill').evaluate(node => node.getBoundingClientRect().height);
    const action = ledgerDay.locator('[data-txn-delete-id="ledger-daily"] [data-txn-delete-action]');
    await action.press('Enter');
    await expect(row).toBeHidden();
    await expect(page.getByRole('status').filter({hasText:'流水待删除'})).toBeVisible();
    await expect(total(page)).toHaveText(['1,370.40','1,285.00']);
    await expect(ledgerDay.locator('.ledger-day__totals .num')).toHaveText(['55.30','1,200.00']);
    await page.clock.runFor(5050);
    await expect(page.getByRole('status')).toContainText('正在写入删除');
    await expect(total(page)).toHaveText(['1,370.40','1,285.00']);
    await expect(ledgerDay.locator('.ledger-day__totals .num')).toHaveText(['55.30','1,200.00']);
    expect(await sql(page,"SELECT deleted_at FROM txn WHERE id='ledger-daily'",'all')).toEqual([{deleted_at:null}]);
    write.release();
    await expect(total(page)).toHaveText(['1,337.60','1,285.00']);
    await expect(ledgerDay.locator('.ledger-day__totals .num')).toHaveText(['22.50','1,200.00']);
    await expect(bar).toHaveAccessibleName(/支出 22.50 元/);
    expect(await bar.locator('.ledger-bars__fill').evaluate(node => node.getBoundingClientRect().height)).toBeLessThan(barBefore);
    expect(await sql(page,"SELECT id FROM txn WHERE deleted_at IS NOT NULL ORDER BY id",'all'))
      .toEqual([{id:'ledger-daily'},{id:'ledger-deleted'}]);
    const feedback = await page.locator('.txn-list-feedback').boundingBox();
    const control = await previous(page).boundingBox();
    expect(control!.y + 5 - feedback!.y - feedback!.height).toBeGreaterThanOrEqual(12);
  } finally {
    write.release();
    await page.unrouteAll({ behavior:'wait' });
  }
});
