import { createServer } from 'node:http';
import { stat, readFile } from 'node:fs/promises';
import { extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('./public', import.meta.url)));
const PORT = Number(process.env.PORT || 4321);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
};

async function isFile(p) {
  try {
    return (await stat(p)).isFile();
  } catch {
    return false;
  }
}

function safePath(rel) {
  const cleaned = normalize(rel).replace(/^(\.\.(\/|\\|$))+/, '');
  const full = resolve(ROOT, cleaned.replace(/^\/+/, ''));
  return full.startsWith(ROOT) ? full : null;
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  const pathname = decodeURIComponent(url.pathname);

  if (pathname === '/health') {
    res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('ok');
    return;
  }

  if (pathname === '/api/list' || pathname === '/api/report') {
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: true, list: [] }));
    return;
  }

  const trimmed = pathname.length > 1 ? pathname.replace(/\/+$/, '') : '/';
  const candidates =
    trimmed === '/'
      ? ['index.html']
      : extname(trimmed)
        ? [trimmed]
        : [`${trimmed}.html`, join(trimmed, 'index.html')];

  for (const rel of candidates) {
    const full = safePath(rel);
    if (!full || !(await isFile(full))) continue;
    const ext = extname(full);
    const cache =
      ext === '.woff2'
        ? 'public, max-age=31536000, immutable'
        : 'public, max-age=300, stale-while-revalidate=3600';
    const body = await readFile(full);
    res.writeHead(200, {
      'content-type': MIME[ext] || 'application/octet-stream',
      'cache-control': cache,
    });
    res.end(body);
    return;
  }

  res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
  res.end('Not found');
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Ducat Tax Tips (tips.ducat.tax) listening on http://localhost:${PORT}`);
});
