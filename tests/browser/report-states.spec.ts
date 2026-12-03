import { readFileSync } from 'node:fs';
import { readFile as readDownload } from 'node:fs/promises';
import { expect, test, type Page, type Request } from '@playwright/test';
import { readZipStrict } from '../export/zipReader';

const DAY = new Date('2026-11-21T12:00:00+08:00');
const SQL = '**/__e2e/sql';
const SAMPLE = readFileSync(new URL('./report-fixture.sql', import.meta.url), 'utf8');

const numbers = (page: Page) => page.locator('.reports-overview strong');
const period = (page: Page) => page.locator('.reports-period__label');
const rank = (page: Page) => page.getByRole('region', { name: '分类排行' });
const monthBack = (page: Page) => page.getByRole('button', { name: '上个月' });
const yearBack = (page: Page) => page.getByRole('button', { name: '上一年' });

function gate() {
  let release!: () => void;
  const promise = new Promise<void>(resolve => { release = resolve; });
  return { promise, release };
}

function summaryStart(request: Request): string | undefined {
  if (request.method() !== 'POST' || new URL(request.url()).pathname !== '/__e2e/sql') return;
  const body = request.postDataJSON();
  return body.op === 'get' && body.sql.includes('AS expense_cents') && body.sql.includes('AS income_cents')
    ? body.params[0] : undefined;
}

async function sql(page: Page, statement: string) {
  await page.evaluate(async (sql) => {
    const response = await fetch('/__e2e/sql', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Test-Session': sessionStorage.getItem('todaycents-e2e-session')! },
      body: JSON.stringify({ op: 'exec', sql }),
    });
    if (!response.ok) throw new Error((await response.json()).error);
  }, statement);
}

async function seed(page: Page) {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: '今天还没有一笔' })).toBeVisible();
  await sql(page, SAMPLE);
}

async function reports(page: Page) {
  await page.getByRole('navigation', { name: '主导航' }).getByRole('link', { name: '报表' }).click();
}

function xmlParts(bytes: Uint8Array) {
  const parts = new Map(readZipStrict(bytes).map(entry => [entry.name, new TextDecoder().decode(entry.data)]));
  return { summary: parts.get('xl/worksheets/sheet2.xml'), rows: parts.get('xl/worksheets/sheet1.xml') };
}

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(DAY);
});

test('Reports keeps one opening status and recovers to known zero totals', async ({ page }) => {
  const open = gate();
  await page.route(SQL, async route => {
    if (route.request().postDataJSON().sql === 'BEGIN') await open.promise;
    await route.continue();
  });
  try {
    await page.goto('/#/reports');
    await expect(page.getByRole('status')).toHaveText('正在打开账本…');
    await expect(numbers(page)).toHaveText(['—', '—', '—']);
    await expect(rank(page)).toHaveCount(0);
    open.release();
    await expect(numbers(page)).toHaveText(['0.00', '0.00', '0.00'], { timeout: 20_000 });
    await expect(page.getByText('本月没有支出')).toBeVisible();
    await expect(page.getByRole('status')).toHaveCount(0);
  } finally {
    open.release();
    await page.unrouteAll({ behavior: 'wait' });
  }
});

