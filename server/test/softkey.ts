import { createHash, generateKeyPairSync, type KeyObject, randomBytes, sign } from 'node:crypto';

/**
 * An authenticator in software, for tests: it answers WebAuthn options the way
 * a passkey or a YubiKey would, with real P-256 keys and real signatures, so
 * the server's checks run against the genuine article and nothing is mocked.
 */
const sha256 = (data: Buffer | string): Buffer => createHash('sha256').update(data).digest();
const b64u = (data: Buffer): string => data.toString('base64url');

type Cbor = number | string | Buffer | Map<number | string, Cbor>;

function head(major: number, n: number): Buffer {
  if (n < 24) return Buffer.from([(major << 5) | n]);
  if (n < 0x100) return Buffer.from([(major << 5) | 24, n]);
  if (n < 0x10000) return Buffer.from([(major << 5) | 25, n >> 8, n & 0xff]);
  const out = Buffer.alloc(5);
  out[0] = (major << 5) | 26;
  out.writeUInt32BE(n, 1);
  return out;
}

/** Just enough CBOR for a public key and an attestation object. */
function cbor(value: Cbor): Buffer {
  if (typeof value === 'number') return value >= 0 ? head(0, value) : head(1, -1 - value);
  if (typeof value === 'string') return Buffer.concat([head(3, Buffer.byteLength(value)), Buffer.from(value)]);
  if (Buffer.isBuffer(value)) return Buffer.concat([head(2, value.length), value]);
  return Buffer.concat([head(5, value.size), ...[...value].flatMap(([k, v]) => [cbor(k), cbor(v)])]);
}

interface Held {
  privateKey: KeyObject;
  rpId: string;
  userHandle: string | null;
  discoverable: boolean;
}

export interface SoftKeyOptions {
  /** The page the key believes it is on. */
  origin: string;
  /** Checks its owner (fingerprint, PIN) before answering. A passkey does; a bare security key need not. */
  userVerification?: boolean;
  /** Keeps credentials on itself, so it can be used without the site naming one. */
  discoverable?: boolean;
  /** Counts its signatures, as hardware keys do. Synced passkeys always say 0. */
  counts?: boolean;
  transports?: string[];
}

interface CreationOptions {
  challenge: string;
  rp: { id?: string };
  user: { id: string };
  excludeCredentials?: { id: string }[];
}
interface RequestOptions {
  challenge: string;
  rpId?: string;
  allowCredentials?: { id: string }[];
}

export class SoftKey {
  private held = new Map<string, Held>();
  counter = 0;
  constructor(private opts: SoftKeyOptions) {}

  /** The credentials this key holds, as a site would name them. */
  get ids(): { id: string }[] {
    return [...this.held.keys()].map((id) => ({ id }));
  }

  private flags(extra = 0): Buffer {
    return Buffer.from([0x01 | (this.opts.userVerification ? 0x04 : 0) | extra]);
  }

  private count(): Buffer {
    if (this.opts.counts) this.counter += 1;
    const out = Buffer.alloc(4);
    out.writeUInt32BE(this.counter);
    return out;
  }

  private clientData(type: string, challenge: string): Buffer {
    return Buffer.from(JSON.stringify({ type, challenge, origin: this.opts.origin, crossOrigin: false }));
  }

  /** navigator.credentials.create */
  create(options: CreationOptions) {
    if (options.excludeCredentials?.some((c) => this.held.has(c.id))) throw new Error('InvalidStateError: this key is already registered');
    const rpId = options.rp.id ?? new URL(this.opts.origin).hostname;
    const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const jwk = publicKey.export({ format: 'jwk' });
    const id = randomBytes(32);
    this.held.set(b64u(id), { privateKey, rpId, userHandle: options.user.id, discoverable: Boolean(this.opts.discoverable) });

    const cose = cbor(
      new Map<number, Cbor>([
        [1, 2], // kty: EC2
        [3, -7], // alg: ES256
        [-1, 1], // crv: P-256
        [-2, Buffer.from(jwk.x!, 'base64url')],
        [-3, Buffer.from(jwk.y!, 'base64url')],
      ]),
    );
    const idLength = Buffer.alloc(2);
    idLength.writeUInt16BE(id.length);
    const authData = Buffer.concat([sha256(rpId), this.flags(0x40), this.count(), Buffer.alloc(16), idLength, id, cose]);
    const attestationObject = cbor(new Map<string, Cbor>([['fmt', 'none'], ['attStmt', new Map()], ['authData', authData]]));
    return {
      id: b64u(id),
      rawId: b64u(id),
      type: 'public-key' as const,
      response: {
        clientDataJSON: b64u(this.clientData('webauthn.create', options.challenge)),
        attestationObject: b64u(attestationObject),
        transports: this.opts.transports ?? ['usb'],
      },
      clientExtensionResults: {},
    };
  }

  /** navigator.credentials.get */
  get(options: RequestOptions) {
    const rpId = options.rpId ?? new URL(this.opts.origin).hostname;
    const named = options.allowCredentials ?? [];
    const id = named.length
      ? named.map((c) => c.id).find((c) => this.held.has(c))
      : [...this.held].find(([, h]) => h.discoverable && h.rpId === rpId)?.[0];
    if (!id) throw new Error('NotAllowedError: this key holds nothing the site asked for');
    const held = this.held.get(id)!;
    const authData = Buffer.concat([sha256(rpId), this.flags(), this.count()]);
    const clientDataJSON = this.clientData('webauthn.get', options.challenge);
    return {
      id,
      rawId: id,
      type: 'public-key' as const,
      response: {
        clientDataJSON: b64u(clientDataJSON),
        authenticatorData: b64u(authData),
        signature: b64u(sign('sha256', Buffer.concat([authData, sha256(clientDataJSON)]), held.privateKey)),
        ...(held.discoverable && held.userHandle ? { userHandle: held.userHandle } : {}),
      },
      clientExtensionResults: {},
    };
  }
}
