import type { ReactNode } from 'react';
import { SYMBOL } from '../ui/Icon';
import '../styles/temple.css';

const TAN = { light: '#e3d0a6', mid: '#d0b988', dark: '#ab925f' };
const MARBLE = { light: '#fbf3e1', mid: '#efe3c8', dark: '#cfbc93' };
/** Black, a little lighter in dark mode so it stays off the page (see temple.css). */
const INK = { light: 'var(--ink-light)', mid: 'var(--ink-mid)', dark: 'var(--ink-dark)' };
type Tone = typeof TAN;

const SPARKLES = [
  { x: 28, y: 130, size: 34, color: TAN.mid, delay: 0 },
  { x: 700, y: 96, size: 42, color: INK.mid, delay: 0.6 },
  { x: 728, y: 520, size: 26, color: TAN.mid, delay: 1.2 },
  { x: -4, y: 500, size: 26, color: INK.mid, delay: 1.8 },
];

function Column({ x }: { x: number }) {
  return (
    <g transform={`translate(${x} 0)`}>
      <path d="M10 262 H62 L66 636 H6Z" fill={MARBLE.mid} />
      <path d="M10 262 H24 L21 636 H6Z" fill={MARBLE.light} />
      <path d="M48 262 H62 L66 636 H51Z" fill={MARBLE.dark} />
      <path d="M35 282 V618" stroke={MARBLE.dark} strokeWidth="4" strokeLinecap="round" />
      <rect x="-4" y="240" width="80" height="24" rx="8" fill={MARBLE.light} />
      <rect x="4" y="262" width="64" height="10" rx="5" fill={MARBLE.dark} />
      <rect x="-4" y="624" width="80" height="22" rx="8" fill={MARBLE.light} />
    </g>
  );
}

/** A small Roman temple in tan and black with the Ducat symbol in its roof. What stands between its columns is the caller's. */
function Temple({ children }: { children: ReactNode }) {
  return (
    <svg className="temple" viewBox="0 0 720 780" aria-hidden="true">
      <ellipse className="temple-shadow" cx="360" cy="752" rx="250" ry="20" />
      <g className="temple-float">
        {children}
        <Column x={78} />
        <Column x={570} />

        {/* the steps it stands on */}
        <rect x="52" y="642" width="616" height="34" rx="10" fill={TAN.light} />
        <rect x="52" y="664" width="616" height="16" rx="8" fill={TAN.dark} />
        <rect x="24" y="676" width="672" height="40" rx="12" fill={INK.mid} />
        <path d="M24 700 H696 V704 Q696 716 684 716 H36 Q24 716 24 704Z" fill={INK.dark} />

        {/* the roof */}
        <rect x="52" y="206" width="616" height="38" rx="10" fill={MARBLE.mid} />
        <path d="M52 230 H668 V234 Q668 244 658 244 H62 Q52 244 52 234Z" fill={MARBLE.dark} />
        <path d="M34 178 L336 30 Q360 18 384 30 L686 178 Q704 188 698 202 Q694 212 680 212 H40 Q26 212 22 202 Q16 188 34 178Z" fill={TAN.mid} />
        <path d="M34 178 L336 30 Q360 18 384 30 L686 178 Q700 186 699 196 L384 58 Q360 47 336 58 L21 196 Q20 186 34 178Z" fill={TAN.light} />
        <path d="M140 190 L345 92 Q360 85 375 92 L580 190Z" fill={TAN.dark} />

        <circle cx="360" cy="138" r="57" fill="#1e1e1b" />
        <path transform="translate(360 138) scale(0.48) translate(-120 -120)" fillRule="evenodd" d={SYMBOL} fill="#fff" />
      </g>
      {SPARKLES.map(({ x, y, size, color, delay }) => (
        <g key={`${x}-${y}`} transform={`translate(${x} ${y}) scale(${size})`}>
          <path className="temple-sparkle" style={{ animationDelay: `${delay}s` }} d="M0 -1 Q0.2 -0.2 1 0 Q0.2 0.2 0 1 Q-0.2 0.2 -1 0 Q-0.2 -0.2 0 -1Z" fill={color} />
        </g>
      ))}
    </svg>
  );
}

/** The beads along each rod. */
const BEADS: Tone[] = [INK, INK, MARBLE, MARBLE, TAN, TAN];
const BEAD = 48;
const LEFT = 176;
/** The empty stretch of rod a bead can cross. */
const GAP = 128;
/** Each rod's height, how many beads rest on its left, and when its next bead crosses. */
const RODS = [
  { y: 322, left: 4, delay: 0 },
  { y: 408, left: 2, delay: 1.4 },
  { y: 494, left: 5, delay: 2.8 },
  { y: 580, left: 3, delay: 4.2 },
];

function Bead({ tone }: { tone: Tone }) {
  return (
    <>
      <ellipse rx="23" ry="37" fill={tone.dark} />
      <path d="M0 -37 C13 -37 21 -20 21 -4 C21 14 11 27 -3 27 C-15 27 -23 14 -23 -2 C-23 -21 -13 -37 0 -37Z" fill={tone.mid} />
      <ellipse cx="-7" cy="-15" rx="6" ry="11" fill={tone.light} />
    </>
  );
}

/** The temple as an abacus, for Taxes. */
export function Abacus() {
  return (
    <Temple>
      {RODS.map(({ y, left, delay }) => (
        <g key={y}>
          <rect x="140" y={y - 5} width="440" height="10" fill={TAN.mid} />
          <rect x="140" y={y + 1} width="440" height="4" fill={TAN.dark} />
          {BEADS.map((tone, i) => (
            <g key={i} transform={`translate(${LEFT + i * BEAD + (i >= left ? GAP : 0)} ${y})`}>
              <g className={i === left ? 'temple-bead' : undefined} style={i === left ? { animationDelay: `${delay}s` } : undefined}>
                <Bead tone={tone} />
              </g>
            </g>
          ))}
        </g>
      ))}
    </Temple>
  );
}

/** The temple as a bank, for Accounts: a wall, two more columns and a black door. */
export function Bank() {
  return (
    <Temple>
      <rect x="100" y="240" width="520" height="406" fill={TAN.mid} />
      <rect x="100" y="240" width="520" height="40" fill={TAN.dark} />
      <path d="M286 646 V404 A74 74 0 0 1 434 404 V646Z" fill={MARBLE.light} />
      <path d="M300 646 V404 A60 60 0 0 1 420 404 V646Z" fill="#1e1e1b" />
      <path d="M360 344 V646 M300 412 H420" stroke="#45433b" strokeWidth="5" />
      <circle cx="346" cy="530" r="7" fill={TAN.light} />
      <circle cx="374" cy="530" r="7" fill={TAN.light} />
      <Column x={200} />
      <Column x={448} />
    </Temple>
  );
}

/** A whole page with nothing on it yet: a picture, a headline, a line and one thing to do. */
export function TemplePage({ picture, title, action, children }: { picture: ReactNode; title: string; action: ReactNode; children: ReactNode }) {
  return (
    <section className="temple-page">
      {picture}
      <h1>{title}</h1>
      <p>{children}</p>
      {action}
    </section>
  );
}
