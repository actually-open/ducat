import { browserSupportsWebAuthn, startAuthentication, startRegistration, WebAuthnError } from '@simplewebauthn/browser';
import type { KeyOptions } from '@florin/shared';

/** Passkeys and security keys need WebAuthn, which every current browser has on https and on localhost. */
export const keysSupported = (): boolean => browserSupportsWebAuthn();

/**
 * The person closed the browser's sheet, chose nothing, or let it time out. Browsers report all of these the
 * same way on purpose, so nothing more can be said about which it was.
 */
export class KeyCancelled extends Error {
  constructor() {
    super('Nothing was chosen, or the key did not answer in time. Try again when you are ready.');
    this.name = 'KeyCancelled';
  }
}

function readable(err: unknown): unknown {
  const name = err instanceof Error ? ((err.cause as Error | undefined)?.name ?? err.name) : '';
  const code = err instanceof WebAuthnError ? err.code : '';
  if (code === 'ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED' || name === 'InvalidStateError') return new Error('That key is already on your account.');
  if (code === 'ERROR_CEREMONY_ABORTED' || name === 'NotAllowedError' || name === 'AbortError') return new KeyCancelled();
  if (code === 'ERROR_INVALID_DOMAIN' || code === 'ERROR_INVALID_RP_ID' || name === 'SecurityError') {
    return new Error('Keys are tied to the address Ducat is served from, and this page is on a different one.');
  }
  if (code === 'ERROR_AUTHENTICATOR_MISSING_USER_VERIFICATION_SUPPORT' || code === 'ERROR_AUTHENTICATOR_MISSING_DISCOVERABLE_CREDENTIAL_SUPPORT') {
    return new Error('That key cannot be a passkey. Add it as a security key instead.');
  }
  return err;
}

/** Ask the browser for a key's answer to a sign-in challenge. */
export async function answerWithKey(options: KeyOptions): Promise<unknown> {
  try {
    return await startAuthentication({ optionsJSON: options as unknown as Parameters<typeof startAuthentication>[0]['optionsJSON'] });
  } catch (err) {
    throw readable(err);
  }
}

/** Ask the browser to make a new passkey, or to register a security key. */
export async function createKey(options: KeyOptions): Promise<unknown> {
  try {
    return await startRegistration({ optionsJSON: options as unknown as Parameters<typeof startRegistration>[0]['optionsJSON'] });
  } catch (err) {
    throw readable(err);
  }
}
