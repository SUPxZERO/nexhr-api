> [!IMPORTANT]
> **Phase-2 Zero-Loophole Addendum (D12–D20, 2026-12-23):**
> - **D12–D13 (`TM-AI06F` Union Timmy AiFace):** Hardware is **Timmy AiFace JSON WebSocket**, NOT ZKTeco ADMS or raw binary TCP `:5005`. Runs via **`nexhr-device-gateway`** on Railway supporting dual transport: public **WSS `:443`** for TLS-capable firmware and **Railway TCP Proxy (plain `ws://`)** for legacy firmware, with SN + `hwFingerprint` pinning, optional `DEVICE_ALLOWED_IPS` allowlist, Sprint-0 wire-capture profile (`TIMMY_V1`/`TIMMY_ALT`), `BiometricRawLog` durable ACK & `UNMAPPED_ENROLL_ID` safety net, `setuserinfo` (`backupnum: 50`) cross-branch sync, `deleteuser` (`backupnum: 12`) offboarding wipe (`>4h` escalation), and 90-day snapshot retention.
> - **D14–D15 (8 Flexible Attendance Modes):** `AttendanceModeRegistry` supports `FIXED_SHIFT`, `MULTI_SEGMENT_SPLIT`, `CROSS_DAY_CONTINUOUS` (`>24h`), `OPEN_FLEX_HOURS`, `SINGLE_SCAN_PRESENCE`, `N_SCAN_PRESENCE` (`min_gap=30m`, `>=4h=1.0d`, `30m–4h=0.5d`), `AUTO_MATCH_SHIFT_POOL`, and `EXEMPT_AUTO_PRESENT` (core 5 enabled in R1). Outputs zero-multiplier `DailyAttendanceSummary` locked with `PayrollCycle` (`ZERO_EXCEPTION` default).
> - **D16–D17 (Universal Payroll & Countables):** `PayGroup` (default `FIXED_26`, configurable calendar/scheduled), unlimited `CountableMetricDefinition` + `EmployeeMetricEntry`, versioned `PayrollComponentDefinition` + `PayslipLineItem`, safe pure `decimal.js` AST walker (Kahn phase-ordered DAG, depth `<=8`/nodes `<=64`, zero `eval`), MTD ToS/NSSF true-up, leavers always included for final pay, penalties OFF by default.
> - **D18–D20 (Universal Approvals, Change Visibility & Privacy):** `ChangeRequest` (`microdiff` + Dry-Run + forward-only rollback), `ApprovalPolicy`/`Stage`/`Delegation`/`ActionLog` (`hyper-POS` Adapter Registry, NO self-approval bypass!), strict Four-Eyes SoD, optimistic `targetVersion` auto-invalidation, Telegram HMAC low-risk one-tap only, SLA auto-escalate (never auto-approve), `PayrollAdjustment` for closed periods (`>31d` backdate extra stage), `DeductionCarryForward` (`minNetPay >= 0`), encrypted `netPayEnc`, and DB immutability triggers on frozen snapshots & locked summaries/payslips.

# `nexhr-api` Engineering Rules & Architecture Guardrails (`AGENTS.md`)

Drop-in agent & developer contract for the **NEXHR NestJS Modular Monolith**, hosted on **Railway** (1-Image / 3-Process) alongside **Custom Railway PostgreSQL 16** (`docker/Dockerfile.postgres` + persistent Volume: PostGIS + pgvector), **Railway Managed Redis**, and **Cloudflare R2** (S3-compatible object storage, `$0` egress).
Frontend (`nexhr-web`) is hosted separately as a standalone repo on **Vercel**. There is **NO** separate `infra/` repository, no self-hosted VPS, no Caddy, no PgBouncer, no SeaweedFS, no MinIO, and no Syncthing.

Canonical references: `thesis/architecture/MODULE_AND_SUBMODULE_BLUEPRINT.md` and `thesis/architecture/ADR_0001_TO_0012.md`.

---

