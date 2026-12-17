import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { isoToday, type TaxReturnView } from '@florin/shared';
import { fullDay } from '../../lib/format';
import { useCompany } from '../../state/company';
import { Icon } from '../../ui/Icon';
import { Modal } from '../../ui/overlay';
import { Badge, Button, Card, EmptyState, Field, FormError, Input, LinkButton, Notice, Textarea, Checkbox } from '../../ui/primitives';
import { Computation, isLate, isSigned, Row, standing, usd, useTaxes, YesNo } from './shared';

const PAY: Record<string, string> = { US: 'https://www.irs.gov/payments', 'DE-franchise': 'https://corp.delaware.gov/paytaxes/', CA: 'https://www.ftb.ca.gov/pay/' };

/** One return: why it is needed, what it asks, what it comes to, and what has happened with it. */
export function ReturnPage() {
  const { key = '' } = useParams();
  const { v, act, busy, to } = useTaxes();
  const { api } = useCompany();
  const r = v.returns.find((x) => x.key === key);
  if (!r) {
    return (
      <EmptyState icon="search" title="That return is not on the list" action={<LinkButton to={to()}>See the returns</LinkButton>}>
        The company’s answers no longer call for it.
      </EmptyState>
    );
  }
  const s = standing(r, v);
  const save = (input: { handling?: TaxReturnView['handling']; answers?: TaxReturnView['answers'] }, done: string) => act(() => api.taxes.saveReturn(v.year, r.key, input), done);
  const locked = r.status === 'filed' || r.status === 'accepted';

  return (
    <>
      <Link to={to()} className="back-link">
        <Icon name="arrowLeft" size={14} />
        All returns
      </Link>
      {isLate(r) && (
        <Notice tone="warn" title="This return is past due">
          File it and pay as soon as you can, since penalties and interest grow with time. If it was already filed, record that under Filing.
        </Notice>
      )}
      <div className="tax-split">
        <div>
          <Card title={`${r.jurisdiction}, ${r.form}`} actions={<Badge tone={s.tone}>{s.label}</Badge>}>
            <p className="tax-text">{r.reason}</p>
            {r.handling === 'other_preparer' && <p className="tax-text">Ducat does not prepare this one yet, so another preparer files it. Your books and answers here will help them.</p>}
            {!locked && v.can.edit && (
              <div className="tax-foot">
                {(!r.confirmed || r.handling === 'not_needed') && (
                  <Button variant="primary" busy={busy} onClick={() => void save({ handling: r.key in { US: 1, 'DE-franchise': 1, CA: 1 } ? 'ducat' : 'other_preparer' }, 'Return confirmed')}>
                    We need this one
                  </Button>
                )}
                {r.key !== 'US' && r.handling !== 'not_needed' && (
                  <Button disabled={busy} onClick={() => void save({ handling: 'not_needed' }, 'Marked as not needed')}>
                    Not needed
                  </Button>
                )}
              </div>
            )}
            {r.handling === 'not_needed' && <p className="tax-sub">Have your tax professional agree before leaving a return out.</p>}
          </Card>

          {r.key === 'US' && (
            <Card title={locked ? 'What was filed' : 'Estimate'} actions={<LinkButton size="sm" to={to('books')}>See every line</LinkButton>}>
              <Computation />
            </Card>
          )}
          {r.key === 'DE-franchise' && r.handling !== 'not_needed' && <Delaware r={r} disabled={!v.can.edit || locked} save={save} />}
          {r.key === 'CA' && r.handling !== 'not_needed' && <California r={r} disabled={!v.can.edit || locked} save={save} />}
        </div>
        <div>{r.handling !== 'not_needed' && <Filing r={r} />}</div>
      </div>
    </>
  );
}

type Save = (input: { answers: TaxReturnView['answers'] }, done: string) => Promise<boolean>;

