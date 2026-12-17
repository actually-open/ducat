import { Icon } from '../ui/Icon';
import { findPage, parentOf } from './pages';
import type { Page } from './types';

export function BackLink({ page, current }: { page: Page; current?: boolean }) {
  const parent = parentOf(page);
  if (!parent) return null;
  return (
    <nav className="site-back" aria-label="Breadcrumb">
      <a href={parent.path}><Icon name="arrowLeft" size={16} /> {parent.name}</a>
      {current && <span aria-current="page">{page.name}</span>}
    </nav>
  );
}

export function Related({ paths }: { paths: string[] }) {
  return (
    <section className="site-section site-related lp-wrap">
      <h2>Related reading</h2>
      <ul>
        {paths.map(findPage).filter((page) => page !== undefined).map((page) => (
          <li key={page.path}>
            <a href={page.path}>
              <span>{parentOf(page)?.name ?? 'Ducat'}</span>
              {page.name}
              <Icon name="arrowRight" size={19} />
            </a>
          </li>
        ))}
      </ul>
    </section>
  );
}
