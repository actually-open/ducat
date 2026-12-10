import {
  ApiError,
  createClient,
  type AuthProvider,
  type AuthProviderId,
  type Client,
  type CompanyClient,
  type CompanySummary,
  type Session,
  type User,
} from '@florin/shared';
import * as Crypto from 'expo-crypto';
import * as Linking from 'expo-linking';
import * as WebBrowser from 'expo-web-browser';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Alert } from 'react-native';

import { getItem, keys, removeItem, setItem } from './storage';

/** The one server this build talks to. It is set when the app is built, not chosen in the app. */
const SERVER_URL = process.env.EXPO_PUBLIC_API_URL || 'http://localhost:4000';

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

const PROVIDER_NAMES: Record<AuthProviderId, string> = { google: 'Google', apple: 'Apple' };

/** Why a sign-in with Google or Apple came back without signing anyone in. */
function socialProblem(code: string, provider: AuthProviderId): string {
  const name = PROVIDER_NAMES[provider];
  switch (code) {
    case 'email_exists':
      return `There is already an account for that email, and ${name} has not confirmed the address is yours. Sign in with your email and password.`;
    case 'no_email':
      return `${name} did not share an email address, which Ducat needs to create your account.`;
    case 'expired':
      return 'That sign-in ran out of time. Try again.';
    case 'not_configured':
      return `${name} sign-in is not set up on this server yet. Use your email instead.`;
    default:
      return `${name} could not sign you in. Try again, or use your email.`;
  }
}

/** Google and Apple, as the server offers them. Empty if it offers neither, or cannot be reached. */
export function fetchAuthProviders(): Promise<AuthProvider[]> {
  return mobileClient()
    .authProviders()
    .catch(() => []);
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
  /** Opens Ducat's passkey page in a browser sheet. Resolves false if the person closed it. */
  signInWithPasskey: () => Promise<boolean>;
  /** Opens the provider's sign-in in a browser sheet. Resolves false if the person closed it. */
  signInWithProvider: (provider: AuthProviderId) => Promise<boolean>;
  signOut: () => Promise<void>;
  selectCompany: (id: string) => Promise<void>;
  /** Re-read the user and their companies. */
  refresh: () => Promise<void>;
  /** Try again after the server could not be reached at launch. */
  retry: () => void;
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
  const token = useRef<string | null>(null);

  const clear = useCallback((why: string | null) => {
    token.current = null;
    void removeItem(keys.token);
    setUser(null);
    setCompanies([]);
    setCompanyId(null);
    setNotice(why);
    setStatus('signedOut');
  }, []);

  const client = useMemo(
    () =>
      mobileClient(
        () => token.current,
        () => {
          // a rejected sign-in attempt also answers 401; only a held token can expire
          if (token.current) clear('Your session ended. Sign in again.');
        },
      ),
    [clear],
  );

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
      if (storedEmail) setLastEmail(storedEmail);
      if (!storedToken) {
        setStatus('signedOut');
        return;
      }
      token.current = storedToken;
      try {
        const session = await mobileClient(() => storedToken).me();
        if (!cancelled) adopt(session, storedCompany);
      } catch (err) {
        if (cancelled) return;
        if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
          clear('Your session ended. Sign in again.');
        } else {
          // keep the token: the server may simply be out of reach right now
          setStatus('unreachable');
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [attempt, adopt, clear]);

  /** Keep a session the server issued for this app, and show the app. */
  const keep = useCallback(
    async (session: Session, email: string) => {
      if (!session.token) throw new Error('The server did not return a session token for this app.');
      token.current = session.token;
      setLastEmail(email);
      await Promise.all([setItem(keys.token, session.token), setItem(keys.email, email)]);
      adopt(session, await getItem(keys.companyId));
    },
    [adopt],
  );

  /**
   * Run a step in the system browser: sign-in with Google or Apple, or one of Ducat's own pages for a passkey
   * or a security key, which the app cannot talk to itself. The sheet ends on a link back into the app that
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

  const signInWithPasskey = useCallback<SessionValue['signInWithPasskey']>(async () => {
    const back = await throughBrowser(
      async (redirect, challenge) => (await mobileClient().browserStep({ purpose: 'passkey', redirect, challenge })).url,
    );
    const code = back?.one('code');
    if (!back || !code) return false;
    const session = await mobileClient().authHandoff(code, back.verifier);
    await keep(session, session.user.email);
    return true;
  }, [keep, throughBrowser]);

  const signInWithProvider = useCallback<SessionValue['signInWithProvider']>(
    async (provider) => {
      // an account with a security key is taken past Ducat's page for it on the way back; the code is the same
      const back = await throughBrowser((redirect, challenge) => mobileClient().authStartUrl(provider, { client: 'mobile', redirect, challenge }));
      if (!back) return false;
      const problem = back.one('error');
      if (problem === 'cancelled') return false;
      const code = back.one('code');
      if (problem || !code) throw new Error(socialProblem(problem ?? 'failed', provider));

      const session = await mobileClient().authHandoff(code, back.verifier);
      await keep(session, session.user.email);
      if (back.one('linked')) {
        Alert.alert(
          `${PROVIDER_NAMES[provider]} is now how you sign in`,
          "It was joined to the account you already had. That account's password was removed and its other sessions were signed out.",
        );
      }
      return true;
    },
    [keep, throughBrowser],
  );

  const signOut = useCallback(async () => {
    // best effort: the server forgets the token; the phone forgets it regardless
    const ending = token.current ? client.logOut().catch(() => undefined) : Promise.resolve();
    clear(null);
    await ending;
  }, [client, clear]);

  const selectCompany = useCallback(async (id: string) => {
    setCompanyId(id);
    await setItem(keys.companyId, id);
  }, []);

  const refresh = useCallback(async () => {
    const session = await client.me();
    setUser(session.user);
    setCompanies(session.companies);
    setCompanyId((current) => pickCompany(session.companies, current)?.id ?? null);
  }, [client]);

  const retry = useCallback(() => {
    setStatus('loading');
    setAttempt((n) => n + 1);
  }, []);

  const company = useMemo(() => companies.find((c) => c.id === companyId) ?? null, [companies, companyId]);
  const selectedId = status === 'signedIn' ? (company?.id ?? null) : null;
  // stable while the company stays the same, so effects can depend on it
  const api = useMemo(() => (selectedId ? client.company(selectedId) : null), [client, selectedId]);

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
      signInWithPasskey,
      signInWithProvider,
      signOut,
      selectCompany,
      refresh,
      retry,
    }),
    [status, user, companies, company, client, api, notice, lastEmail, signIn, signInWithPasskey, signInWithProvider, signOut, selectCompany, refresh, retry],
  );

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}
