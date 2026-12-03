import type { TxnRow } from '../db/repos/txns';
import { AmountText } from './AmountText';
import { TxnDeleteRow } from './TxnDelete';
import { TxnEditLink } from './TxnEditNavigation';
import { ProjectMark, UncategorisedLabel, isUncategorised } from './TxnMarks';
import { orderTransferLegs } from './txnOrder';

function transferPositions(rows: readonly TxnRow[]) {
  const groups = new Map<string, TxnRow[]>();
  for (const row of rows) {
    if (!row.transferGroupId) continue;
    const legs = groups.get(row.transferGroupId);
    if (legs) legs.push(row);
    else groups.set(row.transferGroupId, [row]);
  }

  const positions = new Map<string, 'out' | 'in'>();
  for (const legs of groups.values()) {
    if (legs.length !== 2) continue;
    const [out, incoming] = legs;
    if (out.amountCents >= 0 || !Number.isSafeInteger(incoming.amountCents) ||
        out.amountCents !== -incoming.amountCents || out.accountId === incoming.accountId ||
        out.occurredDate !== incoming.occurredDate || out.note !== incoming.note ||
        legs.some(leg => leg.direction !== 'transfer' || leg.categoryId !== null ||
          leg.projectId !== null || leg.isFixedCost)) continue;
    positions.set(out.id, 'out');
    positions.set(incoming.id, 'in');
  }
  return positions;
}

export function TxnList({ rows, monthKey, calendarDay, calendarNoticeExpiresAt }: {
  rows: readonly TxnRow[];
  monthKey?: string;
  calendarDay?: string;
  calendarNoticeExpiresAt?: number;
}) {
  const ordered = orderTransferLegs(rows);
  const positions = transferPositions(ordered);

  return (
    <ul className={monthKey === undefined ? 'today-list' : 'ledger-day__rows'}>
      {ordered.map(row => {
        const transfer = row.direction === 'transfer';
        const adjustment = row.direction === 'adjust';
        const outgoing = row.amountCents < 0;
        const uncategorised = isUncategorised(row);
        const label = transfer ? '转账' : adjustment ? '调整' :
          uncategorised ? '未分类' : row.categoryName ?? '未分类';
        return (
          <TxnDeleteRow key={row.id} row={row} label={label} transactionList transferPosition={positions.get(row.id)}>
            <TxnEditLink
              className={monthKey === undefined ? 'today-card' : 'ledger-row'}
              txnId={row.id}
              direction={row.direction}
              monthKey={monthKey}
              calendarDay={calendarDay}
              calendarNoticeExpiresAt={calendarNoticeExpiresAt}
            >
              <span className="txn-list-content">
                <span className="txn-list-mark" data-transfer-side={transfer ? (outgoing ? 'out' : 'in') : undefined}
                  aria-hidden="true">
                  {transfer ? (
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                      strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round">
                      <circle cx="12" cy="12" r="9" />
                      <path d="M8 10h8l-2-2m2 6H8l2 2" />
                    </svg>
                  ) : adjustment ? '≈' : label.slice(0, 1)}
                </span>
                <span className="txn-list-body">
                  <span className="txn-list-category">{uncategorised ? <UncategorisedLabel /> : label}</span>
                  <span className="txn-list-meta">
                    {transfer && (outgoing ? '转出 · ' : '转入 · ')}
                    <span>{row.accountName}</span>
                    {adjustment && ' · 不算支出也不算收入'}
                    {!adjustment && row.note !== '' && <> · <span>{row.note}</span></>}
                    <ProjectMark row={row} />
                  </span>
                </span>
              </span>
              <AmountText cents={row.amountCents} direction={row.direction} />
            </TxnEditLink>
          </TxnDeleteRow>
        );
      })}
    </ul>
  );
}
