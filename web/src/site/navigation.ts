/** Native disclosures still work without JS. Add mouse hover and dismissal on the static pages and in React. */
export function startNavigation() {
  const header = document.querySelector<HTMLElement>('.lp-header');
  if (!header) return;
  const controller = new AbortController();
  const options = { signal: controller.signal };
  const groups = header.querySelectorAll<HTMLDetailsElement>('.site-tab, .site-burger');
  let hover: HTMLDetailsElement | undefined;
  let timer: number | undefined;
  function close() {
    clearTimeout(timer);
    hover = undefined;
    groups.forEach((group) => { group.open = false; });
  }

  // The header and its dropdowns share one hover area, including the gaps between labels.
  function leaveMenus(event: PointerEvent) {
    if (event.pointerType !== 'mouse') return;
    clearTimeout(timer);
    if (hover) timer = window.setTimeout(() => {
      if (hover && !hover.matches(':hover, :focus-within')) close();
    }, 300);
  }
  header.addEventListener('pointerleave', leaveMenus, options);
  for (const link of header.querySelectorAll<HTMLElement>('.lp-brand, .site-tabs > a, .site-account')) {
    link.addEventListener('pointerenter', leaveMenus, options);
  }

  for (const group of groups) {
    const panel = group.querySelector<HTMLElement>(':scope > .site-menu, :scope > nav')!;
    group.addEventListener('wheel', (event) => {
      if (!group.open || event.ctrlKey || !event.deltaY) return;
      // Native scrolling handles long lists. A list that fits has no scroll boundary
      // to contain, and the trigger sits outside the scrollable panel.
      if (panel.contains(event.target as Node) && panel.scrollHeight > panel.clientHeight) return;
      event.preventDefault();
      if (panel.scrollHeight > panel.clientHeight) {
        const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? panel.clientHeight : 1;
        panel.scrollTop += event.deltaY * unit;
      }
    }, { ...options, passive: false });
    if (!group.classList.contains('site-tab')) continue;
    group.addEventListener('pointerenter', (event) => {
      if (event.pointerType !== 'mouse') return;
      clearTimeout(timer);
      if (group.open) return;
      // A diagonal path into the open panel can briefly cross a neighbouring label.
      const switching = header.querySelector('.site-tab[open]');
      timer = window.setTimeout(() => {
        close();
        group.open = true;
        hover = group;
      }, switching ? 280 : 70);
    }, options);
    group.addEventListener('pointerleave', (event) => {
      if (event.pointerType === 'mouse') clearTimeout(timer);
    }, options);
    group.querySelector('summary')!.addEventListener('click', (event) => {
      clearTimeout(timer);
      // A first click on a menu opened by hovering pins it until the next click.
      if (hover === group && group.open) event.preventDefault();
      hover = undefined;
    }, options);
  }
  const dismiss = (event: Event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    if (!header.contains(target.closest('.site-tab, .site-burger'))) close();
    else if (event.type === 'focusin') {
      for (const group of groups) {
        if (!group.contains(target)) group.open = false;
      }
    }
  };
  document.addEventListener('pointerdown', dismiss, options);
  document.addEventListener('focusin', dismiss, options);
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    const current = header.querySelector<HTMLDetailsElement>('.site-tab[open], .site-burger[open]');
    if (current?.contains(document.activeElement)) current.querySelector('summary')?.focus();
    close();
  }, options);
  return () => {
    clearTimeout(timer);
    controller.abort();
  };
}
