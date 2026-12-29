import helmet from 'helmet';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { describe, expect, it } from 'vitest';
import {
  HSTS_MAX_AGE_TWO_YEARS_SECONDS,
  PERMISSIONS_POLICY_HEADER,
  PROTOTYPE_POLLUTION_ERROR_CODE,
  PrototypePollutionError,
  assertNoPrototypePollution,
  buildHelmetOptions,
  prototypePollutionJsonReviver,
  resolveCorsOrigins,
  sanitizeProblemInstancePath,
} from './http-security.config';

function runHelmetHeaders(
  options: Parameters<typeof buildHelmetOptions>[0],
): Record<string, string | string[] | number> {
  const middleware = helmet(buildHelmetOptions(options));
  const headers: Record<string, string | string[] | number> = {};
  const removed: string[] = [];

  const req = {} as IncomingMessage;
  const res = {
    setHeader(name: string, value: string | string[] | number) {
      headers[name.toLowerCase()] = value;
      return this;
    },
    getHeader(name: string) {
      return headers[name.toLowerCase()];
    },
    removeHeader(name: string) {
      removed.push(name.toLowerCase());
      delete headers[name.toLowerCase()];
    },
  } as unknown as ServerResponse;

  let nextErr: unknown;
  middleware(req, res, (err?: unknown) => {
    nextErr = err;
  });
  expect(nextErr).toBeUndefined();
  expect(removed).toContain('x-powered-by');
  return headers;
}

