import type { ReactNode } from 'react';
import { EntryIcon } from '../components/EntryIcon';
import { formatMonthDay } from '../domain/date';

export function TxnEditNote({ id, value, busy, onChange }: {
  id: string;
  value: string;
  busy: boolean;
  onChange: (value: string) => void;
}) {
  return (
    <div className="txn-edit-line txn-edit-note">
      <label className="add-label" htmlFor={id}><EntryIcon name="note" />备注</label>
      <div className="txn-edit-control">
        <input id={id} className="txn-edit-note__input" type="text" autoComplete="off"
          placeholder="未填写" value={value} disabled={busy}
          onChange={event => onChange(event.target.value)} />
        <EntryIcon name="note" />
      </div>
    </div>
  );
}

export function TxnEditBasics({ amount, amountId, noteId, note, date, busy, onNoteChange }: {
  amount: ReactNode;
  amountId: string;
  noteId: string;
  note: string;
  date: string;
  busy: boolean;
  onNoteChange: (value: string) => void;
}) {
  return (
    <div className="txn-edit-card txn-edit-basics">
      <div className="txn-edit-line txn-edit-line--amount">
        <label className="add-label" htmlFor={amountId}><EntryIcon name="money" />金额</label>
        <div className="txn-edit-control">
          {amount}
          <EntryIcon name="note" />
        </div>
      </div>
      <TxnEditNote id={noteId} value={note} busy={busy} onChange={onNoteChange} />
      <p className="txn-edit-line txn-edit-date">
        <span className="add-label"><EntryIcon name="date" />日期</span>
        <time dateTime={date}>{Number(date.slice(0, 4))}年{formatMonthDay(date)}</time>
        <span className="sr-only">（不可修改）</span>
      </p>
    </div>
  );
}
