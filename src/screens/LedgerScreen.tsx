import { useEffect, useRef, useState } from 'react';
import { formatCentsDisplay } from '../components/AmountText';
import { LedgerCalendar } from '../components/LedgerCalendar';
import { StatementStateIcon } from '../components/StatementStateIcon';
import { TOAST_MS } from '../components/Toast';
import { TxnList } from '../components/TxnList';
import { useRestoreTxnEditScroll } from '../components/TxnEditNavigation';
import type { TxnEditOrigin } from '../components/TxnEditNavigation';
import { countMovements } from '../components/txnOrder';
import { useQuery } from '../store/useDb';
import { useToday } from '../store/useToday';
import { listTxnsByMonth } from '../db/repos/txns';
import type { TxnRow } from '../db/repos/txns';
import type { Db } from '../db/driver';
import { addCashFlow } from '../domain/cashFlow';
import type { CashFlowTotals } from '../domain/cashFlow';
import {
  daysBetweenISO,
  formatMonthDay,
  formatMonthLabel,
  monthKeyOf,
  monthRange,
  shiftMonthKey,
  weekdayIndex,
} from '../domain/date';

/**
 * 流水: the month's rows as one card per day, with a day-bar navigation strip.
 *
 * The list is listTxnsByMonth — live rows of the selected month, newest day
 * first. The month totals, day totals and bars use this same snapshot and the
 * shared cash-flow rules. A soft-deleted row leaves the list and the totals
 * together after the write.
 *
 * A transfer arrives as two legs, one negative and one positive. The display
 * keeps the pair together with the out leg first, and neither leg may be
 * edited or deleted on its own. Adjustments are readable and editable but count in
 * neither 出 nor 入.
 */

/** Everything the ledger renders from, loaded as one snapshot. */
export interface LedgerData {
  /** The month these rows and totals describe (YYYY-MM). */
  monthKey: string;
  /** Live rows of the month, repository order (newest day first). */
  rows: TxnRow[];
  /** Spending in positive integer cents. */
  expenseCents: number;
  /** Earning in positive integer cents. */
  incomeCents: number;
}

/** One date card: its rows and that day's own 出/入 totals. */
export interface LedgerDayGroup extends CashFlowTotals {
  date: string;
  rows: TxnRow[];
}

/**
 * Groups the month's rows by day, newest day first.
 *
 * listTxnsByMonth already sorts by date, but this helper sorts a copy so a
 * hand-built list cannot render out of order. Array.prototype.sort is stable,
 * so rows inside one day keep the repository's created_at order. Soft-deleted
 * rows are ignored entirely, because the day totals must reconcile with
 * monthSummary even if a caller hands over a row the repository would hide.
 *
 * Day totals use the same rules as monthSummary: an expense contributes its
 * magnitude and an income its amount; transfers and adjustments contribute
 * nothing. No arithmetic here involves floating point.
 */
export function groupTxnsByDate(rows: readonly TxnRow[]): LedgerDayGroup[] {
  const sorted = [...rows].sort((a, b) => {
    if (a.occurredDate < b.occurredDate) return 1;
    if (a.occurredDate > b.occurredDate) return -1;
    return 0;
  });

  const groups: LedgerDayGroup[] = [];
  for (const row of sorted) {
    if (row.deletedAt !== null) continue;

    const current = groups[groups.length - 1];
    if (current !== undefined && current.date === row.occurredDate) {
      current.rows.push(row);
    } else {
      groups.push({
        date: row.occurredDate,
        rows: [row],
        expenseCents: 0,
        incomeCents: 0,
      });
    }

    addCashFlow(groups[groups.length - 1]!, row);
  }
  return groups;
}

const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'] as const;

/**
 * A card heading: "10月21日 今天", "10月20日 昨天", otherwise the weekday.
 *
 * Only today and yesterday get a relative word; every other day is named by
 * its weekday, so a long month does not turn into a wall of numbers. The
 * comparison is calendar arithmetic, not elapsed hours, and works across a
 * month or year boundary.
 */
export function ledgerDayLabel(dateISO: string, todayISO: string): string {
  const day = formatMonthDay(dateISO);
  if (dateISO === todayISO) return `${day} 今天`;
  if (daysBetweenISO(dateISO, todayISO) === 1) return `${day} 昨天`;
  const weekday = WEEKDAYS[weekdayIndex(dateISO)];
  return `${day} ${weekday}`;
}

/** One bar in the month strip: every calendar day, not only days with rows. */
export interface LedgerDayBar {
  date: string;
  /** Day of month, 1-based. */
  day: number;
  /** Positive integer cents spent that day; 0 when none. */
  expenseCents: number;
  /** True for a day after today; drawn blank and not clickable. */
  isFuture: boolean;
  /** True for the local today. */
  isToday: boolean;
  /** True when the day carries any live row (including transfers). */
  hasRows: boolean;
  incomeCount: number;
  transferCount: number;
  adjustmentCount: number;
}

