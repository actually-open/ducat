import { Spectrum } from '@spectrum-ts/core';
import { imessage } from '@spectrum-ts/imessage';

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
  /** Who sent it: for iMessage their phone number (E.164) or email. */
  senderId: string;
  /** The conversation, to answer into now or later. */
  spaceId: string;
  group: boolean;
  /** Which of the project's numbers received it; "shared" on a shared line. */
  line: string | null;
}

export interface Conversation {
  spaceId: string;
  line?: string | null;
}

export interface Line {
  /** Send one text into a conversation that has texted this project before. */
  send(to: Conversation, text: string): Promise<void>;
  /**
   * The number this phone should text. A shared line gives each phone its own
   * number; null when Photon cannot say (not a phone number, a dedicated line,
   * or the plan's limit on people is reached).
   */
  assign(phoneNumber: string): Promise<string | null>;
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

  return {
    async send(to, text) {
      const im = imessage(await connect());
      // with several dedicated numbers the SDK has to be told which one owns the conversation
      const space = to.line && to.line !== 'shared' ? await im.space.get(to.spaceId, { phone: to.line }) : await im.space.get(to.spaceId);
      await space.send(text);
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
              if (!imessage.is(message) || message.direction !== 'inbound' || message.content.type !== 'text') continue;
              const conversation = imessage(space);
              const inbound: Inbound = {
                id: message.id,
                text: message.content.text,
                senderId: message.sender?.id ?? '',
                spaceId: conversation.id,
                group: conversation.type === 'group',
                line: conversation.phone ?? null,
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
