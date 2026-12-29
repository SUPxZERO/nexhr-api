import type { HelmetOptions } from 'helmet';

export const HSTS_MAX_AGE_TWO_YEARS_SECONDS = 63_072_000;
export const PERMISSIONS_POLICY_HEADER =
  'camera=(), microphone=(), geolocation=(self), payment=(), usb=()';
export const PROTOTYPE_POLLUTION_ERROR_CODE = 'PROTOTYPE_POLLUTION_REJECTED';

export const DEFAULT_DEV_CORS_ORIGINS: readonly string[] = Object.freeze([
  'http://localhost:3000',
  'http://127.0.0.1:3000',
]);

export const FORBIDDEN_PROTOTYPE_KEYS: ReadonlySet<string> = new Set([
  '__proto__',
  'constructor',
  'prototype',
]);

const MAX_OBJECT_INSPECTION_DEPTH = 32;
const MAX_PROBLEM_INSTANCE_LENGTH = 512;

/**
 * Strips query strings, fragments, and control characters from request URLs
 * before echoing `instance` in RFC 9457 `application/problem+json` responses.
 */
export function sanitizeProblemInstancePath(rawUrl?: string): string {
  if (typeof rawUrl !== 'string' || rawUrl.length === 0) {
    return '/';
  }
  const withoutQuery = rawUrl.split('?')[0]?.split('#')[0] ?? '/';
  let cleaned = '';
  for (let i = 0; i < withoutQuery.length; i += 1) {
    const code = withoutQuery.charCodeAt(i);
    if (code > 0x1f && code !== 0x7f) {
      cleaned += withoutQuery[i];
      if (cleaned.length >= MAX_PROBLEM_INSTANCE_LENGTH) {
        break;
      }
    }
  }
  return cleaned || '/';
}

export class PrototypePollutionError extends Error {
  readonly status = 400;
  readonly statusCode = 400;
  readonly code = PROTOTYPE_POLLUTION_ERROR_CODE;

  constructor(key: string) {
    super(`Forbidden object key "${key}" rejected to prevent prototype pollution.`);
    this.name = 'PrototypePollutionError';
  }
}

export interface HelmetConfigOptions {
  readonly isProduction: boolean;
  readonly isSwaggerRoute?: boolean;
}

/**
 * Builds explicit Helmet v9 security header options aligned with
 * `app.<domain>` <-> `api.<domain>` deployment:
 * - Production HSTS: 2-year max-age (`63072000`), `includeSubDomains`, `preload`
 * - CORP: `same-site` (allows `app.<domain>` <-> `api.<domain>` while blocking third-party reads)
 * - COOP: `same-origin`
 * - Referrer-Policy: `strict-origin-when-cross-origin`
 * - X-Frame-Options: `DENY`
 * - Strict API CSP (`default-src 'none'`), with a scoped Swagger UI CSP solely for Swagger docs
 */
export function buildHelmetOptions(options: HelmetConfigOptions): HelmetOptions {
  const { isProduction, isSwaggerRoute = false } = options;

  const contentSecurityPolicy: HelmetOptions['contentSecurityPolicy'] =
    isSwaggerRoute
      ? {
          useDefaults: false,
          directives: {
            defaultSrc: ["'self'"],
            scriptSrc: ["'self'", "'unsafe-inline'"],
            styleSrc: ["'self'", "'unsafe-inline'"],
            imgSrc: ["'self'", 'data:'],
            fontSrc: ["'self'", 'data:'],
            connectSrc: ["'self'"],
            objectSrc: ["'none'"],
            baseUri: ["'self'"],
            formAction: ["'self'"],
            frameAncestors: ["'none'"],
          },
        }
      : {
          useDefaults: false,
          directives: {
            defaultSrc: ["'none'"],
            baseUri: ["'none'"],
            formAction: ["'none'"],
            frameAncestors: ["'none'"],
            objectSrc: ["'none'"],
          },
        };

  return {
    contentSecurityPolicy,
    crossOriginOpenerPolicy: { policy: 'same-origin' },
    crossOriginResourcePolicy: { policy: 'same-site' },
    referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
    hsts: isProduction
      ? {
          maxAge: HSTS_MAX_AGE_TWO_YEARS_SECONDS,
          includeSubDomains: true,
          preload: true,
        }
      : false,
    frameguard: { action: 'deny' },
    noSniff: true,
    dnsPrefetchControl: { allow: false },
    permittedCrossDomainPolicies: { permittedPolicies: 'none' },
    hidePoweredBy: true,
  };
}

/**
 * Normalizes and validates `CORS_ORIGIN` into canonical `scheme://host[:port]` origins.
 * - Rejects wildcards (`*`) and non-HTTP(S) schemes.
 * - In `NODE_ENV=production`, accepts strictly `https:` origins and fails closed (`false`) if empty.
 * - In non-production, falls back to local dev origins when unset.
 */
export function resolveCorsOrigins(
  env: NodeJS.ProcessEnv = process.env,
): string[] | boolean {
  const isProduction = env.NODE_ENV === 'production';
  const raw = env.CORS_ORIGIN?.trim();

  if (raw) {
    const normalized = new Set<string>();
    for (const entry of raw.split(',')) {
      const trimmed = entry.trim();
      if (!trimmed || trimmed === '*') {
        continue;
      }
      try {
        const parsed = new URL(trimmed);
        if (isProduction) {
          if (parsed.protocol !== 'https:') {
            continue;
          }
        } else if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
          continue;
        }
        normalized.add(parsed.origin);
      } catch {
        // Ignore malformed origin entries (caught by env.schema.ts at boot in prod)
      }
    }
    return normalized.size > 0 ? [...normalized] : false;
  }

  return isProduction ? false : [...DEFAULT_DEV_CORS_ORIGINS];
}

/**
 * `JSON.parse` reviver that rejects prototype-pollution keys (`__proto__`,
 * `constructor`, `prototype`), including unicode-escaped JSON keys decoded by V8.
 */
export function prototypePollutionJsonReviver(
  key: string,
  value: unknown,
): unknown {
  if (FORBIDDEN_PROTOTYPE_KEYS.has(key)) {
    throw new PrototypePollutionError(key);
  }
  return value;
}

/**
 * Recursively inspects parsed request objects (`req.body`, `req.query`) to reject
 * prototype-pollution own properties (`__proto__`, `constructor`, `prototype`).
 */
export function assertNoPrototypePollution(
  value: unknown,
  maxDepth = MAX_OBJECT_INSPECTION_DEPTH,
): void {
  const seen = new WeakSet<object>();

  const visit = (node: unknown, depth: number): void => {
    if (node === null || typeof node !== 'object') {
      return;
    }
    if (depth > maxDepth) {
      throw new PrototypePollutionError('max-depth-exceeded');
    }
    if (seen.has(node)) {
      return;
    }
    seen.add(node);

    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i += 1) {
        visit(node[i], depth + 1);
      }
      return;
    }

    const record = node as Record<string, unknown>;
    for (const key of Object.getOwnPropertyNames(record)) {
      if (FORBIDDEN_PROTOTYPE_KEYS.has(key)) {
        throw new PrototypePollutionError(key);
      }
      visit(record[key], depth + 1);
    }
  };

  visit(value, 0);
}