function Delaware({ r, disabled, save }: { r: TaxReturnView; disabled: boolean; save: Save }) {
  const { v } = useTaxes();
  const t = v.figures.delaware;
  const number = (key: string) => (typeof r.answers[key] === 'number' ? String(r.answers[key]) : '');
  const [a, setA] = useState({ authorizedShares: number('authorizedShares'), issuedShares: number('issuedShares'), parValue: number('parValue') === '' ? '' : Number(number('parValue')).toFixed(8).replace(/0+$/, '').replace(/\.$/, '') });
  const parsed = { authorizedShares: whole(a.authorizedShares), issuedShares: whole(a.issuedShares), parValue: a.parValue.trim() === '' || !Number.isFinite(Number(a.parValue)) ? null : Number(a.parValue) };
  const oneClass = (r.answers.oneClass ?? null) as boolean | null;
  return (
    <>
      <Card title="Questions">
        <YesNo label="Does the company have only one class of stock?" hint="Common stock alone. Preferred stock from a funding round is a second class." value={oneClass} disabled={disabled} onChange={(value) => void save({ answers: { oneClass: value } }, 'Saved')} />
        {oneClass === false ? (
          <Notice tone="warn" title="Your professional works this one out">
            Delaware taxes each class by its own par value, and Ducat’s estimate covers one class. If another preparer files it, mark this return as not needed here and keep their confirmation.
          </Notice>
        ) : (
          <>
            <div className="tax-form" style={{ marginTop: 12 }}>
              <Field label="Shares the charter allows" hint="Authorized shares, on the certificate of incorporation.">
                <Input inputMode="numeric" disabled={disabled} value={a.authorizedShares} placeholder="10,000,000" onChange={(e) => setA({ ...a, authorizedShares: e.target.value })} />
              </Field>
              <Field label="Shares issued at year end" hint="From the cap table. Leave out unused options.">
                <Input inputMode="numeric" disabled={disabled} value={a.issuedShares} placeholder="8,000,000" onChange={(e) => setA({ ...a, issuedShares: e.target.value })} />
              </Field>
              <Field label="Par value of a share" hint="In dollars. Often 0.00001 or 0.0001. Enter 0 if there is none.">
                <Input inputMode="decimal" disabled={disabled} value={a.parValue} placeholder="0.00001" onChange={(e) => setA({ ...a, parValue: e.target.value })} />
              </Field>
            </div>
            {!disabled && (
              <div className="tax-foot">
                <Button variant="primary" disabled={Object.values(parsed).some((x) => x === null)} onClick={() => void save({ answers: parsed }, 'Answers saved')}>
                  Save
                </Button>
              </div>
            )}
          </>
        )}
      </Card>
      {t && (
        <Card title="Estimate">
          <Row label="By the number of shares" value={usd(t.byShares)} />
          {t.byCapital !== null && <Row label="By the company’s assets" note={`Uses ${usd(v.figures.totalAssets)} of assets at year end`} value={usd(t.byCapital)} />}
          <Row label="Tax" note="Delaware accepts the lower of the two" value={usd(t.tax)} />
          <Row label="Annual report fee" value={usd(t.reportFee)} />
          <Row kind="total" label="To pay" value={usd(t.total)} />
          <p className="tax-sub" style={{ marginTop: 12 }}>
            Delaware’s own bill often shows the higher figure. Choose the assumed par value method when you file.
          </p>
        </Card>
      )}
    </>
  );
}

const whole = (text: string): number | null => {
  const t = text.replace(/[,\s]/g, '');
  return /^\d{1,12}$/.test(t) ? Number(t) : null;
};

function California({ r, disabled, save }: { r: TaxReturnView; disabled: boolean; save: Save }) {
  const { v, to } = useTaxes();
  const t = v.figures.california;
  const ca = v.answers.states?.find((s) => s.state === 'CA');
  return (
    <>
      <Card title="Questions">
        <YesNo label="Is this the company’s first year in California?" hint="The first return has no $800 minimum." value={(r.answers.firstYear ?? null) as boolean | null} disabled={disabled} onChange={(firstYear) => void save({ answers: { firstYear } }, 'Saved')} />
        <div className="tax-row">
          <div>
            Sales to California customers
            <small>Software and services count where the customer gets the benefit</small>
          </div>
          <span>
            {ca ? usd(ca.sales) : 'Not entered'} <Link to={to('details')}>Change</Link>
          </span>
        </div>
      </Card>
      {t && (
        <Card title="Estimate">
          <Row label="Income on the federal return" value={usd(v.figures.federal.beforeLosses)} />
          <Row label="California’s share of sales" value={`${(t.shareBps / 100).toFixed(2)}%`} />
          <Row label="Income taxed by California" value={usd(t.income)} />
          <Row kind="total" label="Tax" value={usd(t.tax)} />
          <p className="tax-sub" style={{ marginTop: 12 }}>
            {t.minimum ? 'This is the state’s $800 minimum. ' : '8.84% of that income. '}Losses from earlier years, California’s own rules and payments already made are not in it. Your professional adds them.
          </p>
        </Card>
      )}
    </>
  );
}

type Step = 'extension' | 'filed' | 'accepted' | 'rejected' | 'paid';

