import { renderToStaticMarkup } from 'react-dom/server';
import { headOf, homeHead, ORIGIN, titleOf } from './head';
import { QUESTIONS } from './home';
import { NAV } from './nav';
import { PAGES } from './pages';
import { SitePage } from './SitePage';

/**
 * Writes the public pages out as HTML, so a search engine or an AI assistant reads them without running the
 * app. scripts/prerender.mjs calls this after `vite build`. The pages do not load the app.
 */

/** Pages the app draws itself, which still need a title and an address of their own in the HTML. */
const APP_PAGES = [
  { path: '/signup', title: 'Create Your Account | Ducat', description: 'Create a Ducat account and start keeping your books for free. Connect a bank, import a CSV or bring your own AI agent.' },
  { path: '/login', title: 'Sign In | Ducat', description: 'Sign in to Ducat to see your books, review transactions and close the month.' },
  { path: '/privacy', title: 'Privacy Policy | Ducat', description: 'How Ducat collects, uses and protects your personal and business information.' },
  { path: '/terms', title: 'Terms of Service | Ducat', description: 'The terms that apply when you use Ducat.' },
];

/** Stop the build over the mistakes that are easy to make when adding a page and hard to see afterwards. */
function check(html: Map<string, string>): void {
  const problems: string[] = [];
  const known = new Set(['/', ...APP_PAGES.map((p) => p.path), ...PAGES.map((p) => p.path)]);
  const seen = new Map<string, string>();
  for (const page of PAGES) {
    for (const [what, value] of [['path', page.path], ['title', page.title], ['description', page.description]] as const) {
      const key = `${what}: ${value}`;
      if (seen.has(key)) problems.push(`${page.path} has the same ${what} as ${seen.get(key)}`);
      seen.set(key, page.path);
    }
    if (titleOf(page).length > 65) problems.push(`${page.path}: the title is ${titleOf(page).length} characters, over 65`);
    if (page.description.length > 160) problems.push(`${page.path}: the description is ${page.description.length} characters, over 160`);
    for (const path of 'related' in page ? page.related : []) if (!known.has(path)) problems.push(`${page.path}: no page at ${path}`);
  }
  for (const [path, body] of html) {
    for (const [, href] of body.matchAll(/href="(\/(?!assets\/)[^"#]*)/g)) if (!known.has(href!)) problems.push(`${path} links to ${href}, which is not a page`);
  }
  if (problems.length) throw new Error(`Public pages:\n  ${[...new Set(problems)].join('\n  ')}`);
}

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
    <p>Chat with your AI accountant on iMessage or Telegram. Use Ducat with Claude, Codex, or your own AI agent. We can also prepare and file your business tax return.</p>
    <ul>
      {NAV.flatMap((group) => group.links).map((link) => (
        <li key={link.path}>
          <a href={link.path}>{link.label}</a>: {link.text}
        </li>
      ))}
      <li>
        <a href="/pricing">Pricing</a>
      </li>
    </ul>
  </>,
);

const sitemap = () => {
  const entries = [{ path: '/' }, ...PAGES, ...APP_PAGES.filter((p) => p.path !== '/login')].map(
    (page) => `  <url><loc>${ORIGIN}${page.path}</loc>${'updated' in page ? `<lastmod>${page.updated}</lastmod>` : ''}</url>`,
  );
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${entries.join('\n')}\n</urlset>\n`;
};

const robots = () => `User-agent: *\nDisallow: /api/\nDisallow: /c/\nDisallow: /setup/\nDisallow: /invite/\nDisallow: /oauth/\n\nSitemap: ${ORIGIN}/sitemap.xml\n`;

/** A plain index of the site for AI assistants (llmstxt.org). */
const llms = () => {
  const groups: [string, string][] = [['Product', '/product/'], ['Services', '/services/'], ['Industries', '/industries/'], ['Integrations', '/integrations/'], ['Guides', '/guides/'], ['Calculators', '/tools/'], ['Glossary', '/glossary/']];
  const line = (page: { name: string; path: string; description: string }) => `- [${page.name}](${ORIGIN}${page.path}): ${page.description}`;
  return [
    '# Ducat',
    '',
    '> Ducat is double-entry accounting software that people and AI agents can both work in. It is free with your own AI agent or API key. Pro is $50 a month with Ducat’s AI. Verified is $250 a month and a person reviews the books. Ducat also prepares business tax returns and an enrolled professional files them.',
    '',
    ...PAGES.filter((p) => p.kind === 'pricing').map(line),
    ...groups.flatMap(([name, prefix]) => ['', `## ${name}`, '', ...PAGES.filter((p) => p.path.startsWith(prefix)).map(line)]),
    '',
  ].join('\n');
};

export interface Output {
  /** Each page's HTML by its address. They go in pages/, where the web host looks for them. */
  pages: Map<string, string>;
  /** Files for the root of the site. */
  files: Record<string, string>;
}

/** @param shell the built index.html @param styles the addresses of the stylesheets these pages need @param scripts small standalone modules */
export function render(shell: string, styles: string[], scripts: { site: string; calculators: string }): Output {
  const bodies = new Map(PAGES.map((page) => [page.path, renderToStaticMarkup(<SitePage page={page} />)]));
  check(bodies);
  const links = styles.map((href) => `<link rel="stylesheet" href="${href}" />`).join('\n    ');
  // index.html's own answer to a stylesheet that is missing for a moment during a deploy: ask again, then reload
  const retry = shell.match(/<script>(?:(?!<\/script>)[\s\S])*ducat\.reloadedAt[\s\S]*?<\/script>/)?.[0];
  if (!retry) throw new Error('index.html no longer has the script that retries a missing asset');
  const pages = new Map<string, string>();
  for (const page of PAGES) {
    pages.set(
      page.path,
      `<!doctype html>
<html lang="en" data-theme="light">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <meta name="theme-color" content="#fbf9f2" />
    <link rel="icon" type="image/svg+xml" href="/favicon.svg" />
    ${headOf(page)}
    ${retry}
    ${links}
    <script type="module" src="${scripts.site}"></script>${page.kind === 'tool' ? `\n    <script type="module" src="${scripts.calculators}"></script>` : ''}
  </head>
  <body>${bodies.get(page.path)}</body>
</html>
`,
    );
  }
  for (const page of APP_PAGES) pages.set(page.path, appPage(shell, page));
  pages.set('/', shell.replace('</head>', () => `  ${homeHead(QUESTIONS)}\n  </head>`).replace('<body>', () => `<body>\n    <noscript>${HOME_TEXT}</noscript>`));
  return { pages, files: { 'sitemap.xml': sitemap(), 'robots.txt': robots(), 'llms.txt': llms() } };
}
