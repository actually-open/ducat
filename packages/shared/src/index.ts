/**
 * The typed client for the Ducat API, shared by the web and mobile apps.
 * Its types are copied from the core package by scripts/sync-types.mjs, so
 * no server code reaches a client's bundle or type check.
 */
import type {
  AmortizationSchedule,
  CryptoLedgerAccount,
  CryptoTransactionView,
  AccountDeletionCompany,
  Account,
  AccountPlacement,
  StoredFile,
  AccountType,
  AuditEvent,
  BookHistory,
  HistoryChange,
  UndoPreview,
  BulkChangeFilter,
  BulkChangeResult,
  ChangeSetImpact,
  RestorePreview,
  SavePoint,
  Schedule,
  ScheduleChannel,
  ScheduleRun,
  BalanceCheck,
  BalanceSheet,
  CashSummary,
  DailyRevenue,
  CategorizeResult,
  SimilarWaiting,
  RuleOffer,
  ReviewGroup,
  CloseStep,
  CompanyAbout,
  Invite,
  InvitePreview,
  Member,
  Role,
  CompanySettings,
  CompanySummary,
  Connection,
  SourceAccount,
  Entry,
  FlorinEvent,
  LedgerAccount,
  LinkSettings,
  MessagingLink,
  Period,
  PeriodStatus,
  ProfitAndLoss,
  Proposal,
  Reconciliation,
  ReconcileAccount,
  ReconcilePreview,
  TrackingCategory,
  TrackingKind,
  ProposalStatus,
  ProviderId,
  Rule,
  RuleActions,
  RuleConditions,
  Scope,
  SourceTransaction,
  Vendor,
  View,
  ViewSummary,
  ChartData,
  Problem,
  FixRun,
  ModelProvider,
  ModelSettings,
  PlanStatus,
  SupportCompany,
  SyncAllOutcome,
  SyncOutcome,
  WalletDeletion,
  TransferCandidate,
  TrialBalance,
  TxnStatus,
  QbStatus,
  MigrationRequest,
  QbSuggestions,
  QbDecision,
  QbMapping,
  QbReview,
  QbRun,
  TaxAdjustment,
  TaxAnswers,
  TaxDetails,
  TaxFigures,
  TaxOwner,
  TaxRdCost,
  TaxRdEstimate,
  TaxRdKind,
  TaxRdProject,
  TaxReview,
  TaxSignature,
  TaxReturnView,
  TaxYearView,
  User,
} from './types';

export type * from './types';
export * from './home-charts';
export * from './crypto';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export interface ClientOptions {
  /** '' for same-origin (the web app behind its proxy), or 'http://host:4000' for mobile. */
  baseUrl?: string;
  /** Bearer token for the mobile app. The web app uses its session cookie instead. */
  getToken?: () => string | null | undefined;
  /** Sent as x-florin-client so the ledger records which surface acted. */
  client?: 'web' | 'mobile';
  onUnauthorized?: () => void;
  fetch?: typeof fetch;
}

/** A frozen tax package as it is downloaded: the figures the professional copies into their own software. */
export interface TaxPackageFile {
  version: number;
  hash: string;
  createdAt: string;
  review: TaxReview | null;
  signature: TaxSignature | null;
  snapshot: {
    year: number;
    company: TaxDetails & { einLast4: string | null };
    owners: TaxOwner[];
    answers: TaxAnswers;
    figures: TaxFigures;
    attention: string[];
    trialBalance: { code: string; name: string; type: AccountType; amount: number; opening: number; line: string | null }[];
    adjustments: Pick<TaxAdjustment, 'id' | 'label' | 'amount' | 'reason' | 'status' | 'automatic'>[];
    rd: { projects: Omit<TaxRdProject, 'decidedBy'>[]; costs: TaxRdCost[]; estimate: TaxRdEstimate } | null;
    returns: Pick<TaxReturnView, 'key' | 'form' | 'jurisdiction' | 'handling' | 'confirmed' | 'answers' | 'tax' | 'amountDue'>[];
  };
}

export interface Session {
  user: User;
  companies: CompanySummary[];
  /** The address still waiting for its confirmation link, when the server sends them. */
  confirmEmail?: string;
  /** Only returned to the mobile app. */
  token?: string;
}

/** The password was right, but the account has a security key or an authenticator app: the sign-in waits for it. */
export interface SecondStep {
  secondStep: { ticket: string };
}

/**
 * How a passkey sign-in or a second step ends: signed in here (with the page a web sign-in was headed for),
 * or, when the phone app sent the browser, the link that takes the finished sign-in back into the app.
 */
export type StepResult = (Session & { next?: string; linked?: string }) | { redirect: string };

export type AccountKeyKind = 'passkey' | 'security_key';

/** A passkey or security key on the signed-in person's account. */
export interface AccountKey {
  id: string;
  kind: AccountKeyKind;
  name: string;
  /** Synced by the person's password manager or platform, so it survives a lost device. */
  backedUp: boolean;
  createdAt: string;
  lastUsedAt: string | null;
}

export interface AccountSecurity {
  hasPassword: boolean;
  providers: AuthProviderId[];
  passkeys: AccountKey[];
  /** While there is one, signing in any other way than with a passkey also asks for a key. */
  securityKeys: AccountKey[];
  /** Authenticator apps (six-digit codes). Like a security key, one turns on the second step. */
  authenticators: Authenticator[];
  recoveryCodesLeft: number;
  /** Until when this session may change how its person signs in without confirming their password again. */
  confirmedUntil: string;
}

/** An authenticator app on the signed-in person's account. Its secret is never sent back. */
export interface Authenticator {
  id: string;
  name: string;
  createdAt: string;
  lastUsedAt: string | null;
}

/** WebAuthn options, passed to the browser as they came. */
export type KeyOptions = Record<string, unknown>;

export type AuthProviderId = 'google' | 'apple';

export interface AuthProvider {
  id: AuthProviderId;
  name: string;
  /** False until the server has been given this provider's keys. */
  enabled: boolean;
}

export interface Company {
  id: string;
  name: string;
  baseCurrency: string;
  fiscalYearStartMonth: number;
  reportingBasis: string;
  postingPolicy: 'review_all' | 'auto_confident' | 'auto_all';
  website: string | null;
  /** The icon found on the company's website, as a data URL; null when there is none. */
  icon: string | null;
  /** What the company does, read off its website or written by its owner; it steers the categorizer. */
  about: CompanyAbout | null;
  /** IANA time zone for rendering times across web, mobile, messages, and scheduled jobs; null when unset. */
  timeZone: string | null;
  settings: CompanySettings;
  /** The books are final through this date; null when nothing is closed. */
  closedThrough: string | null;
  /** Whether Ducat's customer service may look at these books. Off, nobody outside the company can, staff included. */
  supportAccess: boolean;
  role: 'owner' | 'accountant' | 'viewer';
  /** Set when the person looking is from customer service, not a member: they can read and change nothing. */
  support?: boolean;
  counts: Record<TxnStatus, number> & { openProposals: number };
  /** What the company pays for. */
  plan: PlanStatus;
  /** What this server is set up to do and the plan allows: Claude for categorizing, Ask Ducat, one more live connection, and iMessage. */
  features: { claude: boolean; ask: boolean; banks: boolean; messaging: boolean; telegram: boolean };
}

