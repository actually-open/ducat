import { Mark } from '../ui/Icon';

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
