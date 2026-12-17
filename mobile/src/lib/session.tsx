import {
  ApiError,
  createClient,
  type Client,
  type CompanyClient,
  type CompanySummary,
  type Session,
  type User,
} from '@florin/shared';
import * as Crypto from 'expo-crypto';
import * as Linking from 'expo-linking';
import * as WebBrowser from 'expo-web-browser';
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Alert } from 'react-native';

import { put, resetCache } from './cache';
import { preload, queries } from './queries';
import { getItem, keys, removeItem, setItem } from './storage';

/** The one server this build talks to. It is set when the app is built, not chosen in the app. */
const SERVER_URL = process.env.EXPO_PUBLIC_API_URL || 'http://localhost:4000';

/** A build that talks to a server on this computer: a local test, never one people install. */
/**
 * The web app, for what the phone leaves to it (passkeys, the full settings): EXPO_PUBLIC_WEB_URL, or the API's
 * address without its "api." (api.books.ducat.tax serves books.ducat.tax), or Vite's port next to a local server.
 */
export const WEB_URL = (
  process.env.EXPO_PUBLIC_WEB_URL ||
  (/^https?:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(SERVER_URL) ? 'http://localhost:5173' : SERVER_URL.replace(/^(https?:\/\/)api\./, '$1'))
).replace(/\/$/, '');
export const LOCAL_SERVER = /^https?:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(SERVER_URL);

/**
 * The account a fresh local database starts with (DEMO_USER in server/src/demo.ts), offered on the welcome
 * screen of a local build so testing does not start with a sign-up.
 */
export const LOCAL_TEST_ACCOUNT = { email: 'demo@florin.test', password: 'florin-demo' };

function mobileClient(getToken?: () => string | null, onUnauthorized?: () => void): Client {
  return createClient({ baseUrl: SERVER_URL, client: 'mobile', getToken, onUnauthorized });
}

/** A sentence a person can act on, whatever was thrown. */
export function describeError(err: unknown): string {
  if (err instanceof ApiError) return err.message;
  // fetch rejects with a TypeError when the request never reached a server
  if (err instanceof TypeError) return "Can't reach Ducat. Check your connection and try again.";
  if (err instanceof Error && err.message) return err.message;
  return 'Something went wrong.';
}

type Status = 'loading' | 'unreachable' | 'signedOut' | 'signedIn';

interface SessionValue {
  status: Status;
  user: User | null;
  companies: CompanySummary[];
  company: CompanySummary | null;
  client: Client;
  /** Scoped to the selected company; null until one is chosen. */
  api: CompanyClient | null;
  /** Why the last session ended or could not be restored, for the sign-in screen. */
  notice: string | null;
  lastEmail: string;
  /**
   * Resolves false if the account has a security key and the person closed the browser sheet that asks for it.
   */
  signIn: (input: { email: string; password: string }) => Promise<boolean>;
  /**
   * Opens Ducat's sign-in page in a browser sheet: email, Google, Apple, a passkey or a security key, all on the
   * web app's own pages. Resolves false if the person closed it.
   */
  signInWithBrowser: () => Promise<boolean>;
  signOut: () => Promise<void>;
  /** Delete the account for good, then show the welcome screen. Throws, keeping the session, if the server refuses. */
  deleteAccount: () => Promise<void>;
  selectCompany: (id: string) => Promise<void>;
  /** Re-read the user and their companies. */
  refresh: () => Promise<void>;
  /** Try again after the server could not be reached at launch. */
  retry: () => void;
  /** An image the server keeps behind sign-in, such as a vendor's logo: its address under /api, and the token to fetch it. */
  serverImage: (path: string) => { uri: string; headers: Record<string, string> };
  /**
   * An image the API serves only to a signed-in person, such as a profile picture (/api/users/<id>/avatar), as an
   * <Image> source: the server's full address with the session token, which a bare relative path has neither of.
   */
  imageSource: (path: string) => { uri: string; headers?: Record<string, string> };
}

const SessionContext = createContext<SessionValue | null>(null);

export function useSession(): SessionValue {
  const value = useContext(SessionContext);
  if (!value) throw new Error('useSession must be used inside SessionProvider');
  return value;
}

