# syntax=docker/dockerfile:1
FROM oven/bun:1 AS bun

FROM node:26-trixie-slim AS base
ENV BUN_INSTALL=/usr/local \
    PLAYWRIGHT_BROWSERS_PATH=/ms-playwright \
    PUPPETEER_SKIP_DOWNLOAD=true \
    PUPPETEER_SKIP_CHROME_DOWNLOAD=true

COPY --from=bun /usr/local/bin/bun /usr/local/bin/bun

WORKDIR /workspace

FROM base AS deps
COPY package.json bun.lock ./
COPY .npmrc ./

RUN --mount=type=cache,target=/root/.bun/install/cache \
    set -eu; \
    bun install --frozen-lockfile

FROM deps AS playwright
RUN bun x playwright install --only-shell chromium

FROM deps AS prisma-deps
COPY apps/backend/prisma.config.ts ./apps/backend/prisma.config.ts
COPY apps/backend/prisma ./apps/backend/prisma
COPY tools/generate-audience-relations.mjs ./tools/generate-audience-relations.mjs

RUN DATABASE_URL="postgresql://user:password@localhost:5432/db?schema=public" \
    bun x prisma generate --schema apps/backend/prisma/schema

FROM prisma-deps AS builder
WORKDIR /workspace

ARG APP_VERSION=dev
ENV APP_VERSION=$APP_VERSION

COPY nx.json tsconfig.base.json ./
COPY eslint.config.mjs jest.config.ts jest.preset.mjs ./

COPY apps/backend ./apps/backend
COPY --from=prisma-deps /workspace/apps/backend/src/app/audiences/audience-relations.generated.ts ./apps/backend/src/app/audiences/audience-relations.generated.ts
COPY libs ./libs
COPY certificate-templates ./certificate-templates

RUN find ./apps/backend -type f \
    \( -name "*.ts" -o -name "*.js" -o -name "*.json" \) \
    -exec sed -i "s/APP_VERSION_PLACEHOLDER/${APP_VERSION}/g" {} +
RUN bun x nx run backend:build

FROM base AS production-deps
ENV NODE_ENV=production

COPY --from=builder /workspace/dist/apps/backend/package.json /workspace/dist/apps/backend/bun.lock ./
COPY .npmrc ./
RUN --mount=type=cache,target=/root/.bun/install/cache \
    bun install --frozen-lockfile --production

COPY --from=prisma-deps /workspace/node_modules/.prisma ./node_modules/.prisma
COPY --from=prisma-deps /workspace/node_modules/@prisma/engines ./node_modules/@prisma/engines
RUN find node_modules -type f \
    \( -name "*.map" -o -name "*.d.ts" -o -name "*.d.mts" -o -name "*.d.cts" \) -delete

COPY apps/backend/prisma.config.ts ./apps/backend/prisma.config.ts
COPY apps/backend/prisma ./apps/backend/prisma

FROM node:26-trixie-slim AS runtime
ENV NODE_ENV=production \
    PORT=3000 \
    PLAYWRIGHT_BROWSERS_PATH=/ms-playwright

WORKDIR /app

RUN --mount=type=bind,from=deps,source=/workspace/node_modules/playwright-core,target=/workspace-src,readonly \
    cd /workspace-src \
    && node cli.js install-deps chromium \
    && apt-get update \
    && apt-get install -y --no-install-recommends dumb-init poppler-utils qpdf \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd --system app \
    && useradd --system --gid app --home-dir /app app

COPY --from=production-deps --chown=app:app /workspace/node_modules ./node_modules
COPY --from=production-deps --chown=app:app /workspace/apps/backend/prisma.config.ts ./apps/backend/prisma.config.ts
COPY --from=production-deps --chown=app:app /workspace/apps/backend/prisma ./apps/backend/prisma

COPY --from=builder --chown=app:app --exclude=*.map --exclude=bun.lock /workspace/dist/apps/backend/ ./
COPY --from=playwright --chown=app:app /ms-playwright /ms-playwright

USER app

RUN test -s node_modules/@fontsource-variable/inter/files/inter-latin-wght-normal.woff2 \
    && node -e "require('@prisma/client'); require('sharp')" \
    && cd /app/apps/backend \
    && export DATABASE_URL="postgresql://user:password@localhost:5432/db?schema=public" \
    && node /app/node_modules/prisma/build/index.js validate --config /app/apps/backend/prisma.config.ts \
    && node /app/node_modules/prisma/build/index.js migrate deploy --help >/dev/null

EXPOSE 3000 50051

ENTRYPOINT ["dumb-init", "--"]
CMD ["node", "main.js"]
