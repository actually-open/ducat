import { lazy, Suspense, useEffect } from 'react';
import { Navigate, Outlet, Route, Routes, useLocation, useParams } from 'react-router-dom';
import { Accounts, AccountLedger } from './screens/Accounts';
import { AppSignIn } from './screens/AppSignIn';
import { ForgotPassword, ResetPassword } from './screens/ResetPassword';
import { VerifyEmail } from './screens/VerifyEmail';
import { BankAccounts } from './screens/BankAccounts';
import { FullscreenSpinner, Landing, Login, OAuthConsent, Signup } from './screens/Auth';
import { Close } from './screens/Close';
import { Home } from './screens/Home';
import { VerifyPage } from './screens/KeyStep';
import { AcceptInvite } from './screens/People';
import { EntryDetail, Ledger, NewEntry } from './screens/Ledger';
import { ProposalDetail, Proposals } from './screens/Proposals';
import { Rules } from './screens/Rules';
import { Settings } from './screens/Settings';
import { ShortLink } from './screens/ShortLink';
import { Setup } from './screens/Setup';
import { Transactions } from './screens/Transactions';
import { Shell } from './shell/Shell';
import { takeLinked } from './lib/linked';
import { CompanyProvider } from './state/company';
import { isSitePath } from './site/nav';
import { useSession } from './state/session';
import { Wordmark } from './ui/Icon';
import { useToast } from './ui/overlay';
import { EmptyState, ErrorState, LinkButton } from './ui/primitives';

/**
 * Screens most visits never open, each loaded the first time it is: the front page and legal pages are for
 * visitors, the rest for an occasional visit inside the app. The others come with the app itself.
 */
const LandingPage = lazy(() => import('./screens/LandingPage').then((m) => ({ default: m.LandingPage })));
const SiteRoute = lazy(() => import('./site/SiteRoute').then((m) => ({ default: m.SiteRoute })));
const Privacy = lazy(() => import('./screens/Legal').then((m) => ({ default: m.Privacy })));
const Terms = lazy(() => import('./screens/Legal').then((m) => ({ default: m.Terms })));
const Reports = lazy(() => import('./screens/Reports').then((m) => ({ default: m.Reports })));
const ApiKeys = lazy(() => import('./screens/ApiKeys').then((m) => ({ default: m.ApiKeys })));
const Taxes = lazy(() => import('./screens/taxes/Taxes').then((m) => ({ default: m.Taxes })));
const BuildOwn = lazy(() => import('./screens/BuildOwn').then((m) => ({ default: m.BuildOwn })));
const Changelog = lazy(() => import('./screens/Changelog').then((m) => ({ default: m.Changelog })));
const ViewsScreen = lazy(() => import('./screens/View').then((m) => ({ default: m.ViewsScreen })));
const ViewScreen = lazy(() => import('./screens/View').then((m) => ({ default: m.ViewScreen })));
const History = lazy(() => import('./screens/History').then((m) => ({ default: m.History })));
const Vendors = lazy(() => import('./screens/Vendors').then((m) => ({ default: m.Vendors })));
const Support = lazy(() => import('./screens/Support').then((m) => ({ default: m.Support })));
const CryptoMapping = lazy(() => import('./screens/CryptoLedger').then((m) => ({ default: m.CryptoMapping })));
const QuickBooks = lazy(() => import('./screens/QuickBooks').then((m) => ({ default: m.QuickBooks })));
const FixScreen = lazy(() => import('./screens/Fix').then((m) => ({ default: m.FixScreen })));

/** Pages anyone may read, shown without waiting to learn who is signed in. */
const PUBLIC_PAGE = /^\/(privacy|terms|legal\/(privacy|terms))\/?$/;

/** Everything behind sign-in. Remembers where the person was headed. */
function RequireSession() {
  const { session, signedOut } = useSession();
  const location = useLocation();
  if (!session) {
    const here = `${location.pathname}${location.search}`;
    return <Navigate to={signedOut ? '/login' : `/login?next=${encodeURIComponent(here)}`} replace />;
  }
  return (
    <>
      <LinkedNotice />
      <Outlet />
    </>
  );
}

function LinkedNotice() {
  const toast = useToast();
  useEffect(() => {
    const linked = takeLinked();
    if (!linked) return;
    toast({
      title: `${linked === 'google' ? 'Google' : 'Apple'} is now how you sign in`,
      body: `It was joined to the account you already had. That account's password was removed and its other sessions were signed out.`,
      key: 'linked',
    });
  }, [toast]);
  return null;
}

function CompanyRoute() {
  const { companyId = '' } = useParams();
  return (
    <CompanyProvider key={companyId} companyId={companyId}>
      <Shell />
    </CompanyProvider>
  );
}

/** Setting up a new company: its data without the app's navigation around it. */
/** A ledger account's page used to live under "accounts", which is the linked banks now: old links still land on it. */
function MovedToChart() {
  const { companyId, accountId } = useParams();
  const { search } = useLocation();
  return <Navigate to={`/c/${companyId}/chart/${accountId}${search}`} replace />;
}

