# syntax=docker/dockerfile:1

FROM oven/bun:1-alpine AS bun

FROM node:26-alpine AS base
ENV BUN_INSTALL=/usr/local \
    PUPPETEER_SKIP_DOWNLOAD=true \
    PUPPETEER_SKIP_CHROME_DOWNLOAD=true
COPY --from=bun /usr/local/bin/bun /usr/local/bin/bun
WORKDIR /workspace

FROM base AS deps
COPY package.json bun.lock nx.json tsconfig.base.json ./
COPY .npmrc ./
COPY eslint.config.mjs jest.config.ts jest.preset.mjs ./
COPY apps/public/project.json apps/public/tsconfig*.json ./apps/public/
RUN --mount=type=cache,target=/root/.bun/install/cache \
    set -eu; \
    bun install --frozen-lockfile

FROM deps AS builder
ARG APP_VERSION=dev
ENV APP_VERSION=$APP_VERSION

COPY apps/public ./apps/public
COPY libs ./libs

RUN find ./apps/public ./libs -type f \
    \( -name "*.ts" -o -name "*.js" -o -name "*.html" -o -name "*.json" \) \
    -exec sed -i "s/APP_VERSION_PLACEHOLDER/${APP_VERSION}/g" {} +
RUN bun x nx build public --configuration=production

FROM node:26-alpine AS runtime
ENV NODE_ENV=production \
  PORT=4000
WORKDIR /app
RUN addgroup -S app && adduser -S app -G app
COPY --from=builder --chown=app:app /workspace/dist/apps/public ./
COPY --from=builder --chown=app:app /workspace/dist/apps/public/3rdpartylicenses.txt ./browser/3rdpartylicenses.txt

USER app
EXPOSE 4000
CMD ["node", "server/runtime.mjs"]
