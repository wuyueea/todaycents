import { StatementStateIcon } from '../components/StatementStateIcon';
import { TxnList } from '../components/TxnList';
import { useRestoreTxnEditScroll } from '../components/TxnEditNavigation';
import type { TxnEditOrigin } from '../components/TxnEditNavigation';
import { formatCentsDisplay } from '../components/AmountText';
import { useQuery } from '../store/useDb';
import { useToday } from '../store/useToday';
import { listTxnsByMonth } from '../db/repos/txns';
import type { TxnRow } from '../db/repos/txns';
import type { Db } from '../db/driver';
import { formatMonthDay, monthKeyOf } from '../domain/date';
import { addCashFlow } from '../domain/cashFlow';

/**
 * 今天: a plain list of the movements recorded on the local day.
 *
 * The header shows the day's spending and income. The rows share one white card, each row
 * carrying a rounded category mark, the category/note line and the signed
 * amount. Either leg opens the same transfer editor and deletes the pair.
 */

/** Everything the screen renders from, loaded as one snapshot. */
export interface TodayData {
  /** The local day this snapshot describes. */
  date: string;
  /** Live movements recorded on that day, newest first (repository order). */
  rows: TxnRow[];
}

/**
 * Keeps exactly the live rows recorded on one day, preserving their order.
 *
 * listTxnsByMonth already returns live rows of one month newest first, but the
 * filter is repeated here so a hand-built list cannot render another day or a
 * soft-deleted row. Rows inside the day keep the repository's created_at order,
 * which is the order the user recorded them in.
 */
export function todayRows(rows: readonly TxnRow[], dateISO: string): TxnRow[] {
  return rows.filter(row => row.deletedAt === null && row.occurredDate === dateISO);
}

// The pair ordering is shared with 流水: see components/txnOrder.
export { orderTransferLegs } from '../components/txnOrder';

/** The screen's one query: the month row set, narrowed to this day. */
export async function loadTodayData(db: Db, dateISO: string): Promise<TodayData> {
  const monthRows = await listTxnsByMonth(db, monthKeyOf(dateISO));
  return { date: dateISO, rows: todayRows(monthRows, dateISO) };
}

const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'] as const;

/** The local weekday of a calendar day, without a UTC round trip. */
export function weekdayOf(dateISO: string): string {
  const [year, month, day] = dateISO.split('-').map(Number);
  return WEEKDAYS[new Date(year, month - 1, day).getDay()];
}

function TodayWaiting({ opening }: { opening: boolean }) {
  return (
    <div className="today-state-card today-state-card--waiting">
      <p className="today-waiting" role="status">
        <span className="today-loading-ring" aria-hidden="true" />
        {opening ? '正在打开账本…' : '正在加载今天的记录…'}
      </p>
      <div aria-hidden="true">
        {[0, 1, 2].map(row => (
          <div className="today-skeleton-row" key={row}>
            <span className="today-skeleton-icon" />
            <span className="today-skeleton-text">
              <span />
              <span />
            </span>
            <span className="today-skeleton-amount" />
          </div>
        ))}
      </div>
    </div>
  );
}

function TodayNotice({ kind }: { kind: 'empty' | 'open-error' | 'query-error' }) {
  const empty = kind === 'empty';
  const title = empty ? '今天还没有一笔'
    : kind === 'open-error' ? '账本暂时打不开' : '今天的记录暂时打不开';
  const message = empty ? '点下面的 +，第一笔会落在这里。'
    : kind === 'open-error' ? '请重新打开应用后再试。' : '查询今天的记录时出现问题，请稍后重试。';
  return (
    <div className="today-state-card today-state-card--notice" role={empty ? undefined : 'alert'}>
      <StatementStateIcon empty={empty} className="today-notice-icon" />
      <h2>{title}</h2>
      <p>{message}</p>
      {empty && (
        <div className="today-ghost" aria-hidden="true">
          <span />
          <span />
          <span />
        </div>
      )}
    </div>
  );
}

function TodaySummary({ data, failed }: { data: TodayData | null; failed: boolean }) {
  const totals = { expenseCents: 0, incomeCents: 0 };
  for (const row of data?.rows ?? []) addCashFlow(totals, row);
  const state = data === null ? (failed ? 'error' : 'waiting')
    : data.rows.length === 0 ? 'empty' : 'ready';

  return (
    <div className="today-summary" data-state={state} role="group" aria-label="当天收支">
      <div className="today-summary__items">
        <span className="today-summary__amount">
          <span className="today-summary__label">出</span>{' '}
          <span className="num">{data ? formatCentsDisplay(totals.expenseCents) : '—'}</span>
        </span>
        <span className="today-summary__amount today-summary__amount--income">
          <span className="today-summary__label">入</span>{' '}
          <span className="num">{data ? formatCentsDisplay(totals.incomeCents) : '—'}</span>
        </span>
      </div>
    </div>
  );
}

export default function TodayScreen({ editReturn = null }: { editReturn?: TxnEditOrigin | null }) {
  const today = useToday();
  const query = useQuery<TodayData>(database => loadTodayData(database, today), [], today);
  const data = query.data?.date === today ? query.data : null;
  useRestoreTxnEditScroll(editReturn, data !== null && !query.loading);

  const currentNotice = query.databaseStatus === 'error' ? 'open-error' : 'query-error';

  return (
    <div className="today-screen">
      <header className="today-header">
        <h1>今天</h1>
        <time dateTime={today}>
          {formatMonthDay(today)}
          <span className="sr-only"> {weekdayOf(today)}</span>
        </time>
        <TodaySummary data={data} failed={query.error !== null} />
      </header>
      {data === null ? (
        query.error
          ? <TodayNotice kind={currentNotice} />
          : <TodayWaiting opening={query.databaseStatus === 'opening'} />
      ) : data.rows.length === 0 ? (
        <TodayNotice kind="empty" />
      ) : (
        <TxnList rows={data.rows} />
      )}
    </div>
  );
}
