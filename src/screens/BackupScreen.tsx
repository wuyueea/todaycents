import { useEffect, useRef, useState } from 'react';
import type { ChangeEvent } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import type { Db } from '../db/driver';
import type { BackupMeta, ImportFailureCopy } from '../backup/format';
import {
  backupFileMeta,
  backupMetaLine,
  exportToast,
  fileSizeText,
  formatBackupTime,
  importFailureCopy,
  importSummary,
  LAST_BACKUP_LABEL,
  lastBackupTitle,
  plannedCopyNote,
  TXN_ROW_COUNT_NOTE,
} from '../backup/format';
import { confirmImport, exportBackup, exportMetaAction, prepareImport } from '../backup/flow';
import type { ExportResult, PreparedImport } from '../backup/flow';
import { countTxnRows, readBackupMeta, readRestoreMeta, recordBackupMeta } from '../backup/meta';
import type { RestoreMeta } from '../backup/meta';
import { AUTO_BEFORE_CACHE_LIMIT, cachedBackups, deviceFileWriter } from '../backup/device';
import type { CachedBackup } from '../backup/device';
import { deviceFolder } from '../storage/folder';
import { Sheet } from '../components/Sheet';
import { SettingsIcon } from '../components/SettingsIcon';
import { CachedFileList, useCachedFileFocus } from '../components/CachedFileList';
import type { CachedFileListProps } from '../components/CachedFileList';
import { ExportResultPanel } from '../components/ExportResultPanel';
import type { ExportFileNotice } from '../components/ExportResultPanel';
import { useDb, useQuery } from '../store/useDb';

/**
 * 备份与恢复: one primary action (export) and one secondary action (import).
 *
 * Export writes a folder file when one is available; otherwise it hands a
 * cache file to the system share sheet and asks whether the other app saved
 * it. Only a file that really exists — or a share the owner confirms — updates
 * app_meta, because 上次备份 is a promise, not a button press. The cache list
 * below keeps every unconfirmed share reachable. Import goes through the file
 * picker, validates before anything is written, and opens a confirmation sheet
 * with both row counts. The before-copy and the atomic replace live in flow.ts;
 * this file owns only the UI states.
 *
 * Plugins are never named here. device.ts imports them dynamically, so this
 * screen renders in Node exactly as it does on a phone.
 */
export interface BackupScreenData {
  meta: BackupMeta | null;
  restoreMeta: RestoreMeta | null;
  /** Local txn rows, compared with the file's count before confirmation. */
  localRows: number;
}

export async function loadBackupScreenData(db: Db): Promise<BackupScreenData> {
  const [meta, restoreMeta, localRows] = await Promise.all([
    readBackupMeta(db), readRestoreMeta(db), countTxnRows(db),
  ]);
  return { meta, restoreMeta, localRows };
}

/** The three bottom sheets this screen can show. */
type SheetState =
  | { kind: 'confirm'; prepared: PreparedImport; fromCache: boolean }
  | { kind: 'export-confirm'; result: ExportResult }
  | { kind: 'failure'; copy: ImportFailureCopy; fileName: string; fileMeta: string };

export interface ImportConfirmSheetProps {
  fileName: string;
  schemaVersion: number;
  fileRows: number;
  fileBytes: number;
  fileDateRange: PreparedImport['fileDateRange'];
  fileActiveAccounts: number;
  localRows: number;
  exportedAt: string;
  now: Date;
  /** The folder the before-copy will use; null means the app cache. */
  folderName: string | null;
  fromCache?: boolean;
  busy: boolean;
  onConfirm(): void;
  onCancel(): void;
}

/**
 * The last gate before a destructive import. It states the file rows, the
 * local rows and 会整体替换 in the body, then offers 覆盖并导入 (danger as
 * outline and text only) and 取消.
 */
