import { Link } from 'react-router-dom';

export function SettingsBackupNotice({ text, cachedCopyName }: { text: string; cachedCopyName?: string | null }) {
  return <div className="settings-backup-result">
    <p className="settings-note" role="status">{text}</p>
    {cachedCopyName && <Link className="settings-backup-result__link" to="/settings/backup" state={{ cachedCopyName }}>
      查看自动副本
    </Link>}
  </div>;
}
