/**
 * The server adds ?linked=google (or apple) when a sign-in has just been joined to an account that already
 * existed. Taken from the address once, as the page loads, before any redirect can drop it.
 */
let linkedOnArrival: 'google' | 'apple' | null = (() => {
  const url = new URL(window.location.href);
  const linked = url.searchParams.get('linked');
  if (!linked) return null;
  url.searchParams.delete('linked');
  window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`);
  return linked === 'google' || linked === 'apple' ? linked : null;
})();

/** The provider just joined to the account, once: whoever takes it shows the notice. */
export function takeLinked(): 'google' | 'apple' | null {
  const linked = linkedOnArrival;
  linkedOnArrival = null;
  return linked;
}
