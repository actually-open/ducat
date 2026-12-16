import type { ReactNode } from 'react';
import { Icon, Wordmark } from '../ui/Icon';
import { NAV } from './nav';
import '../styles/landing.css';
import '../styles/site.css';

/*
 * The header and footer of every public page, the front page included. Their links are plain ones: in production
 * these pages are files of their own (see prerender.tsx) without the app, so the tabs open with CSS alone.
 */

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
          {NAV.map((group) => (
            <div className="site-tab" key={group.label}>
              <button type="button">
                {group.label} <Icon name="chevronDown" size={15} strokeWidth={1.9} />
              </button>
              <div className="site-menu">
                {group.links.map((link) => (
                  <a key={link.path} href={link.path}>
                    <strong>{link.label}</strong>
                    <span>{link.text}</span>
                  </a>
                ))}
              </div>
            </div>
          ))}
          <a href="/pricing">Pricing</a>
        </nav>
        <nav className="site-account" aria-label="Account">
          <a className="site-sign-in" href="/login">Sign in</a>
          <a className="site-sign-up" href="/signup">Get started</a>
        </nav>
        <details className="site-burger">
          <summary aria-label="Menu">
            <Icon name="menu" size={22} />
          </summary>
          <nav aria-label="Menu">
            {NAV.map((group) => (
              <details key={group.label} name="site-burger">
                <summary>
                  {group.label} <Icon name="plus" size={18} />
                </summary>
                {group.links.map((link) => (
                  <a key={link.path} href={link.path}>{link.label}</a>
                ))}
              </details>
            ))}
            <a href="/pricing">Pricing</a>
            <a href="/login">Sign in</a>
            <a className="lp-start" href="/signup">Get started</a>
          </nav>
        </details>
      </div>
    </header>
  );
}

export function SiteFooter() {
  return (
    <footer className="site-foot lp-wrap">
      <div className="site-foot-cols">
        <Brand />
        {NAV.map((group) => (
          <nav key={group.label} aria-label={group.label}>
            <h2>{group.path ? <a href={group.path}>{group.label}</a> : group.label}</h2>
            {group.links.map((link) => (
              <a key={link.path} href={link.path}>{link.label}</a>
            ))}
          </nav>
        ))}
        <nav aria-label="Company">
          <h2>Ducat</h2>
          <a href="/pricing">Pricing</a>
          <a href="/signup">Get started</a>
          <a href="/login">Sign in</a>
          <a href="https://awaken.tax" rel="noopener">Awaken Tax</a>
          <a href="/privacy">Privacy</a>
          <a href="/terms">Terms</a>
        </nav>
      </div>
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
