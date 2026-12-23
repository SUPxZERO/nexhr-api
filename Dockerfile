# NEXHR API — Multi-stage Production Dockerfile (Railway 1-Image / 3-Process)
# Targets: node dist/main.js | node dist/worker.main.js | node dist/tcp-relay.main.js
# Includes Typst CLI + fontconfig + fonts-noto-core (Noto Sans Khmer / Battambang) for payslip PDFs (Loophole #4).

FROM node:22-bookworm-slim AS base
ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"
RUN apt-get update -y && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/*
RUN corepack enable && corepack prepare pnpm@latest --activate
WORKDIR /app

FROM base AS deps
COPY package.json pnpm-lock.yaml* pnpm-workspace.yaml* ./
COPY prisma ./prisma
RUN pnpm install --frozen-lockfile || pnpm install

FROM deps AS build
COPY tsconfig.json tsconfig.build.json nest-cli.json ./
COPY src ./src
COPY scripts ./scripts
RUN pnpm prisma generate && pnpm run build

FROM node:22-bookworm-slim AS runner
ENV NODE_ENV=production
ENV TYPST_BIN_PATH=/usr/local/bin/typst
ENV TYPST_FONT_PATH=/usr/share/fonts
ARG TYPST_VERSION=0.13.1
WORKDIR /app

# Install runtime OpenSSL, Typst PDF engine dependencies, and Khmer/Latin Noto fonts
RUN apt-get update -y && apt-get install -y --no-install-recommends \
      openssl \
      ca-certificates \
      curl \
      xz-utils \
      fontconfig \
      fonts-noto-core \
    && rm -rf /var/lib/apt/lists/* \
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

COPY --from=deps /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=build /app/prisma ./prisma
COPY --from=build /app/package.json ./package.json

# Non-root runtime user
RUN chown -R node:node /app
USER node

EXPOSE 4000 7788

# Default entrypoint (override in Railway per service for worker / device-gateway)
CMD ["node", "dist/main.js"]
