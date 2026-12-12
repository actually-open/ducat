import type { Conversation, Inbound, Line, Status } from './spectrum';

/**
 * The connection to a Telegram bot, through the Bot API.
 *
 * Like Photon, nothing has to reach this server from outside: it asks Telegram for new messages with a long
 * poll (getUpdates) and answers with plain HTTPS calls, so it works the same on a laptop as on a host. One bot
 * answers from one place at a time: while a second server polls the same bot, Telegram refuses one of them
 * (409) and that one waits and asks again. Give each environment its own bot.
 *
 *   POST https://api.telegram.org/bot<token>/<method>, JSON body, -> { ok, result, description? }
 *   getMe -> { username }; deleteWebhook; getUpdates { offset, timeout, allowed_updates } -> [{ update_id, message? }]
 *   sendMessage { chat_id, text }; sendPhoto (multipart: chat_id, photo); sendChatAction { chat_id, action: 'typing' }
 *   setMessageReaction { chat_id, message_id, reaction: [{ type: 'emoji', emoji }] }
 */

const API = 'https://api.telegram.org';
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms).unref?.());

export interface TelegramConfig {
  token: string;
  /** The bot's username without the @, used when Telegram cannot be asked for it. */
  username?: string;
  fetch?: typeof fetch;
}

/** One Telegram chat, by its id; a message in it by "chat id:message id", which is what Inbound ids are. */
const messageRef = (id: string): { chatId: string; messageId: number } | null => {
  const at = id.lastIndexOf(':');
  const messageId = Number(id.slice(at + 1));
  return at > 0 && Number.isInteger(messageId) ? { chatId: id.slice(0, at), messageId } : null;
};

/**
 * Telegram takes only some emoji as reactions. The ones Ducat uses that it does not take become the nearest it
 * does; anything else is left as the reaction before it.
 */
const REACTION: Record<string, string> = {
  '👀': '👀',
  '🤔': '🤔',
  '✍️': '✍',
  '✅': '👌',
  '⚠️': '🤷',
  '🔧': '👨‍💻',
  '📊': '👨‍💻',
  '🧾': '👨‍💻',
  '🔍': '👀',
  '💵': '🤔',
  '🔗': '👌',
  '🧩': '👨‍💻',
  '🗑️': '👌',
};

export interface TelegramLine extends Line {
  /** The bot's username, for t.me links; null until Telegram has said, or when it cannot. */
  username(): Promise<string | null>;
}

