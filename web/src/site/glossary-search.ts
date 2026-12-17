/** Filter the existing index, preserving the links in the HTML for readers without scripts. */
export function startGlossarySearch() {
  const field = document.querySelector<HTMLElement>('.site-search');
  if (!field) return;
  const input = field.querySelector('input')!;
  const result = field.querySelector('output')!;
  const groups = document.querySelectorAll<HTMLElement>('.site-letter');
  const index = document.querySelector<HTMLElement>('.site-alphabet')!;
  const filter = () => {
    const query = input.value.trim().toLowerCase();
    let count = 0;
    for (const group of groups) {
      const before = count;
      for (const item of group.querySelectorAll('li')) {
        item.hidden = !item.textContent?.toLowerCase().includes(query);
        if (!item.hidden) count++;
      }
      group.hidden = count === before;
    }
    index.hidden = !!query;
    result.textContent = query ? (count ? `${count} ${count === 1 ? 'term' : 'terms'}` : 'No matches. Try a shorter word.') : '';
  };
  field.hidden = false;
  input.addEventListener('input', filter);
  filter();
  return () => input.removeEventListener('input', filter);
}
