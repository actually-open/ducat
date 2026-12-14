import { attachment, type Attachment, type Content, richlink, Spectrum, type Voice } from '@spectrum-ts/core';
import { imessage, nativeContactCard } from '@spectrum-ts/imessage';

/**
 * The connection to Photon Stable (Spectrum Cloud), which carries iMessage.
 *
 * Photon has no HTTP endpoint for sending a text: both directions go through
 * its SDK, which holds one long-lived connection per project. Inbound texts
 * arrive on that same connection, so nothing has to reach this server from
 * outside and it works the same on a laptop as on a host.
 *
 * Two servers on one project would each answer every text. Give each
 * environment its own Photon project.
 */

const SPECTRUM_API = 'https://spectrum.photon.codes';

/** One text from a person, as the rest of the server sees it. */
export interface Inbound {
  /** Photon's id for the message; the same across redeliveries. */
  id: string;
  text: string;
  replyTo?: string;
  media?: Attachment | Voice;
  multipleFiles?: boolean;
  /** Who sent it: for iMessage their phone number (E.164) or email. */
  senderId: string;
  /** The conversation, to answer into now or later. */
  spaceId: string;
  group: boolean;
  /** Which of the project's numbers received it; "shared" on a shared line. */
  line: string | null;
  /** The name to show for the sender when it is not their id: a Telegram @username. */
  handle?: string;
  /** Shows the person that their text is being worked on. Missing in tests and replays. */
  status?: Status;
}

/**
 * A reaction on the person's own text that says what the assistant is doing,
 * and the typing bubble. Best effort: a failure here never stops a reply.
 */
export interface Status {
  /** Put this emoji on their text, in place of the one before. */
  react(emoji: string): Promise<void>;
  /** Take the reaction off. */
  clear(): Promise<void>;
  typing(on: boolean): Promise<void>;
}

export interface Conversation {
  spaceId: string;
  line?: string | null;
  replyTo?: string;
}

export interface Line {
  /** Send one text into a conversation that has texted this project before. */
  send(to: Conversation, text: string): Promise<string | void>;
  /** Send a picture into such a conversation. */
  sendImage(to: Conversation, png: Buffer, name: string): Promise<string | void>;
  /** Send a link on its own, for the phone to unfurl into a preview. Without it a link goes as plain text. */
  sendLink?(to: Conversation, url: string): Promise<string | void>;
  mediaFor?(to: Conversation, messageId: string): Promise<Inbound['media']>;
  /**
   * Share this line's own contact card, the project profile's name and photo, for the person to save. Only a
   * dedicated line shows that profile: on a shared line the card would be Photon's.
   */
  shareContact?(to: Conversation): Promise<void>;
  /**
   * The number this phone should text. A shared line gives each phone its own
   * number; null when Photon cannot say (not a phone number, a dedicated line,
   * or the plan's limit on people is reached).
   */
  assign(phoneNumber: string): Promise<string | null>;
  /**
   * The reaction and typing bubble for a text received earlier, found again by its id: an answer resumed on
   * another process has no hold of the original. Null when Photon cannot find it.
   */
  statusFor?(to: Conversation, messageId: string): Promise<Status | null>;
  /** Start receiving. Reconnects by itself; safe to call once. */
  listen(onMessage: (message: Inbound) => Promise<void>): void;
  stop(): Promise<void>;
}

export interface SpectrumConfig {
  projectId: string;
  projectSecret: string;
}

const E164 = /^\+[1-9]\d{6,14}$/;
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms).unref?.());

/** A caption and its picture can be grouped parts of one message, even in a one-to-one chat. */
export function partsOf(content: Content): Pick<Inbound, 'text' | 'replyTo' | 'media' | 'multipleFiles'> | undefined {
  const inner: Content = content.type === 'reply' ? content.content : content;
  const items = inner.type === 'group' ? inner.items.map((m) => m.content) : [inner];
  const text: string[] = [];
  const files: (Attachment | Voice)[] = [];
  let replyTo = content.type === 'reply' ? content.target.id : undefined;
  for (const item of items) {
    if (item.type === 'reply') replyTo = item.target.id;
    const part = item.type === 'reply' ? item.content : item;
    if (part.type === 'text') text.push(part.text);
    if (part.type === 'voice' || part.type === 'attachment') files.push(part);
  }
  if (!text.length && !files.length) return;
  return { text: text.join('\n'), replyTo, media: files[0], multipleFiles: files.length > 1 };
}

