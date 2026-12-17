// Second half of `pnpm build`: writes the public pages into dist/pages, with the sitemap, robots.txt and llms.txt.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dist = join(root, 'dist');
const bundle = join(root, 'dist-prerender');

await build({ root, logLevel: 'warn', build: { ssr: 'src/site/prerender.tsx', rolldownOptions: { input: 'src/site/prerender.tsx' }, outDir: bundle, emptyOutDir: true, copyPublicDir: false } });
const { render } = await import(join(bundle, 'prerender.js'));

// The stylesheets of the app's entry (type, colours, resets) and of the public pages, in the order the app loads them
const manifest = JSON.parse(readFileSync(join(dist, '.vite/manifest.json'), 'utf8'));
const styles = new Set();
const seen = new Set();
const collect = (key) => {
  if (seen.has(key)) return;
  seen.add(key);
  const chunk = manifest[key];
  if (!chunk) throw new Error(`${key} is not in the build manifest`);
  for (const imported of chunk.imports ?? []) collect(imported);
  for (const css of chunk.css ?? []) styles.add(`/${css}`);
};
collect('index.html');
collect('src/site/SiteRoute.tsx');

const { pages, files } = render(readFileSync(join(dist, 'index.html'), 'utf8'), [...styles], {
  site: `/${manifest['src/site/static-page.ts'].file}`,
  calculators: `/${manifest['src/site/calculator-page.ts'].file}`,
});
for (const [path, html] of pages) {
  const file = join(dist, 'pages', path === '/' ? 'index.html' : `${path.slice(1)}.html`);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, html);
}
for (const [name, text] of Object.entries(files)) writeFileSync(join(dist, name), text);
rmSync(bundle, { recursive: true });
rmSync(join(dist, '.vite'), { recursive: true });
console.log(`Wrote ${pages.size} public pages`);
