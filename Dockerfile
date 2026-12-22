# Production image for Ducat (API + built web app).
#
# Build:
#   docker build -t ducat:latest .
#
# Single-service mode (serves API and built web app on PORT, default 4000):
#   docker run --rm -p 4000:4000 --env-file .env ducat:latest
#
# Run database migrations:
#   docker run --rm --env-file .env ducat:latest pnpm migrate
#
# Split web-only service (serves web/dist and proxies /api to FLORIN_API_URL):
#   docker run --rm -p 4173:4173 -e FLORIN_API_URL=http://api:4000 ducat:latest pnpm --filter @florin/server web

FROM node:24-slim AS web-builder

RUN corepack enable
WORKDIR /app

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY server/package.json server/
COPY web/package.json web/
COPY mobile/package.json mobile/
COPY packages/core/package.json packages/core/
COPY packages/shared/package.json packages/shared/

RUN pnpm install --frozen-lockfile --filter "@florin/web..."

COPY packages/shared packages/shared
COPY web web

RUN pnpm --filter @florin/web build

FROM node:24-slim AS runtime

ENV COREPACK_HOME=/usr/local/share/corepack

RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates ffmpeg \
  && rm -rf /var/lib/apt/lists/* \
  && corepack enable

WORKDIR /app

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY server/package.json server/
COPY web/package.json web/
COPY mobile/package.json mobile/
COPY packages/core/package.json packages/core/
COPY packages/shared/package.json packages/shared/

RUN pnpm install --prod --frozen-lockfile --filter "@florin/server..."

COPY packages/core packages/core
COPY packages/shared packages/shared
COPY server server
COPY --from=web-builder /app/web/dist web/dist

ENV NODE_ENV=production
ENV PORT=4000

RUN chown -R node:node /app
USER node

EXPOSE 4000

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 4000) + '/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["server/node_modules/.bin/tsx", "server/src/server.ts"]
