import { renderToStaticMarkup } from 'react-dom/server';
import { homeHead, ORIGIN } from './head';
import { QUESTIONS } from './home';

/**
 * Gives each public address a title and description of its own in the HTML, so a search engine or an AI
 * assistant reads them without running the app. scripts/prerender.mjs calls this after `vite build`.
 */

/** Pages the app draws itself, which still need a title and an address of their own in the HTML. */
const APP_PAGES = [
  { path: '/signup', title: 'Create Your Account | Ducat', description: 'Create a Ducat account and start keeping your books for free. Connect a bank, import a CSV or bring your own AI agent.' },
  { path: '/login', title: 'Sign In | Ducat', description: 'Sign in to Ducat to see your books, review transactions and close the month.' },
  { path: '/privacy', title: 'Privacy Policy | Ducat', description: 'How Ducat collects, uses and protects your personal and business information.' },
  { path: '/terms', title: 'Terms of Service | Ducat', description: 'The terms that apply when you use Ducat.' },
];

const escape = (text: string) => text.replace(/&/g, '&amp;').replace(/"/g, '&quot;');

/** The app's page with a title, description and address of its own. */
function appPage(shell: string, page: (typeof APP_PAGES)[number]): string {
  return shell
    .replace(/<title>.*?<\/title>/s, () => `<title>${escape(page.title)}</title>\n    <link rel="canonical" href="${ORIGIN}${page.path}" />`)
    .replace(/(<meta\s+name="description"\s+content=")[^"]*/, (_, start: string) => start + escape(page.description))
    .replace(/(<meta property="og:url" content=")[^"]*/, (_, start: string) => `${start}${ORIGIN}${page.path}`)
    .replace(/(<meta (?:property="og|name="twitter):title" content=")[^"]*/g, (_, start: string) => start + escape(page.title))
    .replace(/(<meta (?:property="og|name="twitter):description" content=")[^"]*/g, (_, start: string) => start + escape(page.description));
}

/** What a reader without JavaScript gets on the front page. */
const HOME_TEXT = renderToStaticMarkup(
  <>
    <h1>Get your books done for free</h1>
    <p>Chat with your AI accountant on iMessage or Telegram. Works across your banks, cards, crypto and more, with Claude, Codex, or your own AI agent. We can also prepare and file your business tax return.</p>
    {QUESTIONS.map(({ question, answer }) => (
      <p key={question}>
        <strong>{question}</strong> {answer}
      </p>
    ))}
  </>,
);

const sitemap = () => {
  const entries = [{ path: '/' }, ...APP_PAGES.filter((p) => p.path !== '/login')].map((page) => `  <url><loc>${ORIGIN}${page.path}</loc></url>`);
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${entries.join('\n')}\n</urlset>\n`;
};

const robots = () => `User-agent: *\nDisallow: /api/\nDisallow: /c/\nDisallow: /setup/\nDisallow: /invite/\nDisallow: /oauth/\n\nSitemap: ${ORIGIN}/sitemap.xml\n`;

/** A plain summary of the site for AI assistants (llmstxt.org). */
const llms = () =>
  [
    '# Ducat',
    '',
    '> Ducat is double-entry accounting software that people and AI agents can both work in. It is free with your own AI agent or API key. Pro is $50 a month with Ducat’s AI. Verified is $250 a month and a person reviews the books. Ducat also prepares business tax returns and an enrolled professional files them.',
    '',
    `- [Ducat](${ORIGIN}/): what it does, pricing and common questions`,
    '',
  ].join('\n');

export interface Output {
  /** Each page's HTML by its address. They go in pages/, where the web host looks for them. */
  pages: Map<string, string>;
  /** Files for the root of the site. */
  files: Record<string, string>;
}

/** @param shell the built index.html */
export function render(shell: string): Output {
  const pages = new Map<string, string>();
  for (const page of APP_PAGES) pages.set(page.path, appPage(shell, page));
  pages.set('/', shell.replace('</head>', () => `  ${homeHead(QUESTIONS)}\n  </head>`).replace('<body>', () => `<body>\n    <noscript>${HOME_TEXT}</noscript>`));
  return { pages, files: { 'sitemap.xml': sitemap(), 'robots.txt': robots(), 'llms.txt': llms() } };
}
