import { CallHandler, ExecutionContext, HttpStatus } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { firstValueFrom, of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../../core/registry', () => ({
  getActionNode: (actionId: string) =>
    actionId === 'core_hr.contracts.update'
      ? {
          actionId,
          approval: {
            mode: 'REQUIRED',
            pattern: 'MAKER_CHECKER_ENVELOPE',
          },
        }
      : undefined,
}));

import { UniversalApprovalInterceptor } from './universal-approval.interceptor';

describe('UniversalApprovalInterceptor — DEF-M03-002 contractId precedence', () => {
  it('extracts contractId before employeeId on PATCH /employees/:employeeId/contracts/:contractId', async () => {
    const reflector = {
      getAllAndOverride: vi.fn().mockReturnValue('core_hr.contracts.update'),
    } as unknown as Reflector;

    const evaluateAndStageEnvelopeMutation = vi.fn().mockResolvedValue({
      intercepted: true,
      response: {
        status: 'PENDING_APPROVAL',
        approvalInstanceId: 'wf-1',
        changeRequestId: 'cr-1',
        actionKey: 'core_hr.contracts.update',
      },
    });

    const approvalEngine = { evaluateAndStageEnvelopeMutation };
    const interceptor = new UniversalApprovalInterceptor(
      reflector,
      approvalEngine as never,
      undefined,
    );

    const status = vi.fn().mockReturnThis();
    const response = { status };
    const request = {
      method: 'PATCH',
      path: '/api/v1/employees/emp-parent-123/contracts/ctr-child-456',
      params: {
        employeeId: 'emp-parent-123',
        contractId: 'ctr-child-456',
      },
      body: { baseSalaryUsd: 1200 },
      user: { userId: 'user-1', tenantId: 'tenant-1' },
    };

    const context = {
      getType: () => 'http',
      getHandler: () => () => {},
      getClass: () => class TestController {},
      switchToHttp: () => ({
        getRequest: () => request,
        getResponse: () => response,
      }),
    } as unknown as ExecutionContext;

    const next: CallHandler = { handle: () => of({ ok: true }) };
    const result = await firstValueFrom(interceptor.intercept(context, next));

    expect(evaluateAndStageEnvelopeMutation).toHaveBeenCalledWith(
      expect.objectContaining({
        entityId: 'ctr-child-456',
      }),
    );
    expect(status).toHaveBeenCalledWith(HttpStatus.ACCEPTED);
    expect(result).toMatchObject({ status: 'PENDING_APPROVAL' });
  });
});
