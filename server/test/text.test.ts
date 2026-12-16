import { randomUUID } from 'node:crypto';
import * as core from '@florin/core';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createPhoton, type PhotonDeps } from '../src/photon';
import { type Ask, type AskOptions, runNow } from '../src/model';
import { type Inbound, partsOf, type Conversation } from '../src/spectrum';
import { memoryStore } from '../src/storage';
import { type MediaReader, mediaReader, readMedia } from '../src/text-media';
import { preferences, sendNotices } from '../src/text-notices';
import { spendingBreakdown } from '../src/text-actions';
import { toChatCompletion } from '../src/openai';
import type { ReplyRequest } from '../src/jobs';

let db: core.Db;
let ctx: core.Ctx;
let checking: string;
let card: string;
let meals: string;
beforeAll(async () => {
  db = await core.connect({});
  await core.migrate(db);
  core.registerProvider(core.demoProvider);
  const user = await core.signUp(db, { email: 'chat@example.test', name: 'Eli', password: 'correct horse battery staple' });
  const company = await core.createCompany(db, user.id, { name: 'Bluebird', postingPolicy: 'review_all' });
  ctx = {
    db,
    companyId: company.id,
    role: 'owner',
    userId: user.id,
    actor: { kind: 'user', id: user.id, label: 'Eli', channel: 'web' },
    scopes: new Set(core.ALL_SCOPES),
  };
  const connection = await core.createConnection(ctx, {
    provider: 'demo',
    credentials: { origin: core.isoDate(), through: core.isoDate() },
  });
  await core.syncConnection(ctx, connection.id, {});
  const accounts = await db.query<{ id: string; external_id: string }>('select id,external_id from source_accounts where company_id=$1', [
    ctx.companyId,
  ]);
  checking = accounts.find((a) => a.external_id === 'checking')!.id;
  card = accounts.find((a) => a.external_id === 'card')!.id;
  meals = (await core.listAccounts(ctx)).find((a) => a.code === '6410')!.id;
}, 30000);
afterAll(async () => {
  await db.close();
});

async function txn(name: string, amount: number, day: string, account = checking, pending = false) {
  const { created } = await core.ingestTransactions(ctx, account, [
    { amount, merchantName: name, description: name, postedDate: day, externalId: randomUUID(), pending },
  ]);
  return created[0]!;
}

async function thread(ask: Ask = async () => 'ok', options: Partial<PhotonDeps> = {}) {
  const phone = randomUUID();
  const sent: { id: string; text: string; to: Conversation }[] = [];
  const log: string[] = [];
  const photon = createPhoton({
    db,
    config: { lineNumber: undefined, projectId: undefined, projectSecret: undefined },
    webUrl: 'https://example.test',
    ask,
    burstMs: 0,
    line: {
      async send(to, text) {
        const id = randomUUID();
        sent.push({ id, text, to });
        return id;
      },
      async sendImage() {
        return randomUUID();
      },
      async assign() {
        return null;
      },
      listen() {},
      async stop() {},
    },
    log: (s) => log.push(s),
    ...options,
  });
  const bubble = (text: string, extras: Partial<Inbound> = {}): Inbound => ({
    id: randomUUID(),
    text,
    group: false,
    senderId: phone,
    spaceId: phone,
    line: 'shared',
    ...extras,
  });
  const say = (text: string, extras?: Partial<Inbound>) => photon.receive(bubble(text, extras));
  const pending = await core.createLink(ctx);
  await say(pending.linkCode);
  const link = (await core.findLink(db, pending.id))!;
  if (!options.line) expect(sent).toHaveLength(1);
  sent.length = 0;
  return { say, link, photon, sent, log, bubble };
}

function file(buf: Buffer, type = 'image/png'): NonNullable<Inbound['media']> {
  return {
    type: 'attachment',
    id: 'asset',
    name: 'test',
    mimeType: type,
    size: buf.length,
    read: async () => buf,
    stream: async () =>
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(buf);
          controller.close();
        },
      }),
  };
}
const photo = file(Buffer.from([137, 80, 78, 71, 1, 2, 3]));
const voice = file(Buffer.from('....ftypM4A ....'), 'audio/mp4');
const media: MediaReader = {
  receipt: async () => ({ isReceipt: true, merchant: 'Blue Oak', total: '84.00', currency: 'USD', date: '2026-01-02', categoryCode: '6410' }),
  transcribe: async () => 'approve all',
  describe: async () => 'Stripe dashboard. Gross volume $149K, Oct 16 to Dec 15, 2026.',
};

