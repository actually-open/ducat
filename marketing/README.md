# Ducat Tax Tips (`tips.ducat.tax`)

Static marketing site for `https://tips.ducat.tax` — all 386 federal tax breaks for 2026, state tax breaks, deadlines, Markdown twins (`.md`), `breaks.json`, `states.json`, and `llms.txt`.

Data adapted from [Every Tax Break](https://everytaxbreak.com) under CC BY 4.0.

## Run locally

```bash
node marketing/server.mjs
# http://localhost:4321
```

## Deploy to `tips.ducat.tax`

- **Vercel**: Set Root Directory to `marketing` (`vercel.json` serves `public/` with `cleanUrls: true`).
- **Cloudflare Pages**: Set Build Output Directory to `marketing/public` (no build command needed).
- **Render Web Service**: Root directory `marketing`, Start Command `node server.mjs`, Health Check `/health`.
