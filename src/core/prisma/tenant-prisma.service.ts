import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { ClsService } from 'nestjs-cls';

export const TENANT_ID_CLS_KEY = 'tenantId';

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const DEFAULT_STARTUP_MAX_ATTEMPTS = 10;
const DEFAULT_STARTUP_RETRY_DELAY_MS = 500;
const MAX_STARTUP_RETRY_DELAY_MS = 2_000;

const TRANSIENT_PRISMA_STARTUP_CODES = new Set([
  'P1001',
  'P1002',
  '57P03',
  'ECONNREFUSED',
  'ECONNRESET',
  'ETIMEDOUT',
]);

const TRANSIENT_DB_STARTUP_PATTERN =
  /can't reach database server|database system is starting up|database system is in recovery|connection refused|econnrefused|econnreset|etimedout|connection terminated unexpectedly/i;

function isTransientDbStartupError(err: unknown): boolean {
  if (!err || typeof err !== 'object') {
    return false;
  }
  const errObj = err as { code?: unknown; message?: unknown };
  const message = typeof errObj.message === 'string' ? errObj.message : '';
  if (/FATAL (?:RLS GUARD|COOKIE CONFIG)/i.test(message)) {
    return false;
  }
  if (
    typeof errObj.code === 'string' &&
    TRANSIENT_PRISMA_STARTUP_CODES.has(errObj.code.toUpperCase())
  ) {
    return true;
  }
  return TRANSIENT_DB_STARTUP_PATTERN.test(message);
}

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw.trim(), 10);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
}

const PAAS_SHARED_PUBLIC_SUFFIXES = new Set([
  'up.railway.app',
  'railway.app',
  'vercel.app',
  'onrender.com',
  'fly.dev',
  'netlify.app',
  'pages.dev',
  'github.io',
]);

function extractHostname(rawUrlOrDomain?: string): string | null {
  const trimmed = rawUrlOrDomain?.trim();
  if (!trimmed) {
    return null;
  }
  const withScheme = /^https?:\/\//i.test(trimmed)
    ? trimmed
    : `https://${trimmed}`;
  try {
    const host = new URL(withScheme).hostname.toLowerCase();
    return host || null;
  } catch {
    return null;
  }
}

function isIpOrLocalhost(host: string): boolean {
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.startsWith('[') ||
    host.includes(':')
  ) {
    return true;
  }
  return /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host);
}

function getParentDomainIfSubdomain(host: string): string | null {
  if (isIpOrLocalhost(host)) {
    return null;
  }
  const labels = host.split('.').filter(Boolean);
  if (labels.length < 3) {
    return null;
  }
  const parent = labels.slice(1).join('.');
  if (PAAS_SHARED_PUBLIC_SUFFIXES.has(parent)) {
    return null;
  }
  return parent;
}

/**
 * Validates in `NODE_ENV === 'production'` that when `CORS_ORIGIN` (e.g. `https://app.nexhr.io`)
 * and the API origin (e.g. `https://api.nexhr.io`) are sibling subdomains of a shared parent
 * domain (`nexhr.io`), `COOKIE_DOMAIN` (e.g. `.nexhr.io`) is configured to cover that parent.
 */
