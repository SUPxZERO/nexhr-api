import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { timingSafeEqual } from 'node:crypto';
import { IS_PUBLIC_KEY } from '../decorators';
import { LeanNestAuthRtrService } from '../../modules/auth-iam/services/sub-modules/lean-nest-auth-rtr.service';

const ACCESS_COOKIE_NAME = 'nexhr_access';
const REFRESH_COOKIE_NAME = 'nexhr_refresh';
const CSRF_COOKIE_NAME = 'nexhr_csrf';
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

interface CsrfRequestLike {
  method?: string;
  originalUrl?: string;
  url?: string;
  path?: string;
  cookies?: Record<string, string | undefined>;
  headers?: Record<string, string | string[] | undefined>;
}

/**
 * Extracts canonical `scheme://host[:port]` origin via WHATWG `URL`.
 * Trailing slashes or full Referer paths normalize to the exact `.origin`.
 */
export function parseHttpOrigin(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed === 'null') {
    return null;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

export function isParsedOriginAllowed(
  candidateUrl: string,
  allowedOrigins: readonly string[],
): boolean {
  const candidateOrigin = parseHttpOrigin(candidateUrl);
  if (!candidateOrigin) {
    return false;
  }

  for (const allowed of allowedOrigins) {
    const allowedOrigin = parseHttpOrigin(allowed);
    if (allowedOrigin && candidateOrigin === allowedOrigin) {
      return true;
    }
  }

  return false;
}

@Injectable()
export class CsrfGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly leanAuthRtr: LeanNestAuthRtrService,
  ) {}

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<CsrfRequestLike>();
    const method = (request.method ?? 'GET').toUpperCase();
    const requestPath = (
      request.path ??
      request.originalUrl ??
      request.url ??
      ''
    )
      .split('?')[0]
      .replace(/\/+$/, '');
    const isRefreshRoute = requestPath.toLowerCase().endsWith('/auth/refresh');

    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);

    if (isPublic && !isRefreshRoute) {
      return true;
    }

    if (SAFE_METHODS.has(method)) {
      return true;
    }

    // Enforce Origin check on /auth/refresh whenever NODE_ENV !== 'test' (even though it is @Public())
    if (isRefreshRoute) {
      this.assertOriginAllowed(request, process.env.NODE_ENV !== 'test');
      return true;
    }

    const hasAuthCookie = Boolean(
      request.cookies?.[ACCESS_COOKIE_NAME] ||
        request.cookies?.[REFRESH_COOKIE_NAME],
    );
    const authHeader = this.getHeader(request, 'authorization');
    const isBearerAuth =
      typeof authHeader === 'string' && /^Bearer\s+\S+/i.test(authHeader.trim());

    // Allow Bearer-only non-cookie API calls cleanly
    if (!hasAuthCookie && isBearerAuth) {
      return true;
    }

    if (!hasAuthCookie) {
      return true;
    }

    this.assertOriginAllowed(request, process.env.NODE_ENV === 'production');

    const rawCsrfCookie = request.cookies?.[CSRF_COOKIE_NAME];
    const csrfCookie =
      typeof rawCsrfCookie === 'string' ? rawCsrfCookie.trim() : '';
    const csrfHeader = this.getHeader(request, 'x-csrf-token')?.trim();

    if (
      !csrfCookie ||
      !csrfHeader ||
      !this.safeEqual(csrfHeader, csrfCookie)
    ) {
      throw new ForbiddenException('Invalid or missing CSRF token.');
    }

    return true;
  }

  private safeEqual(left: string, right: string): boolean {
    if (!left || !right) {
      return false;
    }
    if (this.leanAuthRtr?.safeEqualString) {
      return this.leanAuthRtr.safeEqualString(left, right);
    }
    const leftBuf = Buffer.from(left, 'utf8');
    const rightBuf = Buffer.from(right, 'utf8');
    return (
      leftBuf.length === rightBuf.length && timingSafeEqual(leftBuf, rightBuf)
    );
  }

  private assertOriginAllowed(
    request: CsrfRequestLike,
    requireOriginHeader: boolean,
  ): void {
    const allowedOrigins = this.getAllowedOrigins();
    const isProduction = process.env.NODE_ENV === 'production';

    if (isProduction && allowedOrigins.length === 0) {
      throw new ForbiddenException(
        'CSRF origin validation failed: no allowed origins configured in production.',
      );
    }

    const originHeader = this.getRawHeader(request, 'origin');
    const refererHeader = this.getRawHeader(request, 'referer');

    // Fail closed if duplicate Origin or Referer headers were smuggled as arrays.
    if (Array.isArray(originHeader) || Array.isArray(refererHeader)) {
      throw new ForbiddenException('CSRF origin check failed.');
    }

    const origin = typeof originHeader === 'string' ? originHeader : undefined;
    const referer =
      typeof refererHeader === 'string' ? refererHeader : undefined;

    if (!origin && !referer) {
      if (requireOriginHeader && process.env.NODE_ENV !== 'test') {
        throw new ForbiddenException('Origin header is required.');
      }
      return;
    }

    const candidate = origin ?? referer ?? '';
    if (!parseHttpOrigin(candidate)) {
      throw new ForbiddenException('CSRF origin check failed.');
    }

    if (allowedOrigins.length > 0) {
      if (!isParsedOriginAllowed(candidate, allowedOrigins)) {
        throw new ForbiddenException('CSRF origin check failed.');
      }
    }
  }

  private getRawHeader(
    req: CsrfRequestLike,
    name: string,
  ): string | string[] | undefined {
    const headers = req.headers;
    if (!headers) {
      return undefined;
    }
    const lower = name.toLowerCase();
    if (Object.prototype.hasOwnProperty.call(headers, lower)) {
      return headers[lower];
    }
    for (const [key, val] of Object.entries(headers)) {
      if (key.toLowerCase() === lower) {
        return val;
      }
    }
    return undefined;
  }

  private getHeader(req: CsrfRequestLike, name: string): string | undefined {
    const raw = this.getRawHeader(req, name);
    return typeof raw === 'string' ? raw : undefined;
  }

  private getAllowedOrigins(): string[] {
    const raw =
      process.env.CORS_ORIGIN ??
      process.env.ALLOWED_ORIGINS ??
      process.env.WEB_ORIGIN ??
      process.env.APP_ORIGIN ??
      '';
    return raw
      .split(',')
      .map((s) => parseHttpOrigin(s))
      .filter((origin): origin is string => origin !== null);
  }
}
