import { readFileSync } from 'node:fs';
import { DecryptCommand, EncryptCommand, GenerateDataKeyCommand, KMSClient } from '@aws-sdk/client-kms';
import { fromWebToken } from '@aws-sdk/credential-providers';

/**
 * AWS KMS, which holds the keys that every other key is wrapped with. The keys never leave KMS: the server asks
 * it to make a data key (and gets that key twice, in the clear to use and wrapped to store) or to unwrap one it
 * stored. Every request is checked against the role's policy and written to CloudTrail, and each names what it
 * is for in its encryption context, so a wrapped key moved to another row or purpose will not open.
 *
 * Settings:
 *   AWS_REGION                   where the keys are.
 *   KMS_FILES_KEY_ID             the key file keys are wrapped with (an ARN, alias ARN or alias/...).
 *   KMS_SECRETS_KEY_ID           the key the secrets key (bank credentials, AI keys, authenticator secrets) is wrapped with.
 *   KMS_KEY_ID                   used for either of the two above that is not set.
 *
 * How the server proves who it is to AWS, by OpenID Connect from Render, with no AWS secret stored anywhere:
 *   AWS_ROLE_ARN                 the role to assume; its trust policy names Render's OIDC issuer and this service.
 *   AWS_WEB_IDENTITY_TOKEN_FILE  a file holding the current OIDC token, read again whenever credentials run out; or
 *   AWS_WEB_IDENTITY_TOKEN       the token itself, in the environment (also read again each time).
 * Without AWS_ROLE_ARN, the SDK's usual chain is used (for a laptop, a profile or access keys).
 */

/** Something that wraps and unwraps keys. AWS KMS in production; tests put a stand-in in its place. */
export interface KeyWrapper {
  /** For the log: which key, never key material. */
  describe: string;
  /** A new 256-bit data key: in the clear to use now, and wrapped to keep. */
  generate(context: Record<string, string>): Promise<{ plain: Buffer; wrapped: string }>;
  /** Wrap a key that already exists, such as one moving from the old master key. */
  wrap(plain: Buffer, context: Record<string, string>): Promise<string>;
  /** Unwrap what generate or wrap returned, given the same context. */
  unwrap(wrapped: string, context: Record<string, string>): Promise<Buffer>;
}

type Purpose = 'files' | 'secrets';

const keyIdFor = (purpose: Purpose): string | undefined =>
  (purpose === 'files' ? process.env.KMS_FILES_KEY_ID : process.env.KMS_SECRETS_KEY_ID) || process.env.KMS_KEY_ID || undefined;

/** Whether KMS is set up for a purpose (or a stand-in put in its place). */
export const kmsConfigured = (purpose: Purpose): boolean => Boolean(overrides[purpose] ?? keyIdFor(purpose));

/** The OIDC token, read fresh: Render replaces it before it expires. */
function webIdentityToken(): string {
  const file = process.env.AWS_WEB_IDENTITY_TOKEN_FILE;
  const token = file ? readFileSync(file, 'utf8') : process.env.AWS_WEB_IDENTITY_TOKEN;
  if (!token?.trim()) throw new Error('AWS_ROLE_ARN is set but there is no OIDC token (AWS_WEB_IDENTITY_TOKEN_FILE or AWS_WEB_IDENTITY_TOKEN).');
  return token.trim();
}

/** Credentials from Render's OIDC token: a fresh token for every new set, so an expired one is never reused. */
type Credentials = ReturnType<typeof fromWebToken>;
function oidcCredentials(roleArn: string): Credentials {
  return async () =>
    fromWebToken({ roleArn, webIdentityToken: webIdentityToken(), roleSessionName: `ducat-${process.env.RENDER_SERVICE_NAME ?? 'api'}` })();
}

let client: KMSClient | null = null;
function kms(): KMSClient {
  if (client) return client;
  const region = process.env.AWS_REGION || process.env.AWS_DEFAULT_REGION;
  if (!region) throw new Error('AWS_REGION must be set to use KMS.');
  const roleArn = process.env.AWS_ROLE_ARN;
  client = new KMSClient({
    region,
    // a token file with AWS_ROLE_ARN is what the SDK's own chain reads too; the token in the environment is not
    ...(roleArn && !process.env.AWS_WEB_IDENTITY_TOKEN_FILE ? { credentials: oidcCredentials(roleArn) } : {}),
  });
  return client;
}

function awsWrapper(keyId: string): KeyWrapper {
  return {
    describe: `AWS KMS ${keyId}`,
    async generate(context) {
      const out = await kms().send(new GenerateDataKeyCommand({ KeyId: keyId, KeySpec: 'AES_256', EncryptionContext: context }));
      if (!out.Plaintext || !out.CiphertextBlob) throw new Error('KMS returned no data key.');
      return { plain: Buffer.from(out.Plaintext), wrapped: Buffer.from(out.CiphertextBlob).toString('base64') };
    },
    async wrap(plain, context) {
      const out = await kms().send(new EncryptCommand({ KeyId: keyId, Plaintext: plain, EncryptionContext: context }));
      if (!out.CiphertextBlob) throw new Error('KMS returned nothing.');
      return Buffer.from(out.CiphertextBlob).toString('base64');
    },
    async unwrap(wrapped, context) {
      // the wrapped blob names its key; naming it here as well refuses one wrapped under any other key
      const out = await kms().send(new DecryptCommand({ KeyId: keyId, CiphertextBlob: Buffer.from(wrapped, 'base64'), EncryptionContext: context }));
      if (!out.Plaintext) throw new Error('KMS returned nothing.');
      return Buffer.from(out.Plaintext);
    },
  };
}

const overrides: Partial<Record<Purpose, KeyWrapper | null>> = {};

/** The wrapper for a purpose, or null when KMS is not set up for it. */
export function keyWrapper(purpose: Purpose): KeyWrapper | null {
  if (overrides[purpose] !== undefined) return overrides[purpose]!;
  const keyId = keyIdFor(purpose);
  return keyId ? awsWrapper(keyId) : null;
}

/** Tests only: put a stand-in for KMS in place (or null for none), until set again. */
export function useKeyWrapper(purpose: Purpose, wrapper: KeyWrapper | null | undefined): void {
  if (wrapper === undefined) delete overrides[purpose];
  else overrides[purpose] = wrapper;
}
