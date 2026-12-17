import { useState } from 'react';
import { isoToday } from '@florin/shared';
import { fullDay } from '../../lib/format';
import { useSession } from '../../state/session';
import { useCompany } from '../../state/company';
import { Button, Card, Checkbox, Field, Input, LinkButton, Notice } from '../../ui/primitives';
import { byLine, Computation, isSigned, Stages, usd, useTaxes } from './shared';

/** An officer reads the return the professional approved, and signs that exact version. */
export function Sign() {
  const { v, act, busy, to } = useTaxes();
  const { api, company } = useCompany();
  const { session } = useSession();
  const [examined, setExamined] = useState(false);
  const [authorize, setAuthorize] = useState(false);
  const [name, setName] = useState(session?.user.name ?? '');
  const [title, setTitle] = useState('');
  const pkg = v.package;
  const ready = !!pkg?.review && pkg.state === 'current';
  const legal = v.details.legalName ?? company.name;
  const federal = v.returns.find((r) => r.key === 'US');
  const owed = v.figures.federal.due;
  const due = federal?.due ?? null;
  const late = due !== null && due < isoToday();
  const draft = v.documents.find((d) => d.kind === 'draft_return');

  return (
    <>
      <Stages />
      {pkg?.signature && !isSigned(v) && (
        <Notice tone="warn" title="The return changed after it was signed">
          That signature no longer counts. The professional has to approve the new figures before you sign again.
        </Notice>
      )}
      <div className="tax-split">
        <div>
          <Card title="How we got to your tax" actions={<LinkButton size="sm" to={to('books')}>See every line</LinkButton>}>
            <Computation />
          </Card>
          {draft && (
            <Card>
              <div className="tax-row">
                <div>
                  {v.year} Form 1120, draft return
                  <small>{draft.name}</small>
                </div>
                <a className="btn btn-secondary" href={api.taxes.documentUrl(v.year, draft.id)} target="_blank" rel="noreferrer">
                  <span>Read return</span>
                </a>
              </div>
            </Card>
          )}
        </div>
        <div>
          <Card title="Sign">
            {pkg?.signature && isSigned(v) ? (
              <p className="tax-text">
                Signed by {byLine(`${pkg.signature.name}, ${pkg.signature.title}`, pkg.signature.at)}. {federal?.status === 'open' && `${v.preparer?.name} can file it now.`}
              </p>
            ) : !ready ? (
              <p className="tax-text">There is nothing to sign yet. {v.preparer ? `${v.preparer.name} has to approve the return first.` : 'Choose a tax professional first.'}</p>
            ) : !v.can.sign ? (
              <p className="tax-text">An admin who is an officer of the company signs this.</p>
            ) : (
              <>
                <div className="tax-check">
                  <Checkbox checked={examined} onChange={setExamined} label="I have read the complete return" />
                  <span>I have read the complete return, and to the best of my knowledge it is true, correct and complete.</span>
                </div>
                <div className="tax-check">
                  <Checkbox checked={authorize} onChange={setAuthorize} label="I am an officer" />
                  <span>
                    I am an officer allowed to sign for {legal}, and I authorize {v.preparer?.name} to e-file it.
                  </span>
                </div>
                <div className="form">
                  <Field label="Full name">
                    <Input value={name} onChange={(e) => setName(e.target.value)} />
                  </Field>
                  <Field label="Title">
                    <Input value={title} placeholder="President" onChange={(e) => setTitle(e.target.value)} />
                  </Field>
                  <Button
                    variant="primary"
                    busy={busy}
                    disabled={!examined || !authorize || !name.trim() || !title.trim()}
                    onClick={() => void act(() => api.taxes.sign(v.year, { packageId: pkg!.id, hash: pkg!.hash, name, title, examined, authorize }), 'Signed')}
                  >
                    Approve and sign
                  </Button>
                  <p className="tax-sub">{v.preparer?.name} will also send you Form 8879-CORP, the IRS form that lets them file for you.</p>
                </div>
              </>
            )}
          </Card>
          {federal?.paidOn ? (
            <Card title="Paid">
              <p className="tax-text">The federal payment was recorded on {fullDay(federal.paidOn)}.</p>
            </Card>
          ) : owed > 0 ? (
            <Card title={late || !due ? `Pay ${usd(owed)}` : `Pay ${usd(owed)} by ${fullDay(due)}`}>
              <p className="tax-text">
                {late && `This was due ${fullDay(due)}, and interest adds up until it is paid. `}Pay the IRS directly. Ducat does not move this money. An extension gives more time to file, not to pay.
              </p>
              <div className="tax-foot">
                <a className="btn btn-secondary" href="https://www.irs.gov/payments" target="_blank" rel="noreferrer">
                  <span>See how to pay</span>
                </a>
              </div>
            </Card>
          ) : (
            <Card title="Nothing left to pay">
              <p className="tax-text">Any overpayment is refunded or carried to next year, as your professional sets on the return.</p>
            </Card>
          )}
        </div>
      </div>
    </>
  );
}