describe('texting Ducat', () => {
  it('coalesces adjacent bubbles, keeps the filters and resolves an old native reply outside the history window', async () => {
    const calls: { question: string; opts: AskOptions }[] = [];
    const { photon, say, sent, link, bubble } = await thread(
      async (_, question, opts) => {
        calls.push({ question, opts: opts! });
        opts!.onToolResult!('spending_breakdown', { from: '2026-11-01', exclude_categories: ['Payroll'] }, { total: '875.00' }, true);
        return 'November spend was $875.';
      },
      { burstMs: 100 },
    );
    await Promise.all([say('how much did we spend'), say('in november'), say('skip payroll')]);
    expect(calls.map((c) => c.question)).toEqual(['how much did we spend\nin november\nskip payroll']);
    expect(sent).toHaveLength(1);
    expect(calls[0]!.opts.readOnly).toBe(true);
    for (let i = 0; i < 27; i++) await core.recordMessage(db, link, 'out', `Other subject ${i}`);
    const follow = bubble('same for october?', { replyTo: sent[0]!.id });
    await photon.receive(follow);
    expect(calls[1]!.opts.context).toContain('They replied directly');
    expect(calls[1]!.opts.context).toContain('exclude_categories');
    expect(calls[1]!.opts.context).toContain('skip payroll');
    expect(calls[1]!.opts.context).not.toContain('DUCAT-');
    expect(sent[1]!.to.replyTo).toBe(follow.id);
    const other = await thread();
    await other.say('what about this?', { replyTo: sent[0]!.id });
    expect(other.sent[0]!.text).toContain('can’t find');
  });

  it('groups queued texts even when the jobs run later and never treats a fragmented approval as authority', async () => {
    const jobs: ReplyRequest[] = [];
    const calls: AskOptions[] = [];
    const { say, photon, sent } = await thread(
      async (_, q, opts) => {
        calls.push(opts!);
        return q;
      },
      {
        burstMs: 100,
        queue: async (r) => {
          jobs.push(r);
        },
      },
    );
    await say('approve all');
    await say('except Uber');
    for (const job of jobs) await photon.replier.answer(job, runNow);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.readOnly).toBe(true);
    expect(sent[0]!.text).toContain('except Uber');
    await say('STOP');
    expect(sent.at(-1)!.text).toContain('Paused');
    expect(jobs).toHaveLength(2);
  });

  it('recalculates settled spending while excluding a category, a merchant and a specific charge', async () => {
    const day = '2024-01-15';
    const lunch = await txn('Restaurant', -8400, day);
    await core.categorizeTransaction(ctx, lunch, { accountId: meals });
    const oneOff = await txn('AWS Marketplace', -250000, day);
    await txn('AWS', -12345, day);
    await txn('Slack', -999, day);
    await txn('Pending', -777, day, card, true);
    const result = await spendingBreakdown.run(
      ctx,
      { from: day, to: day, exclude_categories: ['Meals'], exclude_merchants: ['Slack'], exclude_transactions: [oneOff] },
      { webUrl: '' },
    );
    expect(result).toMatchObject({ total: '123.45', count: 1, unposted: 1 });
  });

  it('uses progress based on tool results and never checks off a rejected write', async () => {
    const reactions: string[] = [];
    const { say, sent } = await thread(async (_, q, o) => {
      o!.onToolResult!('search_transactions', { text: 'Uber' }, { total: 342 }, true);
      await o!.onSlow!();
      await o!.onStatus!('approve_proposal_by_text');
      o!.onToolResult!('approve_proposal_by_text', {}, null, false);
      return 'I couldn’t do that.';
    });
    await say('approve', {
      status: {
        react: async (e) => {
          reactions.push(e);
        },
        clear: async () => {},
        typing: async () => {},
      },
    });
    expect(sent[0]!.text).toContain('342');
    expect(reactions).not.toContain('✅');
    expect(reactions.at(-1)).toBe('⚠️');
  });

  it('stops a pending write on a new instruction', async () => {
    const id = await txn('Cancel test', -500, '2025-01-01');
    let signal!: () => void;
    let finish!: () => void;
    const started = new Promise<void>((resolve) => {
      signal = resolve;
    });
    const resume = new Promise<void>((resolve) => {
      finish = resolve;
    });
    let refusal = '';
    const { say, photon, bubble, link } = await thread(async (user, q, o) => {
      if (q.startsWith('categorize')) {
        signal();
        await resume;
        const tool = o!.extraTools!.find((t) => t.name === 'categorize_transaction')!;
        await tool.run(user, { transaction_id: id, account_id: meals }, { webUrl: '' }).catch((e) => {
          refusal = e.message;
        });
      }
      return 'ok';
    });
    const first = say('categorize it under meals');
    await started;
    const follow = bubble('wait');
    const second = photon.receive(follow);
    await vi.waitFor(async () => expect((await core.recentMessages(db, link.id)).at(-1)!.externalId).toBe(follow.id));
    finish();
    await Promise.all([first, second]);
    expect(refusal).toContain('newer instruction');
    expect((await core.getTransaction(ctx, id)).status).toBe('needs_review');
  });

  it('reverses exactly the last batch once, leaving unrelated postings alone', async () => {
    const ids = await Promise.all([txn('Batch ride', -500, '2025-02-05'), txn('Batch ride', -600, '2025-02-06')]);
    const { say, sent } = await thread(async (user, q, o) => {
      const review = o!.extraTools!.find((t) => t.name === 'review_matching_transactions')!;
      const result = await review.run(user, { text: 'Batch ride', account_id: meals }, { webUrl: '', callId: 'test' });
      return JSON.stringify(result);
    });
    await say('categorize all Batch rides under meals');
    expect(sent[0]!.text).toContain('"posted":2');
    const other = await txn('Separate', -400, '2025-02-05');
    await core.categorizeTransaction(ctx, other, { accountId: meals });
    await say('undo that');
    expect(sent.at(-1)!.text).toContain('Reopened 2');
    expect((await core.getTransactions(ctx, ids)).map((t) => t.status)).toEqual(['needs_review', 'needs_review']);
    expect((await core.getTransaction(ctx, other)).status).toBe('posted');
    await say('undo that');
    expect(sent.at(-1)!.text).toContain('already been undone');
  });

  it('keeps the whole batch intact if one charge was changed in another session', async () => {
    const first = await txn('Revised ride', -4200, '2025-02-07');
    const second = await txn('Revised ride', -5300, '2025-02-08');
    const { say, sent } = await thread(async (user, _q, opts) => {
      const tool = opts!.extraTools!.find((t) => t.name === 'review_matching_transactions')!;
      await tool.run(user, { text: 'Revised ride', account_id: meals }, { webUrl: '' });
      return 'Filed.';
    });
    await say('categorize all Revised rides under meals');
    const before = await core.getTransaction(ctx, second);
    expect(before.status).toBe('posted');
    await core.reverseEntry(ctx, (await core.getTransaction(ctx, first)).entryId!);
    await say('undo');
    expect(sent.at(-1)!.text).toContain('left the entire batch alone');
    expect((await core.getTransaction(ctx, second)).entryId).toBe(before.entryId);
  });

  it('treats questions about past actions as read-only even without a question mark', async () => {
    const ask = vi.fn<Ask>(async () => 'Here is the activity history.');
    const { say } = await thread(ask);
    await say('what did we approve last week');
    await say('how did we categorize the other charges');
    for (const [, , opts] of ask.mock.calls) {
      expect(opts?.readOnly).toBe(true);
      expect(opts?.extraTools?.every((t) => t.scope === 'read')).toBe(true);
    }
    expect(ask).toHaveBeenCalledTimes(2);
  });

  it('checks a narrowed preview, leaves out new charges, and confirms only the selected batch', async () => {
    const first = await txn('City Ride', -1200, '2025-03-10');
    const second = await txn('City Ride', -1300, '2025-03-11');
    const except = await txn('City Ride', -1400, '2025-03-12');
    const { say, sent } = await thread(async (user, question, opts) => {
      const tool = opts!.extraTools!.find((t) => t.name === 'preview_text_review')!;
      const ids = question.startsWith('except') ? [first, second] : [first, second, except];
      const preview = await tool.run(user, { transaction_ids: ids, account_id: meals }, { webUrl: '' });
      opts!.onToolResult!(tool.name, {}, preview, true);
      return 'Please check the preview.';
    });
    await say('which rides are left?');
    expect(sent[0]!.text).toContain('$39.00');
    await say('except March 12');
    expect(sent[1]!.text).toContain('File 2 City Ride');
    expect(sent[1]!.text).toContain('$25.00');
    expect(sent[1]!.text).toContain('leave out 1 charge on 2025-03-12 ($14.00)');
    const late = await txn('City Ride', -1600, '2025-03-11');
    const reactions: string[] = [];
    await say('approve those 2', {
      status: {
        react: async (e) => {
          reactions.push(e);
        },
        clear: async () => {},
        typing: async () => {},
      },
    });
    expect(reactions.at(-1)).toBe('✅');
    expect(sent.at(-1)!.text).toContain('Filed 2');
    expect((await core.getTransactions(ctx, [late, except])).every((t) => t.status === 'needs_review')).toBe(true);
    expect((await core.getTransactions(ctx, [first, second])).every((t) => t.status === 'posted')).toBe(true);
    await say('undo');
    expect((await core.getTransactions(ctx, [first, second])).every((t) => t.status === 'needs_review')).toBe(true);
  });

  it('refuses superseded previews, mismatched counts and changed transactions', async () => {
    const ride = await txn('Cab', -1234, '2025-03-13');
    const { say, sent } = await thread(async (user, _, opts) => {
      const tool = opts!.extraTools!.find((t) => t.name === 'preview_text_review')!;
      const preview = await tool.run(user, { transaction_ids: [ride], account_id: meals }, { webUrl: '' });
      opts!.onToolResult!(tool.name, {}, preview, true);
      return 'Preview';
    });
    await say('show me the cab');
    await say('cancel');
    await say('approve', { replyTo: sent[0]!.id });
    expect(sent.at(-1)!.text).toContain('expired');
    await say('show me the cab');
    await say('approve those 2');
    expect(sent.at(-1)!.text).toContain('Nothing changed');
    expect((await core.getTransaction(ctx, ride)).status).toBe('needs_review');
    await say('show me the cab');
    await core.categorizeTransaction(ctx, ride, { accountId: meals });
    const posted = await core.getTransaction(ctx, ride);
    await say('approve');
    expect(sent.at(-1)!.text).not.toContain('Filed');
    expect((await core.getTransaction(ctx, ride)).entryId).toBe(posted.entryId);
  });
});