/** AI integrations: the company's own provider, key and model, as the apps see them. */
export interface CompanyModelSettings extends ModelSettings {
  /** The model each provider runs when none is named. */
  defaultModels: Record<ModelProvider, string> | null;
  /** Whether the server has a key of its own for companies that bring none. */
  serverHasKey: boolean;
}

export interface CategorizeBody {
  accountId?: string;
  /** Amounts in minor units; must add up to the transaction. */
  splits?: { accountId: string; amount: number; memo?: string | null; classId?: string | null; departmentId?: string | null }[];
  contactName?: string | null;
  memo?: string | null;
  tags?: string[];
  /** A class and a department for the category side, for a company that keeps them. */
  classId?: string | null;
  departmentId?: string | null;
  /** For a transaction in a closed month: post the correction on this date in an open month. */
  postOn?: string | null;
}

export interface AmortizeBody {
  /** The expense account each month goes to. */
  expenseAccountId: string;
  months: number;
  /** Any day in the first month it covers. */
  startDate: string;
  /** Leave out for the company's Prepaid Expenses account. */
  prepaidAccountId?: string | null;
  memo?: string | null;
  contactName?: string | null;
}

export interface EntryBody {
  date: string;
  memo: string;
  idempotencyKey?: string;
  lines: {
    accountId: string;
    debit?: number;
    credit?: number;
    contactName?: string | null;
    memo?: string | null;
    classId?: string | null;
    departmentId?: string | null;
  }[];
}

export interface RuleBody {
  name: string;
  priority?: number;
  conditions: RuleConditions;
  actions: RuleActions;
}

/** What a new or changed rule did to the transactions already waiting in review. */
export interface RuleApplied {
  applied: { suggested: number; posted: number };
}

export interface EntryDetail extends Entry {
  history: AuditEvent[];
  transactions: SourceTransaction[];
}

/** How a bank or payment source is connected, for rendering the connect form. */
/** What a CSV import did: rows taken in, rows already seen, and how they were categorized. */
export interface CsvImportOutcome extends CategorizeResult {
  sourceAccountId: string;
  imported: number;
  duplicates: number;
  parsedByAi?: boolean;
}

export interface ProviderInfo {
  id: ProviderId;
  name: string;
  description: string;
  /** instant: no input. credentials: show `fields`. plaid_link: open Plaid Link in the browser. */
  flow: 'instant' | 'credentials' | 'plaid_link';
  /** optional: may be left empty; every other field must be filled in. */
  fields: { key: string; label: string; secret: boolean; placeholder?: string; help?: string; optional?: boolean; multiline?: boolean }[];
  /** False when the server is missing what this provider needs; show `note`. */
  available: boolean;
  note?: string;
  /** For wallets: the chains, each shown as a choice of its own. */
  networks?: { id: string; name: string; available: boolean; note?: string }[];
  /** For an API key: the addresses Ducat calls from, for a provider that lets a key be limited to some. */
  allowIps?: string[];
  /** What the key must be allowed to do, as the provider names each; a key without all of them is refused. */
  permissions?: { scope: string; label: string }[];
}

export interface ApiToken {
  id: string;
  /** 'api_token' was created in Settings; 'oauth_access' was granted to a client such as Claude. */
  kind: string;
  name: string | null;
  clientName: string | null;
  scopes: string[];
  lastUsedAt: string | null;
  createdAt: string;
}

type Query = Record<string, string | number | boolean | undefined | null>;

