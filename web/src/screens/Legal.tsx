import type { ReactNode } from 'react';
import { NavLink, useLocation } from 'react-router-dom';
import { useDocumentTitle } from '../lib/hooks';
import { SiteFrame } from '../site/SiteFrame';
import { PrivacyPolicy } from './legal/PrivacyPolicy';
import { TermsOfService } from './legal/TermsOfService';
import '../styles/legal.css';

function LegalPage({ children }: { children: ReactNode }) {
  const { pathname } = useLocation();
  return (
    <SiteFrame path={pathname}>
      <div className="legal-page lp-wrap">
        <nav className="legal-nav" aria-label="Legal">
          <NavLink to="/privacy">Privacy Policy</NavLink>
          <NavLink to="/terms">Terms of Service</NavLink>
        </nav>
        <article className="legal-body">{children}</article>
      </div>
    </SiteFrame>
  );
}

export function Privacy() {
  useDocumentTitle('Privacy Policy');
  return (
    <LegalPage>
      <PrivacyPolicy />
    </LegalPage>
  );
}

export function Terms() {
  useDocumentTitle('Terms of Service');
  return (
    <LegalPage>
      <TermsOfService />
    </LegalPage>
  );
}
