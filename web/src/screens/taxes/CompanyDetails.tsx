import { useState } from 'react';
import type { TaxAnswers, TaxDetails, TaxOwner, TaxStateAnswer } from '@florin/shared';
import { errorMessage } from '../../lib/api';
import { useQuery } from '../../lib/hooks';
import { useCompany } from '../../state/company';
import { Modal, useConfirm, useToast } from '../../ui/overlay';
import { Badge, Button, Card, EmptyState, Field, FormError, Input, LinkButton, Notice, Select } from '../../ui/primitives';
import { Documents } from './Documents';
import { MoneyInput, SaveBar, useTaxes, YesNo } from './shared';

/** What the books cannot say: who the company is, who owns it, and what happened during the year. */
export function CompanyDetails() {
  const { v } = useTaxes();
  return (
    <div className="tax-split">
      <div>
        <About />
        <Ein />
        <Questions />
        <Amounts />
        <LastReturn />
        <States />
        <Owners />
      </div>
      <div>
        <Preparer />
        <Documents kinds={['ein_letter', 'certificate', 'prior_return', 'cap_table', 'payroll_report', 'other']} />
        <Notice icon="shield" title="Kept away from AI">
          Tax IDs are encrypted and never sent to a model. {v.can.edit ? 'Each time someone opens a full one, it goes in the history.' : ''}
        </Notice>
      </div>
    </div>
  );
}

function About() {
  const { v, act } = useTaxes();
  const { api } = useCompany();
  const [d, setD] = useState<TaxDetails>(v.details);
  const dirty = JSON.stringify(d) !== JSON.stringify(v.details);
  const set = (patch: Partial<TaxDetails>) => setD((was) => ({ ...was, ...patch }));
  const input = (key: keyof TaxDetails, label: string, rest: { placeholder?: string; hint?: string; type?: string } = {}) => (
    <Field label={label} hint={rest.hint}>
      <Input type={rest.type} placeholder={rest.placeholder} disabled={!v.can.edit} value={d[key] ?? ''} onChange={(e) => set({ [key]: e.target.value || null })} />
    </Field>
  );
  const states = (
    <>
      <option value="">Choose a state</option>
      {Object.entries(v.stateNames).map(([code, name]) => (
        <option key={code} value={code}>
          {name}
        </option>
      ))}
    </>
  );
  return (
    <Card title="The company">
      <div className="tax-form">
        {input('legalName', 'Legal name', { placeholder: 'Northwind Labs, Inc.' })}
        <Field label="How it is taxed">
          <Select disabled={!v.can.edit} value={d.entityType ?? ''} onChange={(e) => set({ entityType: (e.target.value || null) as TaxDetails['entityType'] })}>
            <option value="">Choose one</option>
            <option value="c_corp">C corporation</option>
            <option value="s_corp">S corporation</option>
            <option value="llc">LLC taxed as a partnership or sole owner</option>
            <option value="other">Something else</option>
          </Select>
        </Field>
        <Field label="State it was formed in">
          <Select disabled={!v.can.edit} value={d.formationState ?? ''} onChange={(e) => set({ formationState: e.target.value || null })}>
            {states}
          </Select>
        </Field>
        {input('incorporatedOn', 'Date it was formed', { type: 'date' })}
        {input('street', 'Street address')}
        {input('city', 'City')}
        <Field label="State">
          <Select disabled={!v.can.edit} value={d.state ?? ''} onChange={(e) => set({ state: e.target.value || null })}>
            {states}
          </Select>
        </Field>
        {input('zip', 'ZIP code', { placeholder: '94107' })}
        {input('activity', 'What the company does', { placeholder: 'Software' })}
        {input('activityCode', 'Business code', { placeholder: '513210', hint: 'Six digits, from last year’s return or the Form 1120 list. Software publishers use 513210.' })}
        <Field label="Accounting method for taxes">
          <Select disabled={!v.can.edit} value={d.accountingMethod ?? ''} onChange={(e) => set({ accountingMethod: (e.target.value || null) as TaxDetails['accountingMethod'] })}>
            <option value="">Choose one</option>
            <option value="accrual">Accrual</option>
            <option value="cash">Cash</option>
          </Select>
        </Field>
      </div>
      {v.can.edit && <SaveBar dirty={dirty} onSave={() => void act(() => api.taxes.details(v.year, d), 'Company details saved')} />}
    </Card>
  );
}