function SetupRoute() {
  const { companyId = '' } = useParams();
  return (
    <CompanyProvider key={companyId} companyId={companyId}>
      <Setup />
    </CompanyProvider>
  );
}

function NotFound({ inShell = false }: { inShell?: boolean }) {
  const { companyId } = useParams();
  const body = (
    <EmptyState
      icon="search"
      title="There is nothing at this address"
      action={
        <LinkButton to={inShell && companyId ? `/c/${companyId}` : '/'} variant="primary">
          Go home
        </LinkButton>
      }
    >
      The page may have moved, or the link may be mistyped.
    </EmptyState>
  );
  if (inShell) return body;
  return (
    <div className="auth">
      <div className="auth-brand">
        <Wordmark size={26} />
      </div>
      <div className="auth-card">{body}</div>
    </div>
  );
}

export function App() {
  const { loading, error, session, refresh, signedOut, signOut } = useSession();
  const { pathname } = useLocation();
  const open = PUBLIC_PAGE.test(pathname) || isSitePath(pathname);
  if (loading && !open) return <FullscreenSpinner />;
  // Visitors can still read the public pages if the session service is unavailable.
  if (error !== undefined && !session && pathname !== '/' && !open) {
    return (
      <div className="fullscreen-state">
        {signedOut ? (
          <ErrorState title="Local data cleared. Try again to finish signing out." error={error} onRetry={() => void signOut()} />
        ) : (
          <ErrorState title="Ducat could not start" error={error} onRetry={() => void refresh()} />
        )}
      </div>
    );
  }

  return (
    <Suspense fallback={<FullscreenSpinner />}>
      <Routes>
        <Route path="/login" element={<Login />} />
        <Route path="/login/verify" element={<VerifyPage />} />
        <Route path="/app/sign-in" element={<AppSignIn />} />
        <Route path="/signup" element={<Signup />} />
        <Route path="/verify-email" element={<VerifyEmail />} />
        <Route path="/forgot-password" element={<ForgotPassword />} />
        <Route path="/reset-password" element={<ResetPassword />} />
        <Route path="/oauth/consent" element={<OAuthConsent />} />
        {/* an invitation link: open to anyone holding it, signed in or not */}
        <Route path="/invite/:token" element={<AcceptInvite />} />
        {/* the legal pages, for anyone; Awaken's addresses lead to them too */}
        <Route path="/go/:slug" element={<ShortLink />} />
        <Route path="/privacy" element={<Privacy />} />
        <Route path="/terms" element={<Terms />} />
        <Route path="/legal/privacy" element={<Navigate to="/privacy" replace />} />
        <Route path="/legal/terms" element={<Navigate to="/terms" replace />} />
        {/* The front page for a visitor. Someone signed in goes on to their books from the same address. */}
        {!session && <Route path="/" element={<LandingPage />} />}
        <Route element={<RequireSession />}>
          <Route path="/" element={<Landing />} />
          <Route path="/support" element={<Support />} />
          <Route path="/setup/:companyId" element={<SetupRoute />} />
          <Route path="/setup/:companyId/:step" element={<SetupRoute />} />
          <Route path="/c/:companyId" element={<CompanyRoute />}>
            <Route index element={<Home />} />
            <Route path="transactions" element={<Transactions />} />
            <Route path="transactions/quickbooks" element={<QuickBooks />} />
            <Route path="ledger" element={<Ledger />} />
            <Route path="ledger/new" element={<NewEntry />} />
            <Route path="ledger/:entryId" element={<EntryDetail />} />
            <Route path="accounts" element={<BankAccounts />} />
            <Route path="accounts/:accountId" element={<MovedToChart />} />
            <Route path="chart" element={<Accounts />} />
            <Route path="chart/:accountId" element={<AccountLedger />} />
            <Route path="reports" element={<Navigate to="profit-and-loss" replace />} />
            <Route path="reports/:report" element={<Reports />} />
            <Route path="proposals" element={<Proposals />} />
            <Route path="proposals/:proposalId" element={<ProposalDetail />} />
            <Route path="rules" element={<Rules />} />
            <Route path="crypto" element={<CryptoMapping />} />
            <Route path="vendors" element={<Vendors />} />
            <Route path="history" element={<History />} />
            <Route path="close" element={<Close />} />
            <Route path="close/:month" element={<Close />} />
            <Route path="api-keys" element={<ApiKeys />} />
            <Route path="taxes/*" element={<Taxes />} />
            <Route path="build" element={<BuildOwn />} />
            <Route path="changelog" element={<Changelog />} />
            <Route path="views" element={<ViewsScreen />} />
            <Route path="fix" element={<FixScreen />} />
            <Route path="v/:viewId" element={<ViewScreen />} />
            <Route path="settings" element={<Settings />} />
            <Route path="settings/:section" element={<Settings />} />
            <Route path="*" element={<NotFound inShell />} />
          </Route>
        </Route>
        {/* The pages around the front page. A deploy serves these as files of their own (src/site/prerender.tsx). */}
        <Route path="*" element={isSitePath(pathname) ? <SiteRoute missing={<NotFound />} /> : <NotFound />} />
      </Routes>
    </Suspense>
  );
}
