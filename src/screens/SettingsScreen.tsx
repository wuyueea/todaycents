import { Link, useLocation } from 'react-router-dom';
import { importDoneToast } from '../backup/format';
import type { CopyLocation } from '../backup/format';
import { SettingsBackupNotice } from '../components/SettingsBackupNotice';
import { SettingsIcon } from '../components/SettingsIcon';
import { Toast, useToast } from '../components/Toast';
import { detectCandidates } from '../db/repos/fixedCosts';
import { useQuery } from '../store/useDb';
import { versionName } from '../../app-version.json';

/** Reads the before-copy location without trusting the shape of router state. */
function copyLocationFromState(value: unknown): CopyLocation | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const { kind, folderName } = value as { kind?: unknown; folderName?: unknown };
  if (kind === 'cache') return { kind: 'cache' };
  if (kind === 'none') return { kind: 'none' };
  if (kind === 'folder' && typeof folderName === 'string' && folderName.trim() !== '') {
    return { kind: 'folder', folderName: folderName.trim() };
  }
  return undefined;
}

interface BackupNotice {
  text: string;
  cachedCopyName: string | null;
}

/** The router state /settings/backup hands over after a successful import. */
function importNoticeFromState(state: unknown): BackupNotice | null {
  if (typeof state !== 'object' || state === null) return null;
  const imported = (state as { imported?: unknown }).imported;
  if (typeof imported !== 'object' || imported === null) return null;

  const { fileName, rows, clearedProjectRefs, beforeDestination, beforeFileName } = imported as {
    fileName?: unknown;
    rows?: unknown;
    clearedProjectRefs?: unknown;
    beforeDestination?: unknown;
    beforeFileName?: unknown;
  };
  if (typeof fileName !== 'string' || fileName.trim() === '') return null;
  if (typeof rows !== 'number' || !Number.isSafeInteger(rows) || rows < 0) return null;

  // Anything but a sane positive count is simply "nothing was repaired".
  const cleared =
    typeof clearedProjectRefs === 'number' &&
    Number.isSafeInteger(clearedProjectRefs) &&
    clearedProjectRefs > 0
      ? clearedProjectRefs
      : 0;

  const destination = copyLocationFromState(beforeDestination);
  const copyName = typeof beforeFileName === 'string' ? beforeFileName : undefined;
  return {
    text: importDoneToast({
      fileName,
      rows,
      clearedProjectRefs: cleared,
      beforeDestination: destination,
      beforeFileName: copyName,
    }),
    cachedCopyName: destination?.kind === 'cache' ? (copyName ?? null) : null,
  };
}

type SettingsIconName = Parameters<typeof SettingsIcon>[0]['name'];

function SettingsRow({ to, title, icon, badge }: { to: string; title: string; icon: SettingsIconName; badge?: string }) {
  return <Link className="settings-row" to={to}>
    <span className="settings-row__icon"><SettingsIcon name={icon} /></span>
    <span className="settings-row__body">
      <span className="settings-row__title">{title}</span>
      {badge && <span className="settings-row__badge">{badge}</span>}
      <span className="settings-row__chev" aria-hidden="true"><SettingsIcon name="next" /></span>
    </span>
  </Link>;
}

export default function SettingsScreen() {
  const location = useLocation();
  const notice = importNoticeFromState(location.state);
  const { toast } = useToast(notice?.cachedCopyName ? null : notice?.text ?? null);
  const pendingFixedCosts = useQuery(
    database => detectCandidates(database).then(candidates => candidates.length),
    []
  );
  const status = pendingFixedCosts.databaseStatus;
  const fixedCount = pendingFixedCosts.data ?? 0;

  return (
    <div className="settings-screen settings-screen--v1">
      <header className="settings-head">
        <h1>设置</h1>
        {status === 'opening' && <p className="settings-health" role="status">
          <span className="settings-health__spinner" aria-hidden="true" />正在打开账本…
        </p>}
        {status === 'error' && <p className="settings-health settings-health--error" role="alert">
          <SettingsIcon name="alert" />账本暂时打不开
        </p>}
      </header>

      {notice?.cachedCopyName && <SettingsBackupNotice {...notice} />}

      <section className="settings-group" aria-labelledby="settings-management">
        <h2 className="settings-group__title" id="settings-management">记账管理</h2>
        <div className="settings-card">
          <SettingsRow to="/accounts" title="账户" icon="wallet" />
          <SettingsRow to="/settings/categories" title="分类" icon="category" />
          <SettingsRow to="/settings/tags" title="标签" icon="tag" />
          <SettingsRow to="/settings/projects" title="项目" icon="folder" />
          <SettingsRow to="/settings/fixed" title="固定支出" icon="cycle"
            badge={fixedCount > 0 ? `${fixedCount} 条待确认` : undefined} />
        </div>
      </section>

      <section className="settings-group" aria-labelledby="settings-data">
        <h2 className="settings-group__title" id="settings-data">数据与备份</h2>
        <div className="settings-card">
          <SettingsRow to="/settings/backup" title="备份与恢复" icon="backup" />
          <SettingsRow to="/settings/storage" title="存储与数据" icon="storage" />
        </div>
      </section>

      <footer className="settings-footer">
        <p className="settings-footer__brand"><span>TodayCents</span></p>
        <p className="settings-footer__info">
          <span className="num">v{versionName}</span>
          <span aria-hidden="true">·</span>
          <a href="https://github.com/wuyueea/todaycents" target="_blank" rel="noopener noreferrer">
            <SettingsIcon name="github" />开源项目
          </a>
        </p>
      </footer>

      {toast !== null && <Toast text={toast} />}
    </div>
  );
}