/**
 * Builds the month's day bars from the same groups the list renders.
 *
 * Only spending affects the height. The other movement counts describe
 * which records an enabled bar opens.
 */
export function dailyExpenseBars(
  groups: readonly LedgerDayGroup[],
  monthKey: string,
  todayISO: string
): LedgerDayBar[] {
  const days = Number(monthRange(monthKey).end.slice(-2));
  const byDate = new Map(groups.map(group => [group.date, group]));

  const bars: LedgerDayBar[] = [];
  for (let day = 1; day <= days; day += 1) {
    const date = `${monthKey}-${String(day).padStart(2, '0')}`;
    const group = byDate.get(date);
    const rows = group?.rows ?? [];
    bars.push({
      date,
      day,
      expenseCents: group?.expenseCents ?? 0,
      isFuture: date > todayISO,
      isToday: date === todayISO,
      hasRows: rows.length > 0,
      incomeCount: rows.filter(row => row.direction === 'income').length,
      transferCount: countMovements(rows.filter(row => row.direction === 'transfer')),
      adjustmentCount: rows.filter(row => row.direction === 'adjust').length,
    });
  }
  return bars;
}

function ledgerBarLabel(bar: LedgerDayBar): string {
  const date = formatMonthDay(bar.date);
  if (bar.isFuture) return `${date} 未来日期`;
  if (!bar.hasRows) return `${date} 无流水`;

  const contents: string[] = [];
  if (bar.incomeCount > 0) contents.push(`${bar.incomeCount} 笔收入`);
  if (bar.transferCount > 0) contents.push(`${bar.transferCount} 笔转账`);
  if (bar.adjustmentCount > 0) contents.push(`${bar.adjustmentCount} 笔调整`);
  const spending = bar.expenseCents > 0 ? `支出 ${formatCentsDisplay(bar.expenseCents)} 元` : '无支出';
  return contents.length > 0
    ? `${date} ${spending}，有 ${contents.join('、')}`
    : `${date} ${spending}`;
}

/** A bar's height in px: square-root scale, with a 2px floor. */
export function barHeightPx(cents: number, maxCents: number): number {
  if (cents <= 0) return 2;
  return Math.max(2, Math.round(Math.sqrt(cents / Math.max(1, maxCents)) * 64));
}

/** Read the ledger once so a concurrent write cannot split the list and totals. */
export async function loadLedgerData(db: Db, monthKey: string): Promise<LedgerData> {
  const rows = await listTxnsByMonth(db, monthKey);
  const totals = { expenseCents: 0, incomeCents: 0 };
  for (const row of rows) addCashFlow(totals, row);
  return { monthKey, rows, ...totals };
}

/** The month's day bars, as a strip above the cards. */
function LedgerBars({
  bars,
  onJump,
}: {
  bars: readonly LedgerDayBar[];
  onJump: (date: string) => void;
}) {
  const maxCents = bars.reduce(
    (max, bar) => (bar.isFuture ? max : Math.max(max, bar.expenseCents)),
    0
  );

  return (
    <div className="ledger-bars">
      <div className="ledger-bars__plot">
        {bars.map(bar => {
          const height = bar.isFuture ? 2 : barHeightPx(bar.expenseCents, maxCents);
          return (
            <button
              key={bar.date}
              type="button"
              className={[
                'ledger-bars__bar',
                bar.expenseCents > 0 ? 'is-spent' : '',
                bar.isToday ? 'is-today' : '',
                bar.isFuture ? 'is-future' : '',
              ]
                .filter(Boolean)
                .join(' ')}
              data-bar-date={bar.date}
              aria-label={ledgerBarLabel(bar)}
              disabled={bar.isFuture || !bar.hasRows}
              onClick={() => onJump(bar.date)}
            >
              <span
                className="ledger-bars__fill"
                style={{ height: `${height}px` }}
                aria-hidden="true"
              />
            </button>
          );
        })}
      </div>
      <div className="ledger-bars__axis" aria-hidden="true">
        <span>1</span>
        <span>每天支出，点柱跳到当天</span>
        <span>{bars.length}</span>
      </div>
    </div>
  );
}

function scrollToLedgerDay(date: string, behavior: ScrollBehavior) {
  const target = document.getElementById(`ledger-day-${date}`);
  if (target === null) return;
  target.querySelector('h2')?.focus({ preventScroll: true });
  // Keep the day heading below the translucent Android status bar.
  const inset = document.querySelector('.status-veil')?.getBoundingClientRect().height ?? 0;
  const top = target.getBoundingClientRect().top + window.scrollY - inset - 8;
  window.scrollTo({ top: Math.max(0, top), behavior });
}

