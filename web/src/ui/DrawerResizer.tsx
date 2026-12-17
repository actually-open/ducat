import { type KeyboardEvent, type PointerEvent, useEffect, useRef, useState } from 'react';

const STEP = 16;
/** What stays clear of the page beside a drawer at its widest, so there is still somewhere to click it shut. */
const CLEAR = 80;

const read = (key: string | undefined): number | null => {
  if (!key) return null;
  try {
    return Number(localStorage.getItem(key)) || null;
  } catch {
    return null;
  }
};

const store = (key: string, width: number | null) => {
  try {
    if (width === null) localStorage.removeItem(key);
    else localStorage.setItem(key, String(width));
  } catch {
    // private browsing: the width lasts until the drawer is closed
  }
};

/** A drawer's width as chosen on this device: never under its usual width, nor wider than the window leaves room for. */
export function useDrawerWidth(min: number, key?: string) {
  const [chosen, setChosen] = useState(() => read(key));
  const [room, setRoom] = useState(() => window.innerWidth);
  useEffect(() => {
    const onResize = () => setRoom(window.innerWidth);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  const max = Math.max(min, room - CLEAR);
  const clamp = (width: number) => Math.round(Math.min(max, Math.max(min, width)));
  return {
    width: clamp(chosen ?? min),
    min,
    max,
    /** Sets the width, or puts the usual one back with null; kept for next time only with `keep`. */
    set: (width: number | null, keep: boolean) => {
      const next = width === null ? null : clamp(width);
      setChosen(next);
      if (keep && key) store(key, next);
    },
  };
}

/** A drawer's left edge: drag it, or use the arrow keys, to change the width. A double click puts the usual width back. */
export function DrawerResizer({ width, min, max, set }: ReturnType<typeof useDrawerWidth>) {
  const drag = useRef<{ x: number; from: number; to: number | null } | null>(null);
  const [dragging, setDragging] = useState(false);

  const start = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { x: e.clientX, from: width, to: null };
    setDragging(true);
  };
  const move = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || (d.to === null && e.clientX === d.x)) return;
    d.to = d.from + d.x - e.clientX;
    set(d.to, false);
  };
  const end = () => {
    // a press that never moved is not a choice of width
    if (drag.current && drag.current.to !== null) set(drag.current.to, true);
    drag.current = null;
    setDragging(false);
  };
  const onKeyDown = (e: KeyboardEvent) => {
    const next = { ArrowLeft: width + STEP, ArrowRight: width - STEP, Home: min, End: max }[e.key];
    if (next === undefined) return;
    e.preventDefault();
    set(next, true);
  };

  return (
    <div
      className={dragging ? 'drawer-resizer is-dragging' : 'drawer-resizer'}
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize panel"
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={width}
      tabIndex={0}
      // a press must not leave it focused, or the next key pressed anywhere lights the line up and it stays
      onMouseDown={(e) => e.preventDefault()}
      onPointerDown={start}
      onPointerMove={move}
      onPointerUp={end}
      onPointerCancel={end}
      onLostPointerCapture={end}
      onDoubleClick={() => set(null, true)}
      onKeyDown={onKeyDown}
    />
  );
}