export function createClient(options: ClientOptions = {}) {
  const base = (options.baseUrl ?? '').replace(/\/$/, '');
  const doFetch = options.fetch ?? fetch;

  async function request<T>(method: string, path: string, opts: { query?: Query; body?: unknown; file?: { blob: Blob; name: string } } = {}): Promise<T> {
    const qs = Object.entries(opts.query ?? {})
      .filter(([, v]) => v !== undefined && v !== null && v !== '')
      .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
      .join('&');
    const headers: Record<string, string> = {};
    if (opts.body !== undefined) headers['content-type'] = 'application/json';
    // a file goes as the body itself, with its name beside it
    if (opts.file) {
      headers['content-type'] = opts.file.blob.type || 'application/octet-stream';
      headers['x-file-name'] = encodeURIComponent(opts.file.name);
    }
    if (options.client) headers['x-florin-client'] = options.client;
    const token = options.getToken?.();
    const onUnauthorized = options.onUnauthorized;
    if (token) headers.authorization = `Bearer ${token}`;
    const response = await doFetch(`${base}/api${path}${qs ? `?${qs}` : ''}`, {
      method,
      headers,
      // the phone app signs in with a token only; cookies are for the web app's session
      credentials: token || options.client === 'mobile' ? 'omit' : 'include',
      body: opts.file ? opts.file.blob : opts.body === undefined ? undefined : JSON.stringify(opts.body),
    });
    if (response.status === 204) return undefined as T;
    const data = await response.json().catch(() => null);
    if (!response.ok) {
      // An old request must not sign out the next person on a shared device.
      if (response.status === 401 && token === options.getToken?.() && onUnauthorized === options.onUnauthorized) {
        onUnauthorized?.();
      }
      throw new ApiError(
        response.status,
        data?.error?.code ?? 'error',
        data?.error?.message ?? `Request failed (${response.status}).`,
      );
    }
    return data as T;
  }

  const get = <T>(path: string, query?: Query) => request<T>('GET', path, { query });
  const post = <T>(path: string, body: unknown = {}) => request<T>('POST', path, { body });
  const patch = <T>(path: string, body: unknown) => request<T>('PATCH', path, { body });
  const put = <T>(path: string, body: unknown) => request<T>('PUT', path, { body });
  const del = (path: string) => request<void>('DELETE', path);

  return {
    baseUrl: base,
    /** `turnstile` is the token the web pages get from Cloudflare Turnstile; the phone app sends none. */
    signUp: (input: { email: string; name: string; password: string; companyName?: string; turnstile?: string }) =>
      post<Session>('/auth/signup', input),
    /** What the sign-in pages need before anyone is signed in: Turnstile's public key, or null when it is not used. */
    authSettings: () => get<{ turnstileSiteKey: string | null }>('/auth/settings'),
    /** A session, or `secondStep` when the account has a security key or an authenticator app. */
    logIn: (email: string, password: string, turnstile?: string) => post<Session | SecondStep>('/auth/login', { email, password, turnstile }),
    /** Begin signing in with a passkey. The phone app's sign-in comes with a ticket; the web app's is given one. */
    secondStepOptions: (ticket: string) =>
      post<{ options: KeyOptions; securityKey: boolean; authenticator: boolean; recoveryCodes: boolean; toApp: boolean }>(
        '/auth/second-step/options',
        { ticket },
      ),
    secondStepVerify: (ticket: string, response: unknown) => post<StepResult>('/auth/second-step/verify', { ticket, response }),
    secondStepTotp: (ticket: string, code: string) => post<StepResult>('/auth/second-step/totp', { ticket, code }),
    secondStepRecovery: (ticket: string, code: string) => post<StepResult>('/auth/second-step/recovery', { ticket, code }),
    /** The phone app asks which web page to open in the system browser for a step it cannot do itself. */
    browserStep: (input: { purpose: 'sign_in' | 'second_step'; ticket?: string; redirect: string; challenge: string }) =>
      post<{ url: string }>('/auth/browser-step', input),
    /** From the web app, signed in: the link back into the phone app that started a sign-in, with its code. */
    appHandoff: (redirect: string, challenge: string, linked?: AuthProviderId) =>
      post<{ redirect: string }>('/auth/app-handoff', { redirect, challenge, ...(linked ? { linked } : {}) }),
    accountSecurity: () => get<AccountSecurity>('/account/security'),
    keyOptions: (kind: AccountKeyKind) => post<{ ticket: string; options: KeyOptions }>('/account/keys/options', { kind }),
    /** `recoveryCodes` come once, with the first security key. */
    addKey: (ticket: string, name: string, response: unknown) =>
      post<{ credential: AccountKey; recoveryCodes?: string[] }>('/account/keys', { ticket, name, response }),
    renameKey: (id: string, name: string) => patch<void>(`/account/keys/${id}`, { name }),
    removeKey: (id: string) => request<{ secondStepEnded: boolean }>('DELETE', `/account/keys/${id}`),
    /** A new secret for an authenticator app to scan: `uri` is what its QR code holds. */
    authenticatorOptions: () => post<{ ticket: string; secret: string; uri: string }>('/account/authenticators/options'),
    /** `recoveryCodes` come once, with the first second step. */
    addAuthenticator: (ticket: string, name: string, code: string) =>
      post<{ authenticator: Authenticator; recoveryCodes?: string[] }>('/account/authenticators', { ticket, name, code }),
    renameAuthenticator: (id: string, name: string) => patch<void>(`/account/authenticators/${id}`, { name }),
    removeAuthenticator: (id: string) => request<{ secondStepEnded: boolean }>('DELETE', `/account/authenticators/${id}`),
    /** A new set; the old codes stop working. */
    newRecoveryCodes: () => post<{ codes: string[] }>('/account/recovery-codes').then((r) => r.codes),
    logOut: () => post<void>('/auth/logout'),
    confirmPassword: (password: string) => post<{ confirmedUntil: string }>('/account/confirm', { password }),
    /** Google and Apple; `enabled` is false until the server has that provider's keys. */
    authProviders: () => get<{ providers: AuthProvider[] }>('/auth/providers').then((r) => r.providers),
    /** Where a browser goes to begin signing in with a provider. */
    authStartUrl: (provider: AuthProviderId, query: { next?: string; client?: 'mobile'; redirect?: string; challenge?: string } = {}) => {
      const qs = Object.entries(query)
        .filter(([, v]) => v)
        .map(([k, v]) => `${k}=${encodeURIComponent(String(v))}`)
        .join('&');
      return `${base}/api/auth/${provider}/start${qs ? `?${qs}` : ''}`;
    },
    /** The phone app swaps the code its sign-in redirect carried for a session. */
    authHandoff: (code: string, verifier: string) => post<Session>('/auth/handoff', { code, verifier }),
    me: () => get<Session>('/me'),
    /** Open a confirmation link: the token after #token= in the email. Needs no session. */
    confirmEmail: (token: string) => post<{ email: string }>('/auth/email/confirm', { token }),
    /** Email a link to set a new password. Answers the same whether or not the address has an account. */
    forgotPassword: (email: string) => post<{ sent: boolean }>('/auth/password/forgot', { email }),
    /** Open a reset link with the new password: the token after #token= in the email. Ends every session. */
    resetPassword: (token: string, password: string) => post<{ email: string }>('/auth/password/reset', { token, password }),
    /** Send the signed-in person a fresh confirmation link. */
    sendConfirmation: () => post<{ sent: boolean; email: string }>('/account/email/send'),
    /** Change the name shown for the signed-in person. */
    renameMe: (name: string) => patch<User>('/account', { name }),
    /** A profile picture: PNG, JPEG, WebP or GIF, up to 5 MB. */
    uploadAvatar: (blob: Blob, name: string) => request<{ avatarUrl: string }>('PUT', '/account/avatar', { file: { blob, name } }),
    removeAvatar: () => del('/account/avatar'),
    /** What deleting the signed-in person's account would do: the companies deleted with it, and those only left. */
    accountDeletion: () => get<AccountDeletionCompany[]>('/account/deletion'),
    /** Delete the signed-in person's account for good, and every company they alone own. Ends every session. */
    deleteAccount: () => request<void>('DELETE', '/account', { body: { confirm: 'delete' } }),
    /** With a website, the server looks for its icon and sets it on the company. */
    /** For a super user: the companies that allow customer service to see their books. */
    supportCompanies: (q?: string) => get<SupportCompany[]>(`/support/companies${q ? `?q=${encodeURIComponent(q)}` : ''}`),
    createCompany: (name: string, website?: string) => post<CompanySummary>('/companies', { name, ...(website ? { website } : {}) }),

    /** Invitation links: what one offers, and joining the company it is for. */
    invites: {
      preview: (token: string) => get<InvitePreview>(`/invites/${encodeURIComponent(token)}`),
      accept: (token: string) => post<CompanySummary>(`/invites/${encodeURIComponent(token)}/accept`),
    },

    /** OAuth consent for MCP clients such as Claude. */
    oauth: {
      request: (query: { client_id: string; redirect_uri: string; scope?: string }) =>
        get<{ clientName: string; redirectHost: string; requestedScopes: Scope[]; companies: CompanySummary[] }>(
          '/oauth/request',
          query,
        ),
      decide: (input: {
        clientId: string;
        redirectUri: string;
        codeChallenge: string;
        state?: string;
        resource?: string;
        approve: boolean;
        companyId?: string;
        scopes?: Scope[];
      }) => post<{ redirectTo: string }>('/oauth/approve', input),
    },

    /** Everything scoped to one company. */
    company(companyId: string) {
      const c = `/c/${companyId}`;
      return {
        id: companyId,
        /** Names this client in a cache key: two clients for one company read the same data. */
        cacheKey: `company:${companyId}`,
        get: () => get<Company>(`${c}/company`),
        update: (body: {
          name?: string;
          /** Null clears it. A new one makes the server look for its icon again, and read what the business does. */
          website?: string | null;
          /** What the business does, in the owner's words. Null or empty clears it. */
          about?: string | null;
          postingPolicy?: Company['postingPolicy'];
          fiscalYearStartMonth?: number;
          timeZone?: string | null;
          supportAccess?: boolean;
          settings?: CompanySettings;
        }) => patch<Company>(`${c}/company`, body),
        /** Who has access to these books, and (for an owner) who has been invited. */
        members: () => get<{ members: Member[]; invites: Invite[] }>(`${c}/members`),
        /** Invite someone by email. The link is in this answer only; Ducat does not send it. */
        invite: (body: { email: string; role: Role }) => post<{ invite: Invite; url: string }>(`${c}/invites`, body),
        revokeInvite: (id: string) => del(`${c}/invites/${id}`),
        setMemberRole: (userId: string, role: Role) => patch<{ members: Member[]; invites: Invite[] }>(`${c}/members/${userId}`, { role }),
        /** An owner removes someone; anyone can remove themselves to leave. */
        removeMember: (userId: string) => del(`${c}/members/${userId}`),
        /** Read the company's website again and rewrite what is known about the business. Takes a few seconds. */
        researchCompany: () => post<Company>(`${c}/company/research`),
        /** Owners only: the Stripe page to start a plan, or to confirm a change to it. */
        checkout: (plan: 'pro' | 'verified') => post<{ url: string }>(`${c}/billing/checkout`, { plan }),
        /** Owners only: the Stripe page for the card, the invoices and cancelling; with `cancel`, straight to ending the plan. */
        billingPortal: (opts: { cancel?: boolean } = {}) => post<{ url: string }>(`${c}/billing/portal`, opts),
        /** Back from Stripe: the company, on the plan it pays for now. */
        refreshPlan: () => post<Company>(`${c}/billing/refresh`),
        /** The company's own AI integration: provider, whether there is a key (never the key), and the model. */
        modelSettings: () => get<CompanyModelSettings>(`${c}/company/model`),
        /** Owners only. A new key is checked with its provider first; `key: null` removes the integration. Left out, a field stays. */
        setModelSettings: (body: { provider?: ModelProvider; key?: string | null; model?: string | null }) => put<CompanyModelSettings>(`${c}/company/model`, body),

        accounts: (query: { asOf?: string; includeInactive?: boolean } = {}) => get<Account[]>(`${c}/accounts`, query),
        createAccount: (body: {
          code: string;
          name: string;
          type: AccountType;
          subtype?: string | null;
          parentId?: string | null;
          description?: string | null;
        }) => post<Account>(`${c}/accounts`, body),
        /** Where an account with this name would go in the chart; null when there is no model to ask. Takes a few seconds. */
        suggestAccount: (body: { name: string }) => post<{ suggestion: AccountPlacement | null }>(`${c}/accounts/suggest`, body),
        updateAccount: (id: string, body: { name?: string; description?: string | null; isActive?: boolean }) =>
          patch<Account>(`${c}/accounts/${id}`, body),

        transactions: (
          query: {
            /** Comma-separated statuses, e.g. 'needs_review,proposed'. */
            status?: string;
            text?: string;
            from?: string;
            to?: string;
            sourceAccountId?: string;
            /** The text a rule looks for, matched as a rule matches it. */
            ruleText?: string;
            direction?: 'in' | 'out';
            /** In minor units, against the size of the amount either way. */
            minAmount?: number;
            maxAmount?: number;
            limit?: number;
            offset?: number;
          } = {},
        ) => get<{ transactions: SourceTransaction[]; total: number }>(`${c}/transactions`, query),
        transaction: (id: string) => get<SourceTransaction>(`${c}/transactions/${id}`),
        /** A view the assistant wrote for an answer. */
        view: (id: string) => get<View>(`${c}/views/${id}`),
        chart: (id: string) => get<{ id: string; spec: ChartData }>(`${c}/charts/${id}`),
        /** What is wrong with the books now. */
        checks: () => get<{ problems: Problem[] }>(`${c}/checks`),
        /** Fix the books: returns at once with the run, which says when it is done. */
        /** With a month, only what is dated through it: the pass before closing it. */
        startFix: (month?: string) => post<FixRun>(`${c}/fix-runs`, month ? { month } : {}),
        fixRuns: () => get<{ runs: FixRun[] }>(`${c}/fix-runs`),
        fixRun: (id: string) => get<FixRun>(`${c}/fix-runs/${id}`),
        /** Every view the assistant made for the company, newest first. */
        views: () => get<{ views: ViewSummary[] }>(`${c}/views`),
        /** Delete a view; its link stops opening and its preview is no longer served. */
        deleteView: (id: string) => del(`${c}/views/${id}`),
        /** `similar` lists other waiting transactions from the same merchant that now suggest this category. */
        categorize: (id: string, body: CategorizeBody) =>
          post<SourceTransaction & { similar: SimilarWaiting | null; rule: RuleOffer | null }>(`${c}/transactions/${id}/categorize`, body),
        /** Put many transactions in one category: waiting ones are posted, posted ones recategorized. */
        reviewGroups: () => get<ReviewGroup[]>(`${c}/transactions/groups`),
        /** Post up to a few hundred of a group; call again while `remaining` is not zero and something was posted. */
        categorizeGroup: (body: { text: string; direction: 'in' | 'out'; accountId: string; makeRule?: boolean }) =>
          post<{ posted: number; skipped: { id: string; reason: string }[]; remaining: number; ruleId: string | null }>(
            `${c}/transactions/groups/categorize`,
            body,
          ),
        categorizeMany: (ids: string[], accountId: string) =>
          post<{ posted: string[]; recategorized: string[]; skipped: { id: string; reason: string }[]; rule?: RuleOffer | null }>(
            `${c}/transactions/categorize-many`,
            { ids, accountId },
          ),
        recategorize: (id: string, body: CategorizeBody) =>
          post<SourceTransaction & { rule?: RuleOffer | null }>(`${c}/transactions/${id}/recategorize`, body),
        /** Spread a payment over months: it waits in a prepaid asset and moves into the expense a month at a time. */
        amortize: (id: string, body: AmortizeBody) => post<AmortizationSchedule>(`${c}/transactions/${id}/amortize`, body),
        /** The schedule spreading a transaction, or null. */
        amortization: (id: string) => get<AmortizationSchedule | null>(`${c}/transactions/${id}/amortization`),
        /** Take the monthly entries back out and book the payment straight to its expense. */
        undoAmortization: (scheduleId: string) => post<SourceTransaction>(`${c}/amortizations/${scheduleId}/undo`),
        exclude: (id: string, reason = '') => post<SourceTransaction>(`${c}/transactions/${id}/exclude`, { reason }),
        restore: (id: string) => post<SourceTransaction>(`${c}/transactions/${id}/restore`),
        /** Say which blockchain a transaction happened on and its hash. Leave both empty to clear it. */
        setOnchain: (id: string, body: { network?: string | null; hash?: string | null }) =>
          put<SourceTransaction>(`${c}/transactions/${id}/onchain`, body),
        /** The networks with a known block explorer, for a picker. Other names are accepted as typed. */
        onchainNetworks: () => get<{ id: string; name: string }[]>(`${c}/onchain/networks`),
        acceptSuggestions: (ids: string[]) =>
          post<{
            accepted: string[];
            skipped: { id: string; reason: string }[];
            /** When one category suggestion was accepted: the entry it posted, and what else waits from that merchant. */
            entryId: string | null;
            similar: SimilarWaiting | null;
            rule: RuleOffer | null;
          }>(
            `${c}/transactions/accept-suggestions`,
            { ids },
          ),
        /** Re-run rules, history and the model over everything waiting for review. */
        runCategorizer: () =>
          post<CategorizeResult & { suggested: number; modelConfigured: boolean }>(`${c}/categorize`),
        transferCandidates: () => get<TransferCandidate[]>(`${c}/transfers/candidates`),
        matchTransfer: (a: string, b: string) => post<unknown>(`${c}/transfers/match`, { a, b }),

        entries: (
          query: {
            from?: string;
            to?: string;
            text?: string;
            accountId?: string;
            contactId?: string;
            tag?: string;
            actorKind?: string;
            sourceType?: string;
            limit?: number;
            offset?: number;
          } = {},
        ) => get<{ entries: Entry[]; total: number }>(`${c}/entries`, query),
        entry: (id: string) => get<EntryDetail>(`${c}/entries/${id}`),
        postEntry: (body: EntryBody) => post<Entry>(`${c}/entries`, body),
        reverseEntry: (id: string, body: { date?: string; memo?: string } = {}) =>
          post<Entry>(`${c}/entries/${id}/reverse`, body),
        contacts: () => get<{ id: string; name: string; kind: string; entryCount: number }[]>(`${c}/contacts`),
        vendors: () => get<{ vendors: Vendor[] }>(`${c}/vendors`),
        uploadVendorLogo: (vendorId: string, blob: Blob, name: string) =>
          request<{ logoUrl: string }>('PUT', `${c}/vendors/${vendorId}/logo`, { file: { blob, name } }),
        removeVendorLogo: (vendorId: string) => del(`${c}/vendors/${vendorId}/logo`),
        mergeVendors: (body: { keepId: string; mergeIds: string[] }) => post<{ merged: number }>(`${c}/vendors/merge`, body),
        audit: (query: { objectType?: string; objectId?: string; limit?: number } = {}) =>
          get<AuditEvent[]>(`${c}/audit`, query),

        proposals: (query: { status?: ProposalStatus; changeSet?: string; limit?: number } = {}) =>
          get<Proposal[]>(`${c}/proposals`, query),
        proposal: (id: string) => get<Proposal>(`${c}/proposals/${id}`),
        approveProposal: (id: string, comment?: string) => post<Proposal>(`${c}/proposals/${id}/approve`, { comment }),
        rejectProposal: (id: string, comment?: string) => post<Proposal>(`${c}/proposals/${id}/reject`, { comment }),
        commentOnProposal: (id: string, body: string) => post<Proposal>(`${c}/proposals/${id}/comments`, { body }),
        changeSets: () => get<{ changeSet: string; open: number }[]>(`${c}/change-sets`),
        approveChangeSet: (changeSet: string) => post<Proposal[]>(`${c}/change-sets/approve`, { changeSet }),
        rejectChangeSet: (changeSet: string, comment?: string) => post<{ rejected: number }>(`${c}/change-sets/reject`, { changeSet, comment }),
        changeSetImpact: (changeSet: string) => get<ChangeSetImpact>(`${c}/change-sets/impact`, { changeSet }),
        proposeBulkChange: (body: { changeSet: string; reasoning?: string; filter: BulkChangeFilter; change: { accountId?: string; vendor?: string } }) =>
          post<BulkChangeResult>(`${c}/change-sets/bulk`, body),

        history: (query: { before?: string; limit?: number } = {}) => get<BookHistory>(`${c}/history`, query),
        historyChanges: (key: string) => get<HistoryChange[]>(`${c}/history/changes/${key}`),
        previewUndo: (key: string, only?: string[]) => post<UndoPreview>(`${c}/history/changes/${key}/preview`, { only }),
        undoChange: (key: string, revision: string, only?: string[]) => post<UndoPreview>(`${c}/history/changes/${key}/undo`, { revision, only }),
        createSavePoint: (name: string) => post<SavePoint>(`${c}/history/save-points`, { name }),
        previewRestore: (point: string) => get<RestorePreview>(`${c}/history/restore`, { point }),
        restoreBooks: (point: string, revision: string) => post<RestorePreview>(`${c}/history/restore`, { point, revision }),

        rules: () => get<Rule[]>(`${c}/rules`),
        createRule: (body: RuleBody) => post<Rule & RuleApplied>(`${c}/rules`, body),
        previewRule: (conditions: RuleConditions) =>
          post<{ matchCount: number; sample: { id: string; date: string; description: string; amount: number }[] }>(
            `${c}/rules/preview`,
            conditions,
          ),
        updateRule: (id: string, body: Partial<RuleBody> & { isActive?: boolean }) =>
          patch<Rule & RuleApplied>(`${c}/rules/${id}`, body),
        deleteRule: (id: string) => del(`${c}/rules/${id}`),

        reports: {
          /** classId and departmentId take an id, or 'none' for lines without one; `by` splits the columns. */
          profitAndLoss: (
            query: {
              from?: string;
              to?: string;
              byMonth?: boolean;
              by?: 'class' | 'department';
              classId?: string;
              departmentId?: string;
              compare?: 'previous_period' | 'previous_year';
            } = {},
          ) => get<ProfitAndLoss>(`${c}/reports/profit-and-loss`, query),
          balanceSheet: (query: { asOf?: string } = {}) => get<BalanceSheet>(`${c}/reports/balance-sheet`, query),
          trialBalance: (query: { asOf?: string } = {}) => get<TrialBalance>(`${c}/reports/trial-balance`, query),
          generalLedger: (query: { from?: string; to?: string; accountId?: string } = {}) =>
            get<{ from: string; to: string; accounts: LedgerAccount[] }>(`${c}/reports/general-ledger`, query),
          cash: (query: { asOf?: string } = {}) => get<CashSummary>(`${c}/reports/cash`, query),
          spendByVendor: (query: { from?: string; to?: string; limit?: number } = {}) =>
            get<{ contactId: string; name: string; total: number; count: number }[]>(
              `${c}/reports/spend-by-vendor`,
              query,
            ),
          revenueByDay: (query: { from?: string; to?: string } = {}) =>
            get<DailyRevenue>(`${c}/reports/revenue-by-day`, query),
        },

        periods: () => get<Period[]>(`${c}/periods`),
        /** month is 'YYYY-MM'. Owners and accountants, signed in. */
        setPeriod: (month: string, status: PeriodStatus) => post<Period>(`${c}/periods/${month}`, { status }),
        /** Close the books through a month: it and every open month before it. Signed-in admins. */
        closeThrough: (month: string, note?: string) => post<Period[]>(`${c}/periods/${month}/close`, note ? { note } : {}),
        /** Reopen a closed month and every closed month after it. */
        reopenPeriod: (month: string, reason: string) => post<Period[]>(`${c}/periods/${month}/reopen`, { reason }),
        closeStatus: (month: string) =>
          get<{ month: string; status: PeriodStatus; closedThrough: string | null; steps: CloseStep[]; reconcileNeeded: string[] }>(`${c}/close/${month}`),

        /** Each bank and card account with its latest statement sign-off. */
        reconcileAccounts: () => get<ReconcileAccount[]>(`${c}/reconciliations/accounts`),
        reconciliations: (accountId?: string) => get<Reconciliation[]>(`${c}/reconciliations`, { accountId }),
        /** What the ledger says through a statement date, before the statement's balance is entered. */
        reconcilePreview: (accountId: string, statementDate: string) =>
          get<ReconcilePreview>(`${c}/reconciliations/preview`, { accountId, statementDate }),
        /** Sign an account off against its statement; balance in minor units. A gap needs a note. Signed-in people. */
        saveReconciliation: (body: { accountId: string; statementDate: string; statementBalance: number; note?: string | null }) =>
          post<Reconciliation>(`${c}/reconciliations`, body),
        deleteReconciliation: (id: string) => del(`${c}/reconciliations/${id}`),

        /** Classes and departments. None until someone adds one. */
        tracking: (includeInactive = false) => get<TrackingCategory[]>(`${c}/tracking`, includeInactive ? { includeInactive: true } : {}),
        createTracking: (kind: TrackingKind, name: string) => post<TrackingCategory>(`${c}/tracking`, { kind, name }),
        updateTracking: (id: string, changes: { name?: string; isActive?: boolean }) => patch<TrackingCategory>(`${c}/tracking/${id}`, changes),
        deleteTracking: (id: string) => del(`${c}/tracking/${id}`),

        connections: () =>
          get<{
            providers: ProviderId[];
            providerInfo: ProviderInfo[];
            connections: Connection[];
            balances: BalanceCheck[];
          }>(`${c}/connections`),
        /** For provider.flow === 'plaid_link': open Plaid Link with this, then connect('plaid', { publicToken }). */
        plaidLinkToken: (connectionId?: string) =>
          post<{ linkToken: string }>(`${c}/plaid/link-token`, connectionId ? { connectionId } : undefined),
        /**
         * Plaid Link hosted by Plaid, for an app without Plaid's SDK: open `url` in a browser that returns to
         * redirectUri, then ask plaidHostedResult(linkToken) and connect('plaid', { publicToken }).
         */
        plaidHostedLink: (redirectUri: string, connectionId?: string) =>
          post<{ linkToken: string; url: string }>(`${c}/plaid/hosted-link`, { redirectUri, ...(connectionId ? { connectionId } : {}) }),
        plaidHostedResult: (linkToken: string) =>
          post<{ publicToken: string | null; finished: boolean }>(`${c}/plaid/hosted-link/result`, { linkToken }),
        /**
         * Connect a connection again, keeping its accounts and transactions: with the new key for a provider
         * that takes one, or with none after Plaid Link's update mode (plaidLinkToken(connectionId)).
         */
        reconnect: (connectionId: string, credentials: Record<string, string> | null) =>
          post<Connection>(`${c}/connections/${connectionId}/reconnect`, { credentials }),
        connect: (provider: ProviderId, credentials: Record<string, string> = {}, displayName?: string) =>
          post<SyncOutcome>(`${c}/connections`, { provider, credentials, displayName }),
        sync: (connectionId: string) => post<SyncOutcome>(`${c}/connections/${connectionId}/sync`),
        syncAll: () => post<SyncAllOutcome>(`${c}/connections/sync`),
        /** A crypto wallet's Sync ledger: every transaction read again from Awaken, in batches, and booked to match. */
        syncLedger: (connectionId: string) => post<SyncOutcome>(`${c}/connections/${connectionId}/ledger-sync`),
        disconnect: (connectionId: string) => del(`${c}/connections/${connectionId}`),
        /** What deleting a crypto wallet would reverse and remove. Hand its revision to deleteWallet. */
        walletDeletion: (connectionId: string) => get<WalletDeletion>(`${c}/connections/${connectionId}/deletion`),
        deleteWallet: (connectionId: string, revision: string) => post<WalletDeletion>(`${c}/connections/${connectionId}/deletion`, { revision }),
        /** Stripe payouts the bank feed already booked as income: connecting Stripe rebooks each that matches as a transfer. */
        bookedDeposits: (provider: 'stripe' | 'shopify' | 'whop') => get<{ count: number; total: number }>(`${c}/connections/${provider}/booked-deposits`),
        renameConnection: (connectionId: string, displayName: string) =>
          patch<Connection>(`${c}/connections/${connectionId}`, { displayName }),
        /** Renames the ledger account it posts to as well. */
        renameSourceAccount: (sourceAccountId: string, name: string) =>
          patch<SourceAccount>(`${c}/source-accounts/${sourceAccountId}`, { name }),
        quickBooks: () => get<QbStatus>(`${c}/quickbooks`),
        connectQuickBooks: () => post<{ url: string }>(`${c}/quickbooks/connect`),
        disconnectQuickBooks: () => del(`${c}/quickbooks/connection`),
        /** Asks the Ducat team to do the QuickBooks import; also lets the team see the books. */
        askQuickBooksHelp: (note: string | null) => post<MigrationRequest>(`${c}/quickbooks/help`, { note }),
        /** Awaken's chart for the company's wallets, each with the Ducat account it books to. */
        cryptoAccounts: () => get<CryptoLedgerAccount[]>(`${c}/crypto/accounts`),
        /** Where one of Awaken's accounts goes, and any in `also` with it; every transaction that uses them is booked again to match. */
        mapCryptoAccount: (id: string, to: { target: 'wallet' } | { target: 'account'; accountId: string } | { target: null }, also: string[] = []) =>
          patch<{ account: CryptoLedgerAccount; booked: number; rebooked: number; waiting: number }>(`${c}/crypto/accounts/${id}`, { ...to, also }),
        /** What crypto sent to or received from outside was for; null puts it back where such money goes by default. */
        categorizeCrypto: (id: string, accountId: string | null) => patch<CryptoTransactionView>(`${c}/crypto/transactions/${id}`, { accountId }),
        /** Says two crypto transactions are one move of the company's own money; books follow once recalculated. */
        linkCrypto: (transactionIds: [string, string]) => post<CryptoTransactionView>(`${c}/crypto/links`, { transactionIds }),
        unlinkCrypto: (id: string) => request<CryptoTransactionView>('DELETE', `${c}/crypto/links/${id}`),
        /** What moved in a wallet transaction, and Awaken's lines for it. */
        cryptoTransaction: (id: string) => get<CryptoTransactionView>(`${c}/crypto/transactions/${id}`),
        scanQuickBooks: (source: { csv: string; label: string } | { from: string; to: string; connectionId: string }) =>
          post<QbRun>(`${c}/quickbooks/runs`, source),
        quickBooksRun: (id: string) => get<QbRun>(`${c}/quickbooks/runs/${id}`),
        /** A first pass at which Ducat accounts a scan's banks and `categories` are. asked: a model answered. failed: it could not. */
        suggestQuickBooksMapping: (id: string, categories: string[]) =>
          post<QbSuggestions & { asked: boolean; failed: boolean }>(`${c}/quickbooks/runs/${id}/suggest`, { categories }),
        previewQuickBooks: (id: string, mapping: QbMapping) => post<QbReview>(`${c}/quickbooks/runs/${id}/preview`, mapping),
        /** `batch` is a new uuid for this batch; sending the same one again applies it once. */
        applyQuickBooks: (id: string, batch: string, mapping: QbMapping, decisions: QbDecision[]) =>
          post<QbRun>(`${c}/quickbooks/runs/${id}/apply`, { batch, mapping, decisions }),
        undoQuickBooks: (id: string) => post<QbRun>(`${c}/quickbooks/runs/${id}/undo`, { confirm: true }),
        importCsv: (body: {
          accountName: string;
          kind?: 'checking' | 'savings' | 'credit_card';
          csv?: string;
          fileData?: string;
          mediaType?: 'application/pdf' | 'text/csv' | 'text/plain';
          fileName?: string;
        }) => post<CsvImportOutcome>(`${c}/import/csv`, body),

        /** Poll for what happened since an event id. Call with no argument first to get `latest`. */
        events: (after?: number) => get<{ latest: number; events: FlorinEvent[] }>(`${c}/events`, { after }),
        /** URL for an EventSource (web, cookie session). Each message's event name is the event type. */
        eventStreamUrl: `${base}/api${c}/events/stream`,

        tokens: () => get<{ mcpUrl: string; tokens: ApiToken[] }>(`${c}/tokens`),
        /** The token value is returned once and never again. */
        createToken: (name: string, scopes: Scope[]) =>
          post<{ id: string; token: string; mcpUrl: string }>(`${c}/tokens`, { name, scopes }),
        revokeToken: (id: string) => del(`${c}/tokens/${id}`),

        /** `textTo` is the number this person texts: the line's own, or the one their linked phone was given. */
        messaging: () =>
          get<{
            configured: boolean;
            lineNumber: string | null;
            textTo: string | null;
            telegram: { configured: boolean; username: string | null };
            links: MessagingLink[];
          }>(`${c}/messaging`),
        /** Returns a code to text to `textTo` from the phone being linked. */
        startLink: (handle?: string) =>
          post<MessagingLink & { textTo: string | null }>(`${c}/messaging/link`, { handle, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone }),
        /** A code for Telegram, and the t.me link that hands it to the bot in one tap. */
        startTelegramLink: () =>
          post<MessagingLink & { textTo: string | null; openUrl: string | null }>(`${c}/messaging/link`, { channel: 'telegram' }),
        updateLink: (id: string, settings: LinkSettings) => patch<MessagingLink>(`${c}/messaging/${id}`, settings),
        revokeLink: (id: string) => del(`${c}/messaging/${id}`),
        schedules: () => get<{ schedules: Schedule[] }>(`${c}/schedules`),
        createSchedule: (body: { name: string; prompt: string; cron: string; timeZone?: string | null; channel?: ScheduleChannel; enabled?: boolean }) =>
          post<Schedule>(`${c}/schedules`, body),
        updateSchedule: (id: string, body: { name?: string; prompt?: string; cron?: string; timeZone?: string; channel?: ScheduleChannel; enabled?: boolean }) =>
          patch<Schedule>(`${c}/schedules/${id}`, body),
        deleteSchedule: (id: string) => del(`${c}/schedules/${id}`),
        scheduleRuns: (id: string, limit = 20) => get<{ runs: ScheduleRun[] }>(`${c}/schedules/${id}/runs?limit=${limit}`),

        /** Receipts, invoices and the like on a transaction. */
        transactionFiles: (transactionId: string) => get<StoredFile[]>(`${c}/transactions/${transactionId}/files`),
        attachFile: (transactionId: string, blob: Blob, name: string) =>
          request<StoredFile>('POST', `${c}/transactions/${transactionId}/files`, { file: { blob, name } }),
        removeFile: (fileId: string) => del(`${c}/files/${fileId}`),
        /** Where a file opens: a picture or PDF in the browser, anything else as a download. */
        fileUrl: (fileId: string) => `${base}/api${c}/files/${fileId}`,

        /** Corporate tax returns. Every change answers with the whole year as it now stands. */
        taxes: {
          get: (year?: number) => get<TaxYearView>(year ? `${c}/taxes/${year}` : `${c}/taxes`),
          details: (year: number, details: Partial<TaxDetails>) => patch<TaxYearView>(`${c}/taxes/${year}/details`, details),
          answers: (year: number, answers: Partial<TaxAnswers>) => patch<TaxYearView>(`${c}/taxes/${year}/answers`, answers),
          ein: (year: number, ein: string) => put<TaxYearView>(`${c}/taxes/${year}/ein`, { ein }),
          /** The full EIN, or an owner's full tax ID. Looking is recorded. */
          reveal: (year: number, ownerId?: string) => post<{ taxId: string }>(`${c}/taxes/${year}/reveal`, { ownerId }),
          saveOwner: (year: number, owner: { name: string; title: string | null; shareBps: number; usPerson: boolean; taxId?: string }, id?: string) =>
            id ? put<TaxYearView>(`${c}/taxes/${year}/owners/${id}`, owner) : post<TaxYearView>(`${c}/taxes/${year}/owners`, owner),
          removeOwner: (year: number, id: string) => request<TaxYearView>('DELETE', `${c}/taxes/${year}/owners/${id}`),
          preparer: (year: number, preparer: { name: string; email: string } | null) => put<TaxYearView>(`${c}/taxes/${year}/preparer`, { preparer }),
          saveReturn: (year: number, key: string, input: { handling?: TaxReturnView['handling']; answers?: TaxReturnView['answers'] }) =>
            put<TaxYearView>(`${c}/taxes/${year}/returns/${key}`, input),
          filing: (
            year: number,
            key: string,
            input: { status: 'extension' | 'filed' | 'accepted' | 'rejected' | 'paid'; on: string; confirmation?: string; note?: string | null; signedForm?: boolean },
          ) => post<TaxYearView>(`${c}/taxes/${year}/returns/${key}/filing`, input),
          map: (year: number, rows: { accountId: string; line: string }[]) => put<TaxYearView>(`${c}/taxes/${year}/mappings`, { rows }),
          addAdjustment: (year: number, input: { label: string; amount: number; reason: string }) => post<TaxYearView>(`${c}/taxes/${year}/adjustments`, input),
          decideAdjustment: (year: number, id: string, input: { status: 'proposed' | 'approved' | 'declined'; amount?: number; reason?: string }) =>
            put<TaxYearView>(`${c}/taxes/${year}/adjustments/${id}`, input),
          saveProject: (year: number, project: { name: string; uncertainty: string; experiments: string; evidence: string }, id?: string) =>
            id ? put<TaxYearView>(`${c}/taxes/${year}/projects/${id}`, project) : post<TaxYearView>(`${c}/taxes/${year}/projects`, project),
          decideProject: (year: number, id: string, status: 'draft' | 'qualified' | 'excluded') => post<TaxYearView>(`${c}/taxes/${year}/projects/${id}/decide`, { status }),
          removeProject: (year: number, id: string) => request<TaxYearView>('DELETE', `${c}/taxes/${year}/projects/${id}`),
          addCost: (year: number, cost: { projectId: string; kind: TaxRdKind; label: string; amount: number; shareBps: number; evidence: string }) =>
            post<TaxYearView>(`${c}/taxes/${year}/costs`, cost),
          removeCost: (year: number, id: string) => request<TaxYearView>('DELETE', `${c}/taxes/${year}/costs/${id}`),
          ask: (year: number, body: string) => post<TaxYearView>(`${c}/taxes/${year}/questions`, { body }),
          answer: (year: number, id: string, answer: string) => post<TaxYearView>(`${c}/taxes/${year}/questions/${id}/answer`, { answer }),
          prepare: (year: number) => post<TaxYearView>(`${c}/taxes/${year}/package`),
          package: (year: number) => get<TaxPackageFile>(`${c}/taxes/${year}/package`),
          review: (year: number, input: { packageId: string; credential: 'ea' | 'cpa' | 'attorney'; confirm: boolean; expectedDue: number }) =>
            post<TaxYearView>(`${c}/taxes/${year}/package/review`, input),
          sign: (year: number, input: { packageId: string; hash: string; name: string; title: string; examined: boolean; authorize: boolean }) =>
            post<TaxYearView>(`${c}/taxes/${year}/package/sign`, input),
          addDocument: (year: number, kind: string, blob: Blob, name: string) => request<TaxYearView>('POST', `${c}/taxes/${year}/documents/${kind}`, { file: { blob, name } }),
          removeDocument: (year: number, id: string) => request<TaxYearView>('DELETE', `${c}/taxes/${year}/documents/${id}`),
          documentUrl: (year: number, id: string) => `${base}/api${c}/taxes/${year}/documents/${id}`,
        },

        /** answer is null and configured false when the server has no model credentials. */
        ask: (question: string, history?: { role: 'user' | 'assistant'; content: string }[]) =>
          post<{ answer: string | null; configured: boolean }>(`${c}/ask`, { question, history }),
      };
    },
  };
}

