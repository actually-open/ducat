import {
  type AuthenticationResponseJSON,
  generateAuthenticationOptions,
  generateRegistrationOptions,
  type RegistrationResponseJSON,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from '@simplewebauthn/server';
import * as core from '@florin/core';
import { type Request, type RequestHandler, type Response, Router } from 'express';
import { z } from 'zod';
import { appRedirect, body, type Deps, openSession, requireRecentSignIn, requireSession, withParams } from './http';

/**
 * Passkeys, and security keys and authenticator apps as a second step.
 *
 * A passkey signs its owner in by itself: the device checks a fingerprint, a
 * face or a PIN before it answers, so nothing else is asked. A security key
 * (a YubiKey) or an authenticator app's six-digit code is asked for after a
 * password, or after Google or Apple, on any account that has one. A passkey
 * answers that second step as well, and a recovery code stands in for a key or
 * a phone that is lost.
 *
 * Keys are bound to the web app's domain, so the browser part always happens
 * on the web app's pages. The phone app opens those pages in the system
 * browser and gets its session back through the same single-use handoff code
 * that sign-in with Google or Apple uses.
 */
const response = z.looseObject({ id: z.string().min(1).max(1500), rawId: z.string(), type: z.literal('public-key'), response: z.looseObject({}) });
const ticket = z.string().min(20).max(200);

/** What the account screen shows of a key. Never the public key itself, which nobody needs to see. */
const publicView = (c: core.StoredCredential) => ({
  id: c.id,
  kind: c.kind,
  name: c.name,
  backedUp: c.backedUp,
  createdAt: c.createdAt,
  lastUsedAt: c.lastUsedAt,
});

export function passkeyRoutes(deps: Deps, attempts: RequestHandler): Router {
  const router = Router();
  const origin = new URL(deps.webUrl).origin;
  const rpID = deps.passkeyRpId ?? new URL(deps.webUrl).hostname;
  const rpName = 'Ducat';

  const allow = (credentials: core.StoredCredential[]) => credentials.map((c) => ({ id: c.credentialId, transports: c.transports }));

  /** Check a key's answer to a step's challenge. Throws the same message whatever was wrong with it. */
  async function verifyAnswer(step: core.AuthStep, answer: unknown, userVerification: boolean): Promise<core.StoredCredential> {
    const refused = (): never => {
      throw new core.FlorinError('unauthorized', 'That key was not accepted. Try again.');
    };
    const json = answer as AuthenticationResponseJSON;
    const credential = await core.findCredential(deps.db, json.id);
    if (!step.challenge || !credential) return refused();
    // a second step belongs to one person; a passkey sign-in learns who it is from the passkey
    if (step.userId ? credential.userId !== step.userId : credential.kind !== 'passkey') return refused();
    try {
      const result = await verifyAuthenticationResponse({
        response: json,
        expectedChallenge: step.challenge,
        expectedOrigin: origin,
        expectedRPID: rpID,
        requireUserVerification: userVerification,
        credential: {
          id: credential.credentialId,
          publicKey: new Uint8Array(Buffer.from(credential.publicKey, 'base64url')),
          counter: credential.signCount,
          transports: credential.transports,
        },
      });
      if (!result.verified) return refused();
      await core.touchCredential(deps.db, credential.id, result.authenticationInfo.newCounter);
    } catch (err) {
      if (err instanceof core.FlorinError) throw err;
      console.warn(`[passkeys] an answer from key ${credential.id} was refused: ${err instanceof Error ? err.message : err}`);
      return refused();
    }
    return credential;
  }

  /** The step is passed: sign the person in, here or by sending them back into the phone app. */
  async function finish(req: Request, res: Response, ticketValue: string, step: core.AuthStep, userId: string): Promise<void> {
    const user = await core.userById(deps.db, userId);
    if (!user) throw new core.FlorinError('unauthorized', 'That account no longer exists.');
    await core.finishStep(deps.db, ticketValue);
    const linked: Record<string, string> = step.data.linked ? { linked: step.data.linked } : {};
    if (step.data.redirect && step.data.handoff) {
      const code = await core.createHandoff(deps.db, user.id, step.data.handoff);
      res.json({ redirect: withParams(step.data.redirect, { code, ...linked }) });
      return;
    }
    res.status(201).json({ ...(await openSession(deps, req, res, user)), ...(step.data.next ? { next: step.data.next } : {}), ...linked });
  }

  // ------------------------------------------------------------------ signing in with a passkey

  router.post('/auth/passkey/options', attempts, async (req, res) => {
    const input = body(req, z.object({ ticket: ticket.optional() }));
    // the phone app's sign-in arrives with a ticket made for it; the web app's begins here
    if (input.ticket) await core.readStep(deps.db, input.ticket, ['passkey_login']);
    const ticketValue = input.ticket ?? (await core.createStep(deps.db, { purpose: 'passkey_login' }));
    // no list of keys: the browser offers whichever passkeys the person holds for this site
    const options = await generateAuthenticationOptions({ rpID, userVerification: 'required' });
    await core.setStepChallenge(deps.db, ticketValue, options.challenge);
    res.json({ ticket: ticketValue, options });
  });

  router.post('/auth/passkey/verify', attempts, async (req, res) => {
    const input = body(req, z.object({ ticket, response }));
    const step = await core.attemptStep(deps.db, input.ticket, ['passkey_login']);
    const credential = await verifyAnswer(step, input.response, true);
    await finish(req, res, input.ticket, step, credential.userId);
  });

  // ------------------------------------------------------------------ the second step

  router.post('/auth/second-step/options', attempts, async (req, res) => {
    const input = body(req, z.object({ ticket }));
    const step = await core.readStep(deps.db, input.ticket, ['second_step']);
    const credentials = await core.listCredentials(deps.db, step.userId!);
    // the password or the provider already vouched for the person, so the key only has to be present
    const options = await generateAuthenticationOptions({ rpID, userVerification: 'discouraged', allowCredentials: allow(credentials) });
    await core.setStepChallenge(deps.db, input.ticket, options.challenge);
    res.json({
      options,
      securityKey: credentials.some((c) => c.kind === 'security_key'),
      authenticator: await core.hasAuthenticator(deps.db, step.userId!),
      recoveryCodes: (await core.countRecoveryCodes(deps.db, step.userId!)) > 0,
      toApp: Boolean(step.data.redirect),
    });
  });

  router.post('/auth/second-step/verify', attempts, async (req, res) => {
    const input = body(req, z.object({ ticket, response }));
    const step = await core.attemptStep(deps.db, input.ticket, ['second_step']);
    await verifyAnswer(step, input.response, false);
    await finish(req, res, input.ticket, step, step.userId!);
  });

  router.post('/auth/second-step/totp', attempts, async (req, res) => {
    const input = body(req, z.object({ ticket, code: z.string().min(1).max(20) }));
    const step = await core.attemptStep(deps.db, input.ticket, ['second_step']);
    if (!(await core.useTotpCode(deps.db, step.userId!, input.code))) {
      throw new core.FlorinError('unauthorized', 'That code is not right. Use the newest code your authenticator app shows.');
    }
    await finish(req, res, input.ticket, step, step.userId!);
  });

  router.post('/auth/second-step/recovery', attempts, async (req, res) => {
    const input = body(req, z.object({ ticket, code: z.string().min(1).max(40) }));
    const step = await core.attemptStep(deps.db, input.ticket, ['second_step']);
    if (!(await core.useRecoveryCode(deps.db, step.userId!, input.code))) {
      throw new core.FlorinError('unauthorized', 'That recovery code is not right, or was already used.');
    }
    await finish(req, res, input.ticket, step, step.userId!);
  });

  /**
   * The phone app cannot talk to a key itself, so it asks where to send the system browser: the web app's
   * page for this step, which hands the finished sign-in back to `redirect` as a single-use code.
   */
  router.post('/auth/browser-step', attempts, async (req, res) => {
    const input = body(
      req,
      z.object({
        purpose: z.enum(['sign_in', 'passkey', 'second_step']),
        ticket: ticket.optional(),
        redirect: z.string(),
        challenge: z.string().min(20).max(200),
      }),
    );
    const redirect = appRedirect(input.redirect, deps.production);
    if (!redirect) throw new core.FlorinError('validation', 'That is not a link back into the Ducat app.');
    if (input.purpose === 'sign_in') {
      // the whole sign-in happens on the web app's own pages, which then hand the session back
      const query = new URLSearchParams({ redirect, challenge: input.challenge });
      res.json({ url: `${deps.webUrl}/app/sign-in?${query}` });
      return;
    }
    const data = { redirect, handoff: input.challenge };
    if (input.purpose === 'passkey') {
      const made = await core.createStep(deps.db, { purpose: 'passkey_login', data });
      res.json({ url: `${deps.webUrl}/login/passkey#ticket=${made}` });
      return;
    }
    if (!input.ticket) throw new core.FlorinError('validation', 'Sign in first.');
    await core.readStep(deps.db, input.ticket, ['second_step']);
    await core.mergeStepData(deps.db, input.ticket, data);
    res.json({ url: `${deps.webUrl}/login/verify#ticket=${input.ticket}` });
  });

  /**
   * The web app's "open the Ducat app" page, once someone is signed in there: a single-use code for the phone
   * app, bound to the challenge the app sent, on a link back into it. Only a person's session can ask, and a
   * cookie-authenticated write has to come from the web app's own pages (see `authenticate`).
   */
  router.post('/auth/app-handoff', attempts, requireSession, async (req, res) => {
    const input = body(
      req,
      z.object({ redirect: z.string(), challenge: z.string().min(20).max(200), linked: z.enum(['google', 'apple']).optional() }),
    );
    const redirect = appRedirect(input.redirect, deps.production);
    if (!redirect) throw new core.FlorinError('validation', 'That is not a link back into the Ducat app.');
    const code = await core.createHandoff(deps.db, req.auth!.user.id, input.challenge);
    // `linked` only says what the web page was told as the sign-in finished, so the app can say it too
    res.json({ redirect: withParams(redirect, { code, ...(input.linked ? { linked: input.linked } : {}) }) });
  });

  // ------------------------------------------------------------------ the account's own keys

  const security = async (userId: string) => {
    const [credentials, methods, recoveryCodesLeft] = await Promise.all([
      core.listCredentials(deps.db, userId),
      core.signInMethods(deps.db, userId),
      core.countRecoveryCodes(deps.db, userId),
    ]);
    return {
      ...methods,
      passkeys: credentials.filter((c) => c.kind === 'passkey').map(publicView),
      securityKeys: credentials.filter((c) => c.kind === 'security_key').map(publicView),
      authenticators: await core.listAuthenticators(deps.db, userId),
      recoveryCodesLeft,
    };
  };

  router.get('/account/security', requireSession, async (req, res) => {
    res.json(await security(req.auth!.user.id));
  });

  router.post('/account/keys/options', requireRecentSignIn, async (req, res) => {
    const input = body(req, z.object({ kind: z.enum(['passkey', 'security_key']) }));
    const user = req.auth!.user;
    const passkey = input.kind === 'passkey';
    const options = await generateRegistrationOptions({
      rpName,
      rpID,
      userName: user.email,
      userDisplayName: user.name,
      userID: new TextEncoder().encode(user.id),
      attestationType: 'none',
      // a key already on the account is not registered twice
      excludeCredentials: allow(await core.listCredentials(deps.db, user.id)),
      authenticatorSelection: passkey
        ? // stored on the device so it can be offered without typing an email, and unlocked by its owner each time
          { residentKey: 'required', userVerification: 'required' }
        : // a hardware key that plugs in or taps; nothing stored on it and no PIN needed, so any FIDO key will do
          { residentKey: 'discouraged', userVerification: 'discouraged', authenticatorAttachment: 'cross-platform' },
      ...(passkey ? {} : { preferredAuthenticatorType: 'securityKey' as const }),
    });
    const made = await core.createStep(deps.db, { purpose: passkey ? 'register_passkey' : 'register_security_key', userId: user.id });
    await core.setStepChallenge(deps.db, made, options.challenge);
    res.json({ ticket: made, options });
  });

  router.post('/account/keys', requireRecentSignIn, async (req, res) => {
    const input = body(req, z.object({ ticket, name: z.string().min(1).max(60), response }));
    const user = req.auth!.user;
    // Not a 401: the person is signed in, and the apps take a 401 to mean that the session itself has ended.
    const stale = (): never => {
      throw new core.FlorinError('validation', 'That took too long, or was already used. Start again.');
    };
    const step = await core.attemptStep(deps.db, input.ticket, ['register_passkey', 'register_security_key']).catch(stale);
    if (step.userId !== user.id || !step.challenge) return stale();
    const kind: core.CredentialKind = step.purpose === 'register_passkey' ? 'passkey' : 'security_key';
    const json = input.response as unknown as RegistrationResponseJSON;

    let info;
    try {
      const result = await verifyRegistrationResponse({
        response: json,
        expectedChallenge: step.challenge,
        expectedOrigin: origin,
        expectedRPID: rpID,
        requireUserVerification: kind === 'passkey',
      });
      if (!result.verified) throw new Error('not verified');
      info = result.registrationInfo;
    } catch (err) {
      console.warn(`[passkeys] a new key was refused: ${err instanceof Error ? err.message : err}`);
      throw new core.FlorinError('validation', 'That key could not be registered. Try again.');
    }

    const firstSecurityKey = kind === 'security_key' && !(await core.needsSecondStep(deps.db, user.id));
    const credential = await core.addCredential(deps.db, user.id, {
      kind,
      credentialId: info.credential.id,
      publicKey: Buffer.from(info.credential.publicKey).toString('base64url'),
      signCount: info.credential.counter,
      transports: info.credential.transports ?? json.response.transports ?? [],
      backedUp: info.credentialBackedUp,
      aaguid: info.aaguid ?? null,
      name: input.name,
    });
    await core.finishStep(deps.db, input.ticket);
    // the second step begins with this key, so the way back in without it is handed over at the same moment
    const recoveryCodes = firstSecurityKey ? await core.generateRecoveryCodes(deps.db, user.id) : undefined;
    res.status(201).json({ credential: publicView(credential), ...(recoveryCodes ? { recoveryCodes } : {}) });
  });

  router.patch('/account/keys/:id', requireSession, async (req, res) => {
    const input = body(req, z.object({ name: z.string().min(1).max(60) }));
    await core.renameCredential(deps.db, req.auth!.user.id, String(req.params.id), input.name);
    res.status(204).end();
  });

  router.delete('/account/keys/:id', requireRecentSignIn, async (req, res) => {
    if (!/^[0-9a-f-]{36}$/i.test(String(req.params.id))) throw new core.FlorinError('not_found', 'That key is not on your account.');
    res.json(await core.removeCredential(deps.db, req.auth!.user.id, String(req.params.id)));
  });

  // ------------------------------------------------------------------ the account's authenticator apps

  /** A new secret for the app to scan. It is kept, encrypted, with the step until the app's first code proves it was saved. */
  router.post('/account/authenticators/options', requireRecentSignIn, async (req, res) => {
    const user = req.auth!.user;
    const secret = core.newTotpSecret();
    const made = await core.createStep(deps.db, {
      purpose: 'register_totp',
      userId: user.id,
      data: { secret: core.sealTotpSecret(secret) },
      ttlSeconds: 15 * 60,
    });
    res.json({ ticket: made, secret, uri: core.totpUri(secret, user.email) });
  });

  router.post('/account/authenticators', requireRecentSignIn, async (req, res) => {
    const input = body(req, z.object({ ticket, name: z.string().min(1).max(60), code: z.string().min(1).max(20) }));
    const user = req.auth!.user;
    // Not a 401: the person is signed in, and the apps take a 401 to mean that the session itself has ended.
    const stale = (): never => {
      throw new core.FlorinError('validation', 'That took too long, or there were too many tries. Start again.');
    };
    const step = await core.attemptStep(deps.db, input.ticket, ['register_totp']).catch(stale);
    if (step.userId !== user.id || !step.data.secret) return stale();
    const secret = core.openTotpSecret(step.data.secret);
    const counter = core.matchTotp(secret, input.code);
    if (counter === null) {
      throw new core.FlorinError('validation', 'That code is not right. Check that the app was set up with this code, then type the newest one.');
    }
    const firstSecondStep = !(await core.needsSecondStep(deps.db, user.id));
    const authenticator = await core.addAuthenticator(deps.db, user.id, { name: input.name, secret, counter });
    await core.finishStep(deps.db, input.ticket);
    const recoveryCodes = firstSecondStep ? await core.generateRecoveryCodes(deps.db, user.id) : undefined;
    res.status(201).json({ authenticator, ...(recoveryCodes ? { recoveryCodes } : {}) });
  });

  router.patch('/account/authenticators/:id', requireSession, async (req, res) => {
    const input = body(req, z.object({ name: z.string().min(1).max(60) }));
    if (!/^[0-9a-f-]{36}$/i.test(String(req.params.id))) throw new core.FlorinError('not_found', 'That authenticator app is not on your account.');
    await core.renameAuthenticator(deps.db, req.auth!.user.id, String(req.params.id), input.name);
    res.status(204).end();
  });

  router.delete('/account/authenticators/:id', requireRecentSignIn, async (req, res) => {
    if (!/^[0-9a-f-]{36}$/i.test(String(req.params.id))) throw new core.FlorinError('not_found', 'That authenticator app is not on your account.');
    res.json(await core.removeAuthenticator(deps.db, req.auth!.user.id, String(req.params.id)));
  });

  /** A new set of recovery codes; the old ones stop working. */
  router.post('/account/recovery-codes', requireRecentSignIn, async (req, res) => {
    const user = req.auth!.user;
    if (!(await core.needsSecondStep(deps.db, user.id))) {
      throw new core.FlorinError('conflict', 'Recovery codes stand in for a second step. Add an authenticator app or a security key first.');
    }
    res.status(201).json({ codes: await core.generateRecoveryCodes(deps.db, user.id) });
  });

  return router;
}
