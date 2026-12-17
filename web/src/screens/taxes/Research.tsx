import { useState } from 'react';
import { parseMoney, type TaxRdKind, type TaxRdProject } from '@florin/shared';
import { useCompany } from '../../state/company';
import { Modal, useConfirm } from '../../ui/overlay';
import { Badge, Button, Card, EmptyState, Field, FormError, Input, Notice, Select, Textarea } from '../../ui/primitives';
import { Documents } from './Documents';
import { MoneyInput, Row, usd, useTaxes, YesNo } from './shared';

const KIND: Record<TaxRdKind, string> = { wages: 'Wages', contractors: 'Contractors (65% counts)', supplies: 'Supplies', cloud: 'Cloud computing for development' };

/** The R&D credit: which projects qualify, what they cost, and where the credit goes. */
export function Research() {
  const { v, act, busy } = useTaxes();
  const { api } = useCompany();
  const confirm = useConfirm();
  const [project, setProject] = useState<TaxRdProject | 'new' | null>(null);
  const [cost, setCost] = useState(false);
  const { estimate: e, projects, costs, candidates } = v.rd;
  const a = v.answers;
  const answers = (patch: Parameters<typeof api.taxes.answers>[1], done?: string) => void act(() => api.taxes.answers(v.year, patch), done);
  const prior = a.priorResearch ?? [0, 0, 0];

  if (!a.claimsResearch) {
    return (
      <Card title="R&D credit">
        <p className="tax-text">
          A federal credit for part of what you spend solving technical problems in the US: the pay of people doing the work, contractors, supplies and cloud computing used for development. A young company with little
          income tax can often use it against payroll tax.
        </p>
        <div className="tax-foot">
          {v.can.edit && (
            <Button variant="primary" busy={busy} onClick={() => answers({ claimsResearch: true }, 'R&D credit started')}>
              Claim it for {v.year}
            </Button>
          )}
          {a.claimsResearch === null && v.can.edit && (
            <Button disabled={busy} onClick={() => answers({ claimsResearch: false }, 'Saved')}>
              Not this year
            </Button>
          )}
        </div>
      </Card>
    );
  }
  return (
    <div className="tax-split">
      <div>
        <Card
          flush
          title="Projects"
          actions={
            v.can.decide && (
              <Button size="sm" icon="plus" onClick={() => setProject('new')}>
                Add a project
              </Button>
            )
          }
        >
          {projects.length === 0 && (
            <EmptyState icon="hammer" title="No projects yet">
              Add work where the team was unsure how, or whether, something could be built, and tried things to find out.
            </EmptyState>
          )}
          {projects.map((p) => (
            <div key={p.id} className="tax-item">
              <div className="tax-item-head">
                <span>{p.name}</span>
                <Badge tone={p.status === 'qualified' ? 'pos' : p.status === 'excluded' ? 'neutral' : 'warn'}>{p.status === 'qualified' ? 'Qualifies' : p.status === 'excluded' ? 'Left out' : 'To decide'}</Badge>
              </div>
              <p>
                <strong>Unsure about:</strong> {p.uncertainty || 'not written yet'}
              </p>
              <p>
                <strong>What was tried:</strong> {p.experiments || 'not written yet'}
              </p>
              <p>
                <strong>Records:</strong> {p.evidence || 'none yet'}
              </p>
              {v.can.decide && (
                <div className="tax-foot">
                  {p.status === 'draft' && (
                    <>
                      <Button size="sm" variant="primary" disabled={busy} onClick={() => void act(() => api.taxes.decideProject(v.year, p.id, 'qualified'), `${p.name} qualifies`)}>
                        It qualifies
                      </Button>
                      <Button size="sm" disabled={busy} onClick={() => void act(() => api.taxes.decideProject(v.year, p.id, 'excluded'), `${p.name} left out`)}>
                        Leave out
                      </Button>
                    </>
                  )}
                  {p.status !== 'draft' && <span className="tax-sub">Decided by {p.decidedBy}</span>}
                  <Button size="sm" variant="ghost" disabled={busy} onClick={() => setProject(p)}>
                    Change
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={busy}
                    onClick={async () => {
                      if (await confirm({ title: `Remove ${p.name}?`, body: <p>Its costs are removed too.</p>, confirmLabel: 'Remove', danger: true })) {
                        await act(() => api.taxes.removeProject(v.year, p.id), `${p.name} removed`);
                      }
                    }}
                  >
                    Remove
                  </Button>
                </div>
              )}
            </div>
          ))}
        </Card>

        <Card
          flush
          title="Costs"
          actions={
            v.can.decide &&
            projects.length > 0 && (
              <Button size="sm" icon="plus" onClick={() => setCost(true)}>
                Add a cost
              </Button>
            )
          }
        >
          {costs.length === 0 ? (
            <EmptyState icon="ledger" title="No costs yet">
              {projects.length === 0 ? 'Add a project first.' : 'Add each person, contractor or bill, with the share spent on the project in the US.'}
            </EmptyState>
          ) : (
            <div className="table-scroll">
              <table className="table">
                <thead>
                  <tr>
                    <th>Cost</th>
                    <th className="num">Paid</th>
                    <th className="num">On the project</th>
                    <th className="num">Counts</th>
                    <th aria-label="Actions" />
                  </tr>
                </thead>
                <tbody>
                  {costs.map((c) => (
                    <tr key={c.id}>
                      <td>
                        {c.label}
                        <span className="tax-sub">
                          {KIND[c.kind]} · {projects.find((p) => p.id === c.projectId)?.name} · {c.evidence}
                        </span>
                      </td>
                      <td className="num">{usd(c.amount)}</td>
                      <td className="num">{c.shareBps / 100}%</td>
                      <td className="num">{usd(c.counted)}</td>
                      <td className="num">
                        {v.can.decide && (
                          <Button size="sm" variant="ghost" disabled={busy} onClick={() => void act(() => api.taxes.removeCost(v.year, c.id), 'Cost removed')}>
                            Remove
                          </Button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr>
                    <td colSpan={3}>Qualifying costs</td>
                    <td className="num">{usd(e.costs)}</td>
                    <td />
                  </tr>
                </tfoot>
              </table>
            </div>
          )}
        </Card>
        {candidates.length > 0 && (
          <Card title="In your books">
            <p className="tax-text">These accounts often hold research costs. Only the part spent on a qualifying project counts.</p>
            {candidates.map((c) => (
              <Row key={c.accountId} label={c.name} note={KIND[c.kind]} value={usd(c.amount)} />
            ))}
          </Card>
        )}
      </div>
      <div>
        <Card title="Estimate">
          <Row label="Qualifying costs" value={usd(e.costs)} />
          <Row label="Half the average of the last three years" note={e.base === 0 ? 'A year had no research, so the lower 6% rate applies' : undefined} value={usd(-e.base)} />
          <Row label={`Credit at ${Math.round(e.rate * 100)}%`} value={usd(e.gross)} />
          <Row kind="sum" label="Reduced credit" note="79% of it, so the research deduction stays whole" value={usd(e.credit)} />
          <Row label="Against income tax" value={usd(e.againstIncomeTax)} />
          <Row label="Against payroll tax" value={usd(e.againstPayrollTax)} />
          <Row label="Carried forward" value={usd(e.carriedForward)} />
        </Card>
        <Card title="What we need to work it out">
          {[1, 2, 3].map((n) => (
            <div key={n} className="tax-row is-input">
              <div>
                Qualifying costs in {v.year - n}
                {n === 1 && <small>From Form 6765, or your best figure. Enter 0 if none.</small>}
              </div>
              <MoneyInput
                label={`Qualifying costs in ${v.year - n}`}
                value={a.priorResearch ? prior[n - 1]! : null}
                disabled={!v.can.edit}
                onSave={(value) => answers({ priorResearch: prior.map((p, i) => (i === n - 1 ? (value ?? 0) : p)) as [number, number, number] }, 'Saved')}
              />
            </div>
          ))}
          <div className="tax-row is-input">
            <div>First year the company had sales</div>
            <YearInput value={a.firstSalesYear} disabled={!v.can.edit} onSave={(firstSalesYear) => answers({ firstSalesYear }, 'Saved')} />
          </div>
          <YesNo
            label="Use what is left against payroll tax?"
            hint={e.payrollBlocked ?? 'It has to be chosen on the original return, filed on time. It starts the quarter after filing.'}
            value={a.payrollCredit}
            disabled={!v.can.edit}
            onChange={(payrollCredit) => answers({ payrollCredit })}
          />
        </Card>
        <Documents title="Records" kinds={['research_records']} />
        {v.can.edit && (
          <Notice title="Not claiming it after all?" action={<Button size="sm" onClick={() => answers({ claimsResearch: false }, 'R&D credit removed from the return')}>Leave it out</Button>}>
            Your projects and costs are kept.
          </Notice>
        )}
      </div>
      {project && <ProjectModal project={project === 'new' ? null : project} onClose={() => setProject(null)} />}
      {cost && <CostModal onClose={() => setCost(false)} />}
    </div>
  );
}

function YearInput({ value, onSave, disabled }: { value: number | null; onSave: (year: number) => void; disabled: boolean }) {
  const [text, setText] = useState(value ? String(value) : '');
  return (
    <Input
      inputMode="numeric"
      aria-label="First year the company had sales"
      placeholder="2024"
      value={text}
      disabled={disabled}
      onChange={(e) => setText(e.target.value)}
      onBlur={() => /^(19|20)\d{2}$/.test(text) && Number(text) !== value && onSave(Number(text))}
      onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
    />
  );
}

function ProjectModal({ project, onClose }: { project: TaxRdProject | null; onClose: () => void }) {
  const { v, act, busy } = useTaxes();
  const { api } = useCompany();
  const [p, setP] = useState({ name: project?.name ?? '', uncertainty: project?.uncertainty ?? '', experiments: project?.experiments ?? '', evidence: project?.evidence ?? '' });
  return (
    <Modal
      title={project ? `Change ${project.name}` : 'Add a project'}
      description={project && project.status !== 'draft' ? 'It will have to be decided again after this.' : undefined}
      onClose={onClose}
      busy={busy}
      width={560}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button
            variant="primary"
            busy={busy}
            disabled={!p.name.trim()}
            onClick={async () => {
              if (await act(() => api.taxes.saveProject(v.year, p, project?.id), 'Project saved')) onClose();
            }}
          >
            Save
          </Button>
        </>
      }
    >
      <div className="form">
        <Field label="Name">
          <Input value={p.name} onChange={(e) => setP({ ...p, name: e.target.value })} />
        </Field>
        <Field label="What was the team unsure about?" hint="A technical question, not whether customers would like it.">
          <Textarea rows={3} value={p.uncertainty} onChange={(e) => setP({ ...p, uncertainty: e.target.value })} />
        </Field>
        <Field label="What did they try?">
          <Textarea rows={3} value={p.experiments} onChange={(e) => setP({ ...p, experiments: e.target.value })} />
        </Field>
        <Field label="Where are the records?" hint="Design documents, tickets, code history, test results.">
          <Textarea rows={2} value={p.evidence} onChange={(e) => setP({ ...p, evidence: e.target.value })} />
        </Field>
      </div>
    </Modal>
  );
}

function CostModal({ onClose }: { onClose: () => void }) {
  const { v, act, busy } = useTaxes();
  const { api } = useCompany();
  const [projectId, setProject] = useState(v.rd.projects[0]!.id);
  const [kind, setKind] = useState<TaxRdKind>('wages');
  const [label, setLabel] = useState('');
  const [amount, setAmount] = useState('');
  const [share, setShare] = useState('');
  const [evidence, setEvidence] = useState('');
  const [error, setError] = useState<string | null>(null);
  const save = async () => {
    const minor = parseMoney(amount);
    const pct = Number(share);
    if (!label.trim()) return setError('Say whose pay or what it was.');
    if (minor === null || minor <= 0) return setError('Enter what was paid.');
    if (!share.trim() || !Number.isFinite(pct) || pct < 0 || pct > 100) return setError('Enter a share from 0 to 100.');
    if (!evidence.trim()) return setError('Say what the share is based on.');
    setError(null);
    if (await act(() => api.taxes.addCost(v.year, { projectId, kind, label, amount: minor, shareBps: Math.round(pct * 100), evidence }), 'Cost added')) onClose();
  };
  return (
    <Modal
      title="Add a cost"
      description="Only work done in the US counts."
      onClose={onClose}
      busy={busy}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" busy={busy} onClick={() => void save()}>
            Add
          </Button>
        </>
      }
    >
      <div className="form">
        <Field label="Project">
          <Select value={projectId} onChange={(e) => setProject(e.target.value)}>
            {v.rd.projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Kind">
          <Select value={kind} onChange={(e) => setKind(e.target.value as TaxRdKind)}>
            {Object.entries(KIND).map(([k, text]) => (
              <option key={k} value={k}>
                {text}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Who or what">
          <Input value={label} onChange={(e) => setLabel(e.target.value)} />
        </Field>
        <div className="tax-form">
          <Field label="Paid in the year">
            <Input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="120,000.00" />
          </Field>
          <Field label="Share on the project, in percent">
            <Input inputMode="decimal" value={share} onChange={(e) => setShare(e.target.value)} placeholder="60" />
          </Field>
        </div>
        <Field label="What the share is based on" hint="A time record, calendar or ticket history. A guess does not hold up.">
          <Input value={evidence} onChange={(e) => setEvidence(e.target.value)} />
        </Field>
        <FormError message={error} />
      </div>
    </Modal>
  );
}
