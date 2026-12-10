import type { ReactNode } from 'react';
import { Link, NavLink } from 'react-router-dom';
import { useDocumentTitle } from '../lib/hooks';
import { Mark } from '../ui/Icon';
import { PrivacyPolicy } from './legal/PrivacyPolicy';
import { TermsOfService } from './legal/TermsOfService';

/** The frame around a legal page: the mark home, and the way to the other page. Open to anyone. */
function LegalPage({ children }: { children: ReactNode }) {
  return (
    <div className="legal-page">
      <header className="legal-top">
        <Link to="/" className="legal-brand">
          <Mark size={24} />
          <span>Ducat</span>
        </Link>
        <nav className="legal-nav">
          <NavLink to="/privacy">Privacy</NavLink>
          <NavLink to="/terms">Terms</NavLink>
        </nav>
      </header>
      <article className="legal-body">{children}</article>
    </div>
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
