import type { ReactNode } from 'react';
import { Wordmark } from '../ui/Icon';
import { GITHUB_URL, GitHubIcon } from './github';
import '../styles/landing.css';
import '../styles/site-nav.css';

function Brand() {
  return (
    <a className="lp-brand" href="/" aria-label="Ducat home">
      <Wordmark size={38} />
    </a>
  );
}

export function SiteHeader() {
  return (
    <header className="lp-header">
      <div className="lp-nav lp-wrap">
        <Brand />
        <nav className="site-tabs" aria-label="Main">
          <a href="/#how">How it works</a>
          <a href="/#pricing">Pricing</a>
          <a href="/#faq">Questions</a>
        </nav>
        <nav className="site-account" aria-label="Account">
          <a className="site-github" href={GITHUB_URL} target="_blank" rel="noopener">
            <GitHubIcon size={17} /> GitHub
          </a>
          <a className="site-sign-in" href="/login">Sign in</a>
          <a className="site-sign-up" href="/signup">Get started</a>
        </nav>
      </div>
    </header>
  );
}

export function SiteFooter() {
  return (
    <footer className="site-foot lp-wrap">
      <Brand />
      <nav aria-label="Footer">
        <a href="/#pricing">Pricing</a>
        <a href="/login">Sign in</a>
        <a href={GITHUB_URL} target="_blank" rel="noopener">GitHub</a>
        <a href="https://awaken.tax" rel="noopener">Awaken Tax</a>
        <a href="/privacy">Privacy</a>
        <a href="/terms">Terms</a>
      </nav>
      <small>© {new Date().getFullYear()} Accrue Finance Inc. Ducat does not provide tax or accounting advice.</small>
    </footer>
  );
}

export function SiteFrame({ children }: { children: ReactNode }) {
  return (
    <div className="lp site" id="top">
      <SiteHeader />
      <main>{children}</main>
      <SiteFooter />
    </div>
  );
}
