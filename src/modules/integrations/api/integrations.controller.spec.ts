import { describe, expect, it } from 'vitest';
import {
  REQUIRE_PERMISSION_KEY,
  type PermissionRequirement,
} from '../../../common/decorators';
import { IntegrationsController } from './integrations.controller';

describe('IntegrationsController RBAC metadata (SEC-01)', () => {
  it('declares canonical @RequirePermission on every route handler', () => {
    const allowed = new Set([
      'integrations:devices:read',
      'integrations:devices:write',
      'integrations:telegram:read',
      'integrations:telegram:write',
      'integrations:fx:read',
      'integrations:fx:write',
    ]);

    const proto = IntegrationsController.prototype;
    const methods = Object.getOwnPropertyNames(proto).filter(
      (name) => name !== 'constructor',
    );

    expect(methods.length).toBe(16);
    for (const methodName of methods) {
      const handler = proto[methodName as keyof IntegrationsController];
      const meta = Reflect.getMetadata(
        REQUIRE_PERMISSION_KEY,
        handler,
      ) as PermissionRequirement | undefined;
      expect(meta, `Missing @RequirePermission on ${methodName}`).toBeDefined();
      expect(
        allowed.has(meta!.target),
        `Unexpected permission "${meta!.target}" on ${methodName}`,
      ).toBe(true);
    }
  });
});
