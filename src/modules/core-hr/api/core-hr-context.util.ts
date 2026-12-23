import {
  BadRequestException,
  ForbiddenException,
} from '@nestjs/common';
import type { ZodSchema } from 'zod';
import type { AuthenticatedUser } from '../../../common/decorators';

export function requireTenant(tenantId: string | null): string {
  if (!tenantId) {
    throw new ForbiddenException(
      'Active tenant context is required for this endpoint.',
    );
  }
  return tenantId;
}

export function requireActorUser(
  user: AuthenticatedUser | undefined,
): AuthenticatedUser {
  if (!user || !user.userId) {
    throw new ForbiddenException('Authenticated user context is required.');
  }
  return user;
}

export function parseBody<T>(schema: ZodSchema<T>, body: unknown): T {
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    throw new BadRequestException({
      message: 'Validation failed',
      errors: parsed.error.flatten(),
    });
  }
  return parsed.data;
}
