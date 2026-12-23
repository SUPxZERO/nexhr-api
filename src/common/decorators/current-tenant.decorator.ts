import { createParamDecorator, type ExecutionContext } from '@nestjs/common';
import type { AuthenticatedUser } from './current-user.decorator';

/**
 * Extracts the active tenant ID from the authenticated request context.
 */
export const CurrentTenant = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): string | null => {
    const request = ctx
      .switchToHttp()
      .getRequest<{ user?: AuthenticatedUser; tenantId?: string | null }>();
    return request.user?.tenantId ?? request.tenantId ?? null;
  },
);