## 1. Repository Topology, Custom Domain & 1-Image / 3-Process Runtime (Railway)
**Production Custom Root Domain (Loophole #1):** Deploy under a shared root domain (`app.<domain>` on Vercel, `api.<domain>` on Railway, `maps.<domain>` on Cloudflare R2) with `COOKIE_DOMAIN=.<domain>` so `SameSite=Lax; HttpOnly; Secure` session cookies work natively on Safari/iOS PWA without cross-site blocking.

`nexhr-api` is a standalone 100% TypeScript NestJS Modular Monolith (`node:22-bookworm-slim` LTS, `pnpm` — never Node 20 EOL) deployed from a single `Dockerfile` (including **Typst CLI + `fontconfig` + `fonts-noto-core`** for `Noto Sans Khmer` / `Battambang` PDF rendering — Loophole #4) + `railway.toml` into **three isolated Railway services**:
1. **`nexhr-api`** (`src/main.ts` -> `node dist/main.js`, `railway.toml`, `NEXHR_PROCESS_ROLE=api`, binds `0.0.0.0:${PORT:-4000}`): OpenAPI 3.1 REST (`/api/v1/*`), health check (`/api/v1/health`), Socket.IO (`@socket.io/redis-adapter`), and Lean Self-Hosted NestJS Auth (`Argon2id` on Linux prod image + `RS256/EdDSA` JWT + `UserSession`/`token_version` + `@simplewebauthn/server` + `otplib` TOTP + Telegram OTP recovery). CORS allows the Vercel `nexhr-web` origin with `credentials: true`.
2. **`nexhr-worker`** (`src/worker.main.ts` -> `node dist/worker.main.js`, `railway.worker.toml`, `NEXHR_PROCESS_ROLE=worker`, Redis `worker:liveness` healthcheck): BullMQ queues on Railway Managed Redis (`REDIS_URL`) at strict concurrencies:
   - `attendance-ingest`: **20**
   - `payroll-pdf-generate`: **4** (**Typst** CLI baked into `Dockerfile`, `Noto Sans Khmer` + `Battambang`, searchable PDF uploaded to Cloudflare R2 + Telegram PNG)
   - `cv-eval-local`: **8** (`unpdf` / `mammoth.js` / conditional `$0` `tesseract.js` with local `TESSERACT_LANG_PATH` / INT8 `onnxruntime-node`)
   - `report-exports`: **2**
   - `notifications-dispatch`: **10** (PostgreSQL `telegram_outbox` `FOR UPDATE SKIP LOCKED` + auto-VAPID Web Push)
   - `maintenance-worm`: **1** (sequential WORM SHA-256 chain check & JIT expiry)
3. **`nexhr-device-gateway`** (`src/device-gateway.main.ts` -> `node dist/device-gateway.main.js`, `railway.gateway.toml`, `NEXHR_PROCESS_ROLE=device-gateway`, `0.0.0.0:${PORT:-${DEVICE_GATEWAY_PORT:-7788}}`, healthcheck `/api/v1/health` + `/health` alias; `src/tcp-relay.main.ts` -> `dist/tcp-relay.main.js` retained as an optional backward-compatible local relay alias): Dual-transport Timmy AiFace gateway (Loophole #5):
   - Railway public **WSS `:443`** for TLS-capable firmware
   - Railway **TCP Proxy (plain `ws://`)** for legacy firmware
   - Both enforce SN + `hwFingerprint` pinning (`DEVICE_ALLOWED_PINS`) and optional `DEVICE_ALLOWED_IPS` allowlist.

Local development uses only `docker-compose.dev.yml` (PostgreSQL 16 with PostGIS/pgvector + Redis 7).

---

## 2. Strict 5-Layer Clean Architecture (Dependency Inversion)
Every domain module in `src/modules/<module-name>/` MUST follow:
```text
src/modules/<module-name>/
├── api/          # Layer 2: Controllers, WS Gateways, Guards, Zod/DTOs, RFC 9457 ProblemDetails
├── services/     # Layer 3: Domain Services, RuleEngine strategies, KnowledgePrep orchestrators
└── data-access/
    ├── interfaces/  # Abstract DI repository interfaces (I*Repository)
    └── prisma/      # Layer 4: Concrete Prisma, Railway Redis & Cloudflare R2 (S3) adapters
```

**Forbidden Cross-Layer Imports (Enforced by `pnpm run check:layers`):**
- **Layer 2 (`api/`)** MUST NOT import `PrismaService`, `TenantPrismaService`, or `@prisma/client`, or embed statutory/scoring math.
- **Layer 3 (`services/`)** MUST NOT import `PrismaService`, `TenantPrismaService`, `Prisma.TransactionClient`, `@prisma/client`, concrete `data-access/prisma/` adapters, `/api/`, `express`, `fastify`, or `exceljs`. Depend ONLY on `data-access/interfaces/*`.
- **Layer 4 (`data-access/`)** MUST NOT compute statutory payroll, attendance OT splits, or CV scores.

---

## 3. Custom Railway PostgreSQL 16 (PostGIS + pgvector) & RLS Security Rules
- **Custom Postgres Image (Loophole #2)**: Deploy `docker/Dockerfile.postgres` (pinned `pgvector/pgvector:1.0.0-pg16-bookworm` + `postgresql-16-postgis-3` + `docker/initdb/01_create_roles.sh` + `pg_isready` healthcheck — NOT EOL `postgis/postgis:16-3.4`) as a dedicated Railway service with a persistent **Railway Volume** mounted at `/var/lib/postgresql/data`.
- **Least-Privilege Role Separation (Loophole #3)**:
  - `DATABASE_URL` MUST connect as **`nexhr_app`** (`NOSUPERUSER NOBYPASSRLS`) for runtime requests.
  - `DIRECT_URL` connects as **`postgres`** superuser ONLY for `pnpm prisma migrate deploy` — never `prisma db push` in production.
  - `TenantPrismaService` verifies `rolsuper = false AND rolbypassrls = false` on production startup (`NODE_ENV=production`) and refuses to boot if violated.
- **Interactive-Transaction RLS**: Every tenant query MUST execute inside `TenantPrismaService.runInTenantTransaction()`, which reads `tenantId` from `nestjs-cls` and executes:
  ```sql
  SELECT set_config('app.current_tenant_id', $1, true);
  ```
  Global IAM/lookup tables (`tenants`, `user_accounts`, `user_sessions`, `scheduler_leases`, `web_push_config`) intentionally omit `FORCE RLS` so login and cross-tenant switching never deadlock. Never call raw `this.prisma.<model>` directly in application services.
- **Object Storage (Cloudflare R2)**: Store payslip PDFs, uploaded CVs, biometric snapshots, and Cambodia `.pmtiles` vector maps in Cloudflare R2 via AWS S3 SDK (`R2_ENDPOINT`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET_NAME`). Configure Range + CORS rules for `R2_PUBLIC_MAPS_URL` using `infra/r2-maps-cors.json` in production (and `infra/r2-maps-cors.dev.json` for local dev).
- **Schema Integrity & Sensitivity Guard (`ADM-15`)**: Every column in `prisma/schema.prisma` MUST carry `/// @sensitivity Basic | Personal | Sensitive`. Wildcards (`*`) in RBAC never include `Sensitive` fields.

---

## 4. Pluggable Rule Engine, Knowledge Prep & WORM Rules
- **4-Module Rule Engine (`src/core/rule-engine/`)**: `AuthRbac`, `AttendanceLeave`, `PayrollCompliance`, and `Recruitment` MUST execute via `RulePipelineRunner` (`Facts -> Rule -> Filter -> Rank -> Explain`) and persist a `RuleExecutionTrace` row per evaluation.
- **6-Stage Knowledge Prep (`src/core/knowledge-prep/`)**: `Define -> Create -> Rule -> Freeze -> Execute -> Record`. Never mutate active rules silently — require a rolled-back `microdiff` Dry-Run Sandbox preview before minting an immutable `KnowledgeRuleSnapshot` (`valid_from`, `valid_to`, `frozen_hash`).
- **WORM Ledger (`worm_audit_logs`)**: Protected by PostgreSQL `BEFORE UPDATE OR DELETE` trigger (`0001_rls_gist_worm.sql`). Never attempt `UPDATE`/`DELETE` on `worm_audit_logs`.

---

## 5. Cambodian Statutory & Security Baselines
- **Night Work (Art. 144)**: Default window `22:00–05:00` (`+30%` / `130%` normal night shift, `200%` night OT). Overnight shifts (`22:00–06:00`) split at `05:00` unless overridden via Sandbox + WORM Statutory Override Flag.
- **Payroll Math**: Use `decimal.js` (never IEEE-754 float for KHR/USD money) and pure AST walker (`depth <= 8`, `nodes <= 64`, zero `eval`). Prakas 443 uses `156`-working-day divisor + `4,000,000 KHR/yr` exemption cap; FDC enforces `24`-month cumulative cap + `5%` Art. 73 severance; NSSF clamps Pension `[400,000, 1,200,000]` KHR & Risk/Health `[200,000, 1,200,000]` KHR (`0.8%` Risk, `2.6%` Health employer, `2.0% + 2.0%` Pension); GDT ToS grants zero family relief to non-residents (flat 20%) and applies `20%` Employer FBT; final net KHR rounds to `100 KHR`; missing NBC FX rates MUST throw (never default to `4050`/`4100`).
- **API Contracts & Hardening**: All mutating endpoints support `Idempotency-Key`, return RFC 9457 `application/problem+json` errors, use cursor pagination, bind Telegram token encryption strictly to `TELEGRAM_BOT_SECRET_KEY`, and validate uploads via magic bytes.
- **Contract Export Gate**: Whenever DTOs or controllers change, run `pnpm run openapi:export` and keep `contracts/openapi-r1a-v1.yaml` synchronized for `nexhr-web` Orval codegen.
