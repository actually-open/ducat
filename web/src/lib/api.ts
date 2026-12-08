import { ApiError, createClient } from '@florin/shared';

let unauthorized: () => void = () => {};

/** The session provider registers itself here so a 401 anywhere signs the app out. */
export function onUnauthorized(handler: () => void): void {
  unauthorized = handler;
}

/** One client for the whole app. Requests go to /api through the Vite proxy with the session cookie. */
export const client = createClient({ client: 'web', onUnauthorized: () => unauthorized() });

/** A sentence a person can read, whatever was thrown. */
export function errorMessage(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.code === 'error' && err.status >= 500) return 'Florin’s server is not responding. Try again in a moment.';
    return err.message;
  }
  if (err instanceof TypeError) return 'Could not reach the server. Check your connection and try again.';
  if (err instanceof Error && err.message) return err.message;
  return 'Something went wrong.';
}

export const isNotFound = (err: unknown): boolean => err instanceof ApiError && err.status === 404;
