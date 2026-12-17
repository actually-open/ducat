import { Icon } from '../ui/Icon';
import { parentOf } from './pages';
import type { Page } from './types';

export function BackLink({ page }: { page: Page }) {
  const parent = parentOf(page);
  if (!parent) return null;
  return (
    <nav className="site-back" aria-label="Breadcrumb">
      <a href={parent.path}><Icon name="arrowLeft" size={16} /> {parent.name}</a>
    </nav>
  );
}