function Ein() {
  const { v, act, busy } = useTaxes();
  const { api } = useCompany();
  const toast = useToast();
  const [changing, setChanging] = useState(false);
  const [ein, setEin] = useState('');
  const [shown, setShown] = useState<string | null>(null);
  const edit = v.can.edit && (changing || !v.einLast4);
  const show = async () => {
    try {
      const { taxId } = await api.taxes.reveal(v.year);
      setShown(`${taxId.slice(0, 2)}-${taxId.slice(2)}`);
    } catch (err) {
      toast({ tone: 'error', title: 'The EIN could not be shown', body: errorMessage(err) });
    }
  };
  const save = async () => {
    if (await act(() => api.taxes.ein(v.year, ein), 'EIN saved')) {
      setEin('');
      setChanging(false);
      setShown(null);
    }
  };
  return (
    <Card title="EIN">
      {edit ? (
        <div className="form-row">
          <Field label="Employer identification number" hint="Nine digits, on the letter the IRS sent when the company was formed.">
            <Input autoComplete="off" inputMode="numeric" placeholder="12-3456789" value={ein} onChange={(e) => setEin(e.target.value)} />
          </Field>
        </div>
      ) : (
        <p className="num">{shown ?? (v.einLast4 ? `••-•••${v.einLast4}` : 'Not added yet')}</p>
      )}
      <div className="tax-foot">
        {edit && (
          <Button variant="primary" busy={busy && !!ein} disabled={ein.replace(/\D/g, '').length !== 9} onClick={() => void save()}>
            Save
          </Button>
        )}
        {changing && <Button onClick={() => setChanging(false)}>Cancel</Button>}
        {!edit && v.einLast4 && (
          <Button size="sm" icon={shown ? 'eyeOff' : 'eye'} onClick={() => (shown ? setShown(null) : void show())}>
            {shown ? 'Hide' : 'Show all of it'}
          </Button>
        )}
        {!edit && v.can.edit && (
          <Button size="sm" variant="ghost" onClick={() => setChanging(true)}>
            Change
          </Button>
        )}
      </div>
    </Card>
  );
}

const QUESTIONS: { key: 'foreignOwners' | 'relatedCompanies' | 'soldDigitalAssets' | 'foreignAccounts' | 'ownershipChanged' | 'oldSoftwareCosts' | 'claimsResearch'; label: string; hint?: string }[] = [
  { key: 'foreignOwners', label: 'Does a foreign person or company own 25% or more?' },
  { key: 'relatedCompanies', label: 'Does it own another company, or does another company own it?', hint: 'More than half, counting voting shares or value.' },
  { key: 'soldDigitalAssets', label: 'Did it sell, trade or pay with crypto or other digital assets?' },
  { key: 'foreignAccounts', label: 'Did it have a bank account outside the US?' },
  { key: 'ownershipChanged', label: 'Did more than half the ownership change in the last three years?', hint: 'Priced funding rounds count. This can limit how past losses are used.' },
  { key: 'oldSoftwareCosts', label: 'Are software costs from 2022 to 2024 still being deducted over five years?', hint: 'Look for amortization on last year’s return, Form 4562.' },
  { key: 'claimsResearch', label: 'Do you want to claim the R&D credit?', hint: 'For work that tried to solve a technical problem the team was unsure about.' },
];