export function ImportConfirmSheet({
  fileName,
  schemaVersion,
  fileRows,
  fileBytes,
  fileDateRange,
  fileActiveAccounts,
  localRows,
  exportedAt,
  now,
  folderName,
  fromCache = false,
  busy,
  onConfirm,
  onCancel,
}: ImportConfirmSheetProps) {
  let dateText = '无';
  if (fileDateRange !== null) {
    const { start, end } = fileDateRange;
    dateText = start === end ? start : `${start} 至 ${end}`;
  }

  return (
    <Sheet
      titleId="import-confirm-title"
      title={fromCache ? '从缓存恢复' : '从文件导入'}
      meta={<span className="sheet__version">版本 {schemaVersion}</span>}
      onClose={onCancel}
      initialFocus="last"
      canClose={() => !busy}
    >
      <div className="sheet__file">
        <div className="sheet__file-name">{fileName}</div>
        <div className="sheet__file-meta">
          {fileSizeText(fileBytes)} · {formatBackupTime(exportedAt, now)}
        </div>
        <div className="sheet__file-meta">流水日期 · {dateText}</div>
        <div className="sheet__file-meta">未归档账户 · {fileActiveAccounts} 个</div>
      </div>

      <p className="sheet__text">{importSummary({ fileRows, localRows })}</p>
      <p className="sheet__note">{TXN_ROW_COUNT_NOTE}</p>
      <p className="sheet__note">
        按下按钮之后，会先把现在的账本导出成一份备份，再覆盖。{plannedCopyNote(folderName)}
      </p>

      <button
        className="sheet__danger"
        type="button"
        onClick={onConfirm}
        disabled={busy}
      >
        {fromCache ? '覆盖并恢复' : '覆盖并导入'}
      </button>
      <button
        className="sheet__secondary"
        type="button"
        onClick={onCancel}
        disabled={busy}
      >
        取消
      </button>
    </Sheet>
  );
}

export interface ImportFailureSheetProps {
  copy: ImportFailureCopy;
  fileName?: string;
  fileMeta?: string;
  onClose(): void;
}

/**
 * 导入失败: the reason, then the plan's line that the local ledger is
 * untouched. A newer-schema file gets §7's upgrade advice verbatim.
 */
export function ImportFailureSheet({
  copy,
  fileName,
  fileMeta,
  onClose,
}: ImportFailureSheetProps) {
  return (
    <Sheet titleId="import-failure-title" title={copy.title} onClose={onClose}>
      {fileName !== undefined && (
        <div className="sheet__file">
          <div className="sheet__file-name">{fileName}</div>
          {fileMeta !== undefined && <div className="sheet__file-meta">{fileMeta}</div>}
        </div>
      )}

      <p className="sheet__text">{copy.reason}</p>
      <p className="sheet__note">{copy.advice}</p>

      <button className="sheet__secondary" type="button" onClick={onClose}>
        知道了
      </button>
    </Sheet>
  );
}

export interface ExportConfirmSheetProps {
  fileName: string;
  bytes: number;
  busy: boolean;
  onSaved(): void;
  onNotSaved(): void;
}

/**
 * The question the share sheet cannot answer. A resolved Share.share means
 * "another app took the file", not "it was saved"; only the owner knows which
 * happened. 没有保存 is the default — closing the sheet records nothing.
 */
export function ExportConfirmSheet({
  fileName,
  bytes,
  busy,
  onSaved,
  onNotSaved,
}: ExportConfirmSheetProps) {
  return (
    <Sheet
      titleId="export-confirm-title"
      title="备份文件已生成"
      onClose={onNotSaved}
      initialFocus="last"
      canClose={() => !busy}
      scrimDismiss={!busy}
    >
      <div className="sheet__file">
        <div className="sheet__file-name">{fileName}</div>
        <div className="sheet__file-meta">{fileSizeText(bytes)}</div>
      </div>

      <p className="sheet__text">文件已经交给系统分享面板。它保存好了吗？</p>
      <p className="sheet__note">
        应用无法确认目标应用是否已保存。请先在目标应用中确认文件已保存。
        只有确认保存过，才会更新「{LAST_BACKUP_LABEL}」。没有保存的话，文件还在应用缓存里，可以在下面另存。
      </p>

      <button
        className="sheet__primary"
        type="button"
        onClick={onSaved}
        disabled={busy}
      >
        已保存，记下这次备份
      </button>
      <button
        className="sheet__secondary"
        type="button"
        onClick={onNotSaved}
        disabled={busy}
      >
        没有保存
      </button>
    </Sheet>
  );
}

