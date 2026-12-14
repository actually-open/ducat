import * as core from '@florin/core';

/** One message to one person. */
export interface Mail {
  to: string;
  subject: string;
  text: string;
  html: string;
}

export type SendMail = (mail: Mail) => Promise<void>;

/**
 * Mail through Resend's API. The key travels only to api.resend.com, as a bearer token; a refusal is thrown
 * with Resend's own message, never the key.
 */
export function resendMailer(apiKey: string, from: string, fetchImpl: typeof fetch = fetch): SendMail {
  return async (mail) => {
    const res = await fetchImpl('https://api.resend.com/emails', {
      method: 'POST',
      headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
      body: JSON.stringify({ from, to: [mail.to], subject: mail.subject, text: mail.text, html: mail.html }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) {
      const detail = await res.json().catch(() => null);
      throw new Error(`Resend refused the email (${res.status}): ${(detail as { message?: string } | null)?.message ?? res.statusText}`);
    }
  };
}

/** For a developer's machine without a key: the message is printed, link and all, instead of sent. */
export function consoleMailer(log: (line: string) => void = console.log): SendMail {
  return async (mail) => {
    log(`[email] to ${mail.to}: ${mail.subject}\n${mail.text}`);
  };
}

const escape = (value: string): string =>
  value.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** The email that confirms an address: one link, to the web app's page that opens it. */
export function verificationMail(webUrl: string, user: core.User, token: string): Mail {
  // the token rides after #, so it never reaches a server's logs or another site's Referer
  const link = `${webUrl.replace(/\/$/, '')}/verify-email#token=${token}`;
  const first = user.name.split(/\s+/)[0] || 'there';
  return {
    to: user.email,
    subject: 'Confirm your email for Ducat',
    text: `Hi ${first},\n\nConfirm that this is your email address for Ducat:\n\n${link}\n\nThe link works for 48 hours. If you did not sign up for Ducat, ignore this email.\n`,
    html: `<!doctype html><html><body style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;color:#1a1a1a;line-height:1.5">
<p>Hi ${escape(first)},</p>
<p>Confirm that this is your email address for Ducat.</p>
<p><a href="${escape(link)}" style="display:inline-block;padding:10px 18px;background:#1a1a1a;color:#fff;border-radius:8px;text-decoration:none">Confirm email</a></p>
<p style="color:#666;font-size:13px">The link works for 48 hours. If you did not sign up for Ducat, ignore this email.</p>
</body></html>`,
  };
}

/**
 * Send a confirmation link to the person, unless their address is already confirmed. Returns whether one was
 * sent. A failure to send is the caller's to report or ignore.
 */
export async function sendVerification(db: core.Db, send: SendMail, webUrl: string, userId: string): Promise<boolean> {
  const started = await core.startEmailVerification(db, userId);
  if (!started) return false;
  await send(verificationMail(webUrl, started.user, started.token));
  return true;
}

/** The email that lets a person choose a new password: one link, to the web app's reset page. */
export function passwordResetMail(webUrl: string, user: core.User, token: string): Mail {
  // after #, like the confirmation link, so the token stays out of logs and Referer headers
  const link = `${webUrl.replace(/\/$/, '')}/reset-password#token=${token}`;
  const first = user.name.split(/\s+/)[0] || 'there';
  return {
    to: user.email,
    subject: 'Reset your Ducat password',
    text: `Hi ${first},\n\nChoose a new password for your Ducat account:\n\n${link}\n\nThe link works for one hour, once. Setting a new password signs you out everywhere. If you did not ask for this, ignore this email: your password stays as it is.\n`,
    html: `<!doctype html><html><body style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;color:#1a1a1a;line-height:1.5">
<p>Hi ${escape(first)},</p>
<p>Choose a new password for your Ducat account.</p>
<p><a href="${escape(link)}" style="display:inline-block;padding:10px 18px;background:#1a1a1a;color:#fff;border-radius:8px;text-decoration:none">Reset password</a></p>
<p style="color:#666;font-size:13px">The link works for one hour, once. Setting a new password signs you out everywhere. If you did not ask for this, ignore this email: your password stays as it is.</p>
</body></html>`,
  };
}

/**
 * Send a reset link to the account at this address, if there is one. Says nothing either way, so the caller
 * can answer the same for every address.
 */
export async function sendPasswordReset(db: core.Db, send: SendMail, webUrl: string, email: string): Promise<void> {
  const started = await core.startPasswordReset(db, email);
  if (started) await send(passwordResetMail(webUrl, started.user, started.token));
}
