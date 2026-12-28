# syntax=docker/dockerfile:1
# NEXHR API — Multi-stage Production Dockerfile (Railway 1-Image / 3-Process)
# Targets: node dist/main.js | node dist/worker.main.js | node dist/device-gateway.main.js (or dist/tcp-relay.main.js)
# Includes Typst CLI + fontconfig + fonts-noto-core (Noto Sans Khmer) + Battambang TTF + poppler-utils (pdftoppm)
# + offline eng/khm tessdata_fast for zero-egress PDF/OCR & Khmer payslip rendering.

FROM node:22-bookworm-slim AS base
ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"
RUN --mount=type=cache,target=/var/cache/apt,sharing=locked \
    --mount=type=cache,target=/var/lib/apt,sharing=locked \
    apt-get update -y && apt-get install -y --no-install-recommends openssl ca-certificates
RUN corepack enable && corepack prepare pnpm@12.6.0 --activate
WORKDIR /app

# Static runtime assets stage (Typst binary, Battambang fonts, and official Khmer+English tessdata_fast)
# Keeps curl and xz-utils completely out of the final production runner image.
FROM node:22-bookworm-slim AS assets
ARG TYPST_VERSION=0.13.1
RUN --mount=type=cache,target=/var/cache/apt,sharing=locked \
    --mount=type=cache,target=/var/lib/apt,sharing=locked \
    apt-get update -y && apt-get install -y --no-install-recommends \
      ca-certificates \
      curl \
      xz-utils \
    && mkdir -p /assets/fonts/battambang /assets/bin /tessdata \
    && curl -fsSL "https://github.com/google/fonts/raw/main/ofl/battambang/Battambang-Regular.ttf" \
         -o /assets/fonts/battambang/Battambang-Regular.ttf \
    && curl -fsSL "https://github.com/google/fonts/raw/main/ofl/battambang/Battambang-Bold.ttf" \
         -o /assets/fonts/battambang/Battambang-Bold.ttf \
    && ARCH="$(dpkg --print-architecture)" \
    && case "$ARCH" in \
         amd64) TYPST_TARGET="x86_64-unknown-linux-musl" ;; \
         arm64) TYPST_TARGET="aarch64-unknown-linux-musl" ;; \
         *) echo "Unsupported architecture: $ARCH" >&2; exit 1 ;; \
       esac \
    && curl -fsSL "https://github.com/typst/typst/releases/download/v${TYPST_VERSION}/typst-${TYPST_TARGET}.tar.xz" \
         -o /tmp/typst.tar.xz \
    && tar -xJf /tmp/typst.tar.xz -C /tmp \
    && mv "/tmp/typst-${TYPST_TARGET}/typst" /assets/bin/typst \
    && chmod +x /assets/bin/typst \
    && rm -rf /tmp/typst.tar.xz "/tmp/typst-${TYPST_TARGET}" \
    && curl -fsSL "https://github.com/tesseract-ocr/tessdata_fast/raw/main/eng.traineddata" \
         -o /tessdata/eng.traineddata \
    && curl -fsSL "https://github.com/tesseract-ocr/tessdata_fast/raw/main/khm.traineddata" \
         -o /tessdata/khm.traineddata \
    && gzip -9 -k /tessdata/eng.traineddata /tessdata/khm.traineddata \
    && test -s /tessdata/eng.traineddata.gz \
    && test -s /tessdata/khm.traineddata.gz

# Build dependencies (includes devDeps + native build toolchain for argon2 if needed)
FROM base AS build-deps
RUN --mount=type=cache,target=/var/cache/apt,sharing=locked \
    --mount=type=cache,target=/var/lib/apt,sharing=locked \
    apt-get update -y && apt-get install -y --no-install-recommends python3 make g++
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml* ./
COPY prisma ./prisma
RUN --mount=type=cache,id=pnpm,target=/pnpm/store \
    pnpm install --frozen-lockfile