export function telegramLine(config: TelegramConfig, log: (message: string) => void): TelegramLine {
  const fetcher = config.fetch ?? fetch;
  let stopped = false;
  let poll: AbortController | null = null;

  async function call<T>(method: string, body?: Record<string, unknown> | FormData, signal?: AbortSignal): Promise<T> {
    const form = body instanceof FormData;
    const res = await fetcher(`${API}/bot${config.token}/${method}`, {
      method: 'POST',
      headers: form ? undefined : { 'content-type': 'application/json' },
      body: form ? body : JSON.stringify(body ?? {}),
      signal,
    });
    const json = (await res.json().catch(() => null)) as { ok?: boolean; result?: T; description?: string } | null;
    if (!json?.ok) {
      const err = new Error(`Telegram ${method} failed (${res.status}): ${json?.description ?? 'no answer'}`) as Error & { status?: number };
      err.status = res.status;
      throw err;
    }
    return json.result as T;
  }

  let me: Promise<string | null> | null = null;
  const username = (): Promise<string | null> =>
    (me ??= call<{ username?: string }>('getMe')
      .then((r) => r.username ?? config.username ?? null)
      .catch((err) => {
        log(`could not ask Telegram for the bot's name: ${(err as Error).message}`);
        me = null;
        return config.username ?? null;
      }));

  function statusOf(chatId: string, messageId: number): Status {
    let typingTimer: ReturnType<typeof setInterval> | null = null;
    // reactions in order, so a slow one is never overtaken by the next
    let queue: Promise<void> = Promise.resolve();
    let current: string | null = null;
    const react = (emoji: string | null) =>
      (queue = queue.then(async () => {
        if (emoji === current) return;
        current = emoji;
        await call('setMessageReaction', { chat_id: chatId, message_id: messageId, reaction: emoji ? [{ type: 'emoji', emoji }] : [] });
      }));
    return {
      react: async (emoji) => {
        const mapped = REACTION[emoji];
        if (mapped) await react(mapped);
      },
      clear: () => react(null),
      // Telegram shows "typing" for five seconds; keep saying it while the answer is being written
      typing: async (on) => {
        if (typingTimer) clearInterval(typingTimer);
        typingTimer = null;
        if (!on) return;
        const say = () => call('sendChatAction', { chat_id: chatId, action: 'typing' }).catch(() => undefined);
        await say();
        typingTimer = setInterval(() => void say(), 4500);
        typingTimer.unref?.();
        // never longer than a long answer takes
        setTimeout(() => typingTimer && clearInterval(typingTimer), 10 * 60_000).unref?.();
      },
    };
  }

  const send = async (to: Conversation, text: string) => {
    await call('sendMessage', { chat_id: to.spaceId, text });
  };

  return {
    send,

    async sendImage(to, png, name) {
      const form = new FormData();
      form.set('chat_id', to.spaceId);
      form.set('photo', new Blob([new Uint8Array(png)], { type: 'image/png' }), name);
      await call('sendPhoto', form);
    },

    // Telegram shows a preview of a link sent on its own
    sendLink: send,

    async assign() {
      return null;
    },

    async statusFor(_to, messageId) {
      const ref = messageRef(messageId);
      return ref ? statusOf(ref.chatId, ref.messageId) : null;
    },

    username,

    listen(onMessage) {
      void (async () => {
        let wait = 2_000;
        let offset: number | undefined;
        // getUpdates is refused while a webhook is set
        await call('deleteWebhook').catch((err) => log(`clearing the webhook failed: ${(err as Error).message}`));
        log(`listening for Telegram messages to @${(await username()) ?? 'the bot'}`);
        while (!stopped) {
          try {
            poll = new AbortController();
            const updates = await call<{ update_id: number; message?: TelegramMessage }[]>(
              'getUpdates',
              { offset, timeout: 50, allowed_updates: ['message'] },
              poll.signal,
            );
            wait = 2_000;
            for (const update of updates) {
              offset = update.update_id + 1;
              const m = update.message;
              if (!m?.text || !m.from || m.from.is_bot) continue;
              const chatId = String(m.chat.id);
              const inbound: Inbound = {
                id: `${chatId}:${m.message_id}`,
                text: m.text,
                senderId: String(m.from.id),
                spaceId: chatId,
                group: m.chat.type !== 'private',
                line: null,
                status: statusOf(chatId, m.message_id),
                // the name to show in Settings: their @username, or their name
                handle: m.from.username ? `@${m.from.username}` : [m.from.first_name, m.from.last_name].filter(Boolean).join(' ') || undefined,
              };
              // not awaited: an answer must not hold up the messages behind it
              onMessage(inbound).catch((err) => log(`inbound failed: ${(err as Error).message}`));
            }
          } catch (err) {
            if (stopped) return;
            const status = (err as { status?: number }).status;
            // another server is polling this bot: it has the messages until it stops
            if (status === 409) log('another server is reading this bot; waiting');
            else log(`connection lost: ${(err as Error).message}`);
            await sleep(status === 409 ? 10_000 : wait);
            wait = Math.min(wait * 2, 60_000);
          }
        }
      })();
    },

    async stop() {
      stopped = true;
      poll?.abort();
    },
  };
}

interface TelegramMessage {
  message_id: number;
  text?: string;
  from?: { id: number; is_bot: boolean; username?: string; first_name?: string; last_name?: string };
  chat: { id: number; type: 'private' | 'group' | 'supergroup' | 'channel' };
}