export function validateSiblingSubdomainCookieDomain(params: {
  corsOriginsRaw?: string;
  apiOriginRaw?: string;
  cookieDomainRaw?: string;
}): void {
  const apiHost = extractHostname(params.apiOriginRaw);
  if (!apiHost) {
    return;
  }
  const apiParent = getParentDomainIfSubdomain(apiHost);
  if (!apiParent) {
    return;
  }

  const corsEntries = (params.corsOriginsRaw ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  for (const corsEntry of corsEntries) {
    const corsHost = extractHostname(corsEntry);
    if (!corsHost || corsHost === apiHost) {
      continue;
    }
    const corsParent = getParentDomainIfSubdomain(corsHost);
    if (!corsParent || corsParent !== apiParent) {
      continue;
    }

    const normalizedCookieDomain = (params.cookieDomainRaw ?? '')
      .trim()
      .toLowerCase()
      .replace(/^\.+/, '');

    if (!normalizedCookieDomain) {
      throw new Error(
        `FATAL COOKIE CONFIG: CORS_ORIGIN ("${corsEntry}") and API origin ("${apiHost}") are sibling subdomains of "${apiParent}", so COOKIE_DOMAIN (e.g. ".${apiParent}") must be configured in NODE_ENV=production.`,
      );
    }

    if (
      normalizedCookieDomain !== apiParent &&
      !apiParent.endsWith(`.${normalizedCookieDomain}`)
    ) {
      throw new Error(
        `FATAL COOKIE CONFIG: COOKIE_DOMAIN ("${params.cookieDomainRaw?.trim()}") does not match sibling subdomain parent "${apiParent}" shared by "${corsHost}" and "${apiHost}".`,
      );
    }
  }
}

/**
 * Multi-tenant Prisma service enforcing PostgreSQL Row-Level Security (RLS)
 * via transaction-local `app.current_tenant_id` session configuration.
 *
 * Layer 4 (Data Access) only — Layer 2 (api/) and Layer 3 (services/) MUST NOT
 * import this service directly (enforced by scripts/check-layer-boundaries.mjs).
 */
@Injectable()
export class TenantPrismaService
  extends PrismaClient
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(TenantPrismaService.name);

  constructor(private readonly cls: ClsService) {
    super();
  }

  async onModuleInit(): Promise<void> {
    const isProd = process.env.NODE_ENV === 'production';
    const isProdOrRailway =
      isProd || Boolean(process.env.RAILWAY_ENVIRONMENT?.trim());

    if (isProd) {
      validateSiblingSubdomainCookieDomain({
        corsOriginsRaw:
          process.env.CORS_ORIGIN ??
          process.env.ALLOWED_ORIGINS ??
          process.env.WEB_ORIGIN ??
          process.env.APP_ORIGIN,
        apiOriginRaw:
          process.env.API_ORIGIN ??
          process.env.API_BASE_URL ??
          process.env.API_PUBLIC_URL ??
          process.env.PUBLIC_API_URL ??
          process.env.API_URL ??
          process.env.RAILWAY_PUBLIC_DOMAIN,
        cookieDomainRaw: process.env.COOKIE_DOMAIN,
      });
    }

    if (isProdOrRailway && process.env.SKIP_RLS_ROLE_CHECK === 'true') {
      throw new Error(
        'FATAL RLS GUARD: SKIP_RLS_ROLE_CHECK=true is strictly forbidden when NODE_ENV=production or RAILWAY_ENVIRONMENT is set.',
      );
    }

    if (process.env.NODE_ENV === 'test' && !process.env.RAILWAY_ENVIRONMENT?.trim()) {
      return;
    }

    if (!isProdOrRailway && process.env.SKIP_RLS_ROLE_CHECK === 'true') {
      return;
    }

    const maxAttempts = parsePositiveInt(
      process.env.PRISMA_STARTUP_MAX_ATTEMPTS,
      DEFAULT_STARTUP_MAX_ATTEMPTS,
    );
    const baseDelayMs = parsePositiveInt(
      process.env.PRISMA_STARTUP_RETRY_DELAY_MS,
      DEFAULT_STARTUP_RETRY_DELAY_MS,
    );

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      try {
        await this.assertLeastPrivilegeRole();
        return;
      } catch (err) {
        if (!isTransientDbStartupError(err) || attempt >= maxAttempts) {
          throw err;
        }
        const delayMs = Math.min(
          baseDelayMs * attempt,
          MAX_STARTUP_RETRY_DELAY_MS,
        );
        const detail = err instanceof Error ? err.message : String(err);
        this.logger.warn(
          `PostgreSQL not ready yet (attempt ${attempt}/${maxAttempts}): ${detail}. Retrying in ${delayMs}ms...`,
        );
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
    }
  }

  /**
   * Startup guard preventing accidental execution with a PostgreSQL superuser,
   * BYPASSRLS, DDL creator, or migrator role, which would bypass tenant FORCE RLS policies
   * or violate least-privilege DML isolation.
   */
  async assertLeastPrivilegeRole(): Promise<void> {
    const rows = await this.$queryRaw<
      Array<{
        rolname: string;
        rolsuper: boolean;
        rolbypassrls: boolean;
        rolcreaterole?: boolean;
        rolcreatedb?: boolean;
      }>
    >`SELECT rolname, rolsuper, rolbypassrls, rolcreaterole, rolcreatedb FROM pg_roles WHERE rolname = current_user`;

    const role = rows[0];
    if (!role) {
      throw new Error(
        'FATAL RLS GUARD: Could not verify PostgreSQL current_user privileges in pg_roles. Refusing to boot.',
      );
    }

    if (
      role.rolsuper !== false ||
      role.rolbypassrls !== false ||
      role.rolcreaterole === true ||
      role.rolcreatedb === true ||
      role.rolname === 'nexhr_migrator'
    ) {
      throw new Error(
        `FATAL RLS GUARD: Refusing to boot with privileged DB role "${role.rolname}" (rolsuper=${String(role.rolsuper)}, rolbypassrls=${String(role.rolbypassrls)}, rolcreaterole=${String(role.rolcreaterole)}, rolcreatedb=${String(role.rolcreatedb)}). Connect DATABASE_URL as least-privilege role "nexhr_app" (NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS).`,
      );
    }

    if (
      process.env.NODE_ENV === 'production' &&
      role.rolname !== 'nexhr_app'
    ) {
      throw new Error(
        `FATAL RLS GUARD: In NODE_ENV=production, DATABASE_URL must connect as least-privilege role "nexhr_app" (connected as "${role.rolname}").`,
      );
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
  }

  /**
   * Resolves and strictly validates the active tenant UUID from `tenantIdOverride` or CLS context.
   */
  resolveTenantId(tenantIdOverride?: string): string {
    const rawTenantId =
      tenantIdOverride ?? this.cls.get<string>(TENANT_ID_CLS_KEY);
    if (typeof rawTenantId !== 'string') {
      throw new Error(
        'Tenant context missing: provide tenantIdOverride or set CLS key "tenantId".',
      );
    }
    const tenantId = rawTenantId.trim();
    if (!tenantId) {
      throw new Error(
        'Tenant context missing: provide tenantIdOverride or set CLS key "tenantId".',
      );
    }
    if (!UUID_REGEX.test(tenantId)) {
      throw new Error(
        `Invalid tenant context: tenantId must be a valid UUID (received "${tenantId}").`,
      );
    }
    return tenantId;
  }

  /**
   * Runs a callback inside an interactive PostgreSQL transaction scoped to the
   * resolved tenant via `SELECT set_config('app.current_tenant_id', $1, true)`.
   *
   * The `is_local = true` flag guarantees the setting automatically clears when
   * the transaction commits or rolls back, preventing cross-tenant connection leakage.
   */
  async runInTenantTransaction<T>(
    fn: (tx: unknown) => Promise<T>,
    tenantIdOverride?: string,
  ): Promise<T> {
    const tenantId = this.resolveTenantId(tenantIdOverride);

    return this.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_tenant_id', ${tenantId}, true)`;
      return fn(tx);
    });
  }
}
