import { ForbiddenException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type { DynamicRbacEngineService } from '../../auth-iam/services/sub-modules/dynamic-rbac-engine.service';
import type { RecruitmentService } from '../services/recruitment.service';
import { RecruitmentController } from './recruitment.controller';

describe('RecruitmentController RBAC', () => {
  it('gates blindMode=false behind recruitment:pii:unmask (Sensitive) permission', async () => {
    const service = {
      listCandidatesForJob: vi.fn(async () => []),
    } as unknown as RecruitmentService;

    const rbacDeny = {
      evaluatePermission: vi.fn(async () => ({ allowed: false, decisionCode: 'DENY_NO_GRANT' })),
    } as unknown as DynamicRbacEngineService;

    const controller = new RecruitmentController(service, rbacDeny);

    await expect(
      controller.listCandidatesForJob(
        'tenant-jl-001',
        { userId: 'u-1', tenantId: 'tenant-jl-001' } as never,
        '11111111-1111-1111-1111-111111111111',
        { blindMode: 'false' },
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);

    expect(rbacDeny.evaluatePermission).toHaveBeenCalledWith({
      tenantId: 'tenant-jl-001',
      userId: 'u-1',
      permissionTarget: 'recruitment:pii:unmask',
      requestedScope: 'TENANT',
      fieldSensitivity: 'Sensitive',
    });

    // Fail-closed when dynamicRbac is unavailable
    const controllerNoRbac = new RecruitmentController(service, undefined);
    await expect(
      controllerNoRbac.listCandidatesForJob(
        'tenant-jl-001',
        { userId: 'u-1', tenantId: 'tenant-jl-001' } as never,
        '11111111-1111-1111-1111-111111111111',
        { blindMode: false },
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);

    // blindMode=true (default) succeeds without needing pii:unmask
    await expect(
      controllerNoRbac.listCandidatesForJob(
        'tenant-jl-001',
        { userId: 'u-1', tenantId: 'tenant-jl-001' } as never,
        '11111111-1111-1111-1111-111111111111',
        {},
      ),
    ).resolves.toEqual([]);
  });
});