function Questions() {
  const { v, act } = useTaxes();
  const { api } = useCompany();
  return (
    <Card title={`About ${v.year}`}>
      {QUESTIONS.map((q) => (
        <YesNo key={q.key} label={q.label} hint={q.hint} value={v.answers[q.key]} disabled={!v.can.edit} onChange={(value) => void act(() => api.taxes.answers(v.year, { [q.key]: value }))} />
      ))}
    </Card>
  );
}

const AMOUNTS: { key: 'losses' | 'payments' | 'officerPay' | 'federalTaxInBooks' | 'foreignResearch'; label: string; hint: string }[] = [
  { key: 'losses', label: 'Losses carried in from earlier years', hint: 'From last year’s return. Enter 0 if there are none.' },
  { key: 'payments', label: 'Federal income tax already paid for the year', hint: 'Quarterly estimates, anything carried over, and a payment with an extension.' },
  { key: 'officerPay', label: 'Wages paid to officers', hint: 'Part of payroll in the books. The return shows it on its own line.' },
  { key: 'federalTaxInBooks', label: 'Federal income tax recorded as an expense', hint: 'It is not deductible, so it is added back.' },
  { key: 'foreignResearch', label: 'Software development or research done outside the US', hint: 'It is deducted over 15 years instead of all at once.' },
];

function Amounts() {
  const { v, act } = useTaxes();
  const { api } = useCompany();
  return (
    <Card title="Amounts we need from you">
      {AMOUNTS.map((a) => (
        <div key={a.key} className="tax-row is-input">
          <div>
            {a.label}
            <small>{a.hint}</small>
          </div>
          <MoneyInput label={a.label} value={v.answers[a.key]} disabled={!v.can.edit} onSave={(value) => void act(() => api.taxes.answers(v.year, { [a.key]: value }), 'Saved')} />
        </div>
      ))}
    </Card>
  );
}

function LastReturn() {
  const { v, act } = useTaxes();
  const { api } = useCompany();
  const a = v.answers;
  const save = (patch: Partial<TaxAnswers>) => void act(() => api.taxes.answers(v.year, patch), 'Saved');
  const [note, setNote] = useState(a.openingNote ?? '');
  const check = v.checks.find((c) => c.key === 'opening')!;
  return (
    <Card title={`The ${v.year - 1} return`} actions={<Badge tone={check.done ? 'pos' : 'neutral'}>{check.done ? 'Checked' : 'To check'}</Badge>}>
      <YesNo label="Is this the company’s first tax return?" value={a.firstReturn} disabled={!v.can.edit} onChange={(firstReturn) => save({ firstReturn })} />
      {a.firstReturn === false && (
        <>
          <div className="tax-row is-input">
            <div>
              Total assets at year end
              <small>Form 1120, Schedule L, line 15, column (d)</small>
            </div>
            <MoneyInput label="Total assets at year end" value={a.priorTotalAssets} disabled={!v.can.edit} onSave={(priorTotalAssets) => save({ priorTotalAssets })} />
          </div>
          <div className="tax-row is-input">
            <div>
              Retained earnings at year end
              <small>Schedule L, line 25, column (d). Start with a minus sign if it is negative.</small>
            </div>
            <MoneyInput negative label="Retained earnings at year end" value={a.priorRetainedEarnings} disabled={!v.can.edit} onSave={(priorRetainedEarnings) => save({ priorRetainedEarnings })} />
          </div>
        </>
      )}
      {a.firstReturn !== null && (!check.done || a.openingNote) && (
        <>
          <p className="tax-text">{check.detail}</p>
          <Field label="Why they differ" hint="Your tax professional reads this before approving the return.">
            <Input value={note} disabled={!v.can.edit} onChange={(e) => setNote(e.target.value)} />
          </Field>
          {v.can.edit && <SaveBar dirty={note !== (a.openingNote ?? '')} onSave={() => save({ openingNote: note || null })} />}
        </>
      )}
    </Card>
  );
}

