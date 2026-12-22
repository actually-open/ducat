import { PLANS } from '../lib/plans';
import type { Faq } from './home';

/** What a search engine or a link preview reads from the front page: its address and structured data. */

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

const jsonLd = (graph: object[]) =>
  `<script type="application/ld+json">${JSON.stringify({ '@context': 'https://schema.org', '@graph': graph }).replace(/</g, '\\u003c')}</script>`;

/** The front page's own structured data, with the questions it answers. */
export const homeHead = (faq: Faq[]): string =>
  [
    `<link rel="canonical" href="${ORIGIN}/" />`,
    jsonLd([ORGANIZATION, { '@type': 'WebSite', name: 'Ducat', url: `${ORIGIN}/`, publisher: { '@id': ORGANIZATION['@id'] } }, SOFTWARE, faqPage(faq)]),
  ].join('\n    ');