test('Reports rejects out-of-order month and year results and preserves an income-only period', async ({ page }) => {
  await seed(page);
  await sql(page, `INSERT INTO txn(id,occurred_date,amount_cents,direction,account_id,created_at)
    SELECT 'r6-income-only','2026-09-21',8500,'income',id,'2026-09-21T04:00:00Z'
    FROM account WHERE name='微信' LIMIT 1`);
  await reports(page);
  await expect(numbers(page)).toHaveText(['1,285.00', '1,370.40', '−85.40']);
  const oldMonth = gate();
  const oldYear = gate();
  let blockYear = true;
  let octoberReads = 0;
  await page.route(SQL, async route => {
    const start = summaryStart(route.request());
    if (start === '2026-10-01') {
      octoberReads += 1;
      if (octoberReads === 1) await oldMonth.promise;
      else return route.fulfill({ status: 503, json: { error: 'Synthetic October query failure' } });
    }
    if (start === '2026-01-01' && blockYear) {
      blockYear = false;
      await oldYear.promise;
    }
    await route.continue();
  });
  try {
    const firstOctober = page.waitForRequest(req => summaryStart(req) === '2026-10-01');
    await monthBack(page).click();
    await firstOctober;
    await expect(period(page)).toHaveText('2026年10月');
    await expect(numbers(page)).toHaveText(['—', '—', '—']);
    await expect(page.getByRole('status')).toHaveText('正在读取报表…');
    await expect(rank(page)).toHaveCount(0);

    const firstYear = page.waitForRequest(req => summaryStart(req) === '2026-01-01');
    await page.getByRole('button', { name: '年', exact: true }).click();
    await firstYear;
    await yearBack(page).click();
    await expect(numbers(page)).toHaveText(['500.00', '107.00', '+393.00']);
    const obsoleteYear = page.waitForResponse(res => summaryStart(res.request()) === '2026-01-01');
    oldYear.release();
    await obsoleteYear;
    await expect(period(page)).toHaveText('2025 年');
    await expect(numbers(page)).toHaveText(['500.00', '107.00', '+393.00']);

    await page.getByRole('button', { name: '月', exact: true }).click();
    await expect(period(page)).toHaveText('2026年10月');
    await expect(page.getByRole('alert')).toContainText('报表暂时打不开');
    const obsoleteMonth = page.waitForResponse(res => summaryStart(res.request()) === '2026-10-01' && res.ok());
    oldMonth.release();
    await obsoleteMonth;
    await expect(numbers(page)).toHaveText(['—', '—', '—']);
    await expect(rank(page)).toHaveCount(0);
    await expect(page.getByText('本月没有支出')).toHaveCount(0);

    await monthBack(page).click();
    await expect(page.getByText('本月没有支出')).toBeVisible();
    await expect(numbers(page)).toHaveText(['85.00', '0.00', '+85.00']);
    await expect(page.locator('.reports-total strong')).toHaveText('0.00');
  } finally {
    oldMonth.release();
    oldYear.release();
    await page.unrouteAll({ behavior: 'wait' });
  }
});

