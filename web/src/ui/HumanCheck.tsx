import { type Ref, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { client } from '../lib/api';

/**
 * Cloudflare Turnstile, run in the background of the sign-in and sign-up forms. It starts as soon as the form
 * is on the page, so a token is usually waiting by the time someone presses the button, and it shows nothing
 * unless Cloudflare wants a click. The server says whether it is in use (its public key, or none).
 */
export interface HumanCheckHandle {
  /** A fresh token to send with this attempt; undefined when Turnstile is not in use or gave none in time. */
  token(): Promise<string | undefined>;
}

interface TurnstileApi {
  render(el: HTMLElement, options: Record<string, unknown>): string;
  reset(id: string): void;
  remove(id: string): void;
}

let settings: Promise<string | null> | null = null;
const siteKey = (): Promise<string | null> =>
  (settings ??= client
    .authSettings()
    .then((s) => s.turnstileSiteKey)
    .catch(() => {
      settings = null;
      return null;
    }));

let script: Promise<TurnstileApi> | null = null;
const api = (): Promise<TurnstileApi> =>
  (script ??= new Promise<TurnstileApi>((resolve, reject) => {
    const el = document.createElement('script');
    el.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
    el.async = true;
    el.onload = () => resolve((window as unknown as { turnstile: TurnstileApi }).turnstile);
    el.onerror = () => {
      script = null;
      el.remove();
      reject(new Error('Turnstile did not load.'));
    };
    document.head.appendChild(el);
  }));

/** How long a press of the button waits for a token that is still on its way. */
const WAIT_MS = 20_000;

export function HumanCheck({ ref }: { ref: Ref<HumanCheckHandle> }) {
  const holder = useRef<HTMLDivElement>(null);
  // only when Cloudflare asks for a click does the widget take up room in the form
  const [shown, setShown] = useState(false);
  const state = useRef<{ id: string | null; ts: TurnstileApi | null; token: string | null; dead: boolean; waiting: ((token: string | undefined) => void)[] }>({
    id: null,
    ts: null,
    token: null,
    dead: false,
    waiting: [],
  });

  useEffect(() => {
    let gone = false;
    const s = state.current;
    const settle = (token: string | undefined) => {
      for (const done of s.waiting.splice(0)) done(token);
    };
    void (async () => {
      const key = await siteKey();
      if (!key || gone || !holder.current) return;
      const ts = await api().catch(() => null);
      if (!ts || gone || !holder.current) {
        s.dead = !ts;
        return settle(undefined);
      }
      s.ts = ts;
      s.id = ts.render(holder.current, {
        sitekey: key,
        // nothing on the page unless Cloudflare needs the person to click
        appearance: 'interaction-only',
        'before-interactive-callback': () => setShown(true),
        'after-interactive-callback': () => setShown(false),
        callback: (token: string) => {
          if (s.waiting.length) settle(token);
          else s.token = token;
        },
        'expired-callback': () => {
          s.token = null;
        },
        'error-callback': () => {
          s.token = null;
          settle(undefined);
          return true;
        },
      });
    })();
    return () => {
      gone = true;
      settle(undefined);
      if (s.ts && s.id) s.ts.remove(s.id);
      s.id = s.ts = s.token = null;
      s.dead = false;
    };
  }, []);

  useImperativeHandle(ref, () => ({
    async token() {
      if (!(await siteKey())) return undefined;
      const s = state.current;
      if (s.token) {
        // a token works once: hand it over and start on the next, for a second try
        const token = s.token;
        s.token = null;
        if (s.ts && s.id) s.ts.reset(s.id);
        return token;
      }
      // the widget could not be loaded (blocked, or no network): the server decides what that means
      if (s.dead) return undefined;
      return new Promise<string | undefined>((resolve) => {
        const done = (token: string | undefined) => {
          clearTimeout(timer);
          resolve(token);
          // the one just used is spent; fetch another in case this attempt fails
          if (token && s.ts && s.id) s.ts.reset(s.id);
        };
        const timer = setTimeout(() => {
          s.waiting = s.waiting.filter((w) => w !== done);
          resolve(undefined);
        }, WAIT_MS);
        s.waiting.push(done);
      });
    },
  }));

  return <div ref={holder} className={shown ? 'human-check human-check-shown' : 'human-check'} />;
}
