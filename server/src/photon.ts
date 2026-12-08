import * as core from '@florin/core';
import { Router } from 'express';
import { Webhook } from 'standardwebhooks';
import { z } from 'zod';
import type { Env } from './env';
import { type Ask, describeError } from './model';

/**
 * iMessage through Photon. Inbound texts arrive on a signed webhook; outbound
 * texts are alerts drained from the event outbox and replies from the agent.
 *
 * A shared Photon line can only text someone who has texted it first, which is
 * why linking starts with the owner sending a code.
 */

const PHOTON_API = 'https://api.photon.codes';
/** Outbound texts per linked phone per day, replies and alerts together. */
const DAILY_CAP = 150;
/** Alerts for events older than this are stale (a backfill, or a long outage). */
const ALERT_MAX_AGE_MS = 10 * 60 * 1000;
const CLAIM_BATCH = 500;
const DEFAULT_ALERT_THRESHOLD = 500_000; // 5,000.00
const DEFAULT_APPROVAL_LIMIT = 50_000; // 500.00

export interface PhotonDeps {
  db: core.Db;
  config: Env['photon'];
  webUrl: string;
  ask: Ask | null;
  /** Replaced in tests. */
  fetch?: typeof fetch;
  log?: (message: string) => void;
}

interface Route {
  agentId?: string;
}

const routeOf = (link: core.MessagingLink): Route => link.settings as Route;

