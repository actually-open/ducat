import { Icon, Mark } from '../ui/Icon';
import type { Demo } from './types';

function Merchant({ name }: { name: string }) {
  return (
    <svg className="merchant-logo" viewBox="0 0 24 24" aria-hidden="true">
      {name === 'Figma' ? (
        <>
          <path fill="#ee4e24" d="M12 0H8a4 4 0 1 0 0 8h4z" />
          <path fill="#f7786e" d="M12 0h4a4 4 0 0 1 0 8h-4z" />
          <path fill="#a55eff" d="M12 8H8a4 4 0 1 0 0 8h4z" />
          <circle cx="16" cy="12" r="4" fill="#16b8eb" />
          <path fill="#01a673" d="M12 16H8a4 4 0 1 0 4 4z" />
        </>
      ) : name === 'Delta' ? (
        <>
          <path d="M12 1 1 18l11-5 11 5z" fill="#dc1632" />
          <path d="M12 1v12l11 5zM1 21l11-6v6z" fill="#9f0e2b" />
          <path d="M12 15v6h11z" fill="#cf1735" />
        </>
      ) : (
        <path
          fill="currentColor"
          d="M22 20v.1H11v-.1a16 16 0 0 0 3.6-3.1h4.1zM19 5l-3-3h-.1c0 6.4-6.4 14.2-14.6 14.6v.1L4.6 20C11.8 19.7 19 11.3 19 5Z"
        />
      )}
    </svg>
  );
}

export function Statement({ demo, logo }: { demo: Extract<Demo, { kind: 'statement' }>; logo?: string }) {
  const { card, caption, rows, total } = demo;
  return (
    <figure className="stage" aria-label={`Example ${caption}`}>
      <div className="arch" />
      {card ? (
        <div className="credit" aria-hidden="true">
          <div className="card-name">
            {card === 'Ramp' ? (
              <>
                ramp
                <Merchant name="Ramp" />
              </>
            ) : (
              'Brex'
            )}
          </div>
          <svg className="chip" viewBox="0 0 42 33">
            <rect x=".5" y=".5" width="41" height="32" rx="6" fill="#c4ac77" />
            <path
              d="M0 10h11l6-5h9l5 5h11M0 22h11l6 6h9l5-6h11M0 16h11V10M11 16v6M42 16H31V10M31 16v6M14 0l3 5M29 0l-3 5M14 33l3-5m12 5-3-5"
              fill="none"
              stroke="#795b39"
              strokeWidth=".9"
            />
          </svg>
          <div className="tail">•••• &nbsp;0816</div>
        </div>
      ) : (
        <div className="book" aria-hidden="true">
          <Mark />
          <span>Ducat</span>
        </div>
      )}
      <div className="slip">
        <div className="stock">
          {logo && !card && <img className="slip-logo" src={logo} alt="" width="25" height="25" />}
          <div className="slip-title">{caption}</div>
          <div className="items">
            {rows.map(({ label, value }) => (
              <div className="tally" key={label} data-entry={card && (value.startsWith('−') ? 'credit' : 'purchase')}>
                {card === 'Ramp' && <Merchant name={label} />}
                {label}
                <span>{value}</span>
              </div>
            ))}
          </div>
          <div className="tally sum">
            {total.label}
            <span>{total.value}</span>
          </div>
          {card && (
            <div className="match-note">
              <Icon name="check" /> Matched to bank
            </div>
          )}
        </div>
        <svg className="clip" viewBox="0 0 25 60" aria-hidden="true">
          <path
            d="M21 20V10C21-1 3-1 3 10v37c0 12 15 12 15 0V22C18 15 9 15 9 22v22"
            fill="none"
            stroke="currentColor"
            strokeWidth="3.6"
            strokeLinecap="round"
          />
        </svg>
      </div>
    </figure>
  );
}

/** The line origins follow the middle of each row, even on a two- or four-line payout. */
export function Connections({ count }: { count: number }) {
  return (
    <div className="wire" aria-hidden="true">
      <svg className="curves" viewBox="0 0 300 180" preserveAspectRatio="none" fill="none" stroke="currentColor">
        {Array.from({ length: count }, (_, i) => {
          const y = ((i + 0.5) * 180) / count;
          return (
            <g key={i}>
              <path d={`M16 ${y} C97 ${y} 55 90 135 90`} />
              <circle cx="16" cy={y} r="2.5" fill="currentColor" />
            </g>
          );
        })}
        <path d="M150 90H293m-10-6 10 6-10 6" />
      </svg>
      <Mark size={96} />
    </div>
  );
}

function Key() {
  return (
    <svg className="object" viewBox="0 0 140 140" aria-hidden="true">
      <g transform="rotate(36 70 70)" fill="#d5b77e" stroke="#73552e" strokeWidth="1.4" strokeLinejoin="round">
        <path d="M64 53h12v77q-6 6-12 0Z" />
        <path d="M75 101h22v9h-7v7h7v10H75Z" />
        <path
          d="M58 19c2-17 22-17 24 0 21-4 25 20 12 25-9 4-12 10-14 16H60c-2-6-5-12-14-16-13-5-9-29 12-25ZM56 33a14 14 0 1 0 28 0 14 14 0 1 0-28 0Z"
          fillRule="evenodd"
        />
        <rect x="55" y="56" width="30" height="7" rx="3.5" />
        <rect x="59" y="65" width="22" height="5" rx="2.5" />
        <rect x="60" y="91" width="20" height="7" rx="3" />
        <rect x="60" y="126" width="20" height="5" rx="2.5" />
      </g>
    </svg>
  );
}

function Receipt() {
  return (
    <svg className="object" viewBox="0 0 140 140" aria-hidden="true">
      <g transform="rotate(9 70 70)">
        <rect x="28" y="12" width="87" height="114" fill="#bc945d" transform="rotate(6 70 70)" />
        <path
          d="M24 9h88v109l-6 6-7-6-6 6-6-6-7 6-6-6-6 6-7-6-6 6-6-6-6 6-6-6-6 6-7-6Z"
          fill="#fff9e9"
          stroke="#d9c49c"
        />
        <path
          d="M35 29h27M35 46h66M35 53h42m8 0h16M35 60h37m13 0h16M35 67h43m7 0h16M35 74h30m20 0h16M35 81h66M35 91h36m12 0h18"
          fill="none"
          stroke="#bba278"
          strokeWidth="2"
        />
        <circle cx="102" cy="104" r="24" fill="#183f36" stroke="#ded2b3" strokeWidth="3" />
        <path
          d="m90 104 8 8 16-17"
          fill="none"
          stroke="#fff1c2"
          strokeWidth="4"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </g>
    </svg>
  );
}

/** Connect an account, link the two services, then check the first import. */
export function ConnectionArt({ index, logo }: { index: number; logo: string }) {
  if (index === 0) return <Key />;
  if (index === 2) return <Receipt />;
  return (
    <span className="object linked">
      <img src={logo} alt="" loading="lazy" />
      <Mark />
    </span>
  );
}