function CalendarIcon() {
  return <svg className="ledger-calendar-icon" width="24" height="24" viewBox="0 0 24 24"
    fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" aria-hidden="true">
    <rect x="3.5" y="5.5" width="17" height="15" rx="3" />
    <path d="M7 3.5v4m10-4v4M4 9h16M8 12.5h.3m3.5 0h.3m3.6 0h.3m-8 4h.3m3.5 0h.3m3.6 0h.3" />
  </svg>;
}

function LedgerWaiting({ opening }: { opening: boolean }) {
  return <section className="ledger-state ledger-state--waiting">
    <p role="status"><span className="ledger-state__spinner" aria-hidden="true" />
      {opening ? '正在打开账本…' : '正在加载本月流水…'}
    </p>
    <div aria-hidden="true">
      {[0, 1, 2].map(index => (
        <div className="ledger-placeholder" key={index}>
          <span /><span><span /><span /></span><span />
        </div>
      ))}
    </div>
  </section>;
}

function LedgerNotice({ kind }: { kind: 'empty' | 'db-error' | 'query-error' }) {
  const empty = kind === 'empty';
  const title = empty ? '本月还没有流水' : kind === 'db-error' ? '账本暂时打不开' : '本月流水暂时打不开';
  const message = empty ? '可切换其他月份以查看流水。'
    : kind === 'db-error' ? '请重新打开应用后再试。' : '查询本月流水时出现问题，请稍后重试。';
  return <section className="ledger-state ledger-state--notice" data-state={kind} role={empty ? undefined : 'alert'}>
    <StatementStateIcon empty={empty} className="ledger-state__icon" />
    <h2>{title}</h2>
    <p>{message}</p>
    {empty && <div className="ledger-state__lines" aria-hidden="true"><span /><span /><span /></div>}
  </section>;
}

