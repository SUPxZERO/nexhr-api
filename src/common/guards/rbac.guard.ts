import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import {
  ALLOW_AUTHENTICATED_KEY,
  IS_PUBLIC_KEY,
  REQUIRE_PERMISSION_KEY,
  type AuthenticatedUser,
  type PermissionRequirement,
  type RequiredScopeTier,
} from '../decorators';
import { AuthIamService } from '../../modules/auth-iam/services/auth-iam.service';
import { DynamicRbacEngineService } from '../../modules/auth-iam/services/sub-modules/dynamic-rbac-engine.service';

export interface RbacContext {
  effectiveScope: RequiredScopeTier;
  actorUserId: string;
  actorEmployeeId: string | null;
  actorBranchId: string | null;
  actorDepartmentId: string | null;
}

interface RbacRequestLike {
  user?: AuthenticatedUser;
  rbacContext?: RbacContext;
}

@Injectable()
export class RbacGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly dynamicRbac: DynamicRbacEngineService,
    private readonly authIamService: AuthIamService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const targets = [context.getHandler(), context.getClass()];

    const isPublic = this.reflector.getAllAndOverride<boolean>(
      IS_PUBLIC_KEY,
      targets,
    );
    if (isPublic) {
      return true;
    }

    const request = context.switchToHttp().getRequest<RbacRequestLike>();
    const user = request.user;

    const allowAuthenticated = this.reflector.getAllAndOverride<boolean>(
      ALLOW_AUTHENTICATED_KEY,
      targets,
    );
    const requirement = this.reflector.getAllAndOverride<
      PermissionRequirement | undefined
    >(REQUIRE_PERMISSION_KEY, targets);

    // Deny-by-default: every non-public route MUST declare @AllowAuthenticated() or @RequirePermission(...)
    if (!allowAuthenticated && !requirement) {
      throw new ForbiddenException(
        'Access denied: route is missing an explicit authorization policy.',
      );
    }

    if (allowAuthenticated && !requirement) {
      if (!user) {
        throw new ForbiddenException('Authenticated user context is required.');
      }
      const actorCtx = await this.authIamService.getActorEmployeeContext(
        user.tenantId,
        user.userId,
      );
      request.rbacContext = {
        effectiveScope: 'SELF',
        actorUserId: user.userId,
        actorEmployeeId: actorCtx?.employeeId ?? null,
        actorBranchId: actorCtx?.branchId ?? null,
        actorDepartmentId: actorCtx?.departmentId ?? null,
      };
      return true;
    }

    if (!user || !user.tenantId) {
      throw new ForbiddenException(
        'Active tenant context is required for permission evaluation.',
      );
    }

    const actorCtx = await this.authIamService.getActorEmployeeContext(
      user.tenantId,
      user.userId,
    );

    const decision = await this.dynamicRbac.evaluatePermission({
      tenantId: user.tenantId,
      userId: user.userId,
      permissionTarget: requirement!.target,
      requestedScope: requirement!.scope ?? 'TENANT',
      fieldSensitivity: requirement!.sensitivity,
      context: {
        actorEmployeeId: actorCtx?.employeeId ?? null,
        branchId: actorCtx?.branchId ?? null,
        departmentId: actorCtx?.departmentId ?? null,
      },
    });

    if (!decision.allowed || !decision.effectiveScope) {
      throw new ForbiddenException(
        `Access denied (${decision.decisionCode}) for ${requirement!.target}.`,
      );
    }

    request.rbacContext = {
      effectiveScope: decision.effectiveScope,
      actorUserId: user.userId,
      actorEmployeeId: actorCtx?.employeeId ?? null,
      actorBranchId: actorCtx?.branchId ?? null,
      actorDepartmentId: actorCtx?.departmentId ?? null,
    };

    return true;
  }
}