function States() {
  const { v, act, busy } = useTaxes();
  const { api } = useCompany();
  const [editing, setEditing] = useState<TaxStateAnswer | 'new' | null>(null);
  const states = v.answers.states;
  const save = (next: TaxStateAnswer[]) => act(() => api.taxes.answers(v.year, { states: next }), 'States saved');
  return (
    <Card
      title="Where the company does business"
      actions={
        v.can.edit && (
          <Button size="sm" icon="plus" onClick={() => setEditing('new')}>
            Add a state
          </Button>
        )
      }
    >
      <p className="tax-text">Each state with people, an office, stock or sales. Remote employees count where they live. Ducat uses this to find the state returns.</p>
      {[...(states ?? [])].sort((a, b) => a.state.localeCompare(b.state)).map((s) => (
        <div key={s.state} className="tax-row">
          <div>
            {v.stateNames[s.state]}
            <small>
              {[s.presence && 'People or property there', s.payroll > 0 && `$${(s.payroll / 100).toLocaleString('en-US')} in pay`, s.sales > 0 && `$${(s.sales / 100).toLocaleString('en-US')} in sales`]
                .filter(Boolean)
                .join(' · ') || 'Nothing entered'}
            </small>
          </div>
          {v.can.edit && (
            <span>
              <Button size="sm" onClick={() => setEditing(s)}>
                Change
              </Button>{' '}
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => void save(states!.filter((x) => x.state !== s.state))}>
                Remove
              </Button>
            </span>
          )}
        </div>
      ))}
      {states === null && v.can.edit && (
        <div className="tax-foot">
          <Button size="sm" onClick={() => void save([])}>
            There are none
          </Button>
        </div>
      )}
      {editing && (
        <StateModal
          value={editing === 'new' ? null : editing}
          taken={(states ?? []).map((s) => s.state)}
          onClose={() => setEditing(null)}
          onSave={async (s) => {
            if (await save([...(states ?? []).filter((x) => x.state !== s.state), s])) setEditing(null);
          }}
        />
      )}
    </Card>
  );
}

function StateModal({ value, taken, onClose, onSave }: { value: TaxStateAnswer | null; taken: string[]; onClose: () => void; onSave: (s: TaxStateAnswer) => void }) {
  const { v, busy } = useTaxes();
  const [s, setS] = useState<TaxStateAnswer>(value ?? { state: '', presence: false, payroll: 0, sales: 0 });
  return (
    <Modal
      title={value ? v.stateNames[value.state]! : 'Add a state'}
      onClose={onClose}
      busy={busy}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" busy={busy} disabled={!s.state} onClick={() => onSave(s)}>
            Save
          </Button>
        </>
      }
    >
      <div className="form">
        {!value && (
          <Field label="State">
            <Select value={s.state} onChange={(e) => setS({ ...s, state: e.target.value })}>
              <option value="">Choose a state</option>
              {Object.entries(v.stateNames)
                .filter(([code]) => !taken.includes(code))
                .map(([code, name]) => (
                  <option key={code} value={code}>
                    {name}
                  </option>
                ))}
            </Select>
          </Field>
        )}
        <YesNo label="Does anyone work there, or is there an office, stock or equipment?" value={s.presence} onChange={(presence) => setS({ ...s, presence })} />
        <div className="tax-row is-input">
          <div>
            Pay to people there
            <small>For the year, from your payroll report</small>
          </div>
          <MoneyInput label="Pay to people there" value={s.payroll} onSave={(payroll) => setS((was) => ({ ...was, payroll: payroll ?? 0 }))} />
        </div>
        <div className="tax-row is-input">
          <div>
            Sales to customers there
            <small>For the year. Software counts where the customer uses it.</small>
          </div>
          <MoneyInput label="Sales to customers there" value={s.sales} onSave={(sales) => setS((was) => ({ ...was, sales: sales ?? 0 }))} />
        </div>
      </div>
    </Modal>
  );
}

