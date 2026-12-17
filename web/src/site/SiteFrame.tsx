import { type ReactNode, useEffect } from 'react';
import bridge from '../assets/landing/landscape-2.jpg';
import arno from '../assets/landing/landscape-5.jpg';
import panorama from '../assets/landing/florence-panorama.webp';
import sunset from '../assets/paintings/florence.webp';
import { Icon, Wordmark } from '../ui/Icon';
import { NAV, type NavGroup } from './nav';
import { startNavigation } from './navigation';
import '../styles/landing.css';
import '../styles/site-nav.css';

export function FlorentineLily() {
  return (
    <div className="lp-ornament" aria-hidden="true">
      <svg width="44" height="24" viewBox="0 0 44 24" fill="currentColor">
        <path d="M22 0c-1 3-3.6 4.7-3.6 7.1 0 2.2 2.4 4.5 2.5 7.3h2.2c.1-2.8 2.5-5.1 2.5-7.3C25.6 4.7 23 3 22 0ZM18 15h8v1.6h-8zM21.3 17.2h1.4c0 2.1 1.1 2.9 1.1 3.9 0 .8-1 2-1.8 2.9-.8-.9-1.8-2.1-1.8-2.9 0-1 1.1-1.8 1.1-3.9Z" />
        {[1, -1].map((side) => (
          <g key={side} transform={side === 1 ? undefined : 'translate(44) scale(-1 1)'}>
            <path d="M20 14.4c-.8-3.8-3.4-6.5-6.3-6.5-4.2 0-4.9 5.7-1.2 6.4-1.6-1.8.8-4.8 3.9-2.7a7 7 0 0 1 2.2 2.8Zm-.3 2.8c-.1 2-2.1 3.9-4.6 2.5 2 .1 2.9-1.2 3.2-2.5Z" />
            <path d="M0 12l2-2 2 2-2 2Z" />
          </g>
        ))}
      </svg>
    </div>
  );
}

function Brand() {
  return (
    <a className="lp-brand" href="/" aria-label="Ducat home">
      <Wordmark size={38} />
    </a>
  );
}

const PAINTINGS: Record<string, { src: string; focus?: string }> = {
  Product: { src: panorama, focus: '16% 50%' },
  Services: { src: bridge },
  Industries: { src: arno },
  Resources: { src: sunset, focus: '90% 50%' },
};

function Menu({ group, path }: { group: NavGroup; path: string }) {
  const art = PAINTINGS[group.label];
  return (
    <div className="site-menu">
      <div className="site-links">
        {group.links.map((link) => (
          <a key={link.path} href={link.path} aria-current={path === link.path ? 'page' : undefined}>
            <span>
              {link.label}
              {group.path === '/services' && <small>{link.text}</small>}
            </span>
            <Icon name="arrowRight" />
          </a>
        ))}
      </div>
      <a className="site-feature" href={group.feature.path} aria-current={path === group.feature.path ? 'page' : undefined}>
        {art && <img src={art.src} style={{ objectPosition: art.focus }} alt="" loading="lazy" />}
        {group.feature.label} <Icon name="arrowRight" />
      </a>
    </div>
  );
}

export function SiteHeader({ path = '/' }: { path?: string }) {
  useEffect(startNavigation, []);
  return (
    <header className="lp-header">
      <div className="lp-nav lp-wrap">
        <Brand />
        <nav className="site-tabs" aria-label="Main">
          {NAV.map((group) => (
            <details
              className="site-tab"
              name="desktop-nav"
              key={group.label}
              data-active={group.links.some((link) => path.startsWith(link.path + '/')) || undefined}
            >
              <summary>
                {group.label} <Icon name="chevronDown" size={15} strokeWidth={1.8} />
              </summary>
              <Menu group={group} path={path} />
            </details>
          ))}
          <a href="/pricing" aria-current={path === '/pricing' ? 'page' : undefined}>Pricing</a>
        </nav>
        <nav className="site-account" aria-label="Account">
          <a className="site-sign-in" href="/login">Sign in</a>
          <a className="site-sign-up" href="/signup">Get started</a>
        </nav>
        <details className="site-burger">
          <summary aria-label="Menu">
            <Icon name="menu" size={23} />
            <Icon name="x" size={23} />
          </summary>
          <nav aria-label="Menu">
            {NAV.map((group) => (
              <details key={group.label} name="mobile-nav">
                <summary>
                  {group.label} <Icon name="plus" size={20} />
                </summary>
                <Menu group={group} path={path} />
              </details>
            ))}
            <a href="/pricing">Pricing</a>
            <a href="/login">Sign in</a>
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

export function SiteFrame({ children, path }: { children: ReactNode; path: string }) {
  return (
    <div className="lp site" id="top">
      <SiteHeader path={path} />
      <main>{children}</main>
      <SiteFooter />
    </div>
  );
}
