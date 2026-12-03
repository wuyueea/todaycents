import { describe, it, expect, vi } from 'vitest';
import { renderToString } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import SettingsScreen from '../../src/screens/SettingsScreen';
import { ResetConfirmSheet } from '../../src/screens/StorageReset';

// Every row is a name and a link; the fixed-cost row is the one exception,
// because a waiting candidate must not depend on the owner opening the page.
const pendingFixedCosts = vi.hoisted(() => ({ count: 0, status: 'ready' }));

vi.mock('../../src/store/useDb', () => ({
  useDb: () => ({ db: { fake: true }, revision: 0, bump: () => {}, error: null }),
  useQuery: () => ({ data: pendingFixedCosts.count, databaseStatus: pendingFixedCosts.status, loading: false, error: null }),
}));

function renderSettings(state?: unknown): string {
  return renderToString(
    <MemoryRouter
      initialEntries={[
        state === undefined ? { pathname: '/settings' } : { pathname: '/settings', state },
      ]}
    >
      <SettingsScreen />
    </MemoryRouter>
  ).replace(/<!-- -->/g, '');
}

function render(node: React.ReactElement): string {
  return renderToString(node).replace(/<!-- -->/g, '');
}

const RESET_COUNTS = { txn: 5, account: 7, category: 13, tag: 2, project: 2 };

