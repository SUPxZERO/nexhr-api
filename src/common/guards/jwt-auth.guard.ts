import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ClsService } from 'nestjs-cls';
import {
  IS_PUBLIC_KEY,
  type AuthenticatedUser,
} from '../decorators';
import { AuthIamService } from '../../modules/auth-iam/services/auth-iam.service';
import { LeanNestAuthRtrService } from '../../modules/auth-iam/services/sub-modules/lean-nest-auth-rtr.service';

const ACCESS_COOKIE_NAME = 'nexhr_access';

interface GuardRequestLike {
  cookies?: Record<string, string | undefined>;
  headers?: Record<string, string | string[] | undefined>;
  user?: AuthenticatedUser;
  tenantId?: string | null;
}

@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly leanAuthRtr: LeanNestAuthRtrService,
    private readonly authIamService: AuthIamService,
    private readonly cls: ClsService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) {
      return true;
    }

    const request = context.switchToHttp().getRequest<GuardRequestLike>();
    const token = this.extractToken(request);
    if (!token) {
      throw new UnauthorizedException('Authentication required.');
    }

    const claims = await this.leanAuthRtr.verifyToken(token);
    if (!claims || claims.typ !== 'access' || !claims.sub) {
      throw new UnauthorizedException('Invalid or expired access token.');
    }

    const [account, sessionActive] = await Promise.all([
      this.authIamService.validateAccessTokenAccount(claims.sub, claims.tv),
      this.authIamService.isSessionActive(claims.sid),
    ]);
    if (!account) {
      throw new UnauthorizedException('Account is inactive or token revoked.');
    }
    if (!sessionActive) {
      throw new UnauthorizedException('Session has been revoked or expired.');
    }

    const tenantId = claims.tid ?? null;
    const roleKeys = await this.authIamService.getUserRoleKeys(
      tenantId,
      claims.sub,
    );

    const user: AuthenticatedUser = {
      userId: claims.sub,
      email: claims.email ?? account.email,
      tenantId,
      roleKeys,
      tokenVersion: claims.tv,
      sessionId: claims.sid,
    };

    request.user = user;
    request.tenantId = tenantId;

    if (tenantId) {
      this.cls.set('tenantId', tenantId);
    }
    this.cls.set('userId', claims.sub);

    return true;
  }

  private extractToken(req: GuardRequestLike): string | null {
    const cookieToken = req.cookies?.[ACCESS_COOKIE_NAME]?.trim();
    if (cookieToken) {
      return cookieToken;
    }

    const authHeader = this.getHeader(req, 'authorization');
    if (typeof authHeader === 'string') {
      const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
      if (match?.[1]) {
        const bearer = match[1].trim();
        return bearer || null;
      }
    }

    return null;
  }

  private getHeader(req: GuardRequestLike, name: string): string | undefined {
    const headers = req.headers;
    if (!headers) {
      return undefined;
    }
    const lower = name.toLowerCase();
    const direct = headers[lower];
    if (typeof direct === 'string') {
      return direct;
    }
    for (const [key, val] of Object.entries(headers)) {
      if (key.toLowerCase() === lower) {
        return typeof val === 'string' ? val : undefined;
      }
    }
    return undefined;
  }
}
