import { ClsService } from 'nestjs-cls';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  TenantPrismaService,
  validateSiblingSubdomainCookieDomain,
} from './tenant-prisma.service';

describe('TenantPrismaService startup RLS & cookie domain guards', () => {
  const savedEnv = { ...process.env };

  afterEach(() => {
    for (const key of Object.keys(process.env)) {
      if (!(key in savedEnv)) {
        delete process.env[key];
      }
    }
    Object.assign(process.env, savedEnv);
  });

  it('enforces assertLeastPrivilegeRole whenever NODE_ENV !== test (including staging and development)', async () => {
    const service = new TenantPrismaService({} as ClsService);
    const spy = vi
      .spyOn(service, 'assertLeastPrivilegeRole')
      .mockResolvedValue(undefined);

    try {
      // NODE_ENV=test -> skipped
      process.env.NODE_ENV = 'test';
      delete process.env.RAILWAY_ENVIRONMENT;
      delete process.env.SKIP_RLS_ROLE_CHECK;
      await service.onModuleInit();
      expect(spy).not.toHaveBeenCalled();

      // NODE_ENV=staging -> enforced
      process.env.NODE_ENV = 'staging';
      await service.onModuleInit();
      expect(spy).toHaveBeenCalledTimes(1);

      // NODE_ENV=development without SKIP_RLS_ROLE_CHECK -> enforced
      process.env.NODE_ENV = 'development';
      await service.onModuleInit();
      expect(spy).toHaveBeenCalledTimes(2);

      // NODE_ENV=development with explicit SKIP_RLS_ROLE_CHECK=true (non-Railway) -> skipped
      process.env.SKIP_RLS_ROLE_CHECK = 'true';
      await service.onModuleInit();
      expect(spy).toHaveBeenCalledTimes(2);

      // RAILWAY_ENVIRONMENT + SKIP_RLS_ROLE_CHECK=true -> fatal error
      process.env.RAILWAY_ENVIRONMENT = 'staging';
      await expect(service.onModuleInit()).rejects.toThrow(/FATAL RLS GUARD/);
    } finally {
      await service.onModuleDestroy();
    }
  });

  it('validates COOKIE_DOMAIN when CORS_ORIGIN and API origin are sibling subdomains in production', () => {
    // Missing COOKIE_DOMAIN on sibling subdomains -> throws
    expect(() =>
      validateSiblingSubdomainCookieDomain({
        corsOriginsRaw: 'https://app.nexhr.io',
        apiOriginRaw: 'https://api.nexhr.io',
        cookieDomainRaw: '',
      }),
    ).toThrow(/FATAL COOKIE CONFIG/);

    // Mismatched COOKIE_DOMAIN -> throws
    expect(() =>
      validateSiblingSubdomainCookieDomain({
        corsOriginsRaw: 'https://app.nexhr.io',
        apiOriginRaw: 'api.nexhr.io',
        cookieDomainRaw: '.other.io',
      }),
    ).toThrow(/FATAL COOKIE CONFIG/);

    // Matching COOKIE_DOMAIN (.nexhr.io) -> passes
    expect(() =>
      validateSiblingSubdomainCookieDomain({
        corsOriginsRaw: 'https://app.nexhr.io',
        apiOriginRaw: 'https://api.nexhr.io',
        cookieDomainRaw: '.nexhr.io',
      }),
    ).not.toThrow();

    // Shared PaaS public suffixes (up.railway.app / vercel.app) -> exempted
    expect(() =>
      validateSiblingSubdomainCookieDomain({
        corsOriginsRaw: 'https://nexhr-web.up.railway.app',
        apiOriginRaw: 'https://nexhr-api.up.railway.app',
        cookieDomainRaw: '',
      }),
    ).not.toThrow();
  });

  it('validates tenantId is a non-empty UUID in resolveTenantId and runInTenantTransaction', async () => {
    const cls = {
      get: vi.fn().mockReturnValue(undefined),
    } as unknown as ClsService;
    const service = new TenantPrismaService(cls);

    const validTenantId = '11111111-2222-3333-4444-555555555555';

    try {
      expect(() => service.resolveTenantId()).toThrow(/Tenant context missing/);
      expect(() => service.resolveTenantId('   ')).toThrow(
        /Tenant context missing/,
      );
      expect(() => service.resolveTenantId('not-a-uuid')).toThrow(
        /Invalid tenant context/,
      );
      expect(() =>
        service.resolveTenantId(`${validTenantId}; DROP TABLE tenants;--`),
      ).toThrow(/Invalid tenant context/);

      expect(service.resolveTenantId(`  ${validTenantId}  `)).toBe(
        validTenantId,
      );

      // Verify runInTenantTransaction sets transaction-local config (is_local=true)
      const executeRawSpy = vi.fn().mockResolvedValue(1);
      const txMock = { $executeRaw: executeRawSpy };
      vi.spyOn(service, '$transaction').mockImplementation(((
        fn: (tx: unknown) => Promise<unknown>,
      ) => fn(txMock)) as typeof service.$transaction);

      const result = await service.runInTenantTransaction(
        async () => 'ok',
        validTenantId,
      );
      expect(result).toBe('ok');
      expect(executeRawSpy).toHaveBeenCalledTimes(1);
    } finally {
      await service.onModuleDestroy();
    }
  });

  it('assertLeastPrivilegeRole enforces nexhr_app NOSUPERUSER NOBYPASSRLS in production and rejects privileged/migrator roles', async () => {
    const service = new TenantPrismaService({} as ClsService);
    const queryRawSpy = vi.spyOn(service, '$queryRaw');

    try {
      process.env.NODE_ENV = 'production';

      // Valid least-privilege nexhr_app role -> passes
      queryRawSpy.mockResolvedValueOnce([
        {
          rolname: 'nexhr_app',
          rolsuper: false,
          rolbypassrls: false,
          rolcreaterole: false,
          rolcreatedb: false,
        },
      ]);
      await expect(service.assertLeastPrivilegeRole()).resolves.toBeUndefined();

      // Superuser -> fails closed
      queryRawSpy.mockResolvedValueOnce([
        { rolname: 'postgres', rolsuper: true, rolbypassrls: false },
      ]);
      await expect(service.assertLeastPrivilegeRole()).rejects.toThrow(
        /FATAL RLS GUARD/,
      );

      // BYPASSRLS -> fails closed
      queryRawSpy.mockResolvedValueOnce([
        { rolname: 'nexhr_app', rolsuper: false, rolbypassrls: true },
      ]);
      await expect(service.assertLeastPrivilegeRole()).rejects.toThrow(
        /FATAL RLS GUARD/,
      );

      // DDL migrator role -> fails closed
      queryRawSpy.mockResolvedValueOnce([
        { rolname: 'nexhr_migrator', rolsuper: false, rolbypassrls: false },
      ]);
      await expect(service.assertLeastPrivilegeRole()).rejects.toThrow(
        /FATAL RLS GUARD/,
      );

      // Non-nexhr_app role in production -> fails closed
      queryRawSpy.mockResolvedValueOnce([
        { rolname: 'custom_user', rolsuper: false, rolbypassrls: false },
      ]);
      await expect(service.assertLeastPrivilegeRole()).rejects.toThrow(
        /must connect as least-privilege role "nexhr_app"/,
      );

      // Empty pg_roles query -> fails closed
      queryRawSpy.mockResolvedValueOnce([]);
      await expect(service.assertLeastPrivilegeRole()).rejects.toThrow(
        /Could not verify PostgreSQL current_user/,
      );
    } finally {
      await service.onModuleDestroy();
    }
  });

  it('retries transient PostgreSQL startup errors in onModuleInit and succeeds once DB is ready', async () => {
    const service = new TenantPrismaService({} as ClsService);
    const assertSpy = vi
      .spyOn(service, 'assertLeastPrivilegeRole')
      .mockRejectedValueOnce(
        Object.assign(
          new Error("Can't reach database server at `127.0.0.1:5432`"),
          { code: 'P1001' },
        ),
      )
      .mockRejectedValueOnce(
        new Error('FATAL: the database system is starting up'),
      )
      .mockResolvedValueOnce(undefined);

    try {
      process.env.NODE_ENV = 'development';
      delete process.env.SKIP_RLS_ROLE_CHECK;
      delete process.env.RAILWAY_ENVIRONMENT;
      process.env.PRISMA_STARTUP_RETRY_DELAY_MS = '1';

      await expect(service.onModuleInit()).resolves.toBeUndefined();
      expect(assertSpy).toHaveBeenCalledTimes(3);
    } finally {
      await service.onModuleDestroy();
    }
  });

  it('never retries FATAL RLS GUARD role violations in onModuleInit', async () => {
    const service = new TenantPrismaService({} as ClsService);
    const assertSpy = vi
      .spyOn(service, 'assertLeastPrivilegeRole')
      .mockRejectedValue(
        new Error('FATAL RLS GUARD: Refusing to boot with privileged DB role "postgres"'),
      );

    try {
      process.env.NODE_ENV = 'development';
      delete process.env.SKIP_RLS_ROLE_CHECK;
      delete process.env.RAILWAY_ENVIRONMENT;
      process.env.PRISMA_STARTUP_RETRY_DELAY_MS = '1';

      await expect(service.onModuleInit()).rejects.toThrow(/FATAL RLS GUARD/);
      expect(assertSpy).toHaveBeenCalledTimes(1);
    } finally {
      await service.onModuleDestroy();
    }
  });
});
