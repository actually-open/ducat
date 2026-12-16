import { PLANS } from '../lib/plans';
import { findPage, parentOf } from './pages';
import type { Faq, Page } from './types';

/** What a search engine or a link preview reads from a public page: its title, description and structured data. */

export const ORIGIN = 'https://ducat.tax';

const ORGANIZATION = {
  '@type': 'Organization',
  '@id': `${ORIGIN}/#organization`,
  name: 'Ducat',
  legalName: 'Accrue Finance Inc.',
  url: `${ORIGIN}/`,
  logo: `${ORIGIN}/favicon.svg`,
};

const SOFTWARE = {
  '@type': 'SoftwareApplication',
  '@id': `${ORIGIN}/#software`,
  name: 'Ducat',
  url: `${ORIGIN}/`,
  applicationCategory: 'BusinessApplication',
  applicationSubCategory: 'Accounting',
  operatingSystem: 'Web, iOS',
  publisher: { '@id': ORGANIZATION['@id'] },
  offers: PLANS.map((plan) => ({ '@type': 'Offer', name: plan.name, price: plan.price.replace('$', ''), priceCurrency: 'USD', description: plan.summary })),
};

const faqPage = (faq: Faq[]) => ({
  '@type': 'FAQPage',
  mainEntity: faq.map(({ question, answer }) => ({ '@type': 'Question', name: question, acceptedAnswer: { '@type': 'Answer', text: answer } })),
});

const url = (path: string) => `${ORIGIN}${path}`;

function breadcrumbs(page: Page) {
  const parent = parentOf(page);
  const trail = [{ name: 'Home', path: '/' }, ...(parent ? [parent] : []), page];
  return {
    '@type': 'BreadcrumbList',
    itemListElement: trail.map((step, i) => ({ '@type': 'ListItem', position: i + 1, name: step.name, item: url(step.path) })),
  };
}

function structuredData(page: Page): object[] {
  const data: object[] = [ORGANIZATION, breadcrumbs(page)];
  if (page.kind === 'landing' && !page.path.startsWith('/services/')) data.push(SOFTWARE);
  if (page.kind === 'landing' && page.path.startsWith('/services/')) {
    data.push({ '@type': 'Service', name: page.name, description: page.description, url: url(page.path), provider: { '@id': ORGANIZATION['@id'] }, areaServed: 'US' });
  }
  if (page.kind === 'pricing') data.push(SOFTWARE);
  if (page.kind === 'hub') {
    const children = page.children.map(findPage).filter((p) => p !== undefined);
    data.push({ '@type': 'ItemList', itemListElement: children.map((child, i) => ({ '@type': 'ListItem', position: i + 1, name: child.name, url: url(child.path) })) });
  }
  if (page.kind === 'guide') {
    data.push({
      '@type': 'Article',
      headline: page.h1,
      description: page.description,
      datePublished: page.published,
      dateModified: page.updated,
      image: `${ORIGIN}/ducat-preview.jpg`,
      mainEntityOfPage: url(page.path),
      author: { '@id': ORGANIZATION['@id'] },
      publisher: { '@id': ORGANIZATION['@id'] },
    });
  }
  if (page.kind === 'term') {
    data.push({ '@type': 'DefinedTerm', name: page.term, description: page.lede, url: url(page.path), inDefinedTermSet: url('/glossary') });
  }
  if (page.kind === 'tool') {
    data.push({
      '@type': 'WebApplication', name: page.name, description: page.description, url: url(page.path), applicationCategory: 'FinanceApplication',
      operatingSystem: 'Any', offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' }, publisher: { '@id': ORGANIZATION['@id'] },
    });
  }
  if ('faq' in page) data.push(faqPage(page.faq));
  return data;
}

const escape = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const jsonLd = (graph: object[]) =>
  `<script type="application/ld+json">${JSON.stringify({ '@context': 'https://schema.org', '@graph': graph }).replace(/</g, '\\u003c')}</script>`;

export const titleOf = (page: Page) => `${page.title} | Ducat`;

export function headOf(page: Page): string {
  const title = escape(titleOf(page));
  const description = escape(page.description);
  return [
    `<title>${title}</title>`,
    `<meta name="description" content="${description}" />`,
    `<link rel="canonical" href="${url(page.path)}" />`,
    `<meta name="robots" content="max-image-preview:large" />`,
    `<meta property="og:type" content="${page.kind === 'guide' ? 'article' : 'website'}" />`,
    `<meta property="og:site_name" content="Ducat" />`,
    `<meta property="og:url" content="${url(page.path)}" />`,
    `<meta property="og:title" content="${title}" />`,
    `<meta property="og:description" content="${description}" />`,
    `<meta property="og:image" content="${ORIGIN}/ducat-preview.jpg" />`,
    `<meta property="og:image:width" content="1200" />`,
    `<meta property="og:image:height" content="630" />`,
    `<meta name="twitter:card" content="summary_large_image" />`,
    jsonLd(structuredData(page)),
  ].join('\n    ');
}

/** The front page's own structured data, with the questions it answers. */
export const homeHead = (faq: Faq[]): string =>
  [
    `<link rel="canonical" href="${ORIGIN}/" />`,
    jsonLd([ORGANIZATION, { '@type': 'WebSite', name: 'Ducat', url: `${ORIGIN}/`, publisher: { '@id': ORGANIZATION['@id'] } }, SOFTWARE, faqPage(faq)]),
  ].join('\n    ');
