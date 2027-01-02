import { applyDecorators, SetMetadata } from '@nestjs/common';
import {
  assertActionNode,
  toLegacyScopeTier,
  type ActionId,
  type ActionScopeTier,
} from '../../core/registry';
import { RequirePermission } from './require-permission.decorator';

export const ACTION_KEY_META = 'nexhr:actionKey';
export const ACTION_SCOPE_META = 'nexhr:actionScope';

/**
 * Single-Source-of-Truth route decorator powered by `FEATURE_REGISTRY`.
 *
 * Composes:
 * - `ACTION_KEY_META`: canonical dot-format `actionId` (for `UniversalApprovalInterceptor` & audit logs)
 * - `ACTION_SCOPE_META`: exact 5-tier `ActionScopeTier` (`SELF | TEAM | DEPARTMENT | BRANCH | TENANT`)
 * - `@RequirePermission(...)`: reads `permissionTarget`, scope, and ADM-15 `sensitivity`
 *   directly from `FEATURE_REGISTRY` so routes can never drift or drop `'Sensitive'`.
 *
 * Fails fast at decorator registration time if `actionId` is unregistered.
 */
export const Action = (
  actionId: ActionId | string,
  scopeOverride?: ActionScopeTier,
): MethodDecorator & ClassDecorator => {
  const node = assertActionNode(actionId);
  const resolvedScope = scopeOverride ?? node.defaultScopeTier;

  if (scopeOverride && !node.allowedScopes.includes(scopeOverride)) {
    throw new Error(
      `Invalid scopeOverride "${scopeOverride}" for @Action("${node.actionId}"). Allowed scopes: ${node.allowedScopes.join(', ')}.`,
    );
  }

  return applyDecorators(
    SetMetadata(ACTION_KEY_META, node.actionId),
    SetMetadata(ACTION_SCOPE_META, resolvedScope),
    RequirePermission(
      node.permissionTarget,
      toLegacyScopeTier(resolvedScope),
      node.sensitivity,
    ),
  );
};
