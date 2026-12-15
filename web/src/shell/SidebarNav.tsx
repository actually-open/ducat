import { type DragEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { NavLink, useLocation } from 'react-router-dom';
import { Popover } from '../ui/AccountPicker';
import { Icon, type IconName } from '../ui/Icon';
import { cx } from '../ui/primitives';

export interface NavEntry {
  /** Stable across companies: the layout is remembered by these. */
  id: string;
  to: string;
  label: string;
  icon: IconName;
  end?: boolean;
  count?: number;
  countLabel?: string;
}

/** Where a page sits: in the sidebar proper, folded under "More", or put away under "Hidden". */
export type NavSection = 'main' | 'more' | 'hidden';
export type NavLayout = Record<NavSection, string[]>;

const SECTIONS: NavSection[] = ['main', 'more', 'hidden'];
const LAYOUT_KEY = 'ducat.sidebar.layout';
const MORE_KEY = 'ducat.sidebar.more';

/**
 * What is remembered, fitted to the pages there are now: a page that has gone is dropped, and one that is
 * new since the layout was saved goes at the end of the section it starts in.
 */
export function fitLayout(saved: Partial<NavLayout> | null, defaults: NavLayout): NavLayout {
  const known = new Set(SECTIONS.flatMap((s) => defaults[s]));
  const seen = new Set<string>();
  const out: NavLayout = { main: [], more: [], hidden: [] };
  for (const section of SECTIONS) {
    const ids = saved?.[section];
    if (!Array.isArray(ids)) continue;
    for (const id of ids) {
      if (typeof id !== 'string' || !known.has(id) || seen.has(id)) continue;
      seen.add(id);
      out[section].push(id);
    }
  }
  for (const section of SECTIONS) {
    for (const id of defaults[section]) if (!seen.has(id)) out[section].push(id);
  }
  return out;
}

/** The layout with one page moved to `index` of `section`, counted before the page is taken out. */
export function moveItem(layout: NavLayout, id: string, section: NavSection, index: number): NavLayout {
  const out: NavLayout = { main: [...layout.main], more: [...layout.more], hidden: [...layout.hidden] };
  let at = index;
  for (const s of SECTIONS) {
    const from = out[s].indexOf(id);
    if (from < 0) continue;
    out[s].splice(from, 1);
    if (s === section && from < index) at -= 1;
  }
  out[section].splice(Math.max(0, Math.min(at, out[section].length)), 0, id);
  return out;
}

const sameLayout = (a: NavLayout, b: NavLayout) => SECTIONS.every((s) => a[s].join('|') === b[s].join('|'));

function readLayout(): Partial<NavLayout> | null {
  try {
    const raw = localStorage.getItem(LAYOUT_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    return parsed && typeof parsed === 'object' ? (parsed as Partial<NavLayout>) : null;
  } catch {
    return null;
  }
}

const readFlag = (key: string): boolean => {
  try {
    return localStorage.getItem(key) === '1';
  } catch {
    return false;
  }
};

interface DropPoint {
  section: NavSection;
  index: number;
}

/**
 * The pages in the sidebar. Each can be dragged to another place, unpinned to "More", or hidden; what is
 * hidden waits under "Hidden" at the foot of the list. The arrangement is remembered on this device.
 */
export function SidebarNav({
  main,
  more,
  collapsed,
  warm,
}: {
  main: NavEntry[];
  more: NavEntry[];
  collapsed: boolean;
  warm: (to: string) => void;
}) {
  const location = useLocation();
  const entries = useMemo(() => new Map([...main, ...more].map((e) => [e.id, e])), [main, more]);
  const mainIds = main.map((e) => e.id).join('|');
  const moreIds = more.map((e) => e.id).join('|');
  const defaults = useMemo<NavLayout>(
    () => ({ main: mainIds.split('|').filter(Boolean), more: moreIds.split('|').filter(Boolean), hidden: [] }),
    [mainIds, moreIds],
  );

  const [saved, setSaved] = useState<Partial<NavLayout> | null>(() => readLayout());
  const layout = useMemo(() => fitLayout(saved, defaults), [saved, defaults]);
  const customised = !sameLayout(layout, defaults);
  const save = useCallback(
    (next: NavLayout | null) => {
      setSaved(next);
      try {
        if (next && !sameLayout(next, defaults)) localStorage.setItem(LAYOUT_KEY, JSON.stringify(next));
        else localStorage.removeItem(LAYOUT_KEY);
      } catch {
        // private browsing: the arrangement lasts until the page is closed
      }
    },
    [defaults],
  );
  const sectionOf = (id: string): NavSection => SECTIONS.find((s) => layout[s].includes(id)) ?? 'main';
  const place = (id: string, section: NavSection, index = layout[section].length) => save(moveItem(layout, id, section, index));

  const isOn = (id: string) => {
    const entry = entries.get(id);
    return !!entry && (location.pathname === entry.to || location.pathname.startsWith(`${entry.to}/`));
  };
  const inMore = layout.more.some(isOn);
  const [moreOpen, setMoreOpen] = useState(() => inMore || readFlag(MORE_KEY));
  useEffect(() => {
    if (inMore) setMoreOpen(true);
  }, [inMore]);
  const toggleMore = () =>
    setMoreOpen((was) => {
      try {
        localStorage.setItem(MORE_KEY, was ? '0' : '1');
      } catch {
        // private browsing: the choice lasts until the page is closed
      }
      return !was;
    });
  const [hiddenOpen, setHiddenOpen] = useState(false);

  // ---- the menu behind a row's dots ----
  const [menu, setMenu] = useState<{ id: string; anchor: HTMLElement } | null>(null);
  const closeMenu = useCallback(() => setMenu(null), []);

  // ---- dragging a row to a new place ----
  const [dragging, setDragging] = useState<string | null>(null);
  const [drop, setDrop] = useState<DropPoint | null>(null);
  const dragId = useRef<string | null>(null);
  const endDrag = () => {
    dragId.current = null;
    setDragging(null);
    setDrop(null);
  };
  const overPoint = (point: DropPoint) => (e: DragEvent) => {
    if (!dragId.current) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    setDrop((was) => (was && was.section === point.section && was.index === point.index ? was : point));
  };
  const dropHere = (e: DragEvent) => {
    const id = dragId.current;
    if (!id) return;
    e.preventDefault();
    if (drop) {
      place(id, drop.section, drop.index);
      if (drop.section === 'more') setMoreOpen(true);
    }
    endDrag();
  };

  const row = (id: string, section: NavSection, index: number) => {
    const item = entries.get(id);
    if (!item) return null;
    const open = menu?.id === id;
    return (
      <div
        key={id}
        className={cx(
          'nav-row',
          open && 'is-menu-open',
          dragging === id && 'is-dragging',
          drop?.section === section && drop.index === index && 'drop-before',
          drop?.section === section && drop.index === index + 1 && index === layout[section].length - 1 && 'drop-after',
        )}
        draggable
        onDragStart={(e) => {
          dragId.current = id;
          e.dataTransfer.effectAllowed = 'move';
          e.dataTransfer.setData('text/plain', item.label);
          setMenu(null);
          // after the browser has taken its picture of the row, or the drag is called off
          setTimeout(() => setDragging(dragId.current), 0);
        }}
        onDragEnd={endDrag}
        onDragOver={(e) => {
          const box = e.currentTarget.getBoundingClientRect();
          overPoint({ section, index: e.clientY > box.top + box.height / 2 ? index + 1 : index })(e);
        }}
        onDrop={dropHere}
      >
        {!collapsed && (
          <button
            type="button"
            className="nav-handle"
            aria-label={`${item.label}: move or hide`}
            aria-haspopup="menu"
            aria-expanded={open}
            title="Drag to move, click for more"
            onClick={(e) => setMenu(open ? null : { id, anchor: e.currentTarget })}
          >
            <Icon name="more" size={24} />
          </button>
        )}
        <NavLink
          to={item.to}
          end={item.end}
          draggable={false}
          onMouseEnter={() => warm(item.to)}
          onFocus={() => warm(item.to)}
          onTouchStart={() => warm(item.to)}
          title={collapsed ? item.label : undefined}
          className={({ isActive }) => cx('nav-item', isActive && 'is-active')}
        >
          <Icon name={item.icon} size={20} />
          <span className="nav-label">{item.label}</span>
          {!!item.count && (
            <span className="nav-count" aria-label={`${item.count} ${item.countLabel ?? ''}`}>
              {item.count > 999 ? '999+' : item.count}
            </span>
          )}
        </NavLink>
      </div>
    );
  };

  const menuItem = (icon: IconName, label: string, run: () => void) => (
    <button
      type="button"
      role="menuitem"
      className="menu-item"
      onClick={() => {
        setMenu(null);
        run();
      }}
    >
      <Icon name={icon} size={15} />
      <span>{label}</span>
    </button>
  );
  const menuFor = (id: string) => {
    const section = sectionOf(id);
    const at = layout[section].indexOf(id);
    return (
      <div className="menu" role="menu">
        {section === 'main' &&
          menuItem('pinOff', 'Unpin to More', () => {
            place(id, 'more');
            setMoreOpen(true);
          })}
        {section === 'more' && menuItem('pin', 'Pin to sidebar', () => place(id, 'main'))}
        {section === 'hidden' && menuItem('eye', 'Show in sidebar', () => place(id, 'main'))}
        {section === 'hidden' && menuItem('more', 'Show under More', () => place(id, 'more'))}
        {section !== 'hidden' && menuItem('eyeOff', 'Hide', () => place(id, 'hidden'))}
        {section !== 'hidden' && layout[section].length > 1 && (
          <>
            <div className="menu-divider" />
            {at > 0 && menuItem('chevronUp', 'Move up', () => place(id, section, at - 1))}
            {at < layout[section].length - 1 && menuItem('chevronDown', 'Move down', () => place(id, section, at + 2))}
          </>
        )}
        {customised && (
          <>
            <div className="menu-divider" />
            {menuItem('refresh', 'Reset sidebar', () => save(null))}
          </>
        )}
      </div>
    );
  };

  // a section with nothing in it still has to be somewhere to drop onto
  const showMore = layout.more.length > 0 || !!dragging;
  const showHidden = !collapsed && (layout.hidden.length > 0 || !!dragging);

  return (
    <div className={cx('sidebar-nav', dragging && 'is-sorting')} onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && setDrop(null)}>
      {layout.main.map((id, i) => row(id, 'main', i))}
      {showMore && (
        <button
          type="button"
          className={cx('nav-item nav-more', drop?.section === 'more' && !(moreOpen && layout.more.length) && 'is-drop-target')}
          aria-expanded={moreOpen}
          onClick={toggleMore}
          onDragOver={overPoint({ section: 'more', index: 0 })}
          onDrop={dropHere}
        >
          <Icon name="more" size={20} strokeWidth={2.6} />
          <span className="nav-label">More</span>
          <Icon name="chevronDown" size={14} className="nav-more-chevron" />
        </button>
      )}
      {/* folded to icons there is no "More" to open, so what is under it is simply shown */}
      {(moreOpen || collapsed) && layout.more.length > 0 && <div className="nav-sub">{layout.more.map((id, i) => row(id, 'more', i))}</div>}

      {showHidden && (
        <div className="nav-hidden">
          <button
            type="button"
            className={cx('nav-item nav-more nav-hidden-toggle', drop?.section === 'hidden' && !(hiddenOpen && layout.hidden.length) && 'is-drop-target')}
            aria-expanded={hiddenOpen}
            onClick={() => setHiddenOpen((was) => !was)}
            onDragOver={overPoint({ section: 'hidden', index: layout.hidden.length })}
            onDrop={dropHere}
          >
            <Icon name="eyeOff" size={18} />
            <span className="nav-label">{layout.hidden.length ? `Hidden (${layout.hidden.length})` : 'Hide'}</span>
            {layout.hidden.length > 0 && <Icon name="chevronDown" size={14} className="nav-more-chevron" />}
          </button>
          {hiddenOpen && layout.hidden.length > 0 && (
            <div className="nav-sub">
              {layout.hidden.map((id, i) => row(id, 'hidden', i))}
              <button type="button" className="nav-item nav-show-all" onClick={() => save({ ...layout, main: [...layout.main, ...layout.hidden], hidden: [] })}>
                <Icon name="eye" size={18} />
                <span className="nav-label">Show all</span>
              </button>
            </div>
          )}
        </div>
      )}

      {menu && (
        <Popover anchor={menu.anchor} onClose={closeMenu} width={200}>
          {menuFor(menu.id)}
        </Popover>
      )}
    </div>
  );
}
