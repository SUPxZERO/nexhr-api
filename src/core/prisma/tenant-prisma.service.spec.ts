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
});
