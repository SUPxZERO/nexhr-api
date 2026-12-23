import { SetMetadata } from '@nestjs/common';

export const REQUIRE_PERMISSION_KEY = 'nexhr:requirePermission';

export type RequiredScopeTier = 'SELF' | 'GROUP' | 'BRANCH' | 'TENANT';
export type RequiredSensitivityTier = 'Basic' | 'Personal' | 'Sensitive';

export interface PermissionRequirement {
  target: string;
  scope?: RequiredScopeTier;
  sensitivity?: RequiredSensitivityTier;
}

/**
 * Declares the RBAC permission required to invoke a route handler.
 * Evaluated by RbacGuard using the 8-step DynamicRbacEngineService.
 */
export const RequirePermission = (
  target: string,
  scope: RequiredScopeTier = 'TENANT',
  sensitivity?: RequiredSensitivityTier,
): MethodDecorator & ClassDecorator => {
  const metadata: PermissionRequirement = {
    target,
    scope,
    ...(sensitivity ? { sensitivity } : {}),
  };
  return SetMetadata(REQUIRE_PERMISSION_KEY, metadata);
};
