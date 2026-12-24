# syntax=docker/dockerfile:1
# NEXHR API — Multi-stage Production Dockerfile (Railway 1-Image / 3-Process)
# Targets: node dist/main.js | node dist/worker.main.js | node dist/device-gateway.main.js (or dist/tcp-relay.main.js)
# Includes Typst CLI + fontconfig + fonts-noto-core (Noto Sans Khmer) + Battambang TTF for Khmer payslip PDFs.

FROM node:22-bookworm-slim AS base
ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"
RUN --mount=type=cache,target=/var/cache/apt,sharing=locked \
    --mount=type=cache,target=/var/lib/apt,sharing=locked \
    apt-get update -y && apt-get install -y --no-install-recommends openssl ca-certificates
RUN corepack enable && corepack prepare pnpm@12.6.0 --activate
WORKDIR /app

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

# Production-only dependencies (preserves generated .prisma/client + compiled argon2 native binary)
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
ENV TYPST_BIN_PATH=/usr/local/bin/typst
ENV TYPST_FONT_PATH=/usr/share/fonts
ARG TYPST_VERSION=0.13.1
WORKDIR /app

# Install runtime OpenSSL, Typst PDF engine, Noto Sans Khmer, and Battambang TTF
RUN --mount=type=cache,target=/var/cache/apt,sharing=locked \
    --mount=type=cache,target=/var/lib/apt,sharing=locked \
    apt-get update -y && apt-get install -y --no-install-recommends \
      openssl \
      ca-certificates \
      curl \
      xz-utils \
      fontconfig \
      fonts-noto-core \
    && mkdir -p /usr/share/fonts/truetype/battambang \
    && curl -fsSL "https://github.com/google/fonts/raw/main/ofl/battambang/Battambang-Regular.ttf" \
         -o /usr/share/fonts/truetype/battambang/Battambang-Regular.ttf \
    && curl -fsSL "https://github.com/google/fonts/raw/main/ofl/battambang/Battambang-Bold.ttf" \
         -o /usr/share/fonts/truetype/battambang/Battambang-Bold.ttf \
    && ARCH="$(dpkg --print-architecture)" \
    && case "$ARCH" in \
         amd64) TYPST_TARGET="x86_64-unknown-linux-musl" ;; \
         arm64) TYPST_TARGET="aarch64-unknown-linux-musl" ;; \
         *) echo "Unsupported architecture: $ARCH" >&2; exit 1 ;; \
       esac \
    && curl -fsSL "https://github.com/typst/typst/releases/download/v${TYPST_VERSION}/typst-${TYPST_TARGET}.tar.xz" -o /tmp/typst.tar.xz \
    && tar -xJf /tmp/typst.tar.xz -C /tmp \
    && mv "/tmp/typst-${TYPST_TARGET}/typst" /usr/local/bin/typst \
    && chmod +x /usr/local/bin/typst \
    && rm -rf /tmp/typst.tar.xz "/tmp/typst-${TYPST_TARGET}" \
    && fc-cache -fv

COPY --from=prod-deps --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/dist ./dist
COPY --from=build --chown=node:node /app/prisma ./prisma
COPY --from=build --chown=node:node /app/package.json ./package.json
RUN chown -R node:node /app

# Fail build if generated .prisma/client did not make it into the runner image
RUN node -e "const { PrismaClient } = require('@prisma/client'); console.log('prisma ok:', typeof PrismaClient)"

# Non-root runtime user
USER node

EXPOSE 4000 7788

# Default entrypoint (override in Railway per service for worker / device-gateway)
CMD ["node", "dist/main.js"]