export function spectrumLine(config: SpectrumConfig, log: (message: string) => void): Line {
  const open = () =>
    Spectrum({
      projectId: config.projectId,
      projectSecret: config.projectSecret,
      providers: [imessage.config()],
      // the SDK logs each message at "info"; texts about someone's books do not belong in server logs
      options: { logLevel: 'warn' },
    });
  type App = Awaited<ReturnType<typeof open>>;

  let app: Promise<App> | null = null;
  let stopped = false;

  /** One connection, opened on first use and reopened after a failure. */
  function connect(): Promise<App> {
    app ??= open().catch((err) => {
      app = null;
      throw err;
    });
    return app;
  }

  async function drop(): Promise<void> {
    const current = app;
    app = null;
    await current?.then((a) => a.stop()).catch(() => {});
  }

  async function spaceOf(to: Conversation) {
    const im = imessage(await connect());
    // with several dedicated numbers the SDK has to be told which one owns the conversation
    return to.line && to.line !== 'shared' ? im.space.get(to.spaceId, { phone: to.line }) : im.space.get(to.spaceId);
  }

  async function send(to: Conversation, content: string | ReturnType<typeof attachment>) {
    const space = await spaceOf(to);
    const target = to.replyTo ? await space.getMessage(to.replyTo).catch(() => undefined) : undefined;
    const sent = target ? await target.reply(content) : await space.send(content);
    return sent?.id;
  }

  return {
    send,
    async mediaFor(to, messageId) {
      const message = await (await spaceOf(to)).getMessage(messageId);
      return message && partsOf(message.content)?.media;
    },

    async sendImage(to, png, name) {
      return send(to, attachment(png, { name, mimeType: 'image/png' }));
    },

    async sendLink(to, url) {
      return send(to, richlink(url));
    },

    async shareContact(to) {
      await (await spaceOf(to)).send(nativeContactCard());
    },

    async statusFor(to, messageId) {
      const space = await spaceOf(to);
      const message = await space.getMessage(messageId);
      return message ? statusOf(message as unknown as Reactable, space as unknown as Typable) : null;
    },

    async assign(phoneNumber) {
      const number = phoneNumber.replace(/[\s().-]/g, '');
      if (!E164.test(number)) return null;
      const response = await fetch(`${SPECTRUM_API}/projects/${config.projectId}/users/`, {
        method: 'POST',
        headers: {
          authorization: `Basic ${Buffer.from(`${config.projectId}:${config.projectSecret}`).toString('base64')}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ type: 'shared', phoneNumber: number }),
      });
      if (!response.ok) {
        throw new Error(`Photon returned ${response.status}: ${(await response.text()).slice(0, 200)}`);
      }
      const result = (await response.json()) as { data?: { assignedPhoneNumber?: string } };
      return result.data?.assignedPhoneNumber ?? null;
    },

    listen(onMessage) {
      void (async () => {
        let wait = 2_000;
        while (!stopped) {
          try {
            const connected = await connect();
            log(`listening for texts on Photon project "${connected.config.name}"`);
            wait = 2_000;
            for await (const [space, message] of connected.messages) {
              if (!imessage.is(message) || message.direction !== 'inbound') continue;
              const parts = partsOf(message.content);
              if (!parts) continue;
              const conversation = imessage(space);
              const inbound: Inbound = {
                id: message.id,
                ...parts,
                senderId: message.sender?.id ?? '',
                spaceId: conversation.id,
                group: conversation.type === 'group',
                line: conversation.phone ?? null,
                status: statusOf(message, space),
              };
              // not awaited: an agent run must not hold up the texts behind it
              onMessage(inbound).catch((err) => log(`inbound failed: ${(err as Error).message}`));
            }
          } catch (err) {
            if (!stopped) log(`connection lost: ${(err as Error).message}`);
          }
          if (stopped) return;
          await drop();
          await sleep(wait);
          wait = Math.min(wait * 2, 60_000);
        }
      })();
    },

    async stop() {
      stopped = true;
      await drop();
    },
  };
}

type Reactable = { react(emoji: string): Promise<{ unsend(): Promise<void> } | undefined> };
type Typable = { startTyping(): Promise<void>; stopTyping(): Promise<void> };

/**
 * One reaction at a time on the person's text. iMessage keeps one reaction per person on a message, so a new
 * one replaces the last by itself; taking the old one off first would show them "removed 👀" each time.
 */
export function statusOf(message: Reactable, space: Typable): Status {
  let current: { emoji: string; handle: { unsend(): Promise<void> } | undefined } | null = null;
  // reactions are applied in order, so a slow one is never overtaken by the next
  let queue: Promise<void> = Promise.resolve();
  const then = (step: () => Promise<void>) => (queue = queue.then(step, step));
  const take = async () => {
    const previous = current;
    current = null;
    await previous?.handle?.unsend();
  };
  return {
    react: (emoji) =>
      then(async () => {
        if (current?.emoji === emoji) return;
        current = { emoji, handle: await message.react(emoji) };
      }),
    clear: () => then(take),
    typing: (on) => (on ? space.startTyping() : space.stopTyping()),
  };
}
