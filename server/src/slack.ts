import type * as core from '@florin/core';

/** Posts to a Slack channel with a bot token. Failures are logged, never thrown: a missed post must not fail the request. */
export interface Slack {
  post(channel: string, text: string, blocks?: unknown[]): Promise<void>;
}

export function slackBot(token: string, fetcher: typeof fetch = fetch): Slack {
  return {
    async post(channel, text, blocks) {
      try {
        const res = await fetcher('https://slack.com/api/chat.postMessage', {
          method: 'POST',
          headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json; charset=utf-8' },
          body: JSON.stringify({ channel, text, blocks, unfurl_links: false, unfurl_media: false }),
          signal: AbortSignal.timeout(10_000),
        });
        const body = (await res.json().catch(() => null)) as { ok?: boolean; error?: string } | null;
        if (!res.ok || !body?.ok) console.error('slack post failed', res.status, body?.error ?? 'no answer');
      } catch (err) {
        console.error('slack post failed', err instanceof Error ? err.message : String(err));
      }
    },
  };
}

/** Slack's own escaping for text in mrkdwn: the three characters it treats as markup. */
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** The #logs-migrations post for a new request: who asked, which books, and what the team has to work with. */
export function migrationMessage(r: core.MigrationRequestDetail, webUrl: string): { text: string; blocks: unknown[] } {
  const who = r.requester ? `${esc(r.requester.name)} (${esc(r.requester.email)})` : 'Unknown person';
  const qb = r.quickBooks
    ? `Connected: ${esc(r.quickBooks.name)} · company ending ${esc(r.quickBooks.realm.slice(-4))} · ${esc(r.quickBooks.environment)}`
    : 'Not connected yet';
  const text = `QuickBooks migration requested by ${r.company.name}`;
  const fields = [
    `*Company*\n<${webUrl}/c/${r.company.id}|${esc(r.company.name)}>`,
    `*Requested by*\n${who}`,
    `*QuickBooks*\n${qb}`,
    `*Ducat so far*\n${r.feeds} bank and card accounts · ${r.transactions.toLocaleString('en-US')} transactions`,
    `*Support access*\n${r.allowedSupport ? 'Turned on by this request' : 'Already on'}`,
    `*Company ID*\n\`${r.company.id}\``,
  ];
  return {
    text,
    blocks: [
      { type: 'header', text: { type: 'plain_text', text: 'QuickBooks migration requested' } },
      { type: 'section', fields: fields.map(t => ({ type: 'mrkdwn', text: t })) },
      ...(r.note ? [{ type: 'section', text: { type: 'mrkdwn', text: `*Note*\n>${esc(r.note).replace(/\n/g, '\n>')}` } }] : []),
      { type: 'context', elements: [{ type: 'mrkdwn', text: `Request \`${r.id}\` · ${r.created}` }] },
    ],
  };
}

/** The follow-up post when a company that asked for help connects QuickBooks afterwards. */
export function migrationConnectedMessage(company: { id: string; name: string }, quickBooks: { name: string; realm: string }, webUrl: string) {
  const text = `${company.name} connected QuickBooks (${quickBooks.name}) for its migration request`;
  return {
    text,
    blocks: [{ type: 'section', text: { type: 'mrkdwn', text:
      `:white_check_mark: <${webUrl}/c/${company.id}|${esc(company.name)}> connected QuickBooks: *${esc(quickBooks.name)}* · company ending ${esc(quickBooks.realm.slice(-4))}. Ready to migrate.` } }],
  };
}

/** The #logs-users post for a new account: who, how they signed up, and the company they made, if any. */
export function signupMessage(u: { name: string; email: string; via: string; company?: string | null }): { text: string; blocks: unknown[] } {
  const text = `New signup: ${u.name} (${u.email})`;
  const fields = [
    { type: 'mrkdwn', text: `*Name*\n${esc(u.name)}` },
    { type: 'mrkdwn', text: `*Email*\n${esc(u.email)}` },
    { type: 'mrkdwn', text: `*Signed up with*\n${esc(u.via)}` },
    ...(u.company ? [{ type: 'mrkdwn', text: `*Company*\n${esc(u.company)}` }] : []),
  ];
  return { text, blocks: [{ type: 'section', text: { type: 'mrkdwn', text: `:wave: *New signup*` } }, { type: 'section', fields }] };
}

/** Tells #logs-users about a new account. Never waits on Slack and never fails the signup. */
export function tellTeamSignedUp(slack: { bot: Slack; users?: string } | undefined, u: Parameters<typeof signupMessage>[0]): void {
  if (!slack?.users) return;
  const m = signupMessage(u);
  void slack.bot.post(slack.users, m.text, m.blocks);
}
