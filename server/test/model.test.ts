import Anthropic from '@anthropic-ai/sdk';
import * as core from '@florin/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createAsk, createSuggester } from '../src/model';

/**
 * These tests replace the network with canned Messages API responses. They
 * prove the requests are well-formed and the loop handles tool calls; they do
 * not prove anything about what the real model answers.
 */

let db: core.Db;
let ctx: core.Ctx;
const requests: any[] = [];
let replies: any[] = [];

const message = (content: unknown[], stop_reason: string) => ({
  id: 'msg_test',
  type: 'message',
  role: 'assistant',
  model: 'claude-opus-5-5',
  content,
  stop_reason,
  stop_sequence: null,
  usage: { input_tokens: 10, output_tokens: 10 },
});

const client = new Anthropic({
  apiKey: 'test-key',
  baseURL: 'http://anthropic.test',
  maxRetries: 0,
  fetch: (async (_url: unknown, init: RequestInit) => {
    requests.push({ headers: new Headers(init.headers as Record<string, string>), body: JSON.parse(String(init.body)) });
    return new Response(JSON.stringify(replies.shift()), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as unknown as typeof fetch,
});
const config = { model: 'claude-opus-5-5', webUrl: 'http://web.test' };

beforeAll(async () => {
  db = await core.connect({});
  await core.migrate(db);
  core.registerProvider(core.demoProvider);
  const user = await core.signUp(db, { email: 'model@example.test', name: 'Mo', password: 'correct-horse-battery' });
  const company = await core.createCompany(db, user.id, { name: 'Model Co' });
  ctx = {
    db,
    companyId: company.id,
    actor: { kind: 'user', id: user.id, label: user.name, channel: 'web' },
    userId: user.id,
    role: 'owner',
    scopes: new Set(core.ALL_SCOPES),
  };
  const { id } = await core.createConnection(ctx, { provider: 'demo', credentials: { origin: core.demoOrigin(30) } });
  await core.syncConnection(ctx, id, {});
});

afterAll(async () => {
  await db.close();
});

describe('categorizer', () => {
  it('asks for structured output and drops ids it did not send', async () => {
    const accounts = await core.listAccounts(ctx);
    const meals = accounts.find((a) => a.code === '6410')!;
    const { transactions } = await core.listTransactions(ctx, { status: ['needs_review'], limit: 2 });
    const [one, two] = transactions;
    requests.length = 0;
    replies = [
      message(
        [
          {
            type: 'text',
            text: JSON.stringify({
              suggestions: [
                { transactionId: one!.id, accountId: meals.id, confidence: 1.4, reason: 'Lunch.', contactName: 'DoorDash' },
                { transactionId: 'not-in-the-request', accountId: meals.id, confidence: 0.9, reason: 'x', contactName: null },
                { transactionId: two!.id, accountId: 'not-an-account', confidence: 0.9, reason: 'x', contactName: null },
              ],
            }),
          },
        ],
        'end_turn',
      ),
    ];
    const out = await createSuggester(client, config).suggest({
      companyName: 'Model Co',
      accounts: accounts.map((a) => ({ id: a.id, code: a.code, name: a.name, type: a.type })),
      transactions: [one!, two!].map((t) => ({
        id: t.id,
        date: t.date,
        amount: core.toDecimal(t.amount),
        direction: t.amount > 0 ? ('money in' as const) : ('money out' as const),
        description: t.description,
        merchantName: t.merchantName,
        account: t.sourceAccountName,
      })),
      examples: [],
    });
    expect(out).toHaveLength(1);
    expect(out[0]!.transactionId).toBe(one!.id);
    expect(out[0]!.confidence).toBe(1);

    const req = requests[0]!;
    expect(req.body.model).toBe('claude-opus-5-5');
    expect(req.body.output_config.format.type).toBe('json_schema');
    expect(req.body.output_config.effort).toBe('low');
    expect(req.body.fallbacks).toBe('default');
    expect(req.headers.get('anthropic-beta')).toContain('server-side-fallback-2026-07-01');
    // nothing the newer models reject
    expect(req.body.temperature).toBeUndefined();
    expect(req.body.tool_choice).toBeUndefined();
    expect(JSON.stringify(req.body.thinking ?? {})).not.toContain('budget_tokens');
  });
});

describe('assistant', () => {
  it('runs tools as a read-and-propose agent and returns the final text', async () => {
    requests.length = 0;
    replies = [
      message([{ type: 'tool_use', id: 'toolu_1', name: 'get_cash_summary', input: {} }], 'tool_use'),
      message([{ type: 'text', text: 'You have cash.' }], 'end_turn'),
    ];
    const answer = await createAsk(client, config, null)(ctx, 'How much cash?', { style: 'text' });
    expect(answer).toBe('You have cash.');
    expect(requests).toHaveLength(2);

    const names = requests[0]!.body.tools.map((t: any) => t.name) as string[];
    expect(names).toContain('get_cash_summary');
    expect(names).toContain('propose_journal_entry');
    // the assistant can never post, even for an owner
    expect(names).not.toContain('post_journal_entry');
    expect(names).not.toContain('approve_proposal');
    expect(names).not.toContain('categorize_transaction');
    // every tool schema converted to JSON Schema
    for (const tool of requests[0]!.body.tools) expect(tool.input_schema.type).toBe('object');

    // the tool result was sent back with real ledger data
    const last = requests[1]!.body.messages.at(-1);
    expect(last.role).toBe('user');
    const result = last.content.find((b: any) => b.type === 'tool_result');
    expect(result.tool_use_id).toBe('toolu_1');
    expect(JSON.stringify(result.content)).toContain('total_cash');
  });

  it('records proposals as the agent, not the person', async () => {
    const accounts = await core.listAccounts(ctx);
    const id = (code: string) => accounts.find((a) => a.code === code)!.id;
    replies = [
      message(
        [
          {
            type: 'tool_use',
            id: 'toolu_2',
            name: 'propose_journal_entry',
            input: {
              date: core.isoDate(),
              memo: 'Accrue rent',
              reasoning: 'Asked to accrue rent.',
              lines: [
                { account_id: id('6500'), debit: '100.00' },
                { account_id: id('2000'), credit: '100.00' },
              ],
            },
          },
        ],
        'tool_use',
      ),
      message([{ type: 'text', text: 'Proposed.' }], 'end_turn'),
    ];
    requests.length = 0;
    await createAsk(client, config, null)(ctx, 'Accrue 100 of rent.');
    const sent = JSON.stringify(requests[1]!.body.messages.at(-1).content);
    expect(sent, sent).not.toContain('"error"');
    const [proposal] = await core.listProposals(ctx, { status: 'open' });
    expect(proposal!.actorKind).toBe('agent');
    expect(proposal!.actorLabel).toContain('Florin assistant');
    // and nothing was posted
    const entries = await core.searchEntries(ctx, { text: 'Accrue rent' });
    expect(entries.total).toBe(0);
  });

  it('says so when the model declines', async () => {
    replies = [message([], 'refusal')];
    expect(await createAsk(client, config, null)(ctx, 'x')).toContain('can’t help');
  });
});