/** The company-scoped client, for screens that only render once a company is chosen. */
export function useApi(): CompanyClient {
  const { api } = useSession();
  if (!api) throw new Error('No company selected');
  return api;
}

function pickCompany(companies: CompanySummary[], preferredId: string | null): CompanySummary | null {
  return companies.find((c) => c.id === preferredId) ?? (companies.length === 1 ? companies[0]! : null);
}

export function SessionProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<Status>('loading');
  const [user, setUser] = useState<User | null>(null);
  const [companies, setCompanies] = useState<CompanySummary[]>([]);
  const [companyId, setCompanyId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [lastEmail, setLastEmail] = useState('');
  const [attempt, setAttempt] = useState(0);
  // The client reads the current token at request time. Sign-out detaches it immediately.
  const [{ client, getToken, setToken, clear }] = useState(() => {
    let token: string | null = null;
    const getToken = () => token;
    const setToken = (value: string) => { token = value; };
    const clear = (why: string | null) => {
      token = null;
      resetCache();
      setLastEmail('');
      setUser(null);
      setCompanies([]);
      setCompanyId(null);
      setNotice(why);
      setStatus('signedOut');
      return Promise.all([removeItem(keys.token), removeItem(keys.email), removeItem(keys.companyId)]);
    };
    const client = mobileClient(getToken, () => {
      if (token) void clear('Your session ended. Sign in again.');
    });
    return { client, getToken, setToken, clear };
  });

  const adopt = useCallback((session: Session, preferredCompanyId: string | null) => {
    setUser(session.user);
    setCompanies(session.companies);
    setCompanyId(pickCompany(session.companies, preferredCompanyId)?.id ?? null);
    setNotice(null);
    setStatus('signedIn');
  }, []);

  // Restore the last session on launch.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const [storedToken, storedCompany, storedEmail] = await Promise.all([
        getItem(keys.token),
        getItem(keys.companyId),
        getItem(keys.email),
      ]);
      if (cancelled) return;
      if (!storedToken) {
        await clear(null);
        return;
      }
      if (storedEmail) setLastEmail(storedEmail);
      setToken(storedToken);
      // the books load behind the launch screen, beside this check rather than after it
      if (storedCompany) preload(client, client.company(storedCompany));
      try {
        const session = await mobileClient(() => storedToken).me();
        if (!cancelled && getToken() === storedToken) {
          put(queries.me(client).key, session);
          adopt(session, storedCompany);
        }
      } catch (err) {
        if (cancelled || getToken() !== storedToken) return;
        if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
          await clear('Your session ended. Sign in again.');
        } else {
          // keep the token: the server may simply be out of reach right now
          setStatus('unreachable');
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [attempt, adopt, clear, client, getToken, setToken]);

  /** Keep a session the server issued for this app, and show the app. */
  const keep = useCallback(
    async (session: Session, email: string) => {
      if (!session.token) throw new Error('The server did not return a session token for this app.');
      setToken(session.token);
      setLastEmail(email);
      await Promise.all([setItem(keys.token, session.token), setItem(keys.email, email)]);
      const preferred = await getItem(keys.companyId);
      if (getToken() === session.token) adopt(session, preferred);
    },
    [adopt, getToken, setToken],
  );

  /**
   * Run a sign-in in the system browser, on the web app's own pages: the whole sign-in, or only the security
   * key that an email sign-in asks for, which the app cannot talk to itself. The sheet ends on a link back into the app that
   * carries a one-time code. Only whoever holds this verifier can swap that code for a session, so another
   * app that catches the link gets nothing. Resolves null if the person closed the sheet.
   */
  const throughBrowser = useCallback(async (start: (redirect: string, challenge: string) => string | Promise<string>) => {
    const verifier = Array.from(Crypto.getRandomBytes(32), (b) => b.toString(16).padStart(2, '0')).join('');
    const digest = await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, verifier, {
      encoding: Crypto.CryptoEncoding.BASE64,
    });
    const challenge = digest.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    const redirect = Linking.createURL('auth');
    const result = await WebBrowser.openAuthSessionAsync(await start(redirect, challenge), redirect);
    if (result.type !== 'success') return null;
    const params = Linking.parse(result.url).queryParams ?? {};
    const one = (key: string) => (typeof params[key] === 'string' ? (params[key] as string) : null);
    return { one, verifier };
  }, []);

  const signIn = useCallback<SessionValue['signIn']>(
    async (input) => {
      const email = input.email.trim();
      const result = await mobileClient().logIn(email, input.password);
      if (!('secondStep' in result)) {
        await keep(result, email);
        return true;
      }
      // The account has a security key. Keys answer to the web app's address, so its page asks for the key.
      const { ticket } = result.secondStep;
      const back = await throughBrowser(
        async (redirect, challenge) => (await mobileClient().browserStep({ purpose: 'second_step', ticket, redirect, challenge })).url,
      );
      const code = back?.one('code');
      if (!back || !code) return false;
      await keep(await mobileClient().authHandoff(code, back.verifier), email);
      return true;
    },
    [keep, throughBrowser],
  );

  const signInWithBrowser = useCallback<SessionValue['signInWithBrowser']>(async () => {
    const back = await throughBrowser(
      async (redirect, challenge) => (await mobileClient().browserStep({ purpose: 'sign_in', redirect, challenge })).url,
    );
    const code = back?.one('code');
    if (!back || !code) return false;
    const session = await mobileClient().authHandoff(code, back.verifier);
    await keep(session, session.user.email);
    const linked = back.one('linked');
    if (linked === 'google' || linked === 'apple') {
      Alert.alert(
        `${linked === 'google' ? 'Google' : 'Apple'} is now how you sign in`,
        "It was joined to the account you already had. That account's password was removed and its other sessions were signed out.",
      );
    }
    return true;
  }, [keep, throughBrowser]);

  const signOut = useCallback(async () => {
    // best effort: the server forgets the token; the phone forgets it regardless
    const ending = getToken() ? client.logOut().catch(() => undefined) : Promise.resolve();
    await Promise.all([clear(null), ending]);
  }, [client, clear, getToken]);

  const deleteAccount = useCallback(async () => {
    await client.deleteAccount();
    await clear('Your account was deleted.');
  }, [client, clear]);

  const selectCompany = useCallback(async (id: string) => {
    setCompanyId(id);
    await setItem(keys.companyId, id);
  }, []);

  const refresh = useCallback(async () => {
    const current = getToken();
    if (!current) return;
    const session = await client.me();
    if (getToken() !== current) return;
    setUser(session.user);
    setCompanies(session.companies);
    setCompanyId((current) => pickCompany(session.companies, current)?.id ?? null);
  }, [client, getToken]);

  const retry = useCallback(() => {
    setStatus('loading');
    setAttempt((n) => n + 1);
  }, []);

  const company = useMemo(() => companies.find((c) => c.id === companyId) ?? null, [companies, companyId]);
  const selectedId = status === 'signedIn' ? (company?.id ?? null) : null;
  // stable while the company stays the same, so effects can depend on it
  const api = useMemo(() => (selectedId ? client.company(selectedId) : null), [client, selectedId]);

  const serverImage = useCallback((path: string) => {
    const headers: Record<string, string> = { 'x-florin-client': 'mobile' };
    const token = getToken();
    if (token) headers.authorization = `Bearer ${token}`;
    return { uri: `${SERVER_URL}/api${path}`, headers };
  }, [getToken]);

  const imageSource = useCallback((path: string) => {
    const uri = /^https?:\/\//.test(path) ? path : `${SERVER_URL.replace(/\/$/, '')}${path.startsWith('/') ? '' : '/'}${path}`;
    // only our own server gets the token
    const token = getToken();
    const ours = new URL(uri).origin === new URL(SERVER_URL).origin;
    return token && ours ? { uri, headers: { authorization: `Bearer ${token}` } } : { uri };
  }, [getToken]);

  const value = useMemo<SessionValue>(
    () => ({
      status,
      user,
      companies,
      company,
      client,
      api,
      notice,
      lastEmail,
      signIn,
      signInWithBrowser,
      signOut,
      deleteAccount,
      selectCompany,
      refresh,
      retry,
      serverImage,
      imageSource,
    }),
    [status, user, companies, company, client, api, notice, lastEmail, signIn, signInWithBrowser, signOut, deleteAccount, selectCompany, refresh, retry, serverImage, imageSource],
  );

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}