test('Reports ties the complete ranking, detail and downloaded workbooks to the same cents', async ({ page }) => {
  await seed(page);
  await reports(page);
  await expect(numbers(page)).toHaveText(['1,285.00', '1,370.40', '−85.40']);
  await expect(page.getByRole('button', { name: '下个月' })).toBeDisabled();
  await expect(page.getByRole('list', { name: '支出最高的分类' }).locator('.reports-pie__name')).toHaveText(['居住', '日用', '饮食', '交通']);
  await expect(rank(page).getByRole('button')).toHaveCount(8);
  await expect(page.locator('[data-slice]')).toHaveCount(8);
  await expect(page.locator('.reports-total strong')).toHaveText('1,370.40');
  const rankedCents = (await rank(page).locator('.reports-rank__amount').allTextContents())
    .reduce((sum, amount) => sum + Number(amount.replace(/[,\.]/g, '')), 0);
  expect(rankedCents).toBe(137040);

  const parent = rank(page).getByRole('button', { name: /日用/ });
  await parent.focus();
  await page.keyboard.press('Enter');
  const detail = page.getByRole('dialog', { name: '日用支出明细' });
  await expect(detail.locator('.reports-detail__total')).toHaveText('2 笔支出合计148.50');
  await expect(detail.getByText(/家庭用品/)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(parent).toBeFocused();
  await rank(page).getByRole('button', { name: /未分类/ }).click();
  await expect(page.getByRole('dialog').locator('.reports-detail__total')).toHaveText('2 笔支出合计22.50');
  await page.getByRole('button', { name: '关闭' }).click();

  async function workbook(button: string, filename: string, cents: number) {
    const pending = page.waitForEvent('download');
    await page.getByRole('button', { name: button }).click();
    const download = await pending;
    expect(download.suggestedFilename()).toBe(filename);
    const { summary, rows } = xmlParts(await readDownload(await download.path()));
    expect(summary).toMatch(new RegExp('<f>SUM\\(C2:C9\\)</f><v>' + cents + '</v>'));
    expect(rows).toContain('转至支付宝');
    expect(rows).toContain('转入支付宝');
    expect(rows).toContain('对账样本');
    expect(rows).not.toContain('已软删样本');
  }
  await workbook('导出这个月为表格（.xlsx）', '记账本-2026-11.xlsx', 137040);

  await monthBack(page).click();
  await expect(numbers(page)).toHaveText(['1,100.00', '137.00', '+963.00']);
  await expect(page.getByText('该月有账户的历史额度未记录。')).toBeVisible();
  await page.getByRole('button', { name: '年', exact: true }).click();
  await expect(numbers(page)).toHaveText(['2,385.00', '2,196.70', '+188.30']);
  await expect(page.getByRole('button', { name: '下一年' })).toBeDisabled();
  await expect(page.locator('[data-bar]')).toHaveCount(12);
  await expect(page.locator('[data-bar="2026-09"]')).toHaveClass(/--zero/);
  await expect(page.locator('[data-bar="2026-11"]')).toHaveClass(/--current/);
  await expect(page.locator('[data-bar="2026-12"]')).toHaveClass(/--future/);
  await expect(page.locator('.reports-extreme').last()).toContainText('0.00');
  await workbook('导出全年为表格（.xlsx）', '记账本-2026.xlsx', 219670);
  await page.getByRole('button', { name: '月', exact: true }).click();
  await expect(period(page)).toHaveText('2026年10月');
});
test('Reports fits the complete ring total by rendered size across amounts and text sizes', async ({ page }) => {
  const viewport = page.viewportSize()!.width;
  await page.setViewportSize({ width: viewport, height: 804 });
  await seed(page);
  await reports(page);

  const card = page.getByRole('region', { name: '消费结构' });
  const amount = card.locator('.reports-pie__total strong');
  const samples = [
    { cents: 137040, text: '1,370.40' },
    { cents: 9999999, text: '99,999.99' },
    { cents: 10000000, text: '100,000.00' },
    { cents: 123533760, text: '1,235,337.60' },
  ];

  let previous = samples[0].cents;
  for (const sample of samples) {
    if (sample.cents !== previous) {
      await sql(page, `UPDATE txn SET amount_cents = amount_cents - ${sample.cents - previous} WHERE id = 'r6-daily'`);
      previous = sample.cents;
      await page.reload();
    }
    await expect(amount).toHaveText(sample.text);
    await expect(card.locator('[data-slice]')).toHaveCount(8);
    await expect(card.getByRole('list', { name: '支出最高的分类' }).getByRole('listitem')).toHaveCount(4);
    await page.evaluate(() => document.fonts.ready);

    for (const zoom of [100, 150, 200]) {
      await page.evaluate(value => { document.documentElement.style.fontSize = value + '%'; }, zoom);
      await expect.poll(() => card.evaluate(section => {
        const svg = section.querySelector<SVGSVGElement>('.reports-pie__svg')!;
        const slice = svg.querySelector('circle')!;
        const ring = svg.getBoundingClientRect();
        const card = section.getBoundingClientRect();
        const total = section.querySelector('.reports-pie__total')!;
        const labelBox = total.getBoundingClientRect();
        const amountRange = document.createRange();
        amountRange.selectNodeContents(total.querySelector('strong')!);
        const text = amountRange.getBoundingClientRect();
        const holeRadius = (slice.r.baseVal.value - parseFloat(getComputedStyle(slice).strokeWidth) / 2)
          * ring.width / svg.viewBox.baseVal.width;
        const labelRadius = Math.hypot(labelBox.width / 2, labelBox.height / 2);
        const centered = Math.abs(labelBox.x + labelBox.width / 2 - (ring.x + ring.width / 2)) < 0.5
          && Math.abs(labelBox.y + labelBox.height / 2 - (ring.y + ring.height / 2)) < 0.5;
        return {
          lines: amountRange.getClientRects().length,
          visible: text.left >= card.left && text.right <= card.right && text.top >= card.top && text.bottom <= card.bottom,
          width: document.documentElement.scrollWidth,
          placement: labelRadius + 2 <= holeRadius
            ? (centered ? 'clear inside' : 'misplaced')
            : (text.top >= ring.bottom ? 'below ring' : 'overlapping'),
        };
      }), { message: `${sample.text} / ${viewport}px / ${zoom}%` }).toMatchObject({
        lines: 1,
        visible: true,
        width: viewport,
        placement: sample === samples[0] && zoom === 100
          ? 'clear inside'
          : expect.stringMatching(/^(clear inside|below ring)$/),
      });
    }
  }
});

test('Reports splits the matching colour legend from the complete ranking in month and year views', async ({ page }) => {
  const viewport = page.viewportSize()!.width;
  await page.setViewportSize({ width: viewport, height: 804 });
  await seed(page);
  await reports(page);
  const card = page.getByRole('region', { name: '消费结构' });
  const list = card.getByRole('list', { name: '支出最高的分类' });
  const legendGeometry = () => card.evaluate(section => {
    const drawing = section.querySelector('svg.reports-pie__svg')!;
    const ring = drawing.getBoundingClientRect();
    const legend = section.querySelector('.reports-pie__legend')!;
    const box = legend.getBoundingClientRect();
    const card = section.getBoundingClientRect();
    const slices = Array.from(drawing.querySelectorAll('circle'));
    const range = document.createRange();
    const rows = Array.from(legend.querySelectorAll('li'), (row, index) => {
      const name = row.querySelector('.reports-pie__name')!;
      range.selectNodeContents(name);
      const text = range.getBoundingClientRect();
      return {
        name: name.textContent,
        text: row.textContent,
        children: row.children.length,
        sameColor: getComputedStyle(row.firstElementChild!).backgroundColor === getComputedStyle(slices[index]!).stroke,
        withinCard: text.left >= card.left && text.right <= card.right,
        lines: range.getClientRects().length,
      };
    });
    return {
      slices: slices.length,
      rows,
      sideBySide: ring.right <= box.left && ring.bottom > box.top && ring.top < box.bottom,
      stacked: box.top >= ring.bottom && Math.abs(ring.x + ring.width / 2 - (card.x + card.width / 2)) < 1,
      width: document.documentElement.scrollWidth,
    };
  });
  const shortList = async (names: string[], total: string, categoryCount: number) => {
    await expect(card.locator('.reports-total strong')).toHaveText(total);
    await expect(list.getByRole('listitem')).toHaveText(names);
    const layout = await legendGeometry();
    expect(layout).toMatchObject({ slices: categoryCount, sideBySide: true, width: viewport });
    expect(layout.rows).toEqual(names.map(name => ({
      name, text: name, children: 2, sameColor: true, withinCard: true, lines: 1,
    })));
    await expect(rank(page).getByRole('button')).toHaveCount(categoryCount);
  };
  await shortList(['居住', '日用', '饮食', '交通'], '1,370.40', 8);
  await expect(rank(page).getByRole('button', { name: /居住/ })).toContainText('845.60');
  await expect(rank(page).getByRole('button', { name: /居住/ })).toContainText(/\d+%/);

  await page.getByRole('button', { name: '年', exact: true }).click();
  await shortList(['居住', '饮食', '交通', '日用'], '2,196.70', 8);
  const housing = rank(page).getByRole('button', { name: /居住/ });
  await expect(housing).toContainText('1,213.60');
  await housing.click();
  const detail = page.getByRole('dialog', { name: '居住支出明细' });
  await expect(detail).toContainText('1,213.60');
  await detail.getByRole('button', { name: '关闭' }).click();

  await sql(page, `UPDATE txn SET deleted_at='2026-11-03T08:00:00Z' WHERE id='r6-25-jul';`);
  await yearBack(page).click();
  await shortList(['交通'], '88.00', 1);
  await yearBack(page).click();
  await expect(card.locator('.reports-total strong')).toHaveText('0.00');
  await expect(list).toHaveCount(0);
  await expect(card.locator('[data-slice]')).toHaveCount(0);
  await expect(rank(page)).toHaveCount(0);

  const longName = '家庭日常用品及设备维修备用金与社区共同采购计划';
  await sql(page, `UPDATE txn SET amount_cents = amount_cents - (9999999 - 137040) WHERE id = 'r6-daily';
    UPDATE category SET name='${longName}' WHERE name='日用';`);
  await page.getByRole('button', { name: '月', exact: true }).click();
  const total = card.locator('.reports-pie__total strong');
  await expect(total).toHaveText('99,999.99');
  await expect(list.getByRole('listitem').first()).toHaveText(longName);
  await page.evaluate(() => document.fonts.ready);
  for (const zoom of [100, 150, 200]) {
    await page.evaluate(value => { document.documentElement.style.fontSize = value + '%'; }, zoom);
    const layout = await legendGeometry();
    const expectedSideBySide = zoom < 200 || viewport === 360;
    expect(layout, `${viewport}px /${zoom}%`).toMatchObject({
      width: viewport, sideBySide: expectedSideBySide, stacked: !expectedSideBySide,
    });
    expect(layout.rows[0]).toMatchObject({ name: longName, text: longName, withinCard: true, sameColor: true });
    expect(layout.rows[0].lines).toBeGreaterThan(1);
    expect(await total.evaluate(node => {
      const range = document.createRange();
      range.selectNodeContents(node);
      return range.getClientRects().length;
    })).toBe(1);
  }
});

test('Reports keeps twelve readable month ticks centered on equal year slots', async ({ page }) => {
  await seed(page);
  await reports(page);
  await page.getByRole('button', { name: '年', exact: true }).click();
  const chart = page.getByRole('img', { name: /^按月支出/ });
  await expect(chart).toHaveAttribute('aria-label', /9 月 0\.00，10 月 137\.00，11 月 1,370\.40，12 月 未来/);
  await expect(chart.locator('[data-bar="2026-09"]')).toHaveClass(/--zero/);
  await expect(chart.locator('[data-bar="2026-11"]')).toHaveClass(/--current/);
  await expect(chart.locator('[data-bar="2026-12"]')).toHaveClass(/--future/);

  const verifyTicks = async () => {
    const geometry = await chart.evaluate(el => {
      const plot = el.querySelector('.reports-bars__plot')!;
      const card = el.closest('.reports-card')!.getBoundingClientRect();
      const columns = getComputedStyle(plot).gridTemplateColumns.split(' ').map(parseFloat);
      const bars = Array.from(plot.children);
      const range = document.createRange();
      const ticks = Array.from(el.querySelectorAll('.reports-bars__tick'), (tick, index) => {
        range.selectNodeContents(tick);
        const text = range.getBoundingClientRect();
        const slot = bars[index].getBoundingClientRect();
        return {
          text: tick.textContent,
          visible: getComputedStyle(tick).visibility === 'visible' && text.height > 0,
          centered: Math.abs(text.x + text.width / 2 - slot.x - slot.width / 2) < 0.5,
          withinCard: text.left >= card.left && text.right <= card.right,
          bounds: { left: text.left, right: text.right, top: text.top, bottom: text.bottom },
        };
      });
      const overlap = ticks.slice(1).some((next, index) => {
        const a = ticks[index].bounds, b = next.bounds;
        return a.right > b.left && a.bottom > b.top && b.bottom > a.top;
      });
      return {
        equalWidths: columns.length === 12 && Math.max(...columns) - Math.min(...columns) < 0.1,
        overlap,
        ticks: ticks.map(({ bounds: _, ...tick }) => tick),
      };
    });
    expect(geometry).toEqual({
      equalWidths: true, overlap: false,
      ticks: Array.from({ length: 12 }, (_, index) => ({
        text: String(index + 1), visible: true, centered: true, withinCard: true,
      })),
    });
  };
  await page.evaluate(() => document.fonts.ready);
  for (const zoom of [100, 150, 200]) {
    await page.evaluate(value => { document.documentElement.style.fontSize = value + '%'; }, zoom);
    await verifyTicks();
  }
  await yearBack(page).click();
  await expect(chart).toHaveAttribute('aria-label', /4 月 88\.00.*7 月 19\.00.*12 月 0\.00$/);
  await expect(chart.locator('[data-bar="2025-12"]')).toHaveClass(/--zero/);
  await verifyTicks();
  await yearBack(page).click();
  await expect(chart.locator('.reports-bars__col--zero')).toHaveCount(12);
  await verifyTicks();
});

test('Reports keeps the four-digit month and year totals on one line per card', async ({ page }) => {
  await seed(page);
  await reports(page);
  const cards = page.locator('.reports-overview__item');
  for (const expected of [['1,285.00', '1,370.40'], ['2,385.00', '2,196.70']]) {
    await expect(cards.locator('strong')).toHaveText(expected);
    const columns = await cards.evaluateAll(async items => {
      await document.fonts.ready;
      const range = document.createRange();
      return items.map(item => {
        range.selectNodeContents(item.querySelector('strong')!);
        const text = range.getBoundingClientRect();
        const card = item.getBoundingClientRect();
        return { top: card.top, fits: range.getClientRects().length === 1 && text.left >= card.left && text.right <= card.right };
      });
    });
    expect(columns.map(column => column.fits)).toEqual([true, true]);
    expect(columns[0].top).toBe(columns[1].top);
    if (expected[0] === '1,285.00') await page.getByRole('button', { name: '年', exact: true }).click();
  }
});

test('Reports keeps large amounts whole with large text and leaves the list tail and export reachable', async ({ page }) => {
  await seed(page);
  const longCategory = '家庭日常用品及设备维修备用金与社区共同采购';
  await sql(page, `UPDATE category SET name='${longCategory}' WHERE name='日用' AND parent_id IS NULL;
    UPDATE txn SET amount_cents=-123400000 WHERE id='r6-daily';
    UPDATE txn SET amount_cents=876543210 WHERE id='r6-income'`);
  await reports(page);
  await expect(numbers(page)).toHaveText(['8,765,517.10', '1,235,337.60', '+7,530,179.50']);
  await page.evaluate(() => document.fonts.ready);
  const viewport = page.viewportSize()!.width;
  for (const zoom of [100, 150, 200]) {
    await page.evaluate(value => { document.documentElement.style.fontSize = value + '%'; }, zoom);
    const layout = await page.evaluate(() => {
      const range = document.createRange();
      const amounts = Array.from(document.querySelectorAll('.reports-overview strong, .reports-rank__amount, .reports-pie__total strong'));
      return {
        scrollWidth: document.documentElement.scrollWidth,
        viewport: innerWidth,
        clipped: amounts.filter(node => {
          range.selectNodeContents(node);
          const box = range.getBoundingClientRect();
          return range.getClientRects().length !== 1 || box.left < 0 || box.right > innerWidth;
        }).map(node => node.textContent),
        small: Array.from(document.querySelectorAll('.reports-seg button,.reports-period button,.reports-rank,.reports-export'))
          .filter(node => node.getBoundingClientRect().height < 44 || node.getBoundingClientRect().width < 44).length,
      };
    });
    expect(layout, `root text size ${zoom}%`).toMatchObject({ scrollWidth: viewport, viewport, clipped: [], small: 0 });
  }
  const source = rank(page).getByRole('button', { name: new RegExp(longCategory) });
  await source.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog').locator('.reports-detail__total')).toHaveText('2 笔支出合计1,234,115.70');
  await page.keyboard.press('Escape');
  await expect(source).toBeFocused();

  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  const dockTop = (await page.getByRole('navigation', { name: '主导航' }).boundingBox())!.y;
  for (const button of [rank(page).getByRole('button').last(), page.getByRole('button', { name: /导出这个月/ })]) {
    const bounds = (await button.boundingBox())!;
    expect(bounds.y).toBeGreaterThanOrEqual(0);
    expect(bounds.y + bounds.height).toBeLessThan(dockTop);
  }
  await page.getByRole('button', { name: '年', exact: true }).click();
  await expect(page.locator('[data-bar]')).toHaveCount(12);
  const chart = await page.locator('.reports-bars').evaluate(el => ({
    right: el.getBoundingClientRect().right,
    lastLabel: el.querySelector('.reports-bars__tick:last-child')!.getBoundingClientRect().right,
    width: document.documentElement.scrollWidth,
    viewport: innerWidth,
  }));
  expect(chart.lastLabel).toBeLessThanOrEqual(chart.right);
  expect(chart).toMatchObject({ width: viewport, viewport });
});