export default function LedgerScreen({ editReturn = null }: { editReturn?: TxnEditOrigin | null }) {
  const today = useToday();
  const currentMonthKey = monthKeyOf(today);
  const [monthKey, setMonthKey] = useState(editReturn?.monthKey ?? currentMonthKey);
  const [calendarOpen, setCalendarOpen] = useState(false);
  const [dayJump, setDayJump] = useState<{ date: string; behavior?: ScrollBehavior } | null>(() =>
    editReturn?.calendarDay === undefined ? null : { date: editReturn.calendarDay }
  );
  const [noticeExpiresAt, setNoticeExpiresAt] = useState<number | null>(() => {
    const expiresAt = editReturn?.calendarNoticeExpiresAt;
    return expiresAt !== undefined && expiresAt > Date.now() ? expiresAt : null;
  });
  const handledJump = useRef(dayJump);
  const lastPositionedMonth = useRef(editReturn?.monthKey);
  const query = useQuery<LedgerData>(
    database => loadLedgerData(database, monthKey),
    [],
    monthKey
  );

  // useQuery keeps the previous snapshot while the next month loads. Showing it
  // under the new month's heading would pair one month's label with another
  // month's numbers, so a snapshot from a different month is treated as absent.
  const data = query.data?.monthKey === monthKey ? query.data : null;
  const groups = data === null ? [] : groupTxnsByDate(data.rows);
  const atCurrentMonth = monthKey >= currentMonthKey;
  const atFirstMonth = monthKey === '0000-01';
  const previousMonth = atFirstMonth ? monthKey : shiftMonthKey(monthKey, -1);
  const nextMonth = atCurrentMonth ? monthKey : shiftMonthKey(monthKey, 1);
  const monthLabel = formatMonthLabel(monthKey);
  const [yearLabel, monthPart] = monthLabel.split('年');
  const ready = data !== null && !query.loading;
  const selectedDay = dayJump?.date ?? null;
  const hasSelectedDay = groups.some(group => group.date === selectedDay);
  const emptyDay = selectedDay !== null && data !== null && !hasSelectedDay && noticeExpiresAt !== null
    ? `${monthLabel}${Number(selectedDay.slice(-2))}日没有流水。` : null;

  useEffect(() => {
    if (lastPositionedMonth.current === monthKey) return;
    lastPositionedMonth.current = monthKey;
    window.scrollTo({ top: 0 });
  }, [monthKey]);
  useRestoreTxnEditScroll(editReturn, ready);
  useEffect(() => {
    if (dayJump === null || !ready || handledJump.current === dayJump) return;
    handledJump.current = dayJump;
    if (hasSelectedDay) {
      scrollToLedgerDay(dayJump.date, dayJump.behavior ?? 'auto');
    } else {
      window.scrollTo({ top: 0 });
      setNoticeExpiresAt(Date.now() + TOAST_MS);
    }
  }, [dayJump, ready, hasSelectedDay]);
  useEffect(() => {
    if (noticeExpiresAt === null) return;
    const timer = window.setTimeout(() => setNoticeExpiresAt(null), Math.max(0, noticeExpiresAt - Date.now()));
    return () => window.clearTimeout(timer);
  }, [noticeExpiresAt]);

  const showMonth = (next: string) => {
    setDayJump(null);
    setNoticeExpiresAt(null);
    setMonthKey(next);
    if (next === monthKey) window.scrollTo({ top: 0 });
  };

  function selectDay(date: string, behavior: ScrollBehavior) {
    setNoticeExpiresAt(null);
    setDayJump({ date, behavior });
    setMonthKey(monthKeyOf(date));
  }

  return (
    <div className="ledger-screen">
      <header className="ledger-hero">
        <div className="ledger-month">
          <h1 className="ledger-month__title">
            <button type="button" className="ledger-month__calendar" aria-haspopup="dialog"
              aria-expanded={calendarOpen} aria-label={monthLabel} title="选择日期" onClick={() => setCalendarOpen(true)}>
              <span>{yearLabel}年<wbr /><span className="ledger-month__part">{monthPart}</span></span>
              <CalendarIcon />
            </button>
          </h1>
          {data !== null && (
            <span className="ledger-month__count sr-only">{countMovements(data.rows)} 笔</span>
          )}
        </div>

        <div className="ledger-sum" role="group" aria-label="本月合计">
          <div className="ledger-sum__cell">
            <span className="ledger-hero__label">出</span>
            <strong className="num">{data === null ? '—' : formatCentsDisplay(data.expenseCents)}</strong>
          </div>
          <div className="ledger-sum__cell ledger-sum__cell--income">
            <span className="ledger-hero__label">入</span>
            <strong className="num">{data === null ? '—' : formatCentsDisplay(data.incomeCents)}</strong>
          </div>
        </div>
      </header>

      {groups.length > 0 && <LedgerBars bars={dailyExpenseBars(groups, monthKey, today)}
        onJump={date => selectDay(date, 'smooth')} />}
      {data === null ? (
        query.error !== null ? (
          <LedgerNotice kind={query.databaseStatus === 'error' ? 'db-error' : 'query-error'} />
        ) : (
          <LedgerWaiting opening={query.databaseStatus === 'opening'} />
        )
      ) : groups.length === 0 ? (
        <LedgerNotice kind="empty" />
      ) : (
        <div className="ledger-days">
          {groups.map(group => (
            <section
              className="ledger-day"
              data-date={group.date}
              data-calendar-selected={selectedDay === group.date || undefined}
              id={`ledger-day-${group.date}`}
              key={group.date}
            >
              <header className="ledger-day__head">
                <h2 className="ledger-day__date" tabIndex={-1}>
                  <time dateTime={group.date}>{ledgerDayLabel(group.date, today)}</time>
                </h2>
                <p className="ledger-day__totals">
                  <span className="ledger-day__total ledger-day__total--expense">
                    出 <span className="num">{formatCentsDisplay(group.expenseCents)}</span>
                  </span>
                  <span className="ledger-day__total ledger-day__total--income">
                    入 <span className="num">{formatCentsDisplay(group.incomeCents)}</span>
                  </span>
                </p>
              </header>
              <TxnList rows={group.rows} monthKey={monthKey} calendarDay={selectedDay ?? undefined}
                calendarNoticeExpiresAt={noticeExpiresAt ?? undefined} />
            </section>
          ))}
        </div>
      )}

      {emptyDay !== null && <p className="ledger-empty-day" role="status"><CalendarIcon /><span>{emptyDay}</span></p>}
      <div className="ledger-switch" role="group" aria-label="月份切换">
        <button
          type="button"
          aria-label="上个月"
          disabled={atFirstMonth}
          onClick={() => showMonth(previousMonth)}
        >
          {atFirstMonth ? '已是最早月份' : `‹ ${Number(previousMonth.slice(5, 7))}月`}
        </button>
        <button
          type="button"
          aria-label="下个月"
          disabled={atCurrentMonth}
          onClick={() => {
            if (!atCurrentMonth) showMonth(nextMonth);
          }}
        >
          {atCurrentMonth ? '已是本月' : `${Number(nextMonth.slice(5, 7))}月 ›`}
        </button>
      </div>
      {calendarOpen && (
        <LedgerCalendar monthKey={monthKey} today={today} selectedDay={selectedDay}
          onClose={() => setCalendarOpen(false)}
          onMonth={key => {
            setCalendarOpen(false);
            showMonth(key);
          }}
          onDay={date => {
            setCalendarOpen(false);
            selectDay(date, 'auto');
          }} />
      )}
    </div>
  );
}
