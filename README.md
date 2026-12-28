# NEXHR API (`nexhr-api`)

NEXHR Enterprise Multi-Tenant HRIS API — a 5-layer modular monolith built with **NestJS 11**, **Prisma 6**, **PostgreSQL 16** (PostGIS + pgvector), **Redis + BullMQ**, **Cloudflare R2**, and **Typst** for Khmer/English PDF generation.

## Architecture: 5-Layer Separation of Concerns

```text
UI (nexhr-web)
  └──► API (nexhr-api Controllers / Guards)
         └──► Services (Domain Services + 4-Module Pluggable Rule Engine + 6-Stage Knowledge Prep)
                └──► Data Access (Repository Interfaces + Prisma / Redis / R2 Adapters)
                       └──► Database (Railway PostgreSQL 16 [PostGIS + pgvector] + Redis + Cloudflare R2)
```

- Domain services and the rule engine depend strictly on repository interfaces (Dependency Inversion).
- `TenantPrismaService` enforces multi-tenant Row-Level Security (RLS) inside `data-access/prisma/`.
- Cambodian Labor Law statutory night-work window is enforced as `22:00–05:00`.

## Tech Stack

- **Runtime & Framework**: Node.js `>=22.0.0`, NestJS 11, TypeScript 5.8, `pnpm@12.6.0`
- **Database & RLS**: PostgreSQL 16 with `postgis` and `pgvector`, Prisma 6
- **Queue & Cache**: Redis (`ioredis`) + BullMQ 5
- **Object Storage**: Cloudflare R2 (S3-compatible via `@aws-sdk/client-s3`)
- **Auth & Security**: Argon2id, RS256 JWT, WebAuthn (`@simplewebauthn/server`), TOTP (`otplib`), Helmet
- **Documents & OCR**: Typst CLI (`Noto Sans Khmer` / `Battambang`), `tesseract.js`, `unpdf`, `mammoth`
- **Biometric Gateway**: WebSocket server (`ws`) for Timmy `TM-AI06F` devices (WSS `:443` + Railway TCP Proxy)
- **Testing & Quality**: Vitest (unit & integration), ESLint 9, Prettier, OpenAPI 3.1 export

## Prerequisites

- **Node.js** `>= 22.0.0`
- **pnpm** `12.6.0` (recommended via Corepack: `corepack enable`)
- **Docker** (for local PostgreSQL 16 with PostGIS/pgvector and Redis via `docker-compose.dev.yml`)

## Local Quickstart

```bash
# 1. Start local PostgreSQL 16 (PostGIS + pgvector) and Redis
docker compose up -d
# (or: pnpm db:up — stop later with: docker compose down / pnpm db:down)

# 2. Copy environment template and adjust values if needed
cp .env.example .env

# 3. Install dependencies
pnpm install

# 4. First time only: generate Prisma client, apply migrations, and seed dev data
pnpm db:setup

# 5. Start the API in watch mode
pnpm dev
```

## Available Scripts

| Script | Description |
| --- | --- |
| `pnpm dev` | Run the API server in development watch mode (alias for `pnpm start:dev`) |
| `pnpm db:up` | Start local PostgreSQL 16 and Redis containers (`docker compose up -d`) |
| `pnpm db:down` | Stop local PostgreSQL 16 and Redis containers (`docker compose down`) |
| `pnpm db:setup` | Generate Prisma client, apply migrations, and seed dev data |
| `pnpm start:dev` | Run the API server in development watch mode |
| `pnpm start:prod` | Run the compiled API server (`dist/main.js`) |
| `pnpm start:worker` | Run the BullMQ background worker (`dist/worker.main.js`) |
| `pnpm start:device-gateway` | Run the Timmy `TM-AI06F` biometric WebSocket gateway (`dist/device-gateway.main.js`) |
| `pnpm build` | Build the NestJS application into `dist/` |
| `pnpm typecheck` | Run TypeScript type checking (`tsc --noEmit`) |
| `pnpm lint` | Run ESLint across `src/**/*.ts` |
| `pnpm check:layers` | Verify 5-layer architecture boundary rules |
| `pnpm openapi:export` | Build and export the OpenAPI 3.1 specification |
| `pnpm test` | Run unit tests with Vitest |
| `pnpm test:integration` | Run integration tests (`vitest.integration.config.ts`) |

## Environment Configuration

See [`.env.example`](./.env.example) for the complete list of variables.

- **`DATABASE_URL`**: Must connect using the least-privilege `nexhr_app` role (`NOSUPERUSER NOBYPASSRLS`) at runtime.
- **`DIRECT_URL`**: Superuser/DDL owner connection used **only** for `pnpm prisma migrate deploy` and `pnpm prisma db seed`.
- **`REDIS_URL`**: Single Redis connection string for caching, Socket.IO adapter, and BullMQ queues.
- **`R2_*`**: Cloudflare R2 credentials, bucket, and public `.pmtiles` map URL (`R2_PUBLIC_MAPS_URL`).
- **`PII_ENCRYPTION_KEY`, `TELEGRAM_BOT_SECRET_KEY`, `APPROVAL_HMAC_SECRET`, `QR_TOTP_SECRET`**: Generate unique 32-byte keys (`openssl rand -base64 32`) for production.
- **Never commit `.env` or production secrets.**

## Production Deployment (Railway)

`nexhr-api` uses a **1-Image / 3-Process** architecture on Railway:

- **API service**: configured via [`railway.toml`](./railway.toml) (`node dist/main.js`, healthcheck `/api/v1/health`)
- **Worker service**: configured via [`railway.worker.toml`](./railway.worker.toml) (`node --max-old-space-size=768 dist/worker.main.js`, no HTTP healthcheck)
- **Device Gateway service**: configured via [`railway.gateway.toml`](./railway.gateway.toml) (`node dist/device-gateway.main.js`, healthcheck `/health`)

Production infrastructure requirements:

1. **PostgreSQL 16 (PostGIS + pgvector)**: Deployed via custom `docker/Dockerfile.postgres` backed by a Railway Volume.
2. **Railway Managed Redis**: Connected via private network `REDIS_URL`.
3. **Cloudflare R2**: Object storage for payslips, documents, and `.pmtiles` vector maps (`infra/r2-maps-cors.json`).
4. **Custom Root Domain**: Host the API at `api.<domain>` with `COOKIE_DOMAIN=.<domain>` and `CORS_ORIGIN=https://app.<domain>` so `SameSite=Lax; HttpOnly; Secure` cookies work natively on Safari/iOS PWAs.
5. **Dual Biometric Transport**: Public WSS `:443` plus Railway TCP Proxy plain `ws://` for legacy `TM-AI06F` firmware, secured with SN + `hwFingerprint` pinning and optional `DEVICE_ALLOWED_IPS`.
6. **Typst & Khmer Fonts**: Typst CLI, `fontconfig`, and `Noto Sans Khmer` / `Battambang` are baked into the production `Dockerfile`.

## License

`UNLICENSED` (Private/Internal project).
