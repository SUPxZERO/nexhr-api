# syntax=docker/dockerfile:1
# NEXHR API — Multi-stage Production Dockerfile (Railway 1-Image / 3-Process)
# Targets: node dist/main.js | node dist/worker.main.js | node dist/device-gateway.main.js (optional alias: dist/tcp-relay.main.js)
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

# Static runtime assets stage (Typst binary, Battambang fonts, official Khmer+English tessdata_fast,
# and optional offline quantized Xenova/multilingual-e5-small ONNX model when BAKE_ONNX_MODELS=1).
# All downloads use immutable commit SHAs or tagged releases verified with strict SHA-256 checksums.
# Keeps curl and xz-utils completely out of the final production runner image.
FROM node:22-bookworm-slim AS assets
ARG BAKE_ONNX_MODELS=0
ARG ONNX_E5_SMALL_COMMIT=761b726dd34fb83930e26aab4e9ac3899aa1fa78
ARG ONNX_E5_SMALL_MODEL_INT8_SHA256=4d24e2bc01a447951524466ef533e52944bf48509e6552810bcee1a2711cb02c
ARG ONNX_E5_SMALL_TOKENIZER_SHA256=0b44a9d7b51c3c62626640cda0e2c2f70fdacdc25bbbd68038369d14ebdf4c39
ARG GOOGLE_FONTS_COMMIT=d50d12f162efc7bde4ce60f64b03949c56c9f317
ARG BATTAMBANG_REGULAR_SHA256=1fd3eb9960911396cb7955f2c68afe5ee21c2c14f8097e945d05b768ed4de942
ARG BATTAMBANG_BOLD_SHA256=4cd10f7a56a7d9d1fb4184b2219821f8ad6f425be290243ef73c4ef3a80c86ff
ARG TESSDATA_FAST_COMMIT=87416418657359cb625c412a48b6e1d6d41c29bd
ARG TESSDATA_ENG_SHA256=7d4322bd2a7749724879683fc3912cb542f19906c83bcc1a52132556427170b2
ARG TESSDATA_KHM_SHA256=47f110575341b322052f3becbefee61a3ecf1ef549352b5d4d33d28afe30d099
ARG TYPST_VERSION=0.13.1
ARG TYPST_AMD64_SHA256=7d214bfeffc2e585dc422d1a09d2b144969421281e8c7f5d784b65fc69b5673f
ARG TYPST_ARM64_SHA256=4f5b7ee6e57fb639019ee0f6bffcf940edad228ede6ff5269a9f05a1544ceed4

