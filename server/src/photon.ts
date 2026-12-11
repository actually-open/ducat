import * as core from '@florin/core';
import { z } from 'zod';
import type { Env } from './env';
import type { ReplyRequest } from './jobs';
import { type Ask, type ChartImage, describeError, ownerActionTools, runNow, type Step, worthRetrying } from './model';
import { type Inbound, type Line, type Status, spectrumLine } from './spectrum';
import { startFix } from './fixer';

/**
 * iMessage through Photon. Inbound texts arrive on the connection held in
 * spectrum.ts; outbound texts are alerts drained from the event outbox and
 * replies from the agent.
 *
 * Ducat only ever answers into a conversation the person started, which is
 * why linking begins with the owner texting a code.
 */

/** Outbound texts per linked phone per day, replies and alerts together. */
const DAILY_CAP = 150;

/** The reaction while the assistant reads the text, before it picks a tool. */
export const WORKING = '👀';

/** The reaction for what the assistant is doing, by the tool it is about to use. */
/** A link the assistant made with link_to_page: /l/ and its 22-character token. */
const PAGE_LINK = /https?:\/\/[^\s/]+\/l\/[A-Za-z0-9_-]{22}\b/g;

/**
 * A reply as it goes out by text: the words, then each Ducat link on its own, so the phone shows it as
 * a preview (the chart, or a card) rather than a bare address in the middle of a sentence.
 */