describe('http-security.config', () => {
  describe('Helmet security headers (P9-005)', () => {
    it('emits 2-year preload HSTS, same-site CORP, strict referrer, DENY frameguard, and strict API CSP in production', () => {
      const headers = runHelmetHeaders({
        isProduction: true,
        isSwaggerRoute: false,
      });

      expect(headers['strict-transport-security']).toBe(
        `max-age=${HSTS_MAX_AGE_TWO_YEARS_SECONDS}; includeSubDomains; preload`,
      );
      expect(headers['cross-origin-resource-policy']).toBe('same-site');
      expect(headers['cross-origin-opener-policy']).toBe('same-origin');
      expect(headers['referrer-policy']).toBe(
        'strict-origin-when-cross-origin',
      );
      expect(headers['x-frame-options']).toBe('DENY');
      expect(headers['x-content-type-options']).toBe('nosniff');

      const csp = String(headers['content-security-policy']);
      expect(csp).toContain("default-src 'none'");
      expect(csp).toContain("frame-ancestors 'none'");
      expect(csp).toContain("object-src 'none'");
      expect(csp).toContain("base-uri 'none'");
      expect(csp).not.toContain('unsafe-inline');
    });

    it('omits HSTS in non-production while preserving strict API headers and allowing Swagger UI CSP on docs route', () => {
      const apiHeaders = runHelmetHeaders({
        isProduction: false,
        isSwaggerRoute: false,
      });
      expect(apiHeaders['strict-transport-security']).toBeUndefined();
      expect(apiHeaders['cross-origin-resource-policy']).toBe('same-site');
      expect(String(apiHeaders['content-security-policy'])).toContain(
        "default-src 'none'",
      );

      const swaggerHeaders = runHelmetHeaders({
        isProduction: false,
        isSwaggerRoute: true,
      });
      expect(swaggerHeaders['strict-transport-security']).toBeUndefined();
      expect(swaggerHeaders['cross-origin-resource-policy']).toBe('same-site');
      const swaggerCsp = String(swaggerHeaders['content-security-policy']);
      expect(swaggerCsp).toContain("script-src 'self' 'unsafe-inline'");
      expect(swaggerCsp).toContain("style-src 'self' 'unsafe-inline'");
      expect(swaggerCsp).toContain("frame-ancestors 'none'");
      expect(swaggerCsp).toContain("object-src 'none'");
    });

    it('defines the exact NEXHR Permissions-Policy header', () => {
      expect(PERMISSIONS_POLICY_HEADER).toBe(
        'camera=(), microphone=(), geolocation=(self), payment=(), usb=()',
      );
    });
  });

  describe('resolveCorsOrigins', () => {
    it('normalizes trailing slashes, deduplicates origins, and strips wildcards/http in production', () => {
      expect(
        resolveCorsOrigins({
          NODE_ENV: 'production',
          CORS_ORIGIN:
            'https://app.nexhr.io/, https://app.nexhr.io, *, http://insecure.nexhr.io, https://admin.nexhr.io/path',
        }),
      ).toEqual(['https://app.nexhr.io', 'https://admin.nexhr.io']);

      expect(
        resolveCorsOrigins({
          NODE_ENV: 'production',
          CORS_ORIGIN: '*, http://localhost:3000',
        }),
      ).toBe(false);

      expect(
        resolveCorsOrigins({
          NODE_ENV: 'production',
        }),
      ).toBe(false);
    });

    it('falls back to localhost dev origins in non-production when unset', () => {
      expect(resolveCorsOrigins({ NODE_ENV: 'development' })).toEqual([
        'http://localhost:3000',
        'http://127.0.0.1:3000',
      ]);
      expect(
        resolveCorsOrigins({
          NODE_ENV: 'development',
          CORS_ORIGIN: 'http://localhost:3001/',
        }),
      ).toEqual(['http://localhost:3001']);
    });
  });

  describe('prototype pollution guards', () => {
    it('rejects __proto__, constructor, prototype, and unicode-escaped keys during JSON.parse', () => {
      const payloads = [
        '{"__proto__":{"isAdmin":true}}',
        '{"nested":{"constructor":{"prototype":{"polluted":1}}}}',
        '{"items":[{"prototype":{"x":1}}]}',
        '{"\\u005f\\u005fproto\\u005f\\u005f":{"isAdmin":true}}',
      ];

      for (const raw of payloads) {
        try {
          JSON.parse(raw, prototypePollutionJsonReviver);
          expect.unreachable(`Expected prototype pollution rejection for ${raw}`);
        } catch (err) {
          expect(err).toBeInstanceOf(PrototypePollutionError);
          expect((err as PrototypePollutionError).code).toBe(
            PROTOTYPE_POLLUTION_ERROR_CODE,
          );
          expect((err as PrototypePollutionError).status).toBe(400);
        }
      }

      expect(
        JSON.parse(
          '{"name":"Sok","nested":{"items":[1,2,3]}}',
          prototypePollutionJsonReviver,
        ),
      ).toEqual({ name: 'Sok', nested: { items: [1, 2, 3] } });
    });

    it('rejects forbidden own keys in parsed objects/arrays and caps nesting depth', () => {
      const polluted = JSON.parse('{"a":{"__proto__":{"x":1}}}') as unknown;
      expect(() => assertNoPrototypePollution(polluted)).toThrow(
        PrototypePollutionError,
      );

      const withConstructor = { nested: [{ constructor: { prototype: {} } }] };
      expect(() => assertNoPrototypePollution(withConstructor)).toThrow(
        PrototypePollutionError,
      );

      let deep: Record<string, unknown> = { ok: true };
      for (let i = 0; i < 40; i += 1) {
        deep = { child: deep };
      }
      expect(() => assertNoPrototypePollution(deep)).toThrow(
        PrototypePollutionError,
      );

      // Safe payloads pass
      expect(() =>
        assertNoPrototypePollution({
          employeeId: 'emp-1',
          filters: [{ field: 'status', value: 'ACTIVE' }],
        }),
      ).not.toThrow();
    });
  });

  describe('sanitizeProblemInstancePath', () => {
    it('strips query strings, fragments, and control characters and falls back to "/"', () => {
      expect(
        sanitizeProblemInstancePath('/api/v1/auth/login?token=secret123&next=/x'),
      ).toBe('/api/v1/auth/login');
      expect(
        sanitizeProblemInstancePath('/api/v1/employees/123#section?x=1'),
      ).toBe('/api/v1/employees/123');
      expect(
        sanitizeProblemInstancePath('/api/v1/test\r\nX-Injected:1\x00\x7f?secret=1'),
      ).toBe('/api/v1/testX-Injected:1');
      expect(sanitizeProblemInstancePath('')).toBe('/');
      expect(sanitizeProblemInstancePath(undefined)).toBe('/');
      expect(sanitizeProblemInstancePath('\r\n?token=abc')).toBe('/');
      expect(sanitizeProblemInstancePath(`/${'a'.repeat(700)}`).length).toBe(512);
    });
  });
});
