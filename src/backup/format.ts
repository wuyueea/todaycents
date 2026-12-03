/**
 * The copy and formatting the backup screens share.
 *
 * Everything here is pure: no database, no device, no clock of its own (the
 * caller passes "now"). That keeps the exact 文案 unit-testable and keeps the
 * screens free of date arithmetic.
 *
 * The copy follows the backup and restore workflow.
 */
import { BackupSchemaTooNewError } from '../db/backup';
import type { ResetCounts } from '../db/reset';

/** What app_meta remembers about the last successful export. */
export interface BackupMeta {
  /** ISO-8601 instant, stored verbatim and formatted in local time. */
  at: string;
  /** Transaction rows in that backup, including both transfer legs and soft deletions. */
  rows: number;
  /** Size of the serialised JSON, in bytes. */
  bytes: number;
}

export const LAST_BACKUP_LABEL = '最近一次确认备份';
export const TXN_ROW_COUNT_NOTE = '每笔转账的转出和转入各计 1 行，已删除的流水也计入。';
const NO_CONFIRMED_BACKUP = '还没有确认保存的备份';

const UNTOUCHED = '本机的账一笔没动。';

/** §7 导入失败补充, verbatim. */
const UPGRADE_ADVICE =
  '升级 App 之后再导入，或者用导出它的那台设备重新导一份。本机的账一笔没动。';

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

/** YYYYMMDD in local wall-clock time, as the file name requires. */
function dateStamp(date: Date): string {
  return `${date.getFullYear()}${pad2(date.getMonth() + 1)}${pad2(date.getDate())}`;
}

/** HHmmss in local wall-clock time, so two exports in one minute never collide. */
function timeStamp(date: Date): string {
  return `${pad2(date.getHours())}${pad2(date.getMinutes())}${pad2(date.getSeconds())}`;
}

/** 记账本-YYYYMMDD-HHmmss.ledger — local time, never the UTC day. */
export function backupFileName(date: Date): string {
  return `记账本-${dateStamp(date)}-${timeStamp(date)}.ledger`;
}

/**
 * The automatic pre-import copy. It keeps the .ledger extension so the same
 * file can be imported again, and carries the before marker §4.1 asks for.
 */
export function beforeBackupFileName(date: Date): string {
  return `记账本-${dateStamp(date)}-${timeStamp(date)}-before.ledger`;
}

/**
 * Human-readable byte count. A ledger is small, so KB is the unit that matters
 * (46 KB in the prototype); MB only appears if a file actually grows that big.
 */
