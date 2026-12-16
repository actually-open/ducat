import type { ReactNode } from 'react';
import { useLocation } from 'react-router-dom';
import { useDocumentTitle } from '../lib/hooks';
import { findPage } from './pages';
import { SitePage } from './SitePage';

/**
 * A public page shown by the app itself: what `pnpm dev:web` uses, where the pages have not been written out
 * as files. `missing` is for an address that looks like one of them and is not.
 */
export function SiteRoute({ missing }: { missing: ReactNode }) {
  const { pathname } = useLocation();
  const page = findPage(pathname);
  useDocumentTitle(page?.title);
  return page ? <SitePage page={page} /> : <>{missing}</>;
}