function Filing({ r }: { r: TaxReturnView }) {
  const { v } = useTaxes();
  const [step, setStep] = useState<Step | null>(null);
  const prepared = r.handling === 'ducat' && r.key !== 'DE-franchise';
  const may = prepared ? v.can.file : v.can.file || v.can.pay;
  const signed = isSigned(v);
  return (
    <Card title="Filing">
      <Row label="Due" value={r.due ? fullDay(r.due) : 'Not set'} note={!r.due ? 'Your professional confirms the date' : r.key === 'CA' ? 'California gives more time to file automatically. Tax is still due on this date.' : undefined} />
            {r.extension && <Row label="Extension filed" note={`${r.extension.confirmation}, recorded by ${r.extension.by}`} value={fullDay(r.extension.filedOn)} />}
      {r.extension && r.extendedDue && <Row label="New due date" note="Tax was still due on the first date" value={fullDay(r.extendedDue)} />}
      {r.filing && <Row label={r.status === 'rejected' ? 'Rejected' : r.status === 'accepted' ? 'Accepted' : 'Filed'} note={`${r.filing.confirmation}, recorded by ${r.filing.by}${r.filing.note ? `. ${r.filing.note}` : ''}`} value={fullDay(r.filing.filedOn)} />}
      {r.paidOn ? <Row label="Paid" value={fullDay(r.paidOn)} /> : r.amountDue !== null && r.amountDue > 0 && <Row kind="sum" label="To pay" value={usd(r.amountDue)} />}

      {prepared && r.status !== 'filed' && r.status !== 'accepted' && !signed && <p className="tax-text">It can be filed once the professional has approved it and an officer has signed.</p>}
      {prepared && signed && !v.can.file && r.status === 'open' && <p className="tax-text">{v.preparer?.name} files it and records the confirmation here.</p>}
      {r.confirmed && (
        <div className="tax-foot">
          {may && (r.status === 'open' || r.status === 'rejected') && (!prepared || signed) && (
            <Button size="sm" variant="primary" onClick={() => setStep('filed')}>
              Record the filing
            </Button>
          )}
          {may && r.status === 'filed' && (
            <>
              <Button size="sm" variant="primary" onClick={() => setStep('accepted')}>
                It was accepted
              </Button>
              <Button size="sm" onClick={() => setStep('rejected')}>
                It was rejected
              </Button>
            </>
          )}
          {(v.can.file || v.can.pay) && r.extendedDue && r.status === 'open' && !r.extension && (
            <Button size="sm" onClick={() => setStep('extension')}>
              Record an extension
            </Button>
          )}
          {v.can.pay && !r.paidOn && (
            <Button size="sm" onClick={() => setStep('paid')}>
              Record a payment
            </Button>
          )}
          {PAY[r.key] && !r.paidOn && (
            <a className="btn btn-secondary btn-sm" href={PAY[r.key]} target="_blank" rel="noreferrer">
              <span>How to pay</span>
            </a>
          )}
        </div>
      )}
      <p className="tax-sub" style={{ marginTop: 12 }}>
        Ducat does not file or pay. It keeps what the agency confirmed.
      </p>
      {step && <FilingModal r={r} step={step} onClose={() => setStep(null)} />}
    </Card>
  );
}

const STEP: Record<Step, { title: string; done: string; date: string }> = {
  extension: { title: 'Record an extension', done: 'Extension recorded', date: 'Filed on' },
  filed: { title: 'Record the filing', done: 'Filing recorded', date: 'Filed on' },
  accepted: { title: 'Record that it was accepted', done: 'Return accepted', date: 'Accepted on' },
  rejected: { title: 'Record that it was rejected', done: 'Rejection recorded', date: 'Rejected on' },
  paid: { title: 'Record a payment', done: 'Payment recorded', date: 'Paid on' },
};

function FilingModal({ r, step, onClose }: { r: TaxReturnView; step: Step; onClose: () => void }) {
  const { v, act, busy } = useTaxes();
  const { api } = useCompany();
  const [on, setOn] = useState(isoToday());
  const [confirmation, setConfirmation] = useState('');
  const [note, setNote] = useState('');
  const [signedForm, setSignedForm] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const needsForm = step === 'filed' && r.key === 'US';
  const save = async () => {
    if (!on) return setError('Choose a date.');
    if (['extension', 'filed', 'accepted'].includes(step) && !confirmation.trim()) return setError('Enter the confirmation number.');
    if (step === 'rejected' && !note.trim()) return setError('Say why it was rejected.');
    if (needsForm && !signedForm) return setError('You need the signed Form 8879-CORP before filing.');
    setError(null);
    if (await act(() => api.taxes.filing(v.year, r.key, { status: step, on, confirmation, note: note || null, signedForm }), STEP[step].done)) onClose();
  };
  return (
    <Modal
      title={STEP[step].title}
      description={`${r.jurisdiction}, ${r.form}`}
      onClose={onClose}
      busy={busy}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" busy={busy} onClick={() => void save()}>
            Record
          </Button>
        </>
      }
    >
      <div className="form">
        <Field label={STEP[step].date}>
          <Input type="date" max={isoToday()} value={on} onChange={(e) => setOn(e.target.value)} />
        </Field>
        {['extension', 'filed', 'accepted'].includes(step) && (
          <Field label="Confirmation number" hint="The submission ID or receipt number the agency or filing software gave.">
            <Input value={confirmation} onChange={(e) => setConfirmation(e.target.value)} />
          </Field>
        )}
        {(step === 'rejected' || step === 'filed') && (
          <Field label={step === 'rejected' ? 'Why it was rejected' : 'Note'} optional={step === 'filed'}>
            <Textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} />
          </Field>
        )}
        {needsForm && (
          <div className="tax-check">
            <Checkbox checked={signedForm} onChange={setSignedForm} label="I hold the signed form" />
            <span>I hold the officer’s signed Form 8879-CORP for this return.</span>
          </div>
        )}
        <FormError message={error} />
      </div>
    </Modal>
  );
}
