import type { CSSProperties } from 'react';

/** Small stroke icons drawn for Florin on a 24px grid. */
const PATHS = {
  home: 'M4 11.2 12 4.5l8 6.7V19a1 1 0 0 1-1 1h-4.5v-5.5h-5V20H5a1 1 0 0 1-1-1z',
  inbox: 'M4 13.5 6.2 6a1.5 1.5 0 0 1 1.4-1h8.8a1.5 1.5 0 0 1 1.4 1L20 13.5M4 13.5V18a1.5 1.5 0 0 0 1.5 1.5h13A1.5 1.5 0 0 0 20 18v-4.5M4 13.5h4.5l1 2.5h5l1-2.5H20',
  ledger: 'M6 4h11a1.5 1.5 0 0 1 1.5 1.5v13A1.5 1.5 0 0 1 17 20H6zM6 4v16M9.5 8.5h5.5M9.5 12h5.5M9.5 15.5H13',
  accounts: 'M4.5 6h15M4.5 10h15M4.5 14h9M4.5 18h6M17 14.5v5M14.5 17h5',
  reports: 'M5 20V10.5M10 20V4.5M15 20v-7M20 20V8',
  proposals: 'M7 4.5v9.5a3 3 0 0 0 3 3h7M7 4.5 4.5 7M7 4.5 9.5 7M17 17l-2.5-2.5M17 17l-2.5 2.5M17 4.5v6',
  rules: 'M5 6.5h8M17 6.5h2M5 12h2M11 12h8M5 17.5h9M18 17.5h1M15 4.5v4M9 10v4M16 15.5v4',
  close: 'M7 10.5V8a5 5 0 0 1 10 0v2.5M6 10.5h12a1 1 0 0 1 1 1V19a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1v-7.5a1 1 0 0 1 1-1zM12 14.5v2',
  settings: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19 12a7 7 0 0 0-.1-1.2l1.8-1.4-1.8-3.1-2.1.9a7 7 0 0 0-2-1.2L14.4 3.8h-3.6l-.4 2.2a7 7 0 0 0-2 1.2l-2.100-.9-1.8 3.100 1.8 1.4a7 7 0 0 0 0 2.400L4.500 14.600l1.800 3.100 2.100-.900a7 7 0 0 0 2 1.200l.400 2.200h3.600l.400-2.200a7 7 0 0 0 2-1.200l2.100.900 1.800-3.100-1.800-1.400A7 7 0 0 0 19 12z',
  search: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM20 20l-4-4',
  sparkle: 'M12 4c.4 3.800 2.200 5.600 6 6-3.800.400-5.600 2.200-6 6-.400-3.800-2.200-5.600-6-6 3.800-.400 5.600-2.200 6-6zM18.500 15.500c.150 1.500.900 2.250 2.400 2.400-1.500.150-2.250.900-2.400 2.400-.150-1.500-.900-2.250-2.400-2.400 1.500-.150 2.250-.900 2.400-2.400z',
  plus: 'M12 5v14M5 12h14',
  check: 'M5 12.500 10 17.500 19.500 7',
  x: 'M6 6l12 12M18 6 6 18',
  chevronDown: 'M6.500 9.500 12 15l5.500-5.500',
  chevronRight: 'M9.500 6.500 15 12l-5.500 5.500',
  chevronLeft: 'M14.500 6.500 9 12l5.500 5.500',
  arrowRight: 'M5 12h14M13.500 6.500 19 12l-5.500 5.500',
  arrowLeft: 'M19 12H5M10.500 6.500 5 12l5.500 5.500',
  arrowUpRight: 'M7.500 16.500 16.500 7.500M9 7.500h7.500V15',
  download: 'M12 4.500v10M7.500 10.500 12 15l4.500-4.500M5 19.500h14',
  copy: 'M9 9h9.500A1.500 1.500 0 0 1 20 10.500V19a1.500 1.500 0 0 1-1.500 1.500H10.500A1.500 1.500 0 0 1 9 19zM15 9V5.500A1.500 1.500 0 0 0 13.500 4H5.500A1.500 1.500 0 0 0 4 5.500v8A1.500 1.500 0 0 0 5.500 15H9',
  refresh: 'M19.500 12a7.500 7.500 0 0 1-13.200 4.900M4.500 12a7.500 7.500 0 0 1 13.200-4.900M17.700 3.500v3.600h-3.600M6.300 20.500v-3.600h3.600',
  alert: 'M12 4.500 20.500 19h-17zM12 10.500v4M12 16.800v.200',
  info: 'M12 20.500a8.500 8.500 0 1 0 0-17 8.500 8.500 0 0 0 0 17zM12 11v5.500M12 7.800v.200',
  bank: 'M4 9.500 12 4.500l8 5M5.500 9.500v8M10 9.500v8M14 9.500v8M18.500 9.500v8M4 19.500h16',
  card: 'M4.500 6h15A1.500 1.500 0 0 1 21 7.500v9A1.500 1.500 0 0 1 19.500 18h-15A1.500 1.500 0 0 1 3 16.500v-9A1.500 1.500 0 0 1 4.500 6zM3 10h18M6.500 14.500h3',
  swap: 'M7 8h12M15.500 4.500 19 8l-3.500 3.500M17 16H5M8.500 12.500 5 16l3.500 3.500',
  split: 'M5 12h5.500M10.500 12c3 0 3-5.500 6-5.500H19M10.500 12c3 0 3 5.500 6 5.500H19M16.500 4 19 6.500 16.500 9M16.500 15l2.500 2.500-2.500 2.500',
  reverse: 'M9 7.500H15a4.500 4.500 0 0 1 0 9H6M9 7.500 12 4.500M9 7.500l3 3',
  trash: 'M5 7h14M10 4.500h4M7 7l.800 11.500a1.500 1.500 0 0 0 1.500 1.500h5.400a1.500 1.500 0 0 0 1.500-1.500L17 7M10.500 11v5M13.500 11v5',
  eyeOff: 'M4 4l16 16M10 6.200A8.500 8.500 0 0 1 12 6c4.500 0 7.500 3.500 8.500 6-.400 1-1.200 2.200-2.300 3.300M14.500 17.500c-.800.300-1.600.500-2.500.500-4.500 0-7.500-3.500-8.500-6 .500-1.300 1.600-2.900 3.200-4.100M10 10a3 3 0 0 0 4 4',
  message: 'M5 5.500h14A1.500 1.500 0 0 1 20.500 7v8.500A1.500 1.500 0 0 1 19 17h-6l-4.500 3.500V17H5a1.500 1.500 0 0 1-1.500-1.500V7A1.500 1.500 0 0 1 5 5.500z',
  plug: 'M9 4v4M15 4v4M6.500 8h11v3.500a5.500 5.500 0 0 1-11 0zM12 17v3.500',
  key: 'M14.500 14a5 5 0 1 0-4.600-3L4 17v3h3.500v-2.500H10V15l1.700-1.700a5 5 0 0 0 2.800.700zM15.500 8.500v.100',
  building: 'M5.500 20V5.500A1.500 1.500 0 0 1 7 4h7a1.500 1.500 0 0 1 1.500 1.500V20M15.500 10H18a1.500 1.500 0 0 1 1.500 1.500V20M3.500 20h17M9 8h3M9 11.500h3M9 15h3',
  logout: 'M14 4.500h3.500A1.500 1.500 0 0 1 19 6v12a1.500 1.500 0 0 1-1.500 1.500H14M10.500 8 6.500 12l4 4M6.500 12H15',
  send: 'M5 12 19.500 5l-4 14.500-3.500-6zM12 13.500l3-3',
  filter: 'M4.500 6h15M7.500 12h9M10.500 18h3',
  calendar: 'M5.500 6h13A1.500 1.500 0 0 1 20 7.500v11a1.500 1.500 0 0 1-1.500 1.500h-13A1.500 1.500 0 0 1 4 18.500v-11A1.500 1.500 0 0 1 5.500 6zM4 10.500h16M8.500 4v3.500M15.500 4v3.500',
  external: 'M13.500 5H19v5.500M19 5l-8 8M17 13.500V18a1.500 1.500 0 0 1-1.500 1.500h-9A1.500 1.500 0 0 1 5 18V9a1.500 1.500 0 0 1 1.500-1.500H11',
  pause: 'M8.500 5.500v13M15.500 5.500v13',
  dot: 'M12 12.010v-.010',
  phone: 'M8.500 3.500h7A1.500 1.500 0 0 1 17 5v14a1.500 1.500 0 0 1-1.500 1.500h-7A1.500 1.500 0 0 1 7 19V5a1.500 1.500 0 0 1 1.500-1.500zM11 17.500h2',
  history: 'M4.500 12a7.500 7.500 0 1 0 2.300-5.400M4.500 4.500v3.600h3.600M12 8v4.300l2.800 1.700',
  more: 'M6 12.010v-.010M12 12.010v-.010M18 12.010v-.010',
  menu: 'M4.500 7h15M4.500 12h15M4.500 17h15',
} as const;