export function fileSizeText(bytes: number): string {
  if (!Number.isSafeInteger(bytes) || bytes < 0) {
    throw new RangeError(`fileSizeText expects a non-negative integer, received ${bytes}`);
  }
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** UTF-8 byte length, not JavaScript code-unit length (Chinese is 3 bytes). */
export function utf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

/** Local calendar key, used to tell 今天 / 昨天 apart across DST and offsets. */
function dayKey(date: Date): string {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

function clock(date: Date): string {
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

/**
 * The time shown in the backup summaries: 刚刚 / 今天 22:14 / 昨天 22:14 / 10月20日 22:14,
 * and the year too when the backup is from an earlier year.
 */
export function formatBackupTime(value: string | null, now: Date): string {
  if (value === null || value.trim() === '') return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '时间未知';

  if (dayKey(date) === dayKey(now)) {
    const ageMs = now.getTime() - date.getTime();
    if (ageMs >= 0 && ageMs < 60_000) return '刚刚';
    return `今天 ${clock(date)}`;
  }

  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  if (dayKey(date) === dayKey(yesterday)) return `昨天 ${clock(date)}`;

  const monthDay = `${date.getMonth() + 1}月${date.getDate()}日`;
  if (date.getFullYear() === now.getFullYear()) return `${monthDay} ${clock(date)}`;
  return `${date.getFullYear()}年${monthDay} ${clock(date)}`;
}

/** The large value under 最近一次确认备份. */
export function lastBackupTitle(meta: BackupMeta | null, now: Date): string {
  return meta === null ? NO_CONFIRMED_BACKUP : formatBackupTime(meta.at, now);
}

/** The settings row's quiet second line (§4.7: every row carries its state). */
export function settingsBackupLine(meta: BackupMeta | null, now: Date): string {
  return meta === null ? NO_CONFIRMED_BACKUP : `${LAST_BACKUP_LABEL} · ${formatBackupTime(meta.at, now)}`;
}

function txnRowsText(rows: number): string {
  return `${rows} 行流水记录`;
}

export function backupMetaLine(meta: BackupMeta): string {
  return backupFileMeta(meta.rows, meta.bytes);
}

export function backupFileMeta(rows: number, bytes: number): string {
  return `${txnRowsText(rows)} · ${fileSizeText(bytes)}`;
}

/**
 * Where the automatic before-copy is about to go, stated before the owner
 * confirms. A null folder is not hidden: the cache is real, but the system may
 * clear it, and saying so is the whole point of the second sentence.
 */
export function plannedCopyNote(folderName: string | null): string {
  return folderName === null
    ? '还没有可写的文件夹，这一份只会放进应用缓存，系统可能清理；要留住它，请先到「设置 › 存储与数据」允许访问。'
    : `这一份会存到「${folderName}」文件夹。`;
}

/** The three places a before-copy can land, as the toast names them. */
export type CopyLocation =
  | { kind: 'folder'; folderName: string }
  | { kind: 'cache' }
  | { kind: 'none' };

/** Where a before-copy actually went, after the fact. */
export function copyLocationNote(location: CopyLocation): string {
  switch (location.kind) {
    case 'folder':
      return `在「${location.folderName}」文件夹`;
    case 'cache':
      return '在应用缓存，系统可能清理';
    default:
      return '这次没有写备份文件';
  }
}

/**
 * Export success toast; it names the file and its size, never a fake location.
 * A folder write can say 已保存到 because the file is really there; a share is
 * only 已导出 until the owner confirms the other app kept it.
 */
export function exportToast(result: {
  fileName: string;
  bytes: number;
  folderName?: string;
  /** The owner confirmed the share was saved, so 上次备份 was just updated. */
  recorded?: boolean;
}): string {
  const size = fileSizeText(result.bytes);
  if (result.folderName !== undefined) {
    return `已保存到「${result.folderName}」 · ${result.fileName} · ${size}`;
  }
  return result.recorded === true
    ? `已按你的确认记下这次备份 · 「${result.fileName}」 · ${size}`
    : `已导出「${result.fileName}」 · ${size}`;
}

/**
 * Import success toast, shown on 设置 after the sheet closes.
 *
 * The repaired project links ride along as a second clause: an import that
 * dropped dead ids is still a success, but the owner deserves to know their
 * rows changed shape on the way in.
 */
export function importDoneToast(result: {
  fileName: string;
  rows: number;
  clearedProjectRefs?: number;
  /**
   * Where the automatic before-copy actually went.
   */
  beforeDestination?: CopyLocation;
  beforeFileName?: string;
}): string {
  const line = `已导入「${result.fileName}」 · ${txnRowsText(result.rows)}`;
  const cleared = result.clearedProjectRefs ?? 0;
  const imported = cleared > 0 ? `${line}；${cleared} 笔流水的项目在文件里找不到，已清空` : line;
  const destination = result.beforeDestination;
  if (destination === undefined) return imported;
  if (result.beforeFileName && destination.kind !== 'none') {
    return `${imported} · 导入前的备份「${result.beforeFileName}」${copyLocationNote(destination)}`;
  }
  if (destination.kind === 'folder') return imported;
  return `${imported} · 导入前的备份${copyLocationNote(destination)}`;
}

/**
 * The confirmation body: file rows, local rows, and the fact that this is a
 * replacement rather than a merge. "会整体替换" is deliberately literal.
 */
export function importSummary(result: { fileRows: number; localRows: number }): string {
  return (
    `本机现在有 ${txnRowsText(result.localRows)}，备份文件有 ${txnRowsText(result.fileRows)}。` +
    '导入后会整体替换本机的账——当前的记录不保留，也不能撤销。'
  );
}

/** Everything the failure sheet shows, split so the advice can stay verbatim. */
export interface ImportFailureCopy {
  title: '导入失败';
  reason: string;
  advice: string;
}

/**
 * Turns any parse/restore rejection into the failure sheet's copy.
 *
 * A newer schema is the one case with actionable advice (§7's upgrade line).
 * Every other failure still ends with the promise the plan requires; the
 * codec's own messages already end that way, so the duplicate sentence is
 * stripped before the advice is appended.
 */
export function importFailureCopy(error: unknown): ImportFailureCopy {
  const raw = error instanceof Error ? error.message : String(error);
  const reason = raw.trim().replace(/本机的账一笔没动。$/, '').trim();
  const isTooNew = error instanceof BackupSchemaTooNewError;
  return {
    title: '导入失败',
    reason: reason === '' ? '这个文件读不了。' : reason,
    advice: isTooNew ? UPGRADE_ADVICE : UNTOUCHED,
  };
}

/**
 * What 清除所有数据 takes away, count by count. Every number is a row the wipe
 * removes (archived rows included; the system 未分类 row excluded because it
 * comes straight back), so the sheet says what will actually happen rather
 * than what the pickers happen to show.
 */
export function resetSummary(counts: ResetCounts): string {
  return (
    `将删除 ${txnRowsText(counts.txn)}、${counts.account} 个账户、${counts.category} 个分类、` +
    `${counts.tag} 个标签、${counts.project} 个项目。`
  );
}

/**
 * Reset success toast. It names the automatic before-copy, because that file
 * is the only way back — the reset itself is not undoable.
 */
export function resetDoneToast(result: {
  beforeFileName: string;
  beforeDestination?: CopyLocation;
}): string {
  const line = `已清除所有数据 · 备份「${result.beforeFileName}」`;
  return result.beforeDestination === undefined
    ? line
    : `${line} · ${copyLocationNote(result.beforeDestination)}`;
}

/**
 * Reset failure line: the reason, then the same promise the import failures
 * make. It is true for every path — a failed backup copy never reaches the
 * delete, and a failed delete rolls back its transaction.
 */
export function resetFailureText(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  const reason = raw.trim().replace(/。$/, '');
  return `清除失败：${reason === '' ? '原因未知' : reason}。${UNTOUCHED}`;
}

