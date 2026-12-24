import { SetMetadata } from '@nestjs/common';

export const ALLOW_AUTHENTICATED_KEY = 'nexhr:allowAuthenticated';

/**
 * Marks a route handler or controller as accessible to any authenticated user
 * without requiring a specific tenant RBAC permission grant.
 *
 * Used alongside RbacGuard's deny-by-default enforcement so every non-public
 * route must explicitly declare either @AllowAuthenticated() or @RequirePermission(...).
 */
export const AllowAuthenticated = (): MethodDecorator & ClassDecorator =>
  SetMetadata(ALLOW_AUTHENTICATED_KEY, true);