export type Client = ReturnType<typeof createClient>;
export type CompanyClient = ReturnType<Client['company']>;

// ------------------------------------------------------------------ formatting

/** Minor units to a display string: 123456 -> "$1,234.56". */
export function formatMoney(minor: number, currency = 'USD', opts: { sign?: boolean; compact?: boolean } = {}): string {
  const text = new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency,
    notation: opts.compact ? 'compact' : 'standard',
    maximumFractionDigits: opts.compact ? 1 : 2,
  }).format(Math.abs(minor) / 100);
  if (minor < 0) return `−${text}`;
  return opts.sign && minor > 0 ? `+${text}` : text;
}

/** "12.50" or "1,234.5" to minor units; null when it is not a number. */
export function parseMoney(text: string): number | null {
  const cleaned = text.replace(/[$,\s]/g, '');
  if (!/^-?\d*(\.\d{0,2})?$/.test(cleaned) || cleaned === '' || cleaned === '-') return null;
  return Math.round(Number(cleaned) * 100);
}

/** '2026-12-08' -> 'Dec 8' (or 'Dec 8, 2025' when the year differs from this one). */
export function formatDate(iso: string, now = new Date()): string {
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number);
  const date = new Date(Date.UTC(y!, (m ?? 1) - 1, d ?? 1));
  return date.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: y === now.getFullYear() ? undefined : 'numeric',
    timeZone: 'UTC',
  });
}

