import { useState } from 'react';
import { errorMessage } from '../../lib/api';
import { downloadCsv } from '../../lib/csv';
import { decimal, plural } from '../../lib/format';
import { useCompany } from '../../state/company';
import { useToast } from '../../ui/overlay';
import { Badge, Button, Card, Checkbox, EmptyState, Field, LinkButton, Notice, Select, Textarea } from '../../ui/primitives';
import { Documents } from './Documents';
import { byLine, Computation, CREDENTIAL, Stages, useTaxes } from './shared';

/** Where the tax professional checks the figures, asks questions and approves the return. */
export function Review() {
  const { v, act, busy, to } = useTaxes();
  const { api } = useCompany();
  const toast = useToast();
  const [question, setQuestion] = useState('');
  const pkg = v.package;

  const download = async () => {
    try {
      const { snapshot: s, ...p } = await api.taxes.package(v.year);
      const label = new Map(v.lineOptions.map((l) => [l.key, l.label]));
      downloadCsv(`ducat-tax-package-${v.year}-v${p.version}.csv`, [
        [`${s.company.legalName ?? ''}, ${s.year} tax package, version ${p.version}`],
        ['Prepared', p.createdAt],
        ['Fingerprint', p.hash],
        ['EIN ends in', s.company.einLast4],
        ['Formed in', s.company.formationState, s.company.incorporatedOn],
        ['Address', s.company.street, s.company.city, s.company.state, s.company.zip],
        ['Activity', s.company.activity, s.company.activityCode],
        ['Method', s.company.accountingMethod],
        [],
        ['Owner', 'Title', 'Share %', 'US person', 'Tax ID ends in'],
        ...s.owners.map((o) => [o.name, o.title, o.shareBps / 100, o.usPerson ? 'Yes' : 'No', o.taxIdLast4]),
        [],
        ['Trial balance'],
        ['Code', 'Account', 'Type', 'Opening', 'Closing or total for the year', 'Line'],
        ...s.trialBalance.map((r) => [r.code, r.name, r.type, decimal(r.opening), decimal(r.amount), r.line ? (label.get(r.line) ?? r.line) : '']),
        [],
        ['Lines, before adjustments'],
        ...s.figures.lines.map((l) => [l.label, decimal(l.amount)]),
        [],
        ['Adjustments to taxable income', 'Amount', 'Status', 'Reason'],
        ...s.adjustments.map((a) => [a.label, decimal(a.amount), a.status, a.reason]),
        [],
        ['Net income in the books', decimal(s.figures.bookIncome)],
        ['Adjustments', decimal(s.figures.adjustments)],
        ['Losses used', decimal(s.figures.federal.lossesUsed)],
        ['Taxable income', decimal(s.figures.federal.taxable)],
        ['Federal tax', decimal(s.figures.federal.tax)],
        ['R&D credit', decimal(s.figures.federal.credit)],
        ['Payments', decimal(s.figures.federal.payments)],
        ['Due', decimal(s.figures.federal.due)],
        [],
        ['Return', 'Form', 'Prepared by', 'Tax before payments'],
        ...s.returns.map((r) => [r.jurisdiction, r.form, r.handling === 'ducat' ? 'Ducat' : r.handling === 'other_preparer' ? 'Another preparer' : 'Not needed', r.tax === null ? '' : decimal(r.tax)]),
        ...(s.rd
          ? [[], ['R&D costs', 'Kind', 'Paid', 'Share %', 'Counts', 'Based on'], ...s.rd.costs.map((c) => [c.label, c.kind, decimal(c.amount), c.shareBps / 100, decimal(c.counted), c.evidence]), ['R&D credit', decimal(s.rd.estimate.credit)]]
          : []),
        [],
        ['For the professional to judge'],
        ...s.attention.map((a) => [a]),
      ]);
    } catch (err) {
      toast({ tone: 'error', title: 'The package could not be downloaded', body: errorMessage(err) });
    }
  };

  return (
    <>
      <Stages />
      <div className="tax-split">
        <div>
          <Card flush title="For the professional to judge">
            {v.attention.length === 0 ? (
              <EmptyState icon="check" title="Nothing out of the ordinary">
                Anything in the answers or the books that needs judgment is listed here.
              </EmptyState>
            ) : (
              v.attention.map((a) => (
                <div key={a} className="tax-item">
                  <p>{a}</p>
                </div>
              ))
            )}
          </Card>
          <Card flush title="Questions">
            {v.questions.map((q) => (
              <Question key={q.id} id={q.id} body={q.body} asked={byLine(q.askedBy, q.askedAt)} answer={q.answer} answered={q.answeredBy && q.answeredAt ? byLine(q.answeredBy, q.answeredAt) : null} />
            ))}
            <div className="tax-item">
              <Field label={v.can.review ? 'Ask the company' : 'Ask a question'}>
                <Textarea rows={2} value={question} onChange={(e) => setQuestion(e.target.value)} />
              </Field>
              <div className="tax-foot">
                <Button
                  size="sm"
                  disabled={!question.trim()}
                  busy={busy && !!question}
                  onClick={async () => {
                    if (await act(() => api.taxes.ask(v.year, question), 'Question added')) setQuestion('');
                  }}
                >
                  Ask
                </Button>
              </div>
            </div>
          </Card>
          <Card title="How the tax is worked out" actions={<LinkButton size="sm" to={to('books')}>See every line</LinkButton>}>
            <Computation />
          </Card>
        </div>
        <div>
          <Card title="Tax package">
            {pkg ? (
              <>
                <p className="tax-table-name">
                  Version {pkg.version} {pkg.state === 'books' && <Badge tone="warn">Out of date</Badge>}
                </p>
                <p className="tax-text">Prepared by {byLine(pkg.createdBy, pkg.createdAt)}</p>
                {pkg.state === 'changed' && !pkg.review && <p className="tax-text">Figures changed since then go into a new version when the return is approved.</p>}
                {pkg.review && <p className="tax-text">Approved by {byLine(pkg.review.by, pkg.review.at)}</p>}
                {pkg.signature && <p className="tax-text">Signed by {byLine(pkg.signature.name, pkg.signature.at)}</p>}
                <div className="tax-foot">
                  <Button size="sm" icon="download" onClick={() => void download()}>
                    Download
                  </Button>
                  {v.can.edit && pkg.state !== 'current' && v.checks.every((c) => c.done) && (
                    <Button size="sm" busy={busy} onClick={() => void act(() => api.taxes.prepare(v.year), 'A new package is ready')}>
                      Prepare a new one
                    </Button>
                  )}
                </div>
              </>
            ) : (
              <p className="tax-text">Not prepared yet. It is made from the overview once everything there is done.</p>
            )}
          </Card>
          {v.can.review ? <Approve /> : pkg && !pkg.review && <Notice title={`Waiting for ${v.preparer?.name ?? 'your tax professional'}`}>They decide the adjustments, ask what they need to, and approve the return.</Notice>}
          <Documents kinds={['draft_return', 'prior_return', 'filed_return', 'acknowledgment', 'signed_form', 'other']} />
        </div>
      </div>
    </>
  );
}

