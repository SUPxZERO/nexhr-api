import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import {
  IS_PUBLIC_KEY,
  REQUIRE_PERMISSION_KEY,
  type AuthenticatedUser,
  type PermissionRequirement,
} from '../decorators';
import { DynamicRbacEngineService } from '../../modules/auth-iam/services/sub-modules/dynamic-rbac-engine.service';

interface RbacRequestLike {
  user?: AuthenticatedUser;
}

@Injectable()
export class RbacGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly dynamicRbac: DynamicRbacEngineService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) {
      return true;
    }

    const requirement = this.reflector.getAllAndOverride<
      PermissionRequirement | undefined
    >(REQUIRE_PERMISSION_KEY, [context.getHandler(), context.getClass()]);

    if (!requirement) {
      return true;
    }

    const request = context.switchToHttp().getRequest<RbacRequestLike>();
    const user = request.user;
    if (!user || !user.tenantId) {
      throw new ForbiddenException(
        'Active tenant context is required for permission evaluation.',
      );
    }

    const decision = await this.dynamicRbac.evaluatePermission({
      tenantId: user.tenantId,
      userId: user.userId,
      permissionTarget: requirement.target,
      requestedScope: requirement.scope ?? 'TENANT',
      fieldSensitivity: requirement.sensitivity,
    });

    if (!decision.allowed) {
      throw new ForbiddenException(
        `Access denied (${decision.decisionCode}) for ${requirement.target}.`,
      );
    }

    return true;
  }
}
