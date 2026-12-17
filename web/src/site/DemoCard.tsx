import { Icon, Mark, Wordmark } from '../ui/Icon';
import type { Demo } from './types';

function Bars({ demo }: { demo: Extract<Demo, { kind: 'bars' }> }) {
  const scale = demo.unit === '%' ? 100 : Math.max(1, ...demo.rows.map((row) => row.value));
  return (
    <dl className="site-margins">
      {demo.rows.map(({ label, value }) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>
            {demo.unit === '%' ? `${value}%` : `$${value.toLocaleString('en-US')}`}
            <span aria-hidden="true"><span style={{ width: `${(100 * value) / scale}%` }} /></span>
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** A worked example. Use selectable text so amounts and statuses also read well without the illustration. */
export function DemoCard({ demo, logo }: { demo: Demo; logo?: string }) {
  if (demo.kind === 'filing') {
    return (
      <figure className="site-return">
        <figcaption><Wordmark size={23} /><span>Example</span></figcaption>
        <p>{demo.title}</p>
        <strong>{demo.company}</strong>
        <dl>
          <div><dt>Tax year</dt><dd>{demo.year}</dd></div>
          <div><dt>Prepared by</dt><dd>Ducat</dd></div>
          <div><dt>Reviewed by</dt><dd>Enrolled tax professional</dd></div>
        </dl>
        <span className="site-stamp">Filed</span>
      </figure>
    );
  }
  return (
    <figure className="site-demo" data-kind={demo.kind}>
      <figcaption>
        {logo ? <img src={logo} alt="" width="24" height="24" /> : <Mark size={23} />}
        {demo.title} <small>Example</small>
      </figcaption>
      {demo.kind === 'table' && (
        <>
          <dl>
            {demo.rows.map((row) => (
              <div key={row.label}>
                <dt>{row.label}</dt>
                <dd>{row.value}</dd>
              </div>
            ))}
            {demo.total && (
              <div className="site-demo-total">
                <dt>{demo.total.label}</dt>
                <dd>{demo.total.value}</dd>
              </div>
            )}
          </dl>
          {demo.note && <p>{demo.note}</p>}
        </>
      )}
      {demo.kind === 'bars' && (
        <>
          <Bars demo={demo} />
          <p>{demo.note}</p>
        </>
      )}
      {demo.kind === 'steps' && (
        <ul>
          {demo.steps.map((step) => (
            <li key={step.text} data-done={step.done}>
              <span className="site-demo-tick">
                {step.done && <Icon name="check" size={14} strokeWidth={2.2} />}
                <span className="lp-speaker">{step.done ? 'Completed' : 'Pending'}</span>
              </span>
              {step.text}
              {step.note && <small>{step.note}</small>}
            </li>
          ))}
        </ul>
      )}
      {demo.kind === 'trail' && (
        <ol>
          {demo.steps.map((step) => (
            <li key={step.label}>
              <small>{step.label}</small>
              {step.value}
            </li>
          ))}
        </ol>
      )}
      {demo.kind === 'chat' && (
        <div className="site-demo-chat">
          {demo.lines.map((line) => (
            <p key={line.text} className="lp-bubble" data-from={line.from === 'you' ? 'You' : 'Reply'} data-tail="true">
              <span className="lp-speaker">{line.from === 'you' ? 'You' : demo.title} </span>
              {line.text}
            </p>
          ))}
        </div>
      )}
    </figure>
  );
}