export function createPhoton(deps: PhotonDeps) {
  const { db, config } = deps;
  const doFetch = deps.fetch ?? fetch;
  const log = deps.log ?? ((m: string) => console.log(`[photon] ${m}`));
  const canSend = Boolean(config.apiKey && config.projectId);
  const configured = Boolean(canSend && config.webhookSecret);

  async function call(path: string, payload: unknown, idempotencyKey: string): Promise<any> {
    const response = await doFetch(`${PHOTON_API}/v1/projects/${config.projectId}${path}`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${config.apiKey}`,
        'content-type': 'application/json',
        'idempotency-key': idempotencyKey,
      },
      body: JSON.stringify(payload),
    });
    if (!response.ok) {
      throw new Error(`Photon ${path} returned ${response.status}: ${(await response.text()).slice(0, 300)}`);
    }
    return response.json().catch(() => ({}));
  }

  /** Send one text on an existing thread and record it. */
  async function send(
    link: core.MessagingLink,
    text: string,
    ref: { key: string; transactionId?: string | null; proposalId?: string | null },
  ): Promise<boolean> {
    const agentId = routeOf(link).agentId ?? config.agentId;
    if (!canSend || !link.spaceId || !agentId) return false;
    if ((await core.messagesSentToday(db, link.id)) >= DAILY_CAP) {
      log(`daily cap reached for link ${link.id}`);
      return false;
    }
    await call(
      '/messages',
      { content: { type: 'text', format: 'plain', text }, senderId: agentId, spaceId: link.spaceId },
      ref.key,
    );
    await core.recordMessage(db, link, 'out', text, { transactionId: ref.transactionId, proposalId: ref.proposalId });
    return true;
  }

  /**
   * Reserve the number a person should text. On a shared line Photon assigns
   * each handle its own number; returns null when that cannot be done.
   */
  async function assign(handle: string, key: string): Promise<string | null> {
    if (!canSend) return null;
    try {
      const result = await call('/platforms/imessage/assignments', { handle }, key);
      return result?.assignedPhoneNumber ?? result?.data?.assignedPhoneNumber ?? null;
    } catch (err) {
      log(`assignment failed: ${(err as Error).message}`);
      return null;
    }
  }

  // ---------------------------------------------------------------- inbound

  async function userCtx(link: core.MessagingLink): Promise<core.Ctx | null> {
    const role = await core.membership(db, link.userId, link.companyId);
    const [user] = await db.query<{ name: string }>(`select name from users where id = $1`, [link.userId]);
    if (!role || !user) return null;
    return {
      db,
      companyId: link.companyId,
      actor: { kind: 'user', id: link.userId, label: user.name, channel: 'imessage' },
      userId: link.userId,
      role,
      scopes: new Set(core.ALL_SCOPES),
    };
  }

  const SAYS_APPROVE = /^\s*(yes|yep|yeah|y|ok|okay|approve|approved|confirm|do it|go ahead|looks good|lgtm)\b/i;

  /**
   * Approving by text is the person's own decision, so it runs with their
   * authority, not the agent's. Two checks do not depend on the model: the
   * text they just sent must itself say yes, and the amount must be under the
   * company's limit for approving by text.
   */
  function approveByText(inboundText: string): core.ToolDef<any> {
    return {
      name: 'approve_proposal_by_text',
      title: 'Approve a proposal by text',
      description:
        'Approve one open proposal because the person just replied yes or approve to it in this conversation. Fails when the proposal is over the text approval limit; tell them to open the link instead.',
      scope: 'post',
      input: { proposal_id: z.string().uuid().describe('The proposal they are approving.') },
      run: async (ctx, input: any) => {
        if (!SAYS_APPROVE.test(inboundText)) {
          core.fail('forbidden', 'The person has not approved this. Ask them to reply "approve".');
        }
        const proposal = await core.getProposal(ctx, input.proposal_id);
        const company = await core.getCompany(ctx);
        const limit = company.settings.messageApprovalLimit ?? DEFAULT_APPROVAL_LIMIT;
        const amount = proposal.preview.reduce((sum, line) => sum + line.debit, 0);
        if (amount > limit) {
          core.fail(
            'forbidden',
            `This is over the ${core.formatMoney(limit)} limit for approving by text. Approve it at ${deps.webUrl}/c/${ctx.companyId}/proposals/${proposal.id}`,
          );
        }
        const done = await core.approveProposal(ctx, proposal.id, { comment: 'Approved by text message.' });
        return { approved: true, summary: done.summary, entry_id: done.resultingEntryId };
      },
    };
  }

  /** A useful answer when no model is configured. */
  async function plainAnswer(ctx: core.Ctx): Promise<string> {
    const [cash, counts] = await Promise.all([core.cashSummary(ctx, {}), core.reviewCounts(ctx)]);
    return `Cash: ${core.formatMoney(cash.totalCash)}. ${counts.needs_review} transactions waiting for review. The assistant is not set up on this server yet, so I can only send this summary.`;
  }

  const unlinkedReplies = new Map<string, number>();

  async function handleMessage(message: any): Promise<void> {
    if (message?.content?.type !== 'text' || message?.sentBy?.kind === 'agent') return;
    const text = String(message.content.text ?? '').trim();
    const sender = {
      senderId: String(message.sentBy?.id ?? ''),
      handle: (message.sentBy?.handle as string | undefined) ?? null,
      spaceId: (message.space?.id as string | undefined) ?? null,
    };
    if (!text || !sender.senderId || message.space?.kind === 'group') return;
    const agentId = message.receivedBy?.id as string | undefined;
    const key = `reply-${message.id ?? sender.senderId + Date.now()}`;

    const claimed = await core.claimLink(db, text, sender);
    let link = claimed ?? (await core.findLinkBySender(db, sender.senderId));
    if (link && (link.spaceId !== sender.spaceId || routeOf(link).agentId !== agentId)) {
      // remember where to reach them, so alerts can be sent later
      await db.query(`update messaging_links set space_id = $2, settings = settings || $3::jsonb where id = $1`, [
        link.id,
        sender.spaceId,
        JSON.stringify(agentId ? { agentId } : {}),
      ]);
      link = { ...link, spaceId: sender.spaceId, settings: { ...link.settings, ...(agentId ? { agentId } : {}) } };
    }

    if (!link) {
      // one hint an hour to a number we do not know, and nothing about any company
      const last = unlinkedReplies.get(sender.senderId) ?? 0;
      if (Date.now() - last < 3_600_000 || !canSend || !sender.spaceId || !(agentId ?? config.agentId)) return;
      unlinkedReplies.set(sender.senderId, Date.now());
      await call(
        '/messages',
        {
          content: {
            type: 'text',
            format: 'plain',
            text: 'This number is not linked to a Florin company. In Florin, open Settings, then iMessage, to get a code to text here.',
          },
          senderId: agentId ?? config.agentId,
          spaceId: sender.spaceId,
        },
        key,
      );
      return;
    }

    const ctx = await userCtx(link);
    if (!ctx) {
      await core.revokeBySender(db, sender.senderId);
      return;
    }
    await core.recordMessage(db, link, 'in', text, { externalId: message.id ?? null });

    if (claimed) {
      const company = await core.getCompany(ctx);
      await send(
        link,
        `Linked to ${company.name}. I will text you when money moves or when I need to know what something was. Ask me anything about the books. Reply STOP to pause.`,
        { key },
      );
      return;
    }
    const command = text.toUpperCase();
    if (command === 'STOP' || command === 'PAUSE') {
      await db.query(`update messaging_links set settings = settings || '{"paused": true}'::jsonb where id = $1`, [link.id]);
      await send(link, 'Paused. I will not text you until you reply START. You can still ask me questions.', { key });
      return;
    }
    if (command === 'START' || command === 'RESUME') {
      await db.query(`update messaging_links set settings = settings || '{"paused": false}'::jsonb where id = $1`, [link.id]);
      await send(link, 'Alerts are back on.', { key });
      return;
    }
    if (command === 'UNLINK') {
      await send(link, 'This number is unlinked from Florin.', { key });
      await core.revokeBySender(db, sender.senderId);
      return;
    }

    let reply: string;
    try {
      if (deps.ask) {
        const thread = await core.recentMessages(db, link.id, 12);
        // the last row is the message being answered
        const earlier = thread.slice(0, -1);
        const context = earlier.length
          ? `Earlier in this text thread (oldest first):\n${earlier
              .map(
                (m) =>
                  `${m.direction === 'in' ? 'Them' : 'You'}: ${m.body}${m.transactionId ? ` [transaction ${m.transactionId}]` : ''}${m.proposalId ? ` [proposal ${m.proposalId}]` : ''}`,
              )
              .join('\n')}`
          : undefined;
        reply = await deps.ask(ctx, text, { style: 'text', context, extraTools: [approveByText(text)] });
      } else {
        reply = await plainAnswer(ctx);
      }
    } catch (err) {
      log(`agent failed: ${(err as Error).message}`);
      reply = `${describeError(err)} Try again in a minute.`;
    }
    await send(link, reply.slice(0, 3000), { key });
  }

  const router = Router();
  router.post('/webhooks/photon', async (req, res) => {
    if (!config.webhookSecret) {
      res.status(503).json({ error: 'Photon is not configured on this server.' });
      return;
    }
    let event: any;
    try {
      event = new Webhook(config.webhookSecret).verify(req.rawBody ?? Buffer.from(''), {
        'webhook-id': String(req.headers['webhook-id'] ?? ''),
        'webhook-timestamp': String(req.headers['webhook-timestamp'] ?? ''),
        'webhook-signature': String(req.headers['webhook-signature'] ?? ''),
      });
    } catch {
      res.status(400).json({ error: 'Signature check failed.' });
      return;
    }
    // Photon retries and may deliver twice; the delivery id is stable across retries
    const fresh = await core.firstDelivery(db, 'photon', String(req.headers['webhook-id']));
    res.status(200).json({ ok: true });
    if (!fresh || event?.type !== 'message.received') return;
    // answered after the acknowledgement: an agent run can outlast Photon's timeout
    handleMessage(event.data?.object ?? event.data).catch((err) => log(`inbound failed: ${(err as Error).message}`));
  });

  // ---------------------------------------------------------------- alerts

  function quiet(settings: core.LinkSettings, now = new Date()): boolean {
    if (settings.paused) return true;
    const { quietStart, quietEnd } = settings;
    if (quietStart === undefined || quietEnd === undefined || quietStart === quietEnd) return false;
    const hour = now.getHours();
    return quietStart < quietEnd ? hour >= quietStart && hour < quietEnd : hour >= quietStart || hour < quietEnd;
  }

  const muted = (settings: core.LinkSettings, merchant: string | null | undefined): boolean =>
    Boolean(merchant && settings.mutedMerchants?.some((m) => merchant.toLowerCase().includes(m.toLowerCase())));

  interface Alert {
    text: string;
    /** A few words, for when several alerts are rolled into one text. */
    short?: string;
    key: string;
    amount?: number;
    merchant?: string | null;
    transactionId?: string;
    proposalId?: string;
  }

  async function alertFor(event: core.FlorinEvent, settings: core.CompanySettings): Promise<Alert | null> {
    const p = event.payload ?? {};
    const base = `${deps.webUrl}/c/${event.companyId}`;
    const key = `event-${event.id}`;
    switch (event.type) {
      case 'transaction.needs_input': {
        const what = p.description ?? 'a transaction';
        const verb = p.amount > 0 ? 'came in from' : 'went to';
        return {
          key,
          amount: Math.abs(p.amount ?? 0),
          merchant: p.description,
          transactionId: p.transactionId,
          short: `${core.formatMoney(Math.abs(p.amount ?? 0))} ${verb} ${what}`,
          text: `${core.formatMoney(Math.abs(p.amount ?? 0))} ${verb} ${what} on ${p.date}. What was it for? Reply here and I will propose the category.`,
        };
      }
      case 'transaction.new': {
        const amount = Math.abs(p.amount ?? 0);
        if (amount < (settings.alertThreshold ?? DEFAULT_ALERT_THRESHOLD)) return null;
        return {
          key,
          amount,
          merchant: p.description,
          transactionId: p.transactionId,
          short: `${core.formatMoney(amount)} ${p.amount > 0 ? 'from' : 'to'} ${p.description ?? 'unknown'}`,
          text: `${p.amount > 0 ? 'Money in' : 'Money out'}: ${core.formatMoney(amount)} ${p.amount > 0 ? 'from' : 'to'} ${p.description ?? 'unknown'} (${p.sourceAccountName ?? 'account'}).`,
        };
      }
      case 'proposal.created':
        // proposals made in this thread are already known to the person
        if (p.channel === 'imessage') return null;
        return {
          key,
          proposalId: p.proposalId,
          text: `${p.actor ?? 'An agent'} proposed: ${p.summary}. Reply "approve" or review it at ${base}/proposals/${p.proposalId}`,
        };
      case 'balance.low':
        return {
          key,
          text: `Low balance: ${p.accountName} is at ${core.formatMoney(p.balance ?? 0)}, under your ${core.formatMoney(p.floor ?? 0)} floor.`,
        };
      case 'connection.error':
        return { key, text: `${p.displayName ?? 'A bank connection'} stopped syncing: ${p.error}. Reconnect it at ${base}/settings` };
      default:
        return null;
    }
  }

  let draining = false;
  /** Turn new outbox events into texts. Safe to call on a timer. */
  async function dispatch(): Promise<number> {
    if (draining) return 0;
    draining = true;
    let sent = 0;
    try {
      // drain the whole backlog each time, so a large import cannot delay a fresh alert
      for (;;) {
        const events = await core.claimUndispatched(db, CLAIM_BATCH);
        const byCompany = new Map<string, core.FlorinEvent[]>();
        for (const e of events) {
          if (Date.now() - new Date(e.createdAt).getTime() > ALERT_MAX_AGE_MS) continue;
          byCompany.set(e.companyId, [...(byCompany.get(e.companyId) ?? []), e]);
        }
        for (const [companyId, list] of byCompany) {
          const links = canSend ? await core.linkedPhones(db, companyId) : [];
          if (links.length === 0) continue;
          const company = await core.getCompany(core.systemCtx(db, companyId));
          const alerts = (await Promise.all(list.map((e) => alertFor(e, company.settings)))).filter(
            (a): a is Alert => a !== null,
          );
          for (const link of links) {
            if (quiet(link.settings)) continue;
            const mine = alerts.filter(
              (a) => !muted(link.settings, a.merchant) && (a.amount === undefined || a.amount >= (link.settings.minAmount ?? 0)),
            );
            // a burst (first sync, a batch import) becomes one text, not fifty
            const batch: Alert[] =
              mine.length > 4
                ? [
                    {
                      key: `burst-${list[0]!.id}-${list.at(-1)!.id}`,
                      text: `${mine.length} new things need a look, including ${mine
                        .slice(0, 2)
                        .map((a) => a.short ?? a.text)
                        .join('; ')}. See them at ${deps.webUrl}/c/${companyId}/transactions`,
                    },
                  ]
                : mine;
            for (const alert of batch) {
              try {
                if (await send(link, alert.text, { key: `${alert.key}-${link.id}`, transactionId: alert.transactionId, proposalId: alert.proposalId })) {
                  sent++;
                }
              } catch (err) {
                log(`alert failed: ${(err as Error).message}`);
              }
            }
          }
        }
        if (events.length < CLAIM_BATCH) break;
      }
    } finally {
      draining = false;
    }
    return sent;
  }

  let timer: ReturnType<typeof setInterval> | null = null;
  return {
    configured,
    lineNumber: config.lineNumber ?? null,
    router,
    assign,
    dispatch,
    handleMessage,
    start(intervalMs = 2000): void {
      timer ??= setInterval(() => {
        dispatch().catch((err) => log(`dispatch failed: ${(err as Error).message}`));
      }, intervalMs);
      timer.unref?.();
    },
    stop(): void {
      if (timer) clearInterval(timer);
      timer = null;
    },
  };
}

export type Photon = ReturnType<typeof createPhoton>;
