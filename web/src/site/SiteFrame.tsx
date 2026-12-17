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
