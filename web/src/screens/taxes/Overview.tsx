import { useState } from 'react';
import { Link } from 'react-router-dom';
import type { TaxCheck } from '@florin/shared';
import { fullDay } from '../../lib/format';
import { useCompany } from '../../state/company';
import { Icon } from '../../ui/Icon';
import { Badge, Button, Card, cx, LinkButton, Notice, Select } from '../../ui/primitives';
import { isLate, Stages, standing, usd, useTaxes } from './shared';

/** Every return the company files for the year, and what they all wait for. */
export function Overview() {
  const { v, act, busy, to } = useTaxes();
  const { api, path } = useCompany();
  const [adding, setAdding] = useState('');
  const asked = v.questions.filter((q) => q.answer === null).length;
  const done = v.checks.filter((c) => c.done).length;
  const ready = v.checks.every((c) => c.done) && v.outOfScope.length === 0;
  const elsewhere = v.returns.filter((r) => r.handling === 'other_preparer');

  const WHERE: Record<string, { to: string; label: string }> = {
    closed: { to: path('close'), label: 'Close months' },
    reconciled: { to: path(`close/${v.year}-12`), label: 'Reconcile' },
    sorted: { to: path('transactions?tab=review'), label: 'Open transactions' },
    opening: { to: to('details'), label: 'Enter last year’s figures' },
    preparer: { to: v.preparer ? path('settings/members') : to('details'), label: v.preparer ? 'Invite them' : 'Choose one' },
    returns: { to: to(`returns/${v.returns.find((r) => !r.confirmed || r.missing.length)?.key ?? 'US'}`), label: 'Check the returns' },
    mapped: { to: to('books'), label: 'Check accounts' },
    research: { to: to('research'), label: 'Open R&D credit' },
  };
  const action = (c: TaxCheck) => (c.key === 'ended' ? null : (WHERE[c.key] ?? { to: to('details'), label: 'Continue' }));

  return (
    <>
      <Stages />

      {v.outOfScope.length > 0 && (
        <Notice tone="warn" title="Ducat cannot prepare this return">
          {v.outOfScope.join(' ')} A specialist needs to take it. Your books are still ready to share with them.
        </Notice>
      )}
      {asked > 0 && (
        <Notice tone="warn" icon="message" title={asked === 1 ? 'A question is waiting for an answer' : `${asked} questions are waiting for answers`} action={<LinkButton size="sm" to={to('review')}>Open</LinkButton>} />
      )}
      {v.package?.state === 'books' && (
        <Notice tone="warn" title={v.stage === 'file' || v.stage === 'done' ? 'The books changed after this return was signed' : 'The books changed since this package was prepared'}>
          {v.stage === 'file' || v.stage === 'done'
            ? 'The amounts here are what was signed, and the books no longer match them. Ask your tax professional whether the return needs to be amended.'
            : 'The old figures cannot be signed or filed. Close the books again, then prepare a new package.'}
        </Notice>
      )}
      {v.stage === 'sign' && v.can.sign && (
        <Notice tone="pos" icon="check" title={`Your ${v.year} return is ready to sign`} action={<LinkButton size="sm" variant="primary" to={to('sign')}>Review and sign</LinkButton>} />
      )}

      <Card flush title={`Your ${v.year} returns`}>
        <div className="table-scroll">
          <table className="table tax-returns">
            <thead>
              <tr>
                <th>Return</th>
                <th>Due</th>
                <th className="num">Estimate</th>
                <th>Status</th>
                <th aria-label="Actions" />
              </tr>
            </thead>
            <tbody>
              {v.returns.map((r) => {
                const s = standing(r, v);
                return (
                  <tr key={r.key}>
                    <td>
                      <Link to={to(`returns/${r.key}`)} className="tax-table-name">
                        {r.jurisdiction}, {r.form}
                      </Link>
                      <span className="tax-sub">{r.reason}</span>
                    </td>
                    <td>
                      {r.due ? fullDay(r.due) : 'Not set'}
                      {isLate(r) && <span className="tax-sub tax-late">Past due</span>}
                      {r.extension && r.extendedDue && <span className="tax-sub">Extended to {fullDay(r.extendedDue)}</span>}
                    </td>
                    <td className="num">{r.tax === null ? <span className="faint">—</span> : usd(r.tax)}</td>
                    <td>
                      <Badge tone={s.tone}>{s.label}</Badge>
                    </td>
                    <td className="num">
                      <LinkButton size="sm" variant={s.tone === 'warn' && v.can.edit ? 'primary' : 'secondary'} to={to(`returns/${r.key}`)}>
                        {s.tone === 'warn' && v.can.edit ? 'Answer' : 'Open'}
                      </LinkButton>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {v.can.edit && (
          <div className="tax-item">
            <div className="tax-foot" style={{ marginTop: 0 }}>
              <Select aria-label="Add a state" value={adding} onChange={(e) => setAdding(e.target.value)}>
                <option value="">Add a state we missed</option>
                {Object.entries(v.stateNames)
                  .filter(([code]) => !v.returns.some((r) => r.key === code))
                  .map(([code, name]) => (
                    <option key={code} value={code}>
                      {name}
                    </option>
                  ))}
              </Select>
              {adding && (
                <Button
                  busy={busy}
                  onClick={async () => {
                    if (await act(() => api.taxes.saveReturn(v.year, adding, {}), `${v.stateNames[adding]} added`)) setAdding('');
                  }}
                >
                  Add
                </Button>
              )}
            </div>
          </div>
        )}
      </Card>

      {elsewhere.length > 0 && (
        <Notice title={`Ducat does not prepare ${elsewhere.map((r) => r.jurisdiction).join(', ')} yet`}>
          You need another preparer for {elsewhere.length === 1 ? 'that return' : 'those returns'}. You can keep the date and confirmation here.
        </Notice>
      )}

      <Card flush title="Shared by every return" actions={<span className="faint">{`${done} of ${v.checks.length} done`}</span>}>
        <div className="checklist">
          {v.checks.map((c) => {
            const go = !c.done && v.can.edit ? action(c) : null;
            return (
              <div key={c.key} className={cx('check-step', c.done && 'is-done')}>
                <span className="check-mark">{c.done && <Icon name="check" size={12} />}</span>
                <div className="check-step-text">
                  <p className="check-step-title">{c.title}</p>
                  <p className="tax-text">{c.detail}</p>
                </div>
                {go && (
                  <div className="check-step-side">
                    <LinkButton size="sm" to={go.to}>
                      {go.label}
                    </LinkButton>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </Card>

      {ready && v.can.edit && (!v.package || v.package.state === 'books') && (
        <Card title="Everything is ready">
          <p className="tax-text">Ducat freezes the figures as they stand and hands them to {v.preparer?.name}. If the books change after that, the package has to be made again.</p>
          <div className="tax-foot">
            <Button variant="primary" busy={busy} onClick={() => void act(() => api.taxes.prepare(v.year), `The ${v.year} package is ready for review`)}>
              Prepare the tax package
            </Button>
          </div>
        </Card>
      )}
    </>
  );
}
