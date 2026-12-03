import { useRef, useState } from 'react';
import { deviceFileWriter } from '../backup/device';
import { plannedCopyNote, resetDoneToast, resetFailureText } from '../backup/format';
import { resetWithBackup } from '../backup/flow';
import { SettingsBackupNotice } from '../components/SettingsBackupNotice';
import { SettingsIcon } from '../components/SettingsIcon';
import { Sheet } from '../components/Sheet';
import { readResetCounts } from '../db/reset';
import type { ResetCounts } from '../db/reset';
import type { FolderAccess } from '../storage/folder';
import { useDb } from '../store/useDb';

const countRows = [
  ['txn', '流水记录', '行'], ['account', '账户', '个'], ['category', '分类', '个'],
  ['tag', '标签', '个'], ['project', '项目', '个'],
] as const;

export function ResetConfirmSheet({ counts, folderName, busy, onConfirm, onCancel }: {
  counts: ResetCounts;
  folderName: string | null;
  busy: boolean;
  onConfirm(): void;
  onCancel(): void;
}) {
  return <Sheet titleId="reset-confirm-title" title="清除所有数据" onClose={onCancel}
    className="storage-reset-sheet" initialFocus="first" canClose={() => !busy} scrimDismiss={!busy}>
    <dl className="storage-reset-counts">
      {countRows.map(([key, label, unit]) => <div key={key}>
        <dt>{label}</dt><dd><strong className="num">{counts[key]}</strong> {unit}</dd>
      </div>)}
    </dl>
    <div className="storage-reset-notes">
      <p>转账按两行计，含已删除流水。</p>
      <p>{folderName === null ? '清除前备份至应用缓存，可能被系统清理。' : plannedCopyNote(folderName)}</p>
      <p>清除后恢复初始账本，不可撤销。</p>
    </div>
    <div className="storage-reset-actions">
      <button className="sheet__secondary" type="button" onClick={onCancel} disabled={busy}>取消</button>
      <button className="sheet__danger" type="button" onClick={onConfirm} disabled={busy}>
        {busy ? '清除中…' : '确认清除'}
      </button>
    </div>
  </Sheet>;
}

export function StorageReset({ folder, onLedgerReset }: { folder: FolderAccess; onLedgerReset?: () => void }) {
  const { db, bump } = useDb();
  const locked = useRef(false);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<{ counts: ResetCounts; folderName: string | null } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{ text: string; cachedCopyName?: string } | null>(null);

  async function inspect() {
    if (locked.current) return;
    setError(null);
    if (db === null) {
      setError('账本未就绪，暂时不能清除数据。');
      return;
    }
    locked.current = true;
    setBusy(true);
    try {
      const [directory, counts] = await Promise.all([folder.current(), readResetCounts(db)]);
      setConfirm({ counts, folderName: directory?.name ?? null });
    } catch (reason) {
      setError(resetFailureText(reason));
    } finally {
      locked.current = false;
      setBusy(false);
    }
  }

  async function reset() {
    if (db === null || confirm === null || locked.current) return;
    locked.current = true;
    setBusy(true);
    setResult(null);
    try {
      const completed = await resetWithBackup(db, deviceFileWriter, new Date());
      onLedgerReset?.();
      bump();
      setResult({ text: resetDoneToast(completed),
        cachedCopyName: completed.beforeDestination.kind === 'cache' ? completed.beforeFileName : undefined });
    } catch (reason) {
      setError(resetFailureText(reason));
    } finally {
      setConfirm(null);
      locked.current = false;
      setBusy(false);
    }
  }

  return <>
    <section className="storage-reset-card" aria-label="清除数据">
      <button type="button" className="storage-reset-trigger" onClick={() => void inspect()} aria-disabled={busy || undefined}>
        清除所有数据<SettingsIcon name="next" />
      </button>
      <p>清除前会先备份，清除后不可撤销。</p>
      {error && <div className="storage-reset-error" role="alert"><SettingsIcon name="alert" />{error}</div>}
      {result && <SettingsBackupNotice {...result} />}
    </section>
    {confirm && <ResetConfirmSheet {...confirm} busy={busy} onConfirm={() => void reset()}
      onCancel={() => { if (!locked.current) setConfirm(null); }} />}
  </>;
}
