import { describe, expect, it } from 'vitest';
import type { Inbound } from '../src/spectrum';
import { telegramLine } from '../src/telegram';

/** A stand-in for Telegram's Bot API: answers each method from a table and keeps every call it was sent. */
function fakeApi(answers: Record<string, (body: any) => unknown>) {
  const calls: { method: string; body: any }[] = [];
  let polled = 0;
  const fetcher = (async (url: string, init: RequestInit) => {
    const method = url.split('/').pop()!;
    const body = init.body instanceof FormData ? init.body : JSON.parse(String(init.body ?? '{}'));
    calls.push({ method, body });
    if (method === 'getUpdates' && polled++ > 0) {
      // the second poll waits, as a long poll does, until the line is stopped
      await new Promise((_, reject) => init.signal?.addEventListener('abort', () => reject(new Error('aborted'))));
    }
    const answer = answers[method];
    const result = answer ? answer(body) : true;
    return new Response(JSON.stringify({ ok: true, result }), { status: 200 });
  }) as typeof fetch;
  return { fetcher, calls };
}

describe('the Telegram line', () => {
  it('turns a private message into an inbound text, and answers, reacts and types in its chat', async () => {
    const { fetcher, calls } = fakeApi({
      getMe: () => ({ username: 'ducat_agent_bot' }),
      getUpdates: () => [
        { update_id: 10, message: { message_id: 5, text: 'how much cash?', from: { id: 42, is_bot: false, username: 'ada' }, chat: { id: 777, type: 'private' } } },
        { update_id: 11, message: { message_id: 6, text: 'hi all', from: { id: 43, is_bot: false, first_name: 'Bo' }, chat: { id: -100, type: 'group' } } },
        { update_id: 12, message: { message_id: 7, from: { id: 42, is_bot: false }, chat: { id: 777, type: 'private' } } },
      ],
    });
    const line = telegramLine({ token: 'T', fetch: fetcher }, () => {});
    const seen: Inbound[] = [];
    line.listen(async (m) => void seen.push(m));
    for (let i = 0; i < 50 && seen.length < 2; i++) await new Promise((r) => setTimeout(r, 10));
    await line.stop();

    expect(await line.username()).toBe('ducat_agent_bot');
    // a message with no text (a sticker, a photo) is skipped; a group message is marked as one
    expect(seen.map(({ status: _status, ...m }) => m)).toEqual([
      { id: '777:5', text: 'how much cash?', senderId: '42', spaceId: '777', group: false, line: null, handle: '@ada' },
      { id: '-100:6', text: 'hi all', senderId: '43', spaceId: '-100', group: true, line: null, handle: 'Bo' },
    ]);
    // the webhook is cleared before polling, and the next poll starts after the last update seen
    expect(calls[0]!.method).toBe('deleteWebhook');
    expect(calls.filter((c) => c.method === 'getUpdates').at(-1)!.body.offset).toBe(13);

    await line.send({ spaceId: '777' }, 'Cash is fine.');
    expect(calls.at(-1)).toEqual({ method: 'sendMessage', body: { chat_id: '777', text: 'Cash is fine.' } });

    // a reaction Telegram takes is sent as is, one it does not take becomes the nearest it does
    const status = (await line.statusFor!({ spaceId: '777' }, '777:5'))!;
    await status.react('👀');
    await status.react('✅');
    const reactions = calls.filter((c) => c.method === 'setMessageReaction').map((c) => c.body);
    expect(reactions).toEqual([
      { chat_id: '777', message_id: 5, reaction: [{ type: 'emoji', emoji: '👀' }] },
      { chat_id: '777', message_id: 5, reaction: [{ type: 'emoji', emoji: '👌' }] },
    ]);
    await status.typing(true);
    await status.typing(false);
    expect(calls.some((c) => c.method === 'sendChatAction' && c.body.action === 'typing')).toBe(true);
  });
});
