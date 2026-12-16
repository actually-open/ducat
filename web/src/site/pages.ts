import { GUIDES } from './content/guides';
import { HUBS, PRICING } from './content/hubs';
import { INDUSTRIES } from './content/industries';
import { INTEGRATIONS } from './content/integrations';
import { PRODUCT } from './content/product';
import { SERVICES } from './content/services';
import { TERMS } from './content/glossary';
import { TOOLS } from './content/tools';
import type { Page } from './types';

/** Every public page besides the front page and the legal ones. */
export const PAGES: Page[] = [PRICING, ...HUBS, ...PRODUCT, ...SERVICES, ...INDUSTRIES, ...INTEGRATIONS, ...GUIDES, ...TOOLS, ...TERMS];

const BY_PATH = new Map(PAGES.map((page) => [page.path, page]));

export const findPage = (pathname: string): Page | undefined => BY_PATH.get(pathname.replace(/\/+$/, ''));

/** The page that lists this one, if there is one. */
export function parentOf(page: Page): Page | undefined {
  const cut = page.path.lastIndexOf('/');
  return cut > 0 ? BY_PATH.get(page.path.slice(0, cut)) : undefined;
}
