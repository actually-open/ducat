/**
 * Links that open the app pass through here before the router sees them.
 *
 * A sign-in with Google or Apple ends on florin://auth?code=…. On iOS the browser sheet catches that link
 * itself; on Android it opens the app, where it is not a screen, so the router is told to stay
 * where it is: the sign-in screen is already waiting on the link and reads the code from it.
 */
export function redirectSystemPath({ path }: { path: string; initial: boolean }): string | null {
  return /^(?:[a-z][a-z0-9+.-]*:\/\/)?\/?auth(?:[/?#]|$)/i.test(path) ? null : path;
}