describe('media', () => {
  it('unpacks replies and captions, and bounds downloads', async () => {
    expect(partsOf({ type: 'reply', target: { id: 'a' }, content: { type: 'text', text: 'b' } } as any)).toMatchObject({
      text: 'b',
      replyTo: 'a',
    });
    expect(partsOf({ type: 'group', items: [{ content: photo }, { content: { type: 'text', text: 'memo' } }] } as any)).toMatchObject({
      text: 'memo',
      media: photo,
    });
    await expect(readMedia({ ...photo, size: 99999999 })).rejects.toThrow('20 MB');
    const request = toChatCompletion({
      messages: [{ role: 'user', content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'YWJj' } }] }],
    });
    expect(request.messages[0].content[1].image_url.url).toBe('data:image/png;base64,YWJj');
  });

  it('matches a receipt to the chosen card, seals it, and only posts once confirmed', async () => {
    const files = memoryStore();
    const a = await txn('Blue Oak', -8400, '2026-01-02');
    const b = await txn('Blue Oak', -8400, '2026-01-02', card);
    const { say, sent, log } = await thread(undefined, { files, media });
    await say('Lunch with Maya', { media: photo });
    expect(sent[0]!.text, log.join(' ')).toContain('Which');
    expect(files.files.size).toBe(0);
    await say('checking');
    expect(sent.at(-1)!.text).toContain('Lunch with Maya');
    expect((await core.getTransaction(ctx, a)).status).toBe('needs_review');
    await say('yes, just that one');
    expect(sent.at(-1)!.text, log.join(' ')).toContain('Filed under Meals');
    expect((await core.getTransaction(ctx, b)).status).toBe('needs_review');
    const attached = (await core.listAttachments(ctx, a))[0]!;
    const stored = await core.getAttachment(ctx, attached.id);
    expect(Buffer.from(await core.openFile(stored.id, (await files.read(stored.storageKey))!, stored.wrappedKey!))).toEqual(await photo.read());
    expect((await core.getEntry(ctx, (await core.getTransaction(ctx, a)).entryId!)).memo).toBe('Lunch with Maya');
    await say('undo');
    expect((await core.getTransaction(ctx, a)).status).toBe('needs_review');
    expect(await core.listAttachments(ctx, a)).toHaveLength(1);
  });

  it('never saves a discarded, superseded or expired photo when its question is quoted', async () => {
    const files = memoryStore();
    const id = await txn('Coffee', -1250, '2026-02-10');
    const reader = {
      ...media,
      receipt: async () => ({ isReceipt: true, merchant: 'Coffee', total: '12.50', currency: 'USD', date: '2026-02-10', categoryCode: '6410' }),
    };
    const { say, sent, link } = await thread(
      async () => {
        throw new Error('Should not hand this to the agent');
      },
      { files, media: reader },
    );
    await say('', { media: photo });
    expect(sent.at(-1)!.text).toContain('Attach');
    await say('cancel');
    expect(await db.query('select 1 from message_receipts where link_id=$1', [link.id])).toHaveLength(0);
    await say('second photo', { media: photo });
    const second = sent.at(-1)!.id;
    await say('yes', { replyTo: sent[0]!.id });
    expect(sent.at(-1)!.text).toContain('expired');
    await db.query("update message_receipts set expires_at=now()-interval '1 day' where link_id=$1", [link.id]);
    await say('attach only', { replyTo: second });
    expect(sent.at(-1)!.text).toContain('expired');
    expect(files.files.size).toBe(0);
    expect((await core.getTransaction(ctx, id)).status).toBe('needs_review');
  });

  it('waits for a new confirmation when a caption and yes arrive before the receipt question', async () => {
    const files = memoryStore();
    const jobs: ReplyRequest[] = [];
    await txn('Bagel', -590, '2026-02-11');
    const reader = {
      ...media,
      receipt: async () => ({ isReceipt: true, merchant: 'Bagel', total: '5.90', currency: 'USD', date: '2026-02-11', categoryCode: '6410' }),
    };
    const sent: string[] = [];
    const { say, photon } = await thread(undefined, {
      files,
      media: reader,
      queue: async (r) => {
        jobs.push(r);
      },
      line: {
        send: async (_, text) => {
          sent.push(text);
          return randomUUID();
        },
        sendImage: async () => {},
        mediaFor: async () => photo,
        assign: async () => null,
        listen() {},
        stop: async () => {},
      },
    });
    await say('', { media: photo });
    await say('Breakfast with Maya');
    await say('yes');
    for (const job of jobs) await photon.replier.answer(job, runNow);
    expect(sent.at(-1)).toContain('Breakfast with Maya');
    expect(files.files.size).toBe(0);
    await say('attach only');
    await photon.replier.answer(jobs.at(-1)!, runNow);
    expect(sent.at(-1)).toContain('Category unchanged');
    expect(files.files.size).toBe(1);
  });

  it('rolls a categorization back if the receipt cannot be stored', async () => {
    const files = memoryStore();
    files.put = async () => {
      throw new Error('storage offline');
    };
    const id = await txn('Tea House', -721, '2026-02-12');
    const reader = {
      ...media,
      receipt: async () => ({ isReceipt: true, merchant: 'Tea House', total: '7.21', currency: 'USD', date: '2026-02-12', categoryCode: '6410' }),
    };
    const { say, sent, log } = await thread(undefined, { files, media: reader });
    await say('', { media: photo });
    expect(sent.at(-1)!.text).toContain('Attach');
    await say('yes');
    expect(log.join(' ')).toContain('storage offline');
    expect(await core.listAttachments(ctx, id)).toHaveLength(0);
    expect((await core.getTransaction(ctx, id)).status).toBe('needs_review');
  });

  it('answers a question about a chart, from the copy that arrived or after asking for it again', async () => {
    const jobs: ReplyRequest[] = [];
    const ask = vi.fn<Ask>(async () => 'Ducat has $148,900 for the same dates.');
    const reader = { ...media, receipt: async () => ({ isReceipt: false, merchant: null, total: null, currency: null, date: null, categoryCode: null }) };
    let asked = 0;
    const { say, photon, link } = await thread(ask, {
      files: memoryStore(),
      media: reader,
      queue: async (r) => {
        jobs.push(r);
      },
      line: {
        send: async () => {},
        sendImage: async () => {},
        // the message comes back without its picture at first
        mediaFor: async () => (++asked > 1 ? photo : undefined),
        assign: async () => null,
        listen() {},
        stop: async () => {},
      },
    });
    await say('Show me the transactions from last year. Stripe says this', { media: photo });
    await photon.replier.answer(jobs[0]!, runNow);
    expect(asked).toBe(0);
    expect(ask.mock.calls[0]![1]).toMatch(/^Show me the transactions.*\n\n\[They sent a picture.*\]\nStripe dashboard/);
    expect(ask.mock.calls[0]![2]!.readOnly).toBe(true);
    expect(await db.query('select 1 from message_receipts where link_id=$1', [link.id])).toHaveLength(0);

    // a job picked up by another process has only the id, and the first copy it is given is broken
    const broken = { ...photo, stream: async () => { throw new Error('connection reset'); } } as typeof photo;
    await say('and this one?', { media: broken });
    await photon.replier.answer(jobs[1]!, runNow);
    expect(asked).toBe(2);
    expect(ask).toHaveBeenCalledTimes(2);
  });

  it('transcribes a queued voice note as a read-only question and never as a command', async () => {
    const jobs: ReplyRequest[] = [];
    const ask = vi.fn<Ask>(async () => 'Please confirm in writing.');
    const { say, photon, link } = await thread(ask, {
      media,
      queue: async (r) => {
        jobs.push(r);
      },
      line: {
        send: async () => {},
        sendImage: async () => {},
        mediaFor: async () => voice,
        assign: async () => null,
        listen() {},
        stop: async () => {},
      },
    });
    await say('', { media: voice });
    await photon.replier.answer(jobs[0]!, runNow);
    expect(ask).toHaveBeenCalledWith(expect.anything(), '[voice note] approve all', expect.objectContaining({ readOnly: true }));
    expect(ask.mock.calls[0]![2]!.extraTools!.every((t) => t.scope === 'read')).toBe(true);
    expect((await core.recentMessages(db, link.id)).some((m) => m.body.includes('[voice note]'))).toBe(true);
  });

  it('honors the company’s provider and never falls back to another one for voice data', async () => {
    const mock = vi.fn<typeof fetch>(async () => Response.json({ text: 'cash?' }));
    const reader = mediaReader({} as any, 'server-key', mock);
    try {
      await core.setModelSettings(ctx, { provider: 'anthropic', key: 'sk-ant-test' });
      await expect(reader.transcribe(ctx, Buffer.from('audio'), 'm4a')).rejects.toThrow('Please type');
      expect(mock).not.toHaveBeenCalled();
      await core.setModelSettings(ctx, { provider: 'openai', key: 'sk-openai-test' });
      expect(await reader.transcribe(ctx, Buffer.from('audio'), 'm4a')).toBe('cash?');
      const [url, options] = mock.mock.calls[0]!;
      expect(url).toBe('https://api.openai.com/v1/audio/transcriptions');
      expect(new Headers(options?.headers).get('authorization')).toBe('Bearer sk-openai-test');
    } finally {
      await core.setModelSettings(ctx, { key: null });
    }
  });

  it('uploads audio as a file to the configured transcription endpoint without sending ledger history', async () => {
    const mock = vi.fn<typeof fetch>(async () => Response.json({ text: 'how much cash?' }));
    const reader = mediaReader({} as any, 'local-test-key', mock);
    expect(await reader.transcribe(ctx, Buffer.from('audio'), 'wav')).toBe('how much cash?');
    const [url, options] = mock.mock.calls[0]!;
    expect(url).toBe('https://openrouter.ai/api/v1/audio/transcriptions');
    expect([...(options!.body as FormData).keys()]).toEqual(['model', 'file']);
  });
});

