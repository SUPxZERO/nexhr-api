import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { ClsService } from 'nestjs-cls';

export const TENANT_ID_CLS_KEY = 'tenantId';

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
  constructor(private readonly cls: ClsService) {
    super();
  }

  async onModuleInit(): Promise<void> {
    // In dev/test/CLI (e.g. openapi:export, build), connections open lazily so
    // bootstrapping the Nest DI container does not require a live PostgreSQL instance.
    const isProdOrRailway =
      process.env.NODE_ENV === 'production' ||
      Boolean(process.env.RAILWAY_ENVIRONMENT?.trim());

    if (isProdOrRailway) {
      if (process.env.SKIP_RLS_ROLE_CHECK === 'true') {
        throw new Error(
          'FATAL RLS GUARD: SKIP_RLS_ROLE_CHECK=true is strictly forbidden when NODE_ENV=production or RAILWAY_ENVIRONMENT is set.',
        );
      }
      await this.assertLeastPrivilegeRole();
    }
  }

  /**
   * Production startup guard preventing accidental boot with a PostgreSQL
   * superuser or BYPASSRLS role, which would silently bypass tenant RLS policies.
   */
  async assertLeastPrivilegeRole(): Promise<void> {
    const rows = await this.$queryRaw<
      Array<{ rolsuper: boolean; rolbypassrls: boolean }>
    >`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`;

    const role = rows[0];
    if (!role) {
      throw new Error(
        'FATAL RLS GUARD: Could not verify PostgreSQL current_user privileges in pg_roles. Refusing to boot in production.',
      );
    }

    if (role.rolsuper === true || role.rolbypassrls === true) {
      throw new Error(
        `FATAL RLS GUARD: Refusing to boot in production with privileged DB role (rolsuper=${String(role.rolsuper)}, rolbypassrls=${String(role.rolbypassrls)}). Connect DATABASE_URL as least-privilege role "nexhr_app" (NOSUPERUSER NOBYPASSRLS).`,
      );
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
  }

  /**
   * Resolves the active tenant identifier from `tenantIdOverride` or CLS context.
   */
  resolveTenantId(tenantIdOverride?: string): string {
    const tenantId = tenantIdOverride ?? this.cls.get<string>(TENANT_ID_CLS_KEY);
    if (!tenantId || typeof tenantId !== 'string' || tenantId.trim().length === 0) {
      throw new Error(
        'Tenant context missing: provide tenantIdOverride or set CLS key "tenantId".',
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
