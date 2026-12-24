import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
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
    ).split('?')[0];
    const isRefreshRoute = requestPath.endsWith('/auth/refresh');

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

    // Always enforce Origin check on /auth/refresh (even though it is @Public())
    if (isRefreshRoute) {
      this.assertOriginAllowed(request, true);
      return true;
    }

    const hasAuthCookie = Boolean(
      request.cookies?.[ACCESS_COOKIE_NAME] ||
        request.cookies?.[REFRESH_COOKIE_NAME],
    );
    const authHeader = request.headers?.authorization;
    const isBearerAuth =
      typeof authHeader === 'string' && authHeader.startsWith('Bearer ');

    // Allow Bearer-only non-cookie API calls cleanly
    if (!hasAuthCookie && isBearerAuth) {
      return true;
    }

    if (!hasAuthCookie) {
      return true;
    }

    this.assertOriginAllowed(request, process.env.NODE_ENV === 'production');

    const csrfCookie = request.cookies?.[CSRF_COOKIE_NAME];
    const csrfHeader = this.getHeader(request, 'x-csrf-token');

    if (
      !csrfCookie ||
      !csrfHeader ||
      !this.leanAuthRtr.safeEqualString(csrfHeader, csrfCookie)
    ) {
      throw new ForbiddenException('Invalid or missing CSRF token.');
    }

    return true;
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

    const origin = this.getHeader(request, 'origin');
    const referer = this.getHeader(request, 'referer');

    if (!origin && !referer) {
      if (requireOriginHeader && isProduction) {
        throw new ForbiddenException('Origin header is required.');
      }
      return;
    }

    if (allowedOrigins.length > 0) {
      const originValid = this.leanAuthRtr.validateCsrfOrigin({
        origin,
        referer,
        allowedOrigins,
      });
      if (!originValid) {
        throw new ForbiddenException('CSRF origin check failed.');
      }
    }
  }

  private getHeader(req: CsrfRequestLike, name: string): string | undefined {
    const val = req.headers?.[name];
    return typeof val === 'string' ? val : undefined;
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
      .map((s) => s.trim())
      .filter(Boolean);
  }
}