RUN --mount=type=cache,target=/var/cache/apt,sharing=locked \
    --mount=type=cache,target=/var/lib/apt,sharing=locked \
    set -eux; \
    apt-get update -y && apt-get install -y --no-install-recommends \
      ca-certificates \
      curl \
      xz-utils; \
    mkdir -p /assets/fonts/battambang /assets/bin /tessdata; \
    curl -fsSL "https://raw.githubusercontent.com/google/fonts/${GOOGLE_FONTS_COMMIT}/ofl/battambang/Battambang-Regular.ttf" \
      -o /assets/fonts/battambang/Battambang-Regular.ttf; \
    curl -fsSL "https://raw.githubusercontent.com/google/fonts/${GOOGLE_FONTS_COMMIT}/ofl/battambang/Battambang-Bold.ttf" \
      -o /assets/fonts/battambang/Battambang-Bold.ttf; \
    printf '%s  %s\n%s  %s\n' \
      "${BATTAMBANG_REGULAR_SHA256}" "/assets/fonts/battambang/Battambang-Regular.ttf" \
      "${BATTAMBANG_BOLD_SHA256}" "/assets/fonts/battambang/Battambang-Bold.ttf" \
      | sha256sum -c -; \
    ARCH="$(dpkg --print-architecture)"; \
    case "$ARCH" in \
      amd64) TYPST_TARGET="x86_64-unknown-linux-musl"; TYPST_SHA256="${TYPST_AMD64_SHA256}" ;; \
      arm64) TYPST_TARGET="aarch64-unknown-linux-musl"; TYPST_SHA256="${TYPST_ARM64_SHA256}" ;; \
      *) echo "Unsupported architecture: $ARCH" >&2; exit 1 ;; \
    esac; \
    curl -fsSL "https://github.com/typst/typst/releases/download/v${TYPST_VERSION}/typst-${TYPST_TARGET}.tar.xz" \
      -o /tmp/typst.tar.xz; \
    printf '%s  %s\n' "${TYPST_SHA256}" "/tmp/typst.tar.xz" | sha256sum -c -; \
    tar -xJf /tmp/typst.tar.xz -C /tmp; \
    mv "/tmp/typst-${TYPST_TARGET}/typst" /assets/bin/typst; \
    chmod 0755 /assets/bin/typst; \
    rm -rf /tmp/typst.tar.xz "/tmp/typst-${TYPST_TARGET}"; \
    curl -fsSL "https://raw.githubusercontent.com/tesseract-ocr/tessdata_fast/${TESSDATA_FAST_COMMIT}/eng.traineddata" \
      -o /tessdata/eng.traineddata; \
    curl -fsSL "https://raw.githubusercontent.com/tesseract-ocr/tessdata_fast/${TESSDATA_FAST_COMMIT}/khm.traineddata" \
      -o /tessdata/khm.traineddata; \
    printf '%s  %s\n%s  %s\n' \
      "${TESSDATA_ENG_SHA256}" "/tessdata/eng.traineddata" \
      "${TESSDATA_KHM_SHA256}" "/tessdata/khm.traineddata" \
      | sha256sum -c -; \
    gzip -9 -k /tessdata/eng.traineddata /tessdata/khm.traineddata; \
    chmod 0644 /assets/fonts/battambang/*.ttf /tessdata/*; \
    test -s /tessdata/eng.traineddata.gz; \
    test -s /tessdata/khm.traineddata.gz; \
    mkdir -p /models; \
    if [ "${BAKE_ONNX_MODELS}" = "1" ]; then \
      mkdir -p /models/multilingual-e5-small/onnx; \
      HF_BASE="https://huggingface.co/Xenova/multilingual-e5-small/resolve/${ONNX_E5_SMALL_COMMIT}"; \
      curl -fsSL "${HF_BASE}/config.json" -o /models/multilingual-e5-small/config.json; \
      curl -fsSL "${HF_BASE}/quant_config.json" -o /models/multilingual-e5-small/quant_config.json; \
      curl -fsSL "${HF_BASE}/special_tokens_map.json" -o /models/multilingual-e5-small/special_tokens_map.json; \
      curl -fsSL "${HF_BASE}/tokenizer_config.json" -o /models/multilingual-e5-small/tokenizer_config.json; \
      curl -fsSL "${HF_BASE}/tokenizer.json" -o /models/multilingual-e5-small/tokenizer.json; \
      curl -fsSL "${HF_BASE}/onnx/model_int8.onnx" -o /models/multilingual-e5-small/onnx/model_int8.onnx; \
      printf '%s  %s\n%s  %s\n' \
        "${ONNX_E5_SMALL_TOKENIZER_SHA256}" "/models/multilingual-e5-small/tokenizer.json" \
        "${ONNX_E5_SMALL_MODEL_INT8_SHA256}" "/models/multilingual-e5-small/onnx/model_int8.onnx" \
        | sha256sum -c -; \
      chmod -R u=rwX,go=rX /models; \
    fi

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
ARG BAKE_ONNX_MODELS=0
ENV NODE_ENV=production
ENV CHECKPOINT_DISABLE=1
ENV TMPDIR=/tmp
ENV XDG_CACHE_HOME=/var/cache/nexhr
ENV TYPST_BIN_PATH=/usr/local/bin/typst
ENV TYPST_FONT_PATHS=/usr/share/fonts
ENV TYPST_FONT_PATH=/usr/share/fonts
ENV TESSERACT_LANG_PATH=/app/tessdata
ENV ONNX_MODEL_PATH=/app/models/multilingual-e5-small
ENV ONNX_ALLOW_REMOTE_MODELS=false
ENV OMP_NUM_THREADS=1
ENV ORT_NUM_THREADS=1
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

COPY --from=assets --chown=root:root /assets/bin/typst /usr/local/bin/typst
COPY --from=assets --chown=root:root /assets/fonts/battambang /usr/share/fonts/truetype/battambang
RUN fc-cache -fv

# Copy immutable runtime application artifacts owned by root:root (read/exec only for runtime USER node)
COPY --from=assets --chown=root:root /tessdata ./tessdata
COPY --from=assets --chown=root:root /models ./models
COPY --from=prod-deps --chown=root:root /app/node_modules ./node_modules
COPY --from=build --chown=root:root /app/dist ./dist
COPY --from=build --chown=root:root /app/prisma ./prisma
COPY --from=build --chown=root:root /app/package.json ./package.json

# 3-process role-aware container healthcheck script (api | worker | device-gateway)
COPY --chown=root:root --chmod=0555 <<'EOF' /usr/local/bin/nexhr-healthcheck.cjs
'use strict';

const fs = require('node:fs');
const http = require('node:http');
const { createRequire } = require('node:module');

const PROBE_TIMEOUT_MS = 4000;

function readPid1RoleEnv() {
  try {
    const raw = fs.readFileSync('/proc/1/environ', 'utf8');
    for (const entry of raw.split('\0')) {
      if (entry.startsWith('NEXHR_PROCESS_ROLE=')) {
        const value = entry.slice('NEXHR_PROCESS_ROLE='.length).trim().toLowerCase();
        if (value) return value;
      }
    }
  } catch {
    // Ignore when procfs is unavailable or unreadable
  }
  return '';
}

function resolveProcessRole() {
  const fromEnv = (process.env.NEXHR_PROCESS_ROLE || '').trim().toLowerCase();
  if (fromEnv) return fromEnv;

  const fromPid1Env = readPid1RoleEnv();
  if (fromPid1Env) return fromPid1Env;

  try {
    const cmdline = fs.readFileSync('/proc/1/cmdline', 'utf8').replace(/\0/g, ' ');
    if (cmdline.includes('worker.main.js')) return 'worker';
    if (cmdline.includes('device-gateway.main.js') || cmdline.includes('tcp-relay.main.js')) {
      return 'device-gateway';
    }
  } catch {
    // Fall back to default api role
  }
  return 'api';
}

function parsePort(raw, fallback) {
  const trimmed = (raw || '').trim();
  if (!/^\d+$/.test(trimmed)) return fallback;
  const parsed = Number.parseInt(trimmed, 10);
  return parsed >= 1 && parsed <= 65535 ? parsed : fallback;
}

function probeHttp(port, path) {
  return new Promise((resolve) => {
    const req = http.get(
      { host: '127.0.0.1', port, path, timeout: PROBE_TIMEOUT_MS },
      (res) => {
        res.resume();
        resolve(res.statusCode === 200);
      },
    );
    req.on('error', () => resolve(false));
    req.on('timeout', () => {
      req.destroy();
      resolve(false);
    });
  });
}

async function probeWorkerLiveness() {
  const redisUrl = (process.env.REDIS_URL || '').trim() || 'redis://127.0.0.1:6379';
  const appRequire = createRequire('/app/package.json');
  const Redis = appRequire('ioredis');
  const client = new Redis(redisUrl, {
    lazyConnect: true,
    maxRetriesPerRequest: 1,
    retryStrategy: () => null,
    enableReadyCheck: false,
    connectTimeout: 3000,
    commandTimeout: 3000,
    enableOfflineQueue: false,
  });
  client.on('error', () => {});
  try {
    await client.connect();
    const raw = await client.get('worker:liveness');
    if (typeof raw !== 'string' || raw.length === 0) return false;
    const payload = JSON.parse(raw);
    return Boolean(payload && payload.status === 'alive');
  } catch {
    return false;
  } finally {
    try {
      await client.quit();
    } catch {
      // Ignore teardown errors
    }
    try {
      client.disconnect();
    } catch {
      // Ignore disconnect errors
    }
  }
}

async function main() {
  const hardTimeout = setTimeout(() => process.exit(1), PROBE_TIMEOUT_MS + 500);
  hardTimeout.unref();

  const role = resolveProcessRole();
  let healthy = false;

  if (role === 'worker') {
    healthy = await probeWorkerLiveness();
  } else if (role === 'device-gateway' || role === 'gateway') {
    const rawPort =
      (process.env.PORT || '').trim() ||
      (process.env.DEVICE_GATEWAY_PORT || '').trim();
    const port = parsePort(rawPort, 7788);
    healthy = await probeHttp(port, '/api/v1/health');
  } else if (role === 'api') {
    const port = parsePort(process.env.PORT, 4000);
    healthy = await probeHttp(port, '/api/v1/health');
  } else {
    process.stderr.write(`Unknown NEXHR_PROCESS_ROLE: ${role}\n`);
    process.exit(1);
  }

  process.exit(healthy ? 0 : 1);
}

main().catch(() => process.exit(1));
EOF

# Enforce root:root 0755/0644 on /app (non-writable by runtime user) and create dedicated non-code cache dir for node
RUN chown root:root /app \
    && chmod 0755 /app /usr/local/bin/typst \
    && chmod -R u=rwX,go=rX /app \
    && mkdir -p /var/cache/nexhr \
    && chown node:node /var/cache/nexhr \
    && chmod 0750 /var/cache/nexhr

# Non-root runtime user
USER node

# Fail build as non-root runtime user if artifacts are missing, writable by node, or toolchain is broken
RUN test "$(id -u)" -ne 0 \
    && test ! -w /app \
    && test ! -w /app/dist \
    && test ! -w /app/package.json \
    && test -w /tmp \
    && test -w /var/cache/nexhr \
    && node -e "const { PrismaClient } = require('@prisma/client'); console.log('prisma ok:', typeof PrismaClient)" \
    && node node_modules/prisma/build/index.js --version \
    && node --check /usr/local/bin/nexhr-healthcheck.cjs \
    && typst --version \
    && pdftoppm -v 2>&1 | head -n 1 \
    && fc-list : family | grep -qiE "Khmer|Battambang" \
    && test -s /app/dist/main.js \
    && test -s /app/dist/worker.main.js \
    && test -s /app/dist/device-gateway.main.js \
    && test -s /app/tessdata/eng.traineddata \
    && test -s /app/tessdata/khm.traineddata \
    && test -s /app/tessdata/eng.traineddata.gz \
    && test -s /app/tessdata/khm.traineddata.gz \
    && test -d /app/models \
    && test ! -w /app/models \
    && ([ "${BAKE_ONNX_MODELS}" != "1" ] || (test -s /app/models/multilingual-e5-small/onnx/model_int8.onnx && test -s /app/models/multilingual-e5-small/tokenizer.json))

EXPOSE 4000 7788

LABEL org.opencontainers.image.source="https://github.com/nexhr/nexhr-api"
LABEL org.opencontainers.image.description="NEXHR Enterprise Multi-Tenant HRIS API (1-Image / 3-Process)"

# Role-aware healthcheck honoring NEXHR_PROCESS_ROLE (api | worker | device-gateway) with PID-1 fallback.
# Note: tesseract.js runs WASM offline using /app/tessdata (no native tesseract-ocr CLI bloat needed).
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD ["node", "/usr/local/bin/nexhr-healthcheck.cjs"]

CMD ["node", "dist/main.js"]