export function splitLinks(reply: string): { text: string; links: string[] } {
  const links = [...new Set(reply.match(PAGE_LINK) ?? [])];
  if (!links.length) return { text: reply, links };
  const text = reply
    .replace(PAGE_LINK, '')
    // what pointed at the link has nothing to point at now
    .replace(/\s*(?:\(\s*\)|[:\-–—]\s*$)/gm, '')
    .replace(/[ \t]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return { text, links };
}

/** What the person is told when every try at an answer failed. */
export const GAVE_UP = 'Sorry, I could not finish answering that. Please send it again in a minute.';
/** What the person is told when an answer is taking a while. */
export const STILL_WORKING = 'Still working on this, it is taking a little longer.';

export function emojiFor(tool: string): string {
  if (tool === 'build_chart' || tool === 'get_chart_image') return '📊';
  if (tool === 'link_to_page') return '🔗';
  if (tool === 'make_view') return '🧩';
  if (tool === 'check_books' || tool === 'fix_books_by_text') return '🔧';
  if (tool.startsWith('propose_')) return '✍️';
  if (tool.startsWith('reject_')) return '🗑️';
  if (tool.startsWith('approve_') || tool === 'review_matching_transactions' || tool === 'categorize_transaction' || tool === 'create_rule') return '✅';
  if (tool === 'run_report') return '🧾';
  if (/cash|balance/.test(tool)) return '💵';
  if (/^(search|list|get)_/.test(tool) && /transaction|entr|ledger|review/.test(tool)) return '🔍';
  return '🤔';
}

/** What Ducat says when a phone is linked: a few short texts, each sent as its own message. */
export const welcome = (companyName: string): string[] => [
  'Hello, this is Ducat!',
  `You are now linked to ${companyName}.`,
  'Ask me anything, like "how much cash do we have?" or "what did we spend last month?"',
  'Reply STOP to pause my texts, or START to turn them back on.',
];
/** Alerts for events older than this are stale (a backfill, or a long outage). */
const ALERT_MAX_AGE_MS = 10 * 60 * 1000;
/**
 * At most one text about proposals per phone in this long. An agent can make dozens a few seconds
 * apart, each its own text; the rest wait and go out together as one.
 */
export const PROPOSAL_ALERT_EVERY_MS = 30 * 60 * 1000;
const CLAIM_BATCH = 500;
const DEFAULT_ALERT_THRESHOLD = 500_000; // 5,000.00
const DEFAULT_APPROVAL_LIMIT = 50_000; // 500.00

export interface PhotonDeps {
  db: core.Db;
  config: Env['photon'];
  webUrl: string;
  ask: Ask | null;
  /** The connection to Photon. Replaced in tests; otherwise made from the config. */
  line?: Line;
  /** Hands a text to the jobs to answer. Without it, each text is answered here as it arrives. */
  queue?: (request: ReplyRequest) => Promise<void>;
  log?: (message: string) => void;
}

interface Route {
  /** Which of the project's numbers the person texts; "shared" on a shared line. */
  line?: string;
}

const routeOf = (link: core.MessagingLink): Route => link.settings as Route;

export function createPhoton(deps: PhotonDeps) {
  const { db, config } = deps;
  const log = deps.log ?? ((m: string) => console.log(`[photon] ${m}`));
  const line: Line | null =
    deps.line ??
    (config.projectId && config.projectSecret
      ? spectrumLine({ projectId: config.projectId, projectSecret: config.projectSecret }, log)
      : null);
  const configured = line !== null;

  /** Send one text on an existing thread and record it. */
  async function send(
    link: core.MessagingLink,
    text: string,
    ref: { transactionId?: string | null; proposalId?: string | null } = {},
  ): Promise<boolean> {
    if (!line || !link.spaceId) return false;
    if ((await core.messagesSentToday(db, link.id)) >= DAILY_CAP) {
      log(`daily cap reached for link ${link.id}`);
      return false;
    }
    await line.send({ spaceId: link.spaceId, line: routeOf(link).line }, text);
    await core.recordMessage(db, link, 'out', text, { transactionId: ref.transactionId, proposalId: ref.proposalId });
    return true;
  }

  /** Send a chart picture on an existing thread; it counts toward the day's texts like any other. */
  async function sendImage(link: core.MessagingLink, image: ChartImage): Promise<boolean> {
    if (!line || !link.spaceId) return false;
    if ((await core.messagesSentToday(db, link.id)) >= DAILY_CAP) {
      log(`daily cap reached for link ${link.id}`);
      return false;
    }
    await line.sendImage({ spaceId: link.spaceId, line: routeOf(link).line }, image.png, image.name);
    await core.recordMessage(db, link, 'out', `[chart] ${image.title}`, {});
    return true;
  }

  /** Send a Ducat link on its own, so it unfurls; a line that cannot sends it as text. */
  async function sendLink(link: core.MessagingLink, url: string): Promise<boolean> {
    if (!line?.sendLink) return send(link, url);
    if (!link.spaceId) return false;
    if ((await core.messagesSentToday(db, link.id)) >= DAILY_CAP) {
      log(`daily cap reached for link ${link.id}`);
      return false;
    }
    await line.sendLink({ spaceId: link.spaceId, line: routeOf(link).line }, url);
    await core.recordMessage(db, link, 'out', url, {});
    return true;
  }

  /**
   * The number a person should text. On a shared line Photon gives each phone
   * its own; null when it cannot say, and the caller falls back to the
   * project's own number.
   */
  async function assign(handle: string): Promise<string | null> {
    if (!line) return null;
    try {
      return await line.assign(handle);
    } catch (err) {
      log(`assignment failed: ${(err as Error).message}`);
      return null;
    }
  }

  // ---------------------------------------------------------------- inbound

  async function userCtx(link: core.MessagingLink): Promise<core.Ctx | null> {
    const [role, [user]] = await Promise.all([
      core.membership(db, link.userId, link.companyId),
      db.query<{ name: string }>(`select name from users where id = $1`, [link.userId]),
    ]);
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

  const SAYS_APPROVE = /^\s*(yes|yep|yeah|y|ok|okay|sure|confirm|do it|go ahead|looks good|lgtm)\b|\bapprov(e|ed|ing)\b/i;
  const SAYS_DONT_APPROVE = /\b(don'?t|do not|not|never|no need to|stop)\s+(\w+\s+)?approv/i;
  /** Their text says yes to something: a yes, or approve, and not "don't approve". */
  const saysApprove = (text: string): boolean => SAYS_APPROVE.test(text) && !SAYS_DONT_APPROVE.test(text);
  /** Their text turns something down: a no, a reject, or a correction such as "those are transfers". */
  const SAYS_REJECT = /\b(no|nope|not|reject|decline|deny|discard|drop|remove|wrong|incorrect|transfers?)\b/i;

  /**
   * Kinds that only say how a bank transaction is booked: the owner can already do the same by text with
   * review_matching_transactions, so approving them by text is not held to the amount limit. A journal entry,
   * a reversal or an account change still is.
   */
  const CATEGORIZING = new Set<core.ProposalKind>(['categorize', 'recategorize', 'transfer', 'rule']);

  const SAYS_FIX = /\bfix(es|ed|ing)?\b/i;

  /**
   * Fixing the books by text, like pressing Fix on the web: the person's own decision, so it runs with their
   * authority, and only when the text they just sent asks for a fix.
   */
  function fixByText(inboundText: string): core.ToolDef<any> {
    return {
      name: 'fix_books_by_text',
      title: 'Fix the books',
      description:
        'Start fixing the books because the person just asked you to fix them in this message: the checks find what is wrong, and you correct what can be corrected, applied for them. It runs for a few minutes; tell them it has started, what it found, and give the link.',
      scope: 'post',
      input: {},
      run: async (ctx) => {
        if (!SAYS_FIX.test(inboundText)) core.fail('forbidden', 'The person has not asked for a fix. Ask them to reply "fix it".');
        const run = await startFix({ ask: deps.ask }, ctx);
        return {
          started: run.status === 'running',
          found: run.problems.map((p) => p.title),
          page: `${deps.webUrl.replace(/\/$/, '')}/c/${ctx.companyId}/fix`,
        };
      },
    };
  }

  /** The total a text approval is held to: what posts journal entries, not how bank transactions are booked. */
  const limited = (proposals: core.Proposal[]): number =>
    proposals.filter((p) => !CATEGORIZING.has(p.kind)).reduce((sum, p) => sum + p.preview.reduce((s, line) => s + line.debit, 0), 0);

  async function limitFor(ctx: core.Ctx): Promise<number> {
    return (await core.getCompany(ctx)).settings.messageApprovalLimit ?? DEFAULT_APPROVAL_LIMIT;
  }

  const selector = {
    change_set: z.string().max(80).optional().describe('Every open proposal in this change set.'),
    proposal_ids: z.array(z.string().uuid()).max(500).optional().describe('These open proposals.'),
    matching: z.array(z.string().min(1)).max(20).optional().describe('Only proposals whose summary contains any of these, e.g. ["STRIPE"].'),
    except_matching: z.array(z.string().min(1)).max(20).optional().describe('Leave out proposals whose summary contains any of these, e.g. ["MEOW", "USDC"].'),
  };
  type Selector = { change_set?: string; proposal_ids?: string[]; matching?: string[]; except_matching?: string[] };

  /** The open proposals the person named: a change set or ids, narrowed by words in their summaries. */
  async function selected(
    ctx: core.Ctx,
    input: Selector,
    saidAt: Date,
  ): Promise<{ id: string; summary: string; kind: core.ProposalKind }[]> {
    if (!input.change_set && !input.proposal_ids?.length) core.fail('validation', 'Name a change_set or proposal_ids.');
    const rows = await db.query<{ id: string; summary: string; kind: core.ProposalKind }>(
      `select id, summary, kind from proposals
        where company_id = $1 and status = 'open'
          and (change_set = $2 or id = any($3::uuid[]))
          and created_at <= $4
        order by created_at asc`,
      [ctx.companyId, input.change_set ?? null, input.proposal_ids ?? [], saidAt],
    );
    const has = (summary: string, words?: string[]) => Boolean(words?.some((w) => summary.toLowerCase().includes(w.toLowerCase())));
    const chosen = rows.filter((r) => (!input.matching?.length || has(r.summary, input.matching)) && !has(r.summary, input.except_matching));
    if (!chosen.length) core.fail('not_found', 'No open proposals match that.');
    return chosen;
  }

  /**
   * Approving by text is the person's own decision, so it runs with their authority, not the agent's. Two
   * checks do not depend on the model: the text they just sent must itself say yes, and what would post as
   * journal entries must be under the company's limit for approving by text.
   */
  function approveByText(inboundText: string): core.ToolDef<any> {
    return {
      name: 'approve_proposal_by_text',
      title: 'Approve a proposal by text',
      description:
        'Approve one open proposal because the person just replied yes or approve to it in this conversation. For many at once, use approve_proposals_by_text. Fails when a journal entry is over the text approval limit; tell them to open the link instead.',
      scope: 'post',
      input: { proposal_id: z.string().uuid().describe('The proposal they are approving.') },
      run: async (ctx, input: any) => {
        if (!saysApprove(inboundText)) {
          core.fail('forbidden', 'The person has not approved this. Ask them to reply "approve".');
        }
        const proposal = await core.getProposal(ctx, input.proposal_id);
        const limit = await limitFor(ctx);
        if (limited([proposal]) > limit) {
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

  /** Many proposals at once, all or nothing, on the same two checks as one. */
  function approveManyByText(inboundText: string, saidAt: Date): core.ToolDef<any> {
    return {
      name: 'approve_proposals_by_text',
      title: 'Approve proposals by text',
      description:
        'Approve many open proposals at once, all or nothing, because the person just told you to approve them in this message: a whole change set, or some of it. Use matching or except_matching to leave out what they excluded (reject those with reject_proposals_by_text). Categorizations have no amount limit; journal entries over the text approval limit fail, and then they approve at the link.',
      scope: 'post',
      input: selector,
      run: async (ctx, input: any) => {
        if (!saysApprove(inboundText)) core.fail('forbidden', 'The person has not approved these. Ask them to reply "approve".');
        const chosen = await selected(ctx, input, saidAt);
        // only what posts as a journal entry counts toward the limit: build just those, not all of a change set
        // of hundreds at once, which held every connection in the pool
        const counted = await core.listProposalsById(
          ctx,
          chosen.filter((p) => !CATEGORIZING.has(p.kind)).map((p) => p.id),
        );
        const limit = await limitFor(ctx);
        if (limited(counted) > limit) {
          core.fail('forbidden', `The journal entries in these are over the ${core.formatMoney(limit)} limit for approving by text. Approve them at ${deps.webUrl}/c/${ctx.companyId}/proposals`);
        }
        const done = await db.tx(async (tx) => {
          const inTx = { ...ctx, db: tx };
          for (const p of chosen) await core.approveProposal(inTx, p.id, { comment: 'Approved by text message.' });
          return chosen.length;
        });
        return { approved: done };
      },
    };
  }

  /** Turning proposals down by text: nothing posts, so the only check is that their text says no to something. */
  function rejectByText(inboundText: string, saidAt: Date): core.ToolDef<any> {
    return {
      name: 'reject_proposals_by_text',
      title: 'Reject proposals by text',
      description:
        'Reject open proposals because the person just said in this message they are wrong or not wanted (for example "no, the Meow ones are transfers"): a change set, or some of it with matching. Nothing posts. Then make the right change if they said what it should be.',
      scope: 'post',
      input: { ...selector, reason: z.string().max(300).describe('Why, in their words.') },
      run: async (ctx, input: any) => {
        if (!SAYS_REJECT.test(inboundText)) core.fail('forbidden', 'The person has not turned these down.');
        const chosen = await selected(ctx, input, saidAt);
        await db.tx(async (tx) => {
          const inTx = { ...ctx, db: tx };
          for (const p of chosen) await core.rejectProposal(inTx, p.id, { comment: `Rejected by text message: ${input.reason}` });
        });
        return { rejected: chosen.length };
      },
    };
  }

  /** A useful answer when no model is configured. */
  async function plainAnswer(ctx: core.Ctx): Promise<string> {
    const [cash, counts] = await Promise.all([core.cashSummary(ctx, {}), core.reviewCounts(ctx)]);
    return `Cash: ${core.formatMoney(cash.totalCash)}. ${counts.needs_review} transactions waiting for review. The assistant is not set up on this server yet, so I can only send this summary.`;
  }

  const unlinkedReplies = new Map<string, number>();

  async function handleMessage(message: Inbound): Promise<void> {
    const text = message.text.trim();
    // for iMessage the sender's id is their handle: a phone number or an email
    const sender = { senderId: message.senderId, handle: message.senderId, spaceId: message.spaceId };
    if (!line || !text || !sender.senderId || !sender.spaceId || message.group) return;
    const route: Route = message.line ? { line: message.line } : {};

    const claimed = await core.claimLink(db, text, sender);
    let link = claimed ?? (await core.findLinkBySender(db, sender.senderId));
    if (link && (link.spaceId !== sender.spaceId || routeOf(link).line !== route.line)) {
      // remember where to reach them, so alerts can be sent later
      await db.query(`update messaging_links set space_id = $2, settings = settings || $3::jsonb where id = $1`, [
        link.id,
        sender.spaceId,
        JSON.stringify(route),
      ]);
      link = { ...link, spaceId: sender.spaceId, settings: { ...link.settings, ...route } };
    }

    if (!link) {
      // one hint an hour to a number we do not know, and nothing about any company
      const last = unlinkedReplies.get(sender.senderId) ?? 0;
      if (Date.now() - last < 3_600_000) return;
      unlinkedReplies.set(sender.senderId, Date.now());
      await line.send(
        { spaceId: sender.spaceId, line: message.line },
        'This number is not linked to a Ducat company. In Ducat, open Settings, then iMessage, to get a code to text here.',
      );
      return;
    }

    const ctx = await userCtx(link);
    if (!ctx) {
      await core.revokeBySender(db, sender.senderId);
      return;
    }
    await core.recordMessage(db, link, 'in', text, { externalId: message.id });

    if (claimed) {
      const company = await core.getCompany(ctx);
      // one after another, so they arrive in order
      for (const line of welcome(company.name)) await send(link, line);
      return;
    }
    const command = text.toUpperCase();
    if (command === 'STOP' || command === 'PAUSE') {
      await db.query(`update messaging_links set settings = settings || '{"paused": true}'::jsonb where id = $1`, [link.id]);
      await send(link, 'Paused. I will not text you until you reply START. You can still ask me questions.');
      return;
    }
    if (command === 'START' || command === 'RESUME') {
      await db.query(`update messaging_links set settings = settings || '{"paused": false}'::jsonb where id = $1`, [link.id]);
      await send(link, 'Alerts are back on.');
      return;
    }
    if (command === 'UNLINK') {
      await send(link, 'This number is unlinked from Ducat.');
      await core.revokeBySender(db, sender.senderId);
      return;
    }

    // a reaction on their text says what the assistant is doing while it works
    if (deps.ask) {
      quietly('reaction', message.status?.react(WORKING));
      quietly('typing', message.status?.typing(true));
    }
    const request: ReplyRequest = { linkId: link.id, messageId: message.id };
    if (queue) {
      try {
        await queue(request);
        return;
      } catch (err) {
        log(`queueing the answer failed, answering here: ${(err as Error).message}`);
      }
    }
    try {
      await answer(request, runNow, message.status);
    } catch (err) {
      log(`agent failed: ${(err as Error).message}`);
      await failed(request, message.status);
    }
  }

  const quietly = (what: string, step: Promise<void> | undefined) => void step?.catch((err) => log(`${what} failed: ${(err as Error).message}`));

  /** The reaction and typing bubble on a text, found again by its id when the answer runs somewhere else. */
  function statusOf(link: core.MessagingLink, messageId: string, held?: Status): () => Promise<Status | undefined> {
    let found: Promise<Status | undefined> | undefined;
    return () =>
      (found ??= held
        ? Promise.resolve(held)
        : line?.statusFor && link.spaceId
          ? line
              .statusFor({ spaceId: link.spaceId, line: routeOf(link).line }, messageId)
              .then((s) => s ?? undefined)
              .catch((err) => {
                log(`finding the text failed: ${(err as Error).message}`);
                return undefined;
              })
          : Promise.resolve(undefined));
  }

  /** The thread before the text being answered, as the model reads it. */
  async function threadBefore(linkId: string, messageId: string): Promise<string | undefined> {
    const thread = await core.recentMessages(db, linkId, 24);
    const at = thread.findLastIndex((m) => m.direction === 'in' && m.externalId === messageId);
    // Ducat's answers since count (to the text before this one); later texts and alerts do not, so a yes stays tied to what it answered
    const earlier = thread.filter((m, i) => at < 0 || i < at || (i > at && m.direction === 'out' && !m.proposalId && !m.transactionId)).slice(-11);
    return earlier.length
      ? `Earlier in this text thread (oldest first):\n${earlier
          .map(
            (m) =>
              `${m.direction === 'in' ? 'Them' : 'You'}: ${m.body}${m.transactionId ? ` [transaction ${m.transactionId}]` : ''}${m.proposalId ? ` [proposal ${m.proposalId}]` : ''}`,
          )
          .join('\n')}`
      : undefined;
  }

  /**
   * Answer one text. Each piece runs through `step`, so under Inngest a restart resumes after the last finished
   * piece and nothing (a chart, a proposal, the reply) is done twice. Throws when trying again could help.
   */
  async function answer(request: ReplyRequest, step: Step, held?: Status): Promise<void> {
    const link = await core.findLink(db, request.linkId);
    if (!link) return;
    const ctx = await userCtx(link);
    if (!ctx) return;
    // only a text Photon delivered from this phone is answered, whatever the event says
    const [received] = await db.query<{ body: string; created_at: Date }>(
      `select body, created_at from messages where link_id = $1 and direction = 'in' and external_id = $2`,
      [link.id, request.messageId],
    );
    if (!received) return;
    const text = received.body;
    // a yes covers what they could have seen when they said it, not what was proposed after
    const saidAt = new Date(received.created_at);
    const status = statusOf(link, request.messageId, held);

    let reply: string;
    if (deps.ask) {
      const context = await step('read the thread', () => threadBefore(link.id, request.messageId));
      try {
        reply = await deps.ask(ctx, text, {
          style: 'text',
          context,
          step,
          extraTools: [approveByText(text), approveManyByText(text, saidAt), rejectByText(text, saidAt), fixByText(text), ...ownerActionTools(ctx, text)],
          onStatus: async (tool) => quietly('reaction', (await status())?.react(emojiFor(tool))),
          onImage: async (image) => {
            if (!(await sendImage(link, image))) throw new core.FlorinError('rate_limited', 'The chart could not be sent: today\'s texts are used up.');
          },
          onSlow: async () => {
            await send(link, STILL_WORKING);
            quietly('typing', (await status())?.typing(true));
          },
        });
      } catch (err) {
        if (worthRetrying(err)) throw err;
        // asking again would go the same way: say what happened now
        log(`agent failed: ${(err as Error).message}`);
        reply = `${describeError(err)} Try again in a minute.`;
      }
    } else {
      reply = await step('summarize', () => plainAnswer(ctx));
    }
    await step('send the reply', async () => {
      // the last reaction stays on their text, saying what the assistant did for this answer
      if (deps.ask) quietly('typing', (await status())?.typing(false));
      const { text: words, links } = splitLinks(reply);
      if (words) await send(link, words.slice(0, 3000));
      for (const url of links.slice(0, 3)) {
        try {
          await sendLink(link, url);
        } catch (err) {
          log(`link failed: ${(err as Error).message}`);
        }
      }
    });
  }

  /** Every try at an answer failed: say so, rather than leave the text unanswered. */
  async function failed(request: ReplyRequest, held?: Status): Promise<void> {
    const link = await core.findLink(db, request.linkId);
    if (!link) return;
    const status = await statusOf(link, request.messageId, held)();
    quietly('typing', status?.typing(false));
    quietly('reaction', status?.react('⚠️'));
    await send(link, GAVE_UP);
  }

  let queue = deps.queue;

  /** One inbound text. Photon may deliver the same one twice; the second is dropped. */
  async function receive(message: Inbound): Promise<void> {
    if (!(await core.firstDelivery(db, 'photon', message.id))) return;
    await handleMessage(message);
  }

  // ---------------------------------------------------------------- alerts

  const quiet = (settings: core.LinkSettings): boolean => core.isQuiet(settings);

  const muted = (settings: core.LinkSettings, merchant: string | null | undefined): boolean =>
    Boolean(merchant && settings.mutedMerchants?.some((m) => merchant.toLowerCase().includes(m.toLowerCase())));

  interface Alert {
    text: string;
    /** A few words, for when several alerts are rolled into one text. */
    short?: string;
    amount?: number;
    merchant?: string | null;
    transactionId?: string;
    proposalId?: string;
    /** For a proposal: what it does in a few words, to count alike ones in a digest. */
    proposal?: string;
  }

  async function alertFor(event: core.FlorinEvent, settings: core.CompanySettings): Promise<Alert | null> {
    const p = event.payload ?? {};
    const base = `${deps.webUrl}/c/${event.companyId}`;
    switch (event.type) {
      case 'transaction.needs_input': {
        const what = p.description ?? 'a transaction';
        const verb = p.amount > 0 ? 'came in from' : 'went to';
        return {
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
        // a fix run's proposals are reported once, when the run ends
        if (typeof p.changeSet === 'string' && p.changeSet.startsWith('fix-')) return null;
        return {
          proposalId: p.proposalId,
          proposal: String(p.summary ?? 'a change').replace(/^categorize as /i, ''),
          text: `${p.actor ?? 'An agent'} proposed: ${p.summary}. Reply "approve" or review it at ${base}/proposals/${p.proposalId}`,
        };
      case 'period.locked': {
        const span = p.from && p.from !== p.month ? `${core.monthName(`${p.from}-01`)} to ${core.monthName(`${p.month}-01`)} are` : `${core.monthName(`${p.month}-01`)} is`;
        const withdrawn = p.withdrawn ? ` ${p.withdrawn} open proposal${p.withdrawn === 1 ? ' in it was' : 's in it were'} withdrawn.` : '';
        return { text: `${span} closed by ${p.by ?? 'an admin'}: the books are final through ${core.longDate(p.through)}.${withdrawn}` };
      }
      case 'period.reopened': {
        const months = (p.months as string[] | undefined)?.map((m) => core.monthName(`${m}-01`)).join(', ') || core.monthName(`${p.month}-01`);
        return { text: `${p.by ?? 'An admin'} reopened ${months}: ${String(p.reason ?? '').replace(/[.\s]+$/, '')}. See ${base}/close` };
      }
      case 'fix.finished': {
        const page = `${base}/fix`;
        if (p.status === 'failed') return { text: `Fixing the books did not finish. See ${page}` };
        if (p.applied > 0) return { text: `Fixed the books: ${p.applied} change${p.applied === 1 ? '' : 's'} applied. What changed and what still needs you: ${page}` };
        if (p.proposed > 0) return { text: `Fixing the books: ${p.proposed} change${p.proposed === 1 ? ' is' : 's are'} ready for you to approve in one go. See ${page}` };
        return { text: `Checked the books: nothing to change. See ${page}` };
      }
      case 'balance.low':
        return {
          text: `Low balance: ${p.accountName} is at ${core.formatMoney(p.balance ?? 0)}, under your ${core.formatMoney(p.floor ?? 0)} floor.`,
        };
      case 'connection.error':
        return { text: `${p.displayName ?? 'A bank connection'} stopped syncing: ${String(p.error ?? 'it was refused').replace(/[.\s]+$/, '')}. Reconnect it at ${base}/accounts` };
      default:
        return null;
    }
  }

  /** Proposal alerts waiting for their phone's next turn, by link. */
  const heldProposals = new Map<string, { link: core.MessagingLink; companyId: string; alerts: Alert[] }>();
  /** When each phone was last texted about proposals; read from the thread once, so a restart keeps to it. */
  const lastProposalText = new Map<string, number>();
  async function lastProposalAt(linkId: string): Promise<number> {
    const known = lastProposalText.get(linkId);
    if (known !== undefined) return known;
    const [row] = await db.query<{ at: string | Date | null }>(
      `select max(created_at) as at from messages where link_id = $1 and direction = 'out' and proposal_id is not null`,
      [linkId],
    );
    const at = row?.at ? new Date(row.at).getTime() : 0;
    lastProposalText.set(linkId, at);
    return at;
  }

  /** One text for the proposals held for a phone: the one itself, or how many and of what. */
  function proposalText(companyId: string, alerts: Alert[]): string {
    if (alerts.length === 1) return alerts[0]!.text;
    const counts = new Map<string, number>();
    for (const a of alerts) counts.set(a.proposal ?? 'other changes', (counts.get(a.proposal ?? 'other changes') ?? 0) + 1);
    const kinds = [...counts].sort((a, b) => b[1] - a[1]);
    const named = kinds.slice(0, 4).map(([what, n]) => (n > 1 ? `${what} (${n})` : what));
    if (kinds.length > 4) named.push('more');
    return `${alerts.length} new proposals to review: ${named.join(', ')}. Reply "approve all" or review them at ${deps.webUrl}/c/${companyId}/proposals`;
  }

  /** Send what is held for each phone whose turn has come. */
  async function flushProposals(): Promise<number> {
    let sent = 0;
    for (const [linkId, held] of heldProposals) {
      if (Date.now() - (await lastProposalAt(linkId)) < PROPOSAL_ALERT_EVERY_MS) continue;
      heldProposals.delete(linkId);
      const newest = held.alerts[held.alerts.length - 1]!;
      try {
        if (await send(held.link, proposalText(held.companyId, held.alerts), { proposalId: newest.proposalId })) sent++;
        lastProposalText.set(linkId, Date.now());
      } catch (err) {
        log(`alert failed: ${(err as Error).message}`);
      }
    }
    return sent;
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
          const links = line ? await core.linkedPhones(db, companyId) : [];
          if (links.length === 0) continue;
          const company = await core.getCompany(core.systemCtx(db, companyId));
          const alerts = (await Promise.all(list.map((e) => alertFor(e, company.settings)))).filter(
            (a): a is Alert => a !== null,
          );
          for (const link of links) {
            if (quiet(link.settings)) continue;
            const wanted = alerts.filter(
              (a) => !muted(link.settings, a.merchant) && (a.amount === undefined || a.amount >= (link.settings.minAmount ?? 0)),
            );
            // proposals wait for the phone's turn and go out together (flushProposals)
            const proposals = wanted.filter((a) => a.proposal !== undefined);
            if (proposals.length > 0) {
              const held = heldProposals.get(link.id) ?? { link, companyId, alerts: [] };
              held.link = link;
              held.alerts.push(...proposals);
              heldProposals.set(link.id, held);
            }
            const mine = wanted.filter((a) => a.proposal === undefined);
            // a burst (first sync, a batch import) becomes one text, not fifty
            const batch: Alert[] =
              mine.length > 4
                ? [
                    {
                      text: `${mine.length} new things need a look, including ${mine
                        .slice(0, 2)
                        .map((a) => a.short ?? a.text)
                        .join('; ')}. See them at ${deps.webUrl}/c/${companyId}/transactions`,
                    },
                  ]
                : mine;
            for (const alert of batch) {
              try {
                if (await send(link, alert.text, { transactionId: alert.transactionId, proposalId: alert.proposalId })) {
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
      sent += await flushProposals();
    } finally {
      draining = false;
    }
    return sent;
  }

  let timer: ReturnType<typeof setInterval> | null = null;
  let listening = false;
  return {
    configured,
    lineNumber: config.lineNumber ?? null,
    assign,
    dispatch,
    receive,
    /** For the jobs: answers texts handed to them. */
    replier: { answer: (request: ReplyRequest, step: Step) => answer(request, step), failed: (request: ReplyRequest) => failed(request) },
    /** Hand texts to the jobs from now on, rather than answering each as it arrives. */
    useQueue(next: ((request: ReplyRequest) => Promise<void>) | undefined): void {
      queue = next;
    },
    /** Open the connection for inbound texts and start turning events into alerts. */
    start(intervalMs = 2000): void {
      if (line && !listening) {
        listening = true;
        line.listen(receive);
      }
      timer ??= setInterval(() => {
        dispatch().catch((err) => log(`dispatch failed: ${(err as Error).message}`));
      }, intervalMs);
      timer.unref?.();
    },
    async stop(): Promise<void> {
      if (timer) clearInterval(timer);
      timer = null;
      await line?.stop();
    },
  };
}

export type Photon = ReturnType<typeof createPhoton>;
