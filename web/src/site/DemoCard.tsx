import type { Demo } from './types';
import { Icon } from '../ui/Icon';

/** A page's worked example, drawn like a slip of paper beside its opening. */
export function DemoCard({ demo }: { demo: Demo }) {
  return (
    <figure className="site-demo">
      <figcaption>
        {demo.title} <span>Example</span>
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
      {demo.kind === 'steps' && (
        <ul>
          {demo.steps.map((step) => (
            <li key={step.text} data-done={step.done}>
              <span className="site-demo-tick">{step.done && <Icon name="check" size={13} strokeWidth={2.4} />}</span>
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
            <p key={line.text} data-from={line.from}>{line.text}</p>
          ))}
        </div>
      )}
    </figure>
  );
}