function Owners() {
  const { v, act, busy } = useTaxes();
  const { api } = useCompany();
  const confirm = useConfirm();
  const [editing, setEditing] = useState<TaxOwner | 'new' | null>(null);
  const remove = async (o: TaxOwner) => {
    if (await confirm({ title: `Remove ${o.name}?`, body: <p>Their details and tax ID are deleted.</p>, confirmLabel: 'Remove', danger: true })) {
      await act(() => api.taxes.removeOwner(v.year, o.id), `${o.name} removed`);
    }
  };
  return (
    <Card
      flush
      title="Who owns it"
      actions={
        v.can.edit && (
          <Button size="sm" icon="plus" onClick={() => setEditing('new')}>
            Add
          </Button>
        )
      }
    >
      {v.owners.length === 0 ? (
        <EmptyState icon="user" title="No owners yet">
          Add everyone with 20% or more. The return names them.
        </EmptyState>
      ) : (
        <div className="table-scroll">
          <table className="table">
            <thead>
              <tr>
                <th>Name</th>
                <th className="num">Share</th>
                <th>Tax ID</th>
                <th aria-label="Actions" />
              </tr>
            </thead>
            <tbody>
              {v.owners.map((o) => (
                <tr key={o.id}>
                  <td>
                    {o.name}
                    <span className="tax-sub">{[o.title, !o.usPerson && 'Not a US person'].filter(Boolean).join(' · ')}</span>
                  </td>
                  <td className="num">{o.shareBps / 100}%</td>
                  <td>{o.taxIdLast4 ? <TaxId ownerId={o.id} last4={o.taxIdLast4} /> : <span className="faint">{o.shareBps >= 2000 ? 'Needed' : 'Not needed'}</span>}</td>
                  <td className="num">
                    {v.can.edit && (
                      <>
                        <Button size="sm" onClick={() => setEditing(o)}>
                          Change
                        </Button>{' '}
                        <Button size="sm" variant="ghost" disabled={busy} onClick={() => void remove(o)}>
                          Remove
                        </Button>
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {editing && <OwnerModal owner={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
    </Card>
  );
}

function TaxId({ ownerId, last4 }: { ownerId: string; last4: string }) {
  const { v } = useTaxes();
  const { api } = useCompany();
  const toast = useToast();
  const [shown, setShown] = useState<string | null>(null);
  return (
    <Button
      size="sm"
      variant="ghost"
      onClick={() =>
        shown
          ? setShown(null)
          : void api.taxes.reveal(v.year, ownerId).then(
              ({ taxId }) => setShown(taxId),
              (err: unknown) => toast({ tone: 'error', title: 'The tax ID could not be shown', body: errorMessage(err) }),
            )
      }
    >
      {shown ?? `•••••${last4}`}
    </Button>
  );
}

function OwnerModal({ owner, onClose }: { owner: TaxOwner | null; onClose: () => void }) {
  const { v, act, busy } = useTaxes();
  const { api } = useCompany();
  const [name, setName] = useState(owner?.name ?? '');
  const [title, setTitle] = useState(owner?.title ?? '');
  const [share, setShare] = useState(owner ? String(owner.shareBps / 100) : '');
  const [usPerson, setUsPerson] = useState(owner?.usPerson ?? true);
  const [taxId, setTaxId] = useState('');
  const [error, setError] = useState<string | null>(null);
  const save = async () => {
    const pct = Number(share);
    if (!name.trim()) return setError('Enter a name.');
    if (!share.trim() || !Number.isFinite(pct) || pct < 0 || pct > 100) return setError('Enter a share from 0 to 100.');
    if (taxId && taxId.replace(/\D/g, '').length !== 9) return setError('A tax ID has nine digits.');
    setError(null);
    const ok = await act(
      () => api.taxes.saveOwner(v.year, { name, title: title || null, shareBps: Math.round(pct * 100), usPerson, taxId: taxId || undefined }, owner?.id),
      owner ? 'Owner changed' : 'Owner added',
    );
    if (ok) onClose();
  };
  return (
    <Modal
      title={owner ? `Change ${owner.name}` : 'Add an owner'}
      onClose={onClose}
      busy={busy}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" busy={busy} onClick={() => void save()}>
            Save
          </Button>
        </>
      }
    >
      <div className="form">
        <Field label="Name">
          <Input value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <div className="tax-form">
          <Field label="Title" optional>
            <Input value={title} placeholder="President" onChange={(e) => setTitle(e.target.value)} />
          </Field>
          <Field label="Share, in percent">
            <Input inputMode="decimal" value={share} placeholder="60" onChange={(e) => setShare(e.target.value)} />
          </Field>
        </div>
        <YesNo label="Are they a US citizen, resident or company?" value={usPerson} onChange={setUsPerson} />
        <Field label="Tax ID" hint={owner?.taxIdLast4 ? `One ending in ${owner.taxIdLast4} is on file. Leave this empty to keep it.` : 'Needed for anyone with 20% or more. Encrypted when saved.'}>
          <Input autoComplete="off" inputMode="numeric" value={taxId} onChange={(e) => setTaxId(e.target.value)} />
        </Field>
        <FormError message={error} />
      </div>
    </Modal>
  );
}

function Preparer() {
  const { v, act, busy } = useTaxes();
  const { api, isOwner, path } = useCompany();
  const [open, setOpen] = useState(false);
  const p = v.preparer;
  return (
    <Card title="Your tax professional">
      {p ? (
        <>
          <p className="tax-table-name">{p.name}</p>
          <p className="tax-text">{p.email}</p>
          {!p.joined && (
            <p className="tax-text" style={{ marginTop: 10 }}>
              They have not joined yet. Invite that address as a viewer, and only they will see this in Taxes.
            </p>
          )}
        </>
      ) : (
        <p className="tax-text">An enrolled agent, CPA or attorney checks the return, approves it and files it with their own software. They cannot be an admin of this company.</p>
      )}
      {isOwner && v.can.edit && (
        <div className="tax-foot">
          {p && !p.joined && (
            <LinkButton size="sm" variant="primary" to={path('settings/members')}>
              Invite them
            </LinkButton>
          )}
          <Button size="sm" onClick={() => setOpen(true)}>
            {p ? 'Change' : 'Choose one'}
          </Button>
        </div>
      )}
      {open && <PreparerModal onClose={() => setOpen(false)} busy={busy} onSave={async (input) => void ((await act(() => api.taxes.preparer(v.year, input), 'Tax professional saved')) && setOpen(false))} />}
    </Card>
  );
}

function PreparerModal({ onClose, onSave, busy }: { onClose: () => void; onSave: (p: { name: string; email: string }) => void; busy: boolean }) {
  const { v } = useTaxes();
  const { api } = useCompany();
  const members = useQuery(() => api.members(), [api]);
  const [name, setName] = useState(v.preparer?.name ?? '');
  const [email, setEmail] = useState(v.preparer?.email ?? '');
  const choices = (members.data?.members ?? []).filter((m) => m.role !== 'owner');
  return (
    <Modal
      title="Choose your tax professional"
      description="They see this company’s books and taxes. They can approve and file, but not change the books."
      onClose={onClose}
      busy={busy}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" busy={busy} disabled={!name.trim() || !email.includes('@')} onClick={() => onSave({ name, email })}>
            Save
          </Button>
        </>
      }
    >
      <div className="form">
        {choices.length > 0 && (
          <Field label="Someone already here" optional>
            <Select
              value={choices.find((m) => m.email === email)?.userId ?? ''}
              onChange={(e) => {
                const m = choices.find((x) => x.userId === e.target.value);
                if (m) {
                  setName(m.name);
                  setEmail(m.email);
                }
              }}
            >
              <option value="">Choose a person</option>
              {choices.map((m) => (
                <option key={m.userId} value={m.userId}>
                  {m.name}
                </option>
              ))}
            </Select>
          </Field>
        )}
        <Field label="Name">
          <Input value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label="Email" hint="The address they sign in to Ducat with.">
          <Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
        </Field>
      </div>
    </Modal>
  );
}
