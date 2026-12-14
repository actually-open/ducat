import { ApiError, createClient, type ClientOptions } from '@florin/shared';

const options: ClientOptions = { client: 'web' };

/** Register a fresh handler per identity so late 401s from the previous session are ignored. */
export function onUnauthorized(handler?: () => void): void {
  options.onUnauthorized = handler;
}

/** One client for the whole app. Requests go to /api through the Vite proxy with the session cookie. */
export const client = createClient(options);

/** A sentence a person can read, whatever was thrown. */
export function errorMessage(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.code === 'error' && err.status >= 500) return 'Ducat’s server is not responding. Try again in a moment.';
    return err.message;
  }
  if (err instanceof TypeError) return 'Could not reach the server. Check your connection and try again.';
  if (err instanceof Error && err.message) return err.message;
  return 'Something went wrong.';
}

export const isNotFound = (err: unknown): boolean => err instanceof ApiError && err.status === 404;
