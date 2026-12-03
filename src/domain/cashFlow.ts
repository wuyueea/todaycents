import type { Direction } from './types';

export interface CashFlowTotals {
  expenseCents: number;
  incomeCents: number;
}

/** Adds one live transaction to the spending and income totals in integer cents. */
export function addCashFlow(totals: CashFlowTotals, row: { direction: Direction; amountCents: number }) {
  if (row.direction === 'expense') {
    totals.expenseCents += -row.amountCents;
  } else if (row.direction === 'income') {
    totals.incomeCents += row.amountCents;
  }
}