export function CachedBackupList(props: CachedFileListProps) {
  return (
    <CachedFileList {...props} title="应用缓存中的备份">
      <p className="backup-cache__note">
        导入/清除前的自动副本保留最近 {AUTO_BEFORE_CACHE_LIMIT} 份可用文件，旧的可用副本会自动清理；普通导出不会自动清理。
        这次打开应用后另存过的自动副本会暂时保留，清理失败时也可能超过 {AUTO_BEFORE_CACHE_LIMIT} 份。
      </p>
      <p className="backup-cache__note">
        这些文件只在应用缓存里，系统可能清理。可用的备份支持「恢复」与「另存」。另存不会更新「{LAST_BACKUP_LABEL}」。
      </p>
    </CachedFileList>
  );
}

export default function BackupScreen() {
  const { db, bump } = useDb();
  const navigate = useNavigate();
  const location = useLocation();
  const cachedCopyName = (location.state as { cachedCopyName?: unknown } | null)?.cachedCopyName;
  const highlightedName = typeof cachedCopyName === 'string' ? cachedCopyName : undefined;
  const query = useQuery<BackupScreenData>(loadBackupScreenData, []);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [sheet, setSheet] = useState<SheetState | null>(null);
  const [folderName, setFolderName] = useState<string | null>(null);
  const [cached, setCached] = useState<CachedBackup[] | null>(null);
  const [exportResult, setExportResult] = useState<ExportFileNotice | null>(null);
  const cacheFocus = useCachedFileFocus(cachedBackups.list, setCached);
  const fileInput = useRef<HTMLInputElement>(null);

  // The import/reset sheets state where the automatic copy will go before the
  // owner commits. An unavailable folder is not an error; it is the cache path.
  useEffect(() => {
    let alive = true;
    deviceFolder.current().then(
      (folder) => {
        if (alive) setFolderName(folder?.name ?? null);
      },
      () => {
        if (alive) setFolderName(null);
      }
    );
    return () => {
      alive = false;
    };
  }, []);

  // Shares that were cancelled or never confirmed leave a real file in the
  // cache; list them so the owner can still get it out.
  useEffect(() => {
    let alive = true;
    cachedBackups.list().then(
      (files) => {
        if (alive) setCached(files);
      },
      () => {
        if (alive) setCached([]);
      }
    );
    return () => {
      alive = false;
    };
  }, []);

  const refreshCache = () => {
    cachedBackups.list().then(setCached, () => setCached([]));
  };

  const showCachedExport = (fileName: string, text: string) => {
    setExportResult({ kind: 'cache', fileName, text });
  };

  const data = query.data;
  const now = new Date();
  const lastTitle =
    query.error !== null
      ? '读取失败'
      : data === null
        ? '正在读取…'
        : lastBackupTitle(data.meta, now);
  const metaLine = data?.meta ? backupMetaLine(data.meta) : null;
  const disabled = db === null || busy;

  const handleExport = async () => {
    if (db === null || busy) return;
    setBusy(true);
    setStatus(null);
    setNotice(null);
    setExportResult(null);
    cacheFocus.clear();
    try {
      const result = await exportBackup(db, deviceFileWriter, new Date());
      refreshCache();

      const { destination, fileName } = result;
      const action = exportMetaAction(destination);
      if (action === 'none') {
        showCachedExport(fileName, `已取消导出「${fileName}」，没有记录这次备份。`);
        return;
      }

      // A share only handed the file to another app. Ask before promising
      // that a backup exists; 没有保存 records nothing.
      if (action === 'ask') {
        showCachedExport(fileName, `「${fileName}」已交给系统分享，请在目标应用确认是否保存。`);
        setSheet({ kind: 'export-confirm', result });
        return;
      }

      if (destination.kind === 'folder') {
        const text = exportToast({ ...result, folderName: destination.folderName });
        setExportResult({ ...destination, text });
      } else {
        setExportResult({ kind: 'download', text: exportToast(result) });
      }

      try {
        await recordBackupMeta(db, result.meta);
      } catch (reason) {
        setStatus(
          `文件已生成，但没能记下这次备份：${
            reason instanceof Error ? reason.message : String(reason)
          }`
        );
        return;
      }

      // app_meta changed; refresh the last-backup block without leaving.
      bump();
    } catch (reason) {
      setStatus(`导出失败：${reason instanceof Error ? reason.message : String(reason)}`);
    } finally {
      setBusy(false);
    }
  };

  const handleExportSaved = async () => {
    if (db === null || sheet?.kind !== 'export-confirm' || busy) return;
    const { result } = sheet;
    // Belt and braces: the button is 已保存, but only a share that was really
    // confirmed may become 上次备份.
    if (exportMetaAction(result.destination, true) !== 'record') {
      setSheet(null);
      return;
    }
    setBusy(true);
    try {
      await recordBackupMeta(db, result.meta);
      setSheet(null);
      bump();
      showCachedExport(result.fileName, exportToast({ ...result, recorded: true }));
    } catch (reason) {
      setSheet(null);
      setStatus(
        `文件已生成，但没能记下这次备份：${
          reason instanceof Error ? reason.message : String(reason)
        }`
      );
    } finally {
      setBusy(false);
    }
  };

  const handleExportNotSaved = () => {
    if (busy || sheet?.kind !== 'export-confirm') return;
    const { fileName } = sheet.result;
    setSheet(null);
    showCachedExport(fileName, `「${fileName}」已交给系统分享，没有记录这次备份。`);
  };

  const handleShareCached = async (file: CachedBackup) => {
    if (busy) return;
    setBusy(true);
    setStatus(null);
    setNotice(null);
    try {
      const outcome = await cachedBackups.share(file.name);
      if (outcome === 'canceled') {
        setNotice('已取消分享，文件还在应用缓存里。');
      } else {
        setNotice(`已把「${file.name}」交给分享面板，不代表已保存；请在目标应用中确认。没有更新「${LAST_BACKUP_LABEL}」。`);
      }
    } catch (reason) {
      refreshCache();
      setStatus(`分享失败：${reason instanceof Error ? reason.message : String(reason)}`);
    } finally {
      setBusy(false);
    }
  };

  const openPicker = () => {
    if (db === null || busy) return;
    setStatus(null);
    fileInput.current?.click();
  };

  const openImport = async (
    fileName: string,
    fileBytes: number,
    readText: () => Promise<string>,
    fromCache = false
  ) => {
    if (db === null || busy) return;
    setBusy(true);
    setStatus(null);
    setNotice(null);
    try {
      const prepared = await prepareImport(db, await readText(), fileName, fileBytes);
      setSheet({ kind: 'confirm', prepared, fromCache });
    } catch (reason) {
      if (fromCache) refreshCache();
      setSheet({
        kind: 'failure',
        copy: importFailureCopy(reason),
        fileName,
        fileMeta: fileSizeText(fileBytes),
      });
    } finally {
      setBusy(false);
    }
  };

  const handleFile = (event: ChangeEvent<HTMLInputElement>) => {
    const input = event.currentTarget;
    const file = input.files?.[0] ?? null;
    // Clear first, so picking the same file again still fires onChange.
    input.value = '';
    if (file !== null) void openImport(file.name, file.size, () => file.text());
  };

  const handleRestoreCached = (file: CachedBackup) => {
    void openImport(file.name, file.bytes, () => cachedBackups.read(file.name), true);
  };

  const closeSheet = () => {
    if (busy) return;
    setSheet(null);
  };

  const handleConfirm = async () => {
    if (db === null || sheet?.kind !== 'confirm' || busy) return;
    const { prepared } = sheet;
    setBusy(true);
    try {
      const result = await confirmImport(db, prepared, deviceFileWriter, new Date());
      bump();
      navigate('/settings', {
        replace: true,
        state: {
          imported: {
            fileName: result.fileName,
            rows: result.rows,
            clearedProjectRefs: result.clearedProjectRefs,
            beforeDestination: result.beforeDestination,
            beforeFileName: result.beforeFileName,
          },
        },
      });
    } catch (reason) {
      setSheet({
        kind: 'failure',
        copy: importFailureCopy(reason),
        fileName: prepared.fileName,
        fileMeta: backupFileMeta(prepared.fileRows, prepared.fileBytes),
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="backup-screen backup-screen--v1">
      <header className="settings-header">
        <Link className="add-back" to="/settings" aria-label="返回设置">
          <SettingsIcon name="back" />
        </Link>
        <h1>备份与恢复</h1>
      </header>

      <section className="backup-state backup-state--confirmed" aria-label={LAST_BACKUP_LABEL}>
        <span className="settings-row__icon"><SettingsIcon name="backup" /></span>
        <div>
        <p className="backup-state__label">{LAST_BACKUP_LABEL}</p>
        <p className="backup-state__value">{lastTitle}</p>
        {metaLine !== null && (
          <>
            <p className="backup-state__meta">{metaLine}</p>
            <p className="backup-state__meta">{TXN_ROW_COUNT_NOTE}</p>
          </>
        )}
        </div>
      </section>

      {data?.restoreMeta && (
        <section className="backup-state" aria-label="最近一次恢复">
          <p className="backup-state__label">最近一次恢复</p>
          <p className="backup-state__value">{formatBackupTime(data.restoreMeta.restoredAt, now)}</p>
          <p className="backup-state__meta">源文件生成时间 · {formatBackupTime(data.restoreMeta.sourceExportedAt, now)}</p>
        </section>
      )}

      <div className="backup-actions">
        <section className="backup-action-card">
          <h2>导出备份</h2>
          <p>生成 .ledger 文件，可保存到本机或通过系统分享。</p>
          <button
            className="backup-button backup-button--primary"
            type="button"
            onClick={handleExport}
            disabled={disabled}
          >
            导出到文件
          </button>
          {exportResult !== null && (
            <ExportResultPanel
              result={exportResult}
              cachedFiles={cached ?? []}
              onViewCached={cacheFocus.locate}
              busy={busy}
            />
          )}
        </section>

        <section className="backup-action-card">
          <h2>从文件恢复</h2>
          <p>确认后会整体替换当前账本，导入前会先备份。</p>
          <button
            className="backup-button backup-button--secondary"
            type="button"
            onClick={openPicker}
            disabled={disabled}
          >
            从文件导入
          </button>
        </section>
        {/*
          .ledger is not a registered
          MIME type on Android, so application/octet-stream is listed as well;
          without it some file managers grey out the app's own export.
        */}
        <input
          ref={fileInput}
          className="backup-file-input"
          type="file"
          accept=".ledger,.json,text/plain,application/json,application/octet-stream"
          hidden
          aria-label="选择备份文件"
          onChange={handleFile}
        />
      </div>

      {status !== null && (
        <p className="backup-note backup-note--error" role="alert">
          {status}
        </p>
      )}

      {notice !== null && (
        <p className="backup-note" role="status">
          {notice}
        </p>
      )}

      {highlightedName !== undefined && cached !== null && !cached.some(file => file.name === highlightedName) && (
        <p className="backup-note" role="status">
          无法查看「{highlightedName}」。应用缓存里的文件可能已被系统清理。
        </p>
      )}
      <CachedBackupList
        files={cached ?? []}
        now={now}
        busy={busy}
        onShare={handleShareCached}
        onRestore={db === null ? undefined : handleRestoreCached}
        highlightedName={highlightedName}
        focusRequest={cacheFocus.focusRequest}
      />

      {sheet?.kind === 'confirm' && (
        <ImportConfirmSheet
          fileName={sheet.prepared.fileName}
          schemaVersion={sheet.prepared.file.schemaVersion}
          fileRows={sheet.prepared.fileRows}
          fileBytes={sheet.prepared.fileBytes}
          fileDateRange={sheet.prepared.fileDateRange}
          fileActiveAccounts={sheet.prepared.fileActiveAccounts}
          localRows={sheet.prepared.localRows}
          exportedAt={sheet.prepared.exportedAt}
          now={now}
          folderName={folderName}
          fromCache={sheet.fromCache}
          busy={busy}
          onConfirm={handleConfirm}
          onCancel={closeSheet}
        />
      )}

      {sheet?.kind === 'export-confirm' && (
        <ExportConfirmSheet
          fileName={sheet.result.fileName}
          bytes={sheet.result.bytes}
          busy={busy}
          onSaved={handleExportSaved}
          onNotSaved={handleExportNotSaved}
        />
      )}

      {sheet?.kind === 'failure' && (
        <ImportFailureSheet
          copy={sheet.copy}
          fileName={sheet.fileName}
          fileMeta={sheet.fileMeta}
          onClose={closeSheet}
        />
      )}
    </div>
  );
}