describe('SettingsScreen', () => {
  it('lists every page by name alone, with no line underneath', () => {
    const html = renderSettings();

    expect(html).toContain('<h1>设置</h1>');
    for (const name of ['账户', '分类', '标签', '项目', '固定支出', '存储与数据', '备份与恢复']) {
      expect(html).toContain(`>${name}<`);
    }
    // The meta lines (counts, last backup time) are gone for good.
    expect(html).not.toContain('settings-row__meta');
    expect(html).not.toContain('还没有确认保存的备份');
    expect(html).not.toContain('个标签');
    expect(html).not.toContain('最近一次确认备份');
  });

  it('shows how many fixed-cost candidates are waiting', () => {
    pendingFixedCosts.count = 2;

    const html = renderSettings();
    const row =
      html.match(/<a[^>]*href="\/settings\/fixed"[^>]*>[\s\S]*?<\/a>/)?.[0] ?? '';

    expect(row).toContain('固定支出');
    expect(row).toContain('2 条待确认');
    pendingFixedCosts.count = 0;
  });

  it('keeps the fixed-cost row plain when nothing is waiting', () => {
    const html = renderSettings();

    expect(html).not.toContain('条待确认');
  });

  it('groups the A entries into two cards and sends storage to its own page', () => {
    const html = renderSettings();
    const sections = [...html.matchAll(/<section\b[^>]*>[\s\S]*?<\/section>/g)].map(match => match[0]);
    expect(sections).toHaveLength(2);
    const expected = [
      ['记账管理', ['/accounts', '/settings/categories', '/settings/tags', '/settings/projects', '/settings/fixed']],
      ['数据与备份', ['/settings/backup', '/settings/storage']],
    ] as const;
    expected.forEach(([title, paths], index) => {
      expect(sections[index]).toContain(`>${title}<`);
      expect([...sections[index]!.matchAll(/href="([^"]+)"/g)].map(match => match[1])).toEqual(paths);
      expect(sections[index]).not.toContain('清除所有数据');
    });

  });

  it('has no back chevron and no report row: it is a tab, 报表 is another', () => {
    const html = renderSettings();

    expect(html).not.toContain('class="add-back"');
    expect(html).not.toContain('href="/settings/reports"');
    expect(html).not.toContain('分析');
  });
  it('shows the import success toast handed over by the backup screen', () => {
    const html = renderSettings({
      imported: { fileName: '记账本-20261020-2214.ledger', rows: 231 },
    });

    expect(html).toContain('已导入「记账本-20261020-2214.ledger」 · 231 行流水记录');
    expect(html).toMatch(/class="toast"[^>]*role="status"/);
  });

  it('warns when the automatic before-copy fell back to the app cache', () => {
    const html = renderSettings({
      imported: {
        fileName: 'x.ledger',
        rows: 231,
        beforeDestination: { kind: 'cache' },
      },
    });

    expect(html).toContain('导入前的备份在应用缓存，系统可能清理');
  });

  it('does not repeat a folder the confirmation already promised', () => {
    const html = renderSettings({
      imported: {
        fileName: 'x.ledger',
        rows: 231,
        beforeDestination: { kind: 'folder', folderName: 'Books' },
      },
    });

    expect(html).toContain('已导入「x.ledger」 · 231 行流水记录');
    expect(html).not.toContain('导入前的备份');
  });

  it('ignores an unreadable before-copy location', () => {
    const html = renderSettings({
      imported: {
        fileName: 'x.ledger',
        rows: 231,
        beforeDestination: { kind: 'folder', folderName: 42 },
      },
    });

    expect(html).toContain('已导入「x.ledger」 · 231 行流水记录');
    expect(html).not.toContain('导入前的备份');
  });

  it('names the repaired project links the backup screen handed over', () => {
    const html = renderSettings({
      imported: {
        fileName: '记账本-20261020-2214.ledger',
        rows: 231,
        clearedProjectRefs: 2,
      },
    });

    expect(html).toContain('231 行流水记录；2 笔流水的项目在文件里找不到，已清空');
  });

  it('treats a nonsense repaired count as nothing repaired', () => {
    for (const bad of ['2', -1, 2.5, Number.NaN]) {
      const html = renderSettings({
        imported: { fileName: 'x.ledger', rows: 231, clearedProjectRefs: bad },
      });
      expect(html).toContain('已导入「x.ledger」 · 231 行流水记录');
      expect(html).not.toContain('项目在文件里找不到');
    }
  });

  it('ignores a malformed router state instead of printing it', () => {
    const html = renderSettings({ imported: { fileName: 42, rows: '231' } });

    expect(html).not.toContain('已导入');
    expect(html).not.toContain('class="toast"');
  });
});
describe('Settings database state', () => {
  it.each([
    ['opening', '正在打开账本…', 'status'],
    ['error', '账本暂时打不开', 'alert'],
  ])('surfaces %s once and keeps the storage link', (status, message, role) => {
    pendingFixedCosts.status = status;
    try {
      const html = renderSettings();
      expect(html).toContain('href="/settings/storage"');
      expect(html).toMatch(new RegExp(`class="settings-health[^"]*" role="${role}"[^>]*>[\\s\\S]*?${message}`));
      expect(html).not.toContain('清除所有数据');
    } finally {
      pendingFixedCosts.status = 'ready';
    }
  });
});

describe('ResetConfirmSheet', () => {
  it('states the real counts, what survives and where the automatic backup goes', () => {
    const html = render(
      <ResetConfirmSheet
        counts={RESET_COUNTS}
        folderName="Books"
        busy={false}
        onConfirm={() => {}}
        onCancel={() => {}}
      />
    );

    expect(html).toContain('清除所有数据');
    expect([...html.matchAll(/<dt>(.*?)<\/dt><dd><strong class="num">(\d+)<\/strong> (.*?)<\/dd>/g)]
      .map(row => row.slice(1))).toEqual([
      ['流水记录', '5', '行'], ['账户', '7', '个'], ['分类', '13', '个'],
      ['标签', '2', '个'], ['项目', '2', '个'],
    ]);
    expect(html).toContain('转账按两行计，含已删除流水。');
    expect(html).toContain('清除后恢复初始账本，不可撤销。');
    expect(html).toContain('这一份会存到「Books」文件夹。');

    expect(html).toContain('确认清除');
    expect(html).toContain('取消');
    expect(html).toContain('sheet__danger');
    expect(html).toContain('sheet__secondary');
    expect(html).toMatch(/role="dialog"/);
    expect(html).toMatch(/aria-modal="true"/);
  });

  it('warns when the automatic backup can only go to the app cache', () => {
    const html = render(
      <ResetConfirmSheet
        counts={RESET_COUNTS}
        folderName={null}
        busy={false}
        onConfirm={() => {}}
        onCancel={() => {}}
      />
    );

    expect(html).toContain('清除前备份至应用缓存，可能被系统清理');
    expect(html).not.toContain('这一份会存到');
  });

  it('makes the scrim a cancel, so only the danger button can go forward', () => {
    const html = render(
      <ResetConfirmSheet
        counts={RESET_COUNTS}
        folderName="Books"
        busy={false}
        onConfirm={() => {}}
        onCancel={() => {}}
      />
    );

    // A plain div: tapping it can only reach onCancel, never onConfirm.
    expect(html).toContain('<div class="sheet__scrim" aria-hidden="true"></div>');
    // Exactly two buttons, and exactly one danger action.
    expect(html.match(/<button/g)).toHaveLength(2);
    expect(html.match(/sheet__danger/g)).toHaveLength(1);
  });

  it('disables both buttons while the wipe is running', () => {
    const html = render(
      <ResetConfirmSheet
        counts={RESET_COUNTS}
        folderName="Books"
        busy
        onConfirm={() => {}}
        onCancel={() => {}}
      />
    );

    expect(html.match(/<button[^>]*disabled/g)).toHaveLength(2);
  });
});