export type IconName = keyof typeof PATHS;

export function Icon({
  name,
  size = 16,
  className,
  style,
  strokeWidth = 1.6,
}: {
  name: IconName;
  size?: number;
  className?: string;
  style?: CSSProperties;
  strokeWidth?: number;
}) {
  return (
    <svg
      className={`icon${className ? ` ${className}` : ''}`}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={name === 'dot' || name === 'more' ? 2.6 : strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      style={style}
    >
      <path d={PATHS[name]} />
    </svg>
  );
}

/**
 * The Florin mark: two nested angles that make an F, their arms climbing to a point, on a tile. Same
 * shapes as brand/florin-icon.svg (brand/build-icon.py prints the points). The tile takes the text
 * colour, so it is black on a light page and inverts on a dark one.
 */
export function Mark({ size = 22 }: { size?: number }) {
  return (
    <svg className="mark" width={size} height={size} viewBox="0 0 240 240" aria-hidden="true">
      <rect width="240" height="240" rx="36" className="mark-tile" />
      <g className="mark-f">
        <polygon points="60,62 180,38 156,66.8 84,81.2 84,197.2 60,202" />
        <polygon points="102,107.6 164,95.2 140,124 126,126.8 126,162.8 102,167.6" />
      </g>
    </svg>
  );
}

export function Wordmark({ size = 22 }: { size?: number }) {
  return (
    <span className="wordmark">
      <Mark size={size} />
      <span className="wordmark-text" style={{ fontSize: Math.round(size * 0.77) }}>
        Florin
      </span>
    </span>
  );
}
