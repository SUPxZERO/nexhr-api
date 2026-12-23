import { SetMetadata } from '@nestjs/common';

export const IS_PUBLIC_KEY = 'nexhr:isPublic';

/**
 * Marks a route handler or controller as publicly accessible, bypassing
 * JwtAuthGuard, CsrfGuard, and RbacGuard.
 */
export const Public = (): MethodDecorator & ClassDecorator =>
  SetMetadata(IS_PUBLIC_KEY, true);