FROM build-deps AS build
COPY tsconfig.json tsconfig.build.json nest-cli.json ./
COPY src ./src
COPY scripts ./scripts
RUN pnpm prisma generate && pnpm run build

# Production dependencies (preserves generated .prisma/client, compiled argon2, and prisma CLI for Railway preDeployCommand)
FROM build AS prod-deps
RUN set -eux; \
    mkdir -p /tmp/prisma-gen; \
    PRISMA_CLIENT_DIR="$(dirname "$(node -e "console.log(require.resolve('@prisma/client'))")")"; \
    cp -a "${PRISMA_CLIENT_DIR}/../../.prisma" /tmp/prisma-gen/.prisma; \
    pnpm prune --prod --ignore-scripts; \
    PRISMA_CLIENT_DIR_PROD="$(dirname "$(node -e "console.log(require.resolve('@prisma/client'))")")"; \
    rm -rf "${PRISMA_CLIENT_DIR_PROD}/../../.prisma"; \
    cp -a /tmp/prisma-gen/.prisma "${PRISMA_CLIENT_DIR_PROD}/../../.prisma"; \
    rm -rf /tmp/prisma-gen; \
    pnpm rebuild argon2

FROM node:22-bookworm-slim AS runner
ENV NODE_ENV=production
ENV CHECKPOINT_DISABLE=1
ENV TYPST_BIN_PATH=/usr/local/bin/typst
ENV TYPST_FONT_PATHS=/usr/share/fonts
ENV TYPST_FONT_PATH=/usr/share/fonts
ENV TESSERACT_LANG_PATH=/app/tessdata
WORKDIR /app

# Install runtime OpenSSL, fontconfig, Noto Sans Khmer, and poppler-utils (pdftoppm) — NO curl / xz-utils in runner
RUN --mount=type=cache,target=/var/cache/apt,sharing=locked \
    --mount=type=cache,target=/var/lib/apt,sharing=locked \
    apt-get update -y && apt-get install -y --no-install-recommends \
      openssl \
      ca-certificates \
      fontconfig \
      fonts-noto-core \
      poppler-utils

COPY --from=assets /assets/bin/typst /usr/local/bin/typst
COPY --from=assets /assets/fonts/battambang /usr/share/fonts/truetype/battambang
RUN fc-cache -fv

COPY --from=assets --chown=node:node /tessdata ./tessdata
COPY --from=prod-deps --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/dist ./dist
COPY --from=build --chown=node:node /app/prisma ./prisma
COPY --from=build --chown=node:node /app/package.json ./package.json
RUN chown node:node /app

# Fail build if PrismaClient, prisma CLI, Typst, pdftoppm, or offline Khmer+English tessdata are missing
RUN node -e "const { PrismaClient } = require('@prisma/client'); console.log('prisma ok:', typeof PrismaClient)" \
    && node node_modules/prisma/build/index.js --version \
    && typst --version \
    && pdftoppm -v 2>&1 | head -n 1 \
    && test -s /app/tessdata/eng.traineddata.gz \
    && test -s /app/tessdata/khm.traineddata.gz

# Non-root runtime user
USER node

EXPOSE 4000 7788

LABEL org.opencontainers.image.source="https://github.com/nexhr/nexhr-api"
LABEL org.opencontainers.image.description="NEXHR Enterprise Multi-Tenant HRIS API (1-Image / 3-Process)"

# Default entrypoint (override in Railway per service for worker / device-gateway)
# Note: tesseract.js runs WASM offline using /app/tessdata (no native tesseract-ocr CLI bloat needed).
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD node -e "const http = require('node:http'); const port = process.env.PORT || 4000; const req = http.get({ host: '127.0.0.1', port, path: '/api/v1/health', timeout: 4000 }, (res) => { res.resume(); process.exit(res.statusCode === 200 ? 0 : 1); }); req.on('error', () => process.exit(1)); req.on('timeout', () => { req.destroy(); process.exit(1); });"

CMD ["node", "dist/main.js"]