describe('opt-in notices', () => {
  const friday = new Date('2025-12-12T17:30:00Z');
  it('defaults to silent, tracks monthly merchant spend and changes the threshold by reply', async () => {
    const { say, link, photon, sent, log } = await thread();
    await txn('Amazon Web Services', -480000, '2025-12-03');
    await txn('AWS', -51000, '2025-12-12', card);
    await txn('AWS', -9000000, '2025-12-12', card, true);
    expect(await photon.notices(friday)).toBe(0);
    await say('ping me if AWS hits 5k');
    expect(sent[0]!.text).toContain('$5,000.00');
    await say('STOP');
    expect(await photon.notices(friday)).toBe(0);
    await say('START');
    expect(await photon.notices(friday), log.join(' ')).toBe(1);
    const alert = sent.at(-1)!;
    expect(alert.text).toContain('$5,310.00');
    expect(await photon.notices(friday)).toBe(0);
    await say('make it 7k from now on', { replyTo: alert.id });
    expect((await core.findLink(db, link.id))!.settings.watches).toEqual([{ merchant: 'AWS', amount: 700000 }]);
    expect(await photon.notices(friday)).toBe(0);
    await txn('AWS', -170000, '2025-12-12');
    expect(await photon.notices(friday)).toBe(1);
    await say('remove AWS alert');
    expect((await core.findLink(db, link.id))!.settings.watches).toEqual([]);
    await preferences(ctx, link, 'notify me if we spend over $5k on AWS this month', null, friday);
    expect((await core.findLink(db, link.id))!.settings.watches).toEqual([{ merchant: 'AWS', amount: 500000, month: '2025-12' }]);
    await core.revokeLink(ctx, link.id);
  });
  it('sends one recap per local date after quiet hours and flags possible duplicates and spend spikes only on request', async () => {
    const { say, link, photon, sent, log } = await thread();
    await txn('Recurring', -50000, '2025-11-09');
    await txn('Recurring', -110000, '2025-12-09');
    await txn('Gift', -2000, '2025-12-11');
    await txn('Gift', -2000, '2025-12-11');
    await txn('Deposit', 400000, '2025-12-10');
    await say('send me a weekly recap');
    await core.updateLinkSettings(ctx, link.id, { timeZone: 'America/Los_Angeles', quietStart: 22, quietEnd: 10 });
    expect(await photon.notices(friday)).toBe(0);
    const ten = new Date('2025-12-12T18:00:00Z');
    expect(await photon.notices(ten), log.join(' ')).toBe(1);
    expect(sent.at(-1)!.text).toContain('$4,000.00 in, $1,140.00 out');
    expect(await photon.notices(ten)).toBe(0);
    await say('turn on insights');
    expect(await photon.notices(ten), log.join(' ')).toBe(2);
    expect(sent.at(-2)!.text).toContain('Possible duplicate');
    expect(sent.at(-1)!.text).toContain('up $600.00');
    expect(await photon.notices(ten)).toBe(0);
    await say('turn off insights');
    await say('stop sending me weekly recaps');
    expect((await core.findLink(db, link.id))!.settings).toMatchObject({ recap: 'off', insights: false });
  });
  it('recognizes repeated invoice references across dates and treats a yes to the alert as a question', async () => {
    const ask = vi.fn<Ask>(async () => 'Here are the charges.');
    const { say, link, photon, sent } = await thread(ask);
    for (const postedDate of ['2025-12-01', '2025-12-12']) {
      await core.ingestTransactions(ctx, checking, [
        { amount: -6200, merchantName: 'Spruce', description: 'SPRUCE Invoice #A3921', postedDate, externalId: randomUUID() },
      ]);
    }
    await say('turn on insights');
    await photon.notices(friday);
    const alert = sent.find((s) => s.text.includes('invoice A3921'))!;
    expect(alert.text).toContain('2 charges at Spruce');
    await say('yes', { replyTo: alert.id });
    expect(ask.mock.calls.at(-1)![2]?.readOnly).toBe(true);
    expect(await photon.notices(friday)).toBe(0);
    await core.revokeLink(ctx, link.id);
  });
  it('retries failed delivery, suppresses duplicates across workers and respects revocation', async () => {
    const { say, link } = await thread();
    await say('daily recap');
    const send = vi.fn(async () => true);
    expect(await sendNotices(db, async () => false, friday)).toBe(0);
    await Promise.all([sendNotices(db, send, friday), sendNotices(db, send, friday)]);
    expect(send).toHaveBeenCalledTimes(1);
    await core.revokeLink(ctx, link.id);
    await sendNotices(db, send, new Date('2025-12-13T17:30:00Z'));
    expect(send).toHaveBeenCalledTimes(1);
  });
  it('remembers brevity on the linked phone only', async () => {
    const lengths: (string | undefined)[] = [];
    const ask: Ask = async (_c, _q, opts) => {
      lengths.push(opts?.replyLength);
      return 'ok';
    };
    const a = await thread(ask),
      b = await thread(ask);
    await a.say('keep it short');
    await a.say('cash?');
    await b.say('cash?');
    expect(lengths).toEqual(['brief', undefined]);
  });
});
