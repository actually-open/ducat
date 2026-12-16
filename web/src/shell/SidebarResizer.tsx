import { type KeyboardEvent, type PointerEvent, useRef, useState } from 'react';

const WIDTH_KEY = 'ducat.sidebar.width';
const MIN = 220;
const MAX = 400;
const STEP = 16;

const clamp = (width: number) => Math.round(Math.min(MAX, Math.max(MIN, width)));

/** The width chosen on this device, or null for the stylesheet's own. */
export const readSidebarWidth = (): number | null => {
  try {
    const stored = Number(localStorage.getItem(WIDTH_KEY));
    return stored ? clamp(stored) : null;
  } catch {
    return null;
  }
};

const store = (width: number | null) => {
  try {
    if (width === null) localStorage.removeItem(WIDTH_KEY);
    else localStorage.setItem(WIDTH_KEY, String(width));
  } catch {
    // private browsing: the width lasts until the page is closed
  }
};

/** The sidebar's right edge: drag it, or use the arrow keys, to change the width. A double click puts the usual width back. */
export function SidebarResizer({ width, onChange }: { width: number | null; onChange: (width: number | null) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; from: number; to: number | null } | null>(null);
  const [dragging, setDragging] = useState(false);

  const current = () => ref.current?.parentElement?.querySelector('.sidebar')?.getBoundingClientRect().width ?? MIN;
  const save = (next: number | null) => {
    store(next);
    onChange(next);
  };

  const start = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { x: e.clientX, from: current(), to: null };
    setDragging(true);
  };
  const move = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || (d.to === null && e.clientX === d.x)) return;
    d.to = clamp(d.from + e.clientX - d.x);
    onChange(d.to);
  };
  const end = () => {
    // a press that never moved is not a choice of width
    if (drag.current && drag.current.to !== null) store(drag.current.to);
    drag.current = null;
    setDragging(false);
  };
  const onKeyDown = (e: KeyboardEvent) => {
    const next = { ArrowLeft: current() - STEP, ArrowRight: current() + STEP, Home: MIN, End: MAX }[e.key];
    if (next === undefined) return;
    e.preventDefault();
    save(clamp(next));
  };

  return (
    <div
      ref={ref}
      className={dragging ? 'sidebar-resizer is-dragging' : 'sidebar-resizer'}
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize sidebar"
      aria-valuemin={MIN}
      aria-valuemax={MAX}
      aria-valuenow={width ?? 264}
      tabIndex={0}
      // a press must not leave it focused, or the next key pressed anywhere lights the line up and it stays
      onMouseDown={(e) => e.preventDefault()}
      onPointerDown={start}
      onPointerMove={move}
      onPointerUp={end}
      onPointerCancel={end}
      onLostPointerCapture={end}
      onDoubleClick={() => save(null)}
      onKeyDown={onKeyDown}
    />
  );
}