/**
 * A transaction's date in full, with the exact time when the bank provided one:
 * 'Sunday, December 13, 2026 at 2:25:07 PM PST'.
 * A moment at exactly midnight UTC indicates a date-only provider, so no time is shown for it.
 */
export function formatExactWhen(date: string, occurredAt?: string | null, timeZone?: string | null): string {
  const tz = timeZone || undefined;
  const at = occurredAt ? new Date(occurredAt) : null;
  if (at && !Number.isNaN(at.getTime()) && at.getTime() % 86_400_000 !== 0) {
    try {
      const on = at.toLocaleDateString('en-US', {
        weekday: 'long',
        month: 'long',
        day: 'numeric',
        year: 'numeric',
        ...(tz ? { timeZone: tz } : {}),
      });
      const time = at.toLocaleTimeString('en-US', {
        hour: 'numeric',
        minute: '2-digit',
        second: '2-digit',
        timeZoneName: 'short',
        ...(tz ? { timeZone: tz } : {}),
      });
      return `${on} at ${time}`;
    } catch {
      // fall back to local timezone if an invalid timeZone was passed
    }
  }
  const [y, m, d] = date.slice(0, 10).split('-').map(Number);
  return new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, d ?? 1)).toLocaleDateString('en-US', {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

/** A moment in the team's (or viewer's) time zone: 'Dec 8 at 2:25 PM'. */
export function formatDateTime(iso: string | null | undefined, timeZone?: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  const tz = timeZone || undefined;
  try {
    const nowYear = tz
      ? Number(new Intl.DateTimeFormat('en-US', { year: 'numeric', timeZone: tz }).format(new Date()))
      : new Date().getFullYear();
    const dYear = tz
      ? Number(new Intl.DateTimeFormat('en-US', { year: 'numeric', timeZone: tz }).format(d))
      : d.getFullYear();
    const date = d.toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
      year: dYear === nowYear ? undefined : 'numeric',
      ...(tz ? { timeZone: tz } : {}),
    });
    const time = d.toLocaleTimeString('en-US', {
      hour: 'numeric',
      minute: '2-digit',
      ...(tz ? { timeZone: tz, timeZoneName: 'short' } : {}),
    });
    return `${date} at ${time}`;
  } catch {
    const sameYear = d.getFullYear() === new Date().getFullYear();
    const date = d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: sameYear ? undefined : 'numeric' });
    const time = d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
    return `${date} at ${time}`;
  }
}

export const isoToday = (timeZone?: string | null): string => {
  const now = new Date();
  if (timeZone) {
    try {
      return new Intl.DateTimeFormat('sv-SE', { timeZone }).format(now);
    } catch {
      // fall through
    }
  }
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
};