function Question({ id, body, asked, answer, answered }: { id: string; body: string; asked: string; answer: string | null; answered: string | null }) {
  const { v, act, busy } = useTaxes();
  const { api } = useCompany();
  const [text, setText] = useState('');
  return (
    <div className="tax-item">
      <p style={{ color: 'var(--text)' }}>{body}</p>
      <span className="tax-sub">{asked}</span>
      {answer ? (
        <>
          <p style={{ marginTop: 10 }}>{answer}</p>
          <span className="tax-sub">{answered}</span>
        </>
      ) : (
        <>
          <Textarea aria-label="Your answer" rows={2} value={text} onChange={(e) => setText(e.target.value)} style={{ marginTop: 10 }} />
          <div className="tax-foot">
            <Button size="sm" variant="primary" disabled={!text.trim() || busy} onClick={() => void act(() => api.taxes.answer(v.year, id, text), 'Answer saved')}>
              Answer
            </Button>
          </div>
        </>
      )}
    </div>
  );
}

function Approve() {
  const { v, act, busy, to } = useTaxes();
  const { api } = useCompany();
  const [credential, setCredential] = useState<'ea' | 'cpa' | 'attorney' | ''>(v.preparer?.credential ?? '');
  const [confirmed, setConfirmed] = useState(false);
  const pkg = v.package;
  if (!pkg) return null;
  if (pkg.review && pkg.state === 'current') return <Notice tone="pos" icon="check" title="You approved this return">The company signs it next. Then you can file it and record the filing on each return.</Notice>;
  const open = v.adjustments.filter((a) => a.status === 'proposed').length;
  const asked = v.questions.filter((q) => q.answer === null).length;
  const left = v.checks.filter((c) => !c.done).length;
  const blocked =
    pkg.state === 'books' ? 'The books changed. The company has to prepare a new package.'
    : left ? `${plural(left, 'item')} on the overview ${left === 1 ? 'is' : 'are'} open.`
    : asked ? `${plural(asked, 'question')} still ${asked === 1 ? 'waits' : 'wait'} for an answer.`
    : null;
  return (
    <Card title="Approve the return">
      {open > 0 ? (
        <>
          <p className="tax-text">{plural(open, 'adjustment')} still to decide.</p>
          <div className="tax-foot">
            <LinkButton variant="primary" to={to('adjustments')}>
              Decide them
            </LinkButton>
          </div>
        </>
      ) : blocked ? (
        <p className="tax-text">{blocked}</p>
      ) : (
        <div className="form">
          <Field label="You are">
            <Select value={credential} onChange={(e) => setCredential(e.target.value as typeof credential)}>
              <option value="">Choose your credential</option>
              {Object.entries(CREDENTIAL).map(([k, text]) => (
                <option key={k} value={k}>
                  {k === 'ea' ? 'An enrolled agent' : k === 'cpa' ? 'A CPA' : `An ${text}`}
                </option>
              ))}
            </Select>
          </Field>
          <div className="tax-check" style={{ marginBottom: 0 }}>
            <Checkbox checked={confirmed} onChange={setConfirmed} label="I reviewed the return" />
            <span>I reviewed the figures, adjustments and answers, I hold this credential, and I am willing to prepare and file this return.</span>
          </div>
          <Button
            variant="primary"
            busy={busy}
            disabled={!credential || !confirmed}
            onClick={() => void act(() => api.taxes.review(v.year, { packageId: pkg.id, credential: credential as 'ea', confirm: true, expectedDue: v.figures.federal.due }), 'Return approved')}
          >
            Approve
          </Button>
        </div>
      )}
    </Card>
  );
}
