// Second half of `pnpm build`: writes the pages that need a head of their own into dist/pages, with the sitemap, robots.txt and llms.txt.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dist = join(root, 'dist');
const bundle = join(root, 'dist-prerender');

await build({ root, logLevel: 'warn', build: { ssr: 'src/site/prerender.tsx', rolldownOptions: { input: 'src/site/prerender.tsx' }, outDir: bundle, emptyOutDir: true, copyPublicDir: false } });
const { render } = await import(join(bundle, 'prerender.js'));

const { pages, files } = render(readFileSync(join(dist, 'index.html'), 'utf8'));
for (const [path, html] of pages) {
  const file = join(dist, 'pages', path === '/' ? 'index.html' : `${path.slice(1)}.html`);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, html);
}
for (const [name, text] of Object.entries(files)) writeFileSync(join(dist, name), text);
rmSync(bundle, { recursive: true });
console.log(`Wrote ${pages.size} pages`);
