import { useState } from 'react';
import { parseMoney, type TaxAdjustment } from '@florin/shared';
import { decimal } from '../../lib/format';
import { useCompany } from '../../state/company';
import { Modal } from '../../ui/overlay';
import { Badge, Button, Card, EmptyState, Field, FormError, Input, Textarea } from '../../ui/primitives';
import { Computation, usd, useTaxes } from './shared';

/** The differences between the books and the return. Each waits for a person; none touches the ledger. */
export function Adjustments() {
  const { v, act, busy } = useTaxes();
  const { api } = useCompany();
  const [editing, setEditing] = useState<TaxAdjustment | 'new' | null>(null);
  const decide = (a: TaxAdjustment, status: 'approved' | 'declined' | 'proposed', done: string) => act(() => api.taxes.decideAdjustment(v.year, a.id, { status }), done);

  return (
    <div className="tax-split">
      <Card flush title="Where the return differs from the books" actions={v.can.decide && <Button size="sm" icon="plus" onClick={() => setEditing('new')}>Add</Button>}>
        {v.adjustments.length === 0 && (
          <EmptyState icon="check" title="No adjustments">
            Ducat adds the usual ones, such as half of business meals, when the books have them.
          </EmptyState>
        )}
        {v.adjustments.map((a) => (
          <div key={a.id} className="tax-item">
            <div className="tax-item-head">
              <span>{a.label}</span>
              <span className="num">{usd(a.amount, true)}</span>
            </div>
            <p>{a.reason}</p>
            <div className="tax-foot">
              <Badge tone={a.status === 'approved' ? 'pos' : a.status === 'declined' ? 'neutral' : 'warn'}>
                {a.status === 'proposed' ? 'To decide' : a.status === 'approved' ? 'Approved' : 'Left out'}
              </Badge>
              <span className="tax-sub">{a.decidedBy ? `by ${a.decidedBy}` : `Suggested by ${a.proposedBy}`}</span>
              {v.can.decide && a.status === 'proposed' && (
                <>
                  <Button size="sm" variant="primary" disabled={busy} onClick={() => void decide(a, 'approved', 'Adjustment approved')}>
                    Approve
                  </Button>
                  <Button size="sm" disabled={busy} onClick={() => setEditing(a)}>
                    Change
                  </Button>
                  <Button size="sm" variant="ghost" disabled={busy} onClick={() => void decide(a, 'declined', 'Adjustment left out')}>
                    Leave out
                  </Button>
                </>
              )}
              {v.can.decide && a.status !== 'proposed' && (
                <Button size="sm" variant="ghost" disabled={busy} onClick={() => void decide(a, 'proposed', 'Open again')}>
                  Decide again
                </Button>
              )}
            </div>
          </div>
        ))}
      </Card>
      <Card title="What it comes to">
        <Computation />
      </Card>
      {editing && <AdjustmentModal adjustment={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
    </div>
  );
}

function AdjustmentModal({ adjustment, onClose }: { adjustment: TaxAdjustment | null; onClose: () => void }) {
  const { v, act, busy } = useTaxes();
  const { api } = useCompany();
  const [label, setLabel] = useState(adjustment?.label ?? '');
  const [amount, setAmount] = useState(adjustment ? decimal(adjustment.amount) : '');
  const [reason, setReason] = useState(adjustment?.automatic ? '' : (adjustment?.reason ?? ''));
  const [error, setError] = useState<string | null>(null);

  const save = async () => {
    const minor = parseMoney(amount);
    if (!label.trim()) return setError('Say what it is.');
    if (minor === null || (!adjustment && minor === 0)) return setError('Enter an amount.');
    if (!reason.trim()) return setError('Say why, so the next person can follow it.');
    setError(null);
    const ok = await act(
      () =>
        adjustment
          ? api.taxes.decideAdjustment(v.year, adjustment.id, { status: 'approved', amount: minor, reason })
          : api.taxes.addAdjustment(v.year, { label, amount: minor, reason }),
      adjustment ? 'Changed and approved' : 'Adjustment added',
    );
    if (ok) onClose();
  };

  return (
    <Modal
      title={adjustment ? `Change ${adjustment.label.toLowerCase()}` : 'Add an adjustment'}
      description="This is kept beside the books. No entry changes."
      onClose={onClose}
      busy={busy}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" busy={busy} onClick={() => void save()}>
            {adjustment ? 'Change and approve' : 'Add'}
          </Button>
        </>
      }
    >
      <div className="form">
        {!adjustment && (
          <Field label="What it is">
            <Input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Tax depreciation over book" />
          </Field>
        )}
        <Field label="Effect on taxable income" hint="Positive raises taxable income. Start with a minus sign to lower it.">
          <Input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="-1,200.00" />
        </Field>
        <Field label="Why">
          <Textarea rows={3} value={reason} onChange={(e) => setReason(e.target.value)} />
        </Field>
        <FormError message={error} />
      </div>
    </Modal>
  );
}
