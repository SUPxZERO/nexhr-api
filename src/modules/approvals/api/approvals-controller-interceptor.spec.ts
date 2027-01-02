import 'reflect-metadata';
import {
  BadRequestException,
  type ExecutionContext,
  HttpStatus,
  Module,
  ValidationPipe,
} from '@nestjs/common';
import { NestFactory, Reflector } from '@nestjs/core';
import { SwaggerModule } from '@nestjs/swagger';
import { firstValueFrom, of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { ACTION_KEY_META } from '../../../common/decorators/action.decorator';
import { ProblemDetailsDto } from '../../../common/dto/problem-details.dto';
import { UniversalApprovalInterceptor } from '../../../common/interceptors/universal-approval.interceptor';
import { createUnitOfWork } from '../../../common/types/unit-of-work';
import { ApprovalRegistryService } from '../../../core/approvals';
import { FieldEncryptionService } from '../../../core/crypto/field-encryption.service';
import {
  createOpenApiConfig,
  normalizeOpenApi31Document,
} from '../../../openapi.config';
import type {
  ApprovalPolicyEntity,
  IApprovalsRepository,
} from '../data-access/interfaces/approvals.repository.interface';
import { ApprovalDelegationService } from '../services/approval-delegation.service';
import { ApprovalEngineService } from '../services/approval-engine.service';
import { ApprovalEnvelopeStagingService } from '../services/approval-envelope-staging.service';
import { ApprovalInboxQueryService } from '../services/approval-inbox-query.service';
import { ApprovalPolicyService } from '../services/approval-policy.service';
import { ApproverFallbackResolverService } from '../services/approver-fallback-resolver.service';
import { ApprovalsController } from './approvals.controller';
import {
  ApplyGovernancePresetDto,
  BulkDecideWorkflowDto,
  CreateApprovalDelegationDto,
  DecideWorkflowDto,
  SimulateApprovalPolicyDto,
  UpsertApprovalPolicyDto,
  bulkDecideWorkflowBodySchema,
  createDelegationBodySchema,
  decideWorkflowBodySchema,
  upsertApprovalPolicyBodySchema,
} from './dto/approvals.dto';

const TENANT_ID = '11111111-1111-4111-8111-111111111111';
const USER_ID = '22222222-2222-4222-8222-222222222222';
const OWNER_ID = '33333333-3333-4333-8333-333333333333';
const EMP_ID = '44444444-4444-4444-8444-444444444444';
const WF_ID = '55555555-5555-4555-8555-555555555555';

const fieldEncryption = new FieldEncryptionService({
  piiKey: '3'.repeat(64),
  telegramKey: '4'.repeat(64),
});

function makeBankPolicy(ownerBypassOptional: boolean): ApprovalPolicyEntity {
  return {
    policyId: '99999999-9999-4999-8999-999999999911',
    tenantId: TENANT_ID,
    actionKey: 'core-hr.employees.bank.update',
    nameEn: 'Bank Account Update',
    nameKh: 'កែប្រែគណនីធនាគារ',
    requireApproval: true,
    isActive: true,
    isLockedFloor: false,
    ownerBypassOptional,
    allowTelegramTap: false,
    requireStepUpMfa: false,
    conditionsJson: null,
    fallbackChainJson: ['OOO_DELEGATE', 'BACKUP_APPROVER', 'BRANCH_MANAGER_OR_HR', 'OWNER'],
    priority: 100,
    validFrom: new Date('2026-01-01T00:00:00Z'),
    validTo: null,
    version: 1,
    updatedAt: new Date(),
    updatedByUserId: OWNER_ID,
    stages: [
      {
        stageId: 'st-bank-1',
        tenantId: TENANT_ID,
        policyId: '99999999-9999-4999-8999-999999999911',
        stageOrder: 1,
        mode: 'SEQ',
        quorum: 1,
        approverType: 'ROLE',
        approverRef: 'OWNER',
        labelEn: 'Owner',
        labelKh: 'ម្ចាស់ក្រុមហ៊ុន',
        onRevisionAction: 'RESTART_STAGE_1',
        slaHours: 24,
        escalateToRef: null,
        allowInlineEdit: false,
      },
    ],
  };
}

describe('UniversalApprovalInterceptor & ApprovalsController OpenAPI/Contract', () => {
  it('passes through DIRECT_ONLY & NATIVE_WORKFLOW, routes field-diff bank edits to 202 Accepted, and honors Owner optional bypass with WORM audit', async () => {
    const uow = createUnitOfWork(TENANT_ID, { mockTx: true });
    const bankPolicy = makeBankPolicy(true);

    const repo = {
      runInTransaction: vi.fn(
        async (_t: string, work: (u: typeof uow) => Promise<unknown>) => work(uow),
      ),
      findActivePoliciesForAction: vi.fn(async (_t: string, key: string) =>
        key === 'core-hr.employees.bank.update' ? [bankPolicy] : [],
      ),
      getActorIdentity: vi.fn(async (_t: string, uid: string) => ({
        userId: uid,
        roleNames: uid === OWNER_ID ? ['OWNER'] : ['HR_ADMIN'],
        roleIds: [],
        hasSystemDefaultOwner: uid === OWNER_ID,
        employeeId: EMP_ID,
        branchId: null,
        departmentId: null,
        mfaEnabled: false,
        totpSecretEnc: null,
      })),
      findEmployeeOrgTarget: vi.fn().mockResolvedValue(null),
      findActiveDelegations: vi.fn().mockResolvedValue([]),
      findActiveUsersByRole: vi.fn().mockResolvedValue([
        { userId: OWNER_ID, fullName: 'Owner', roleNames: ['OWNER'], branchId: null, departmentId: null, isActive: true },
      ]),
      findUsersOnApprovedLeave: vi.fn().mockResolvedValue(new Set()),
      createChangeRequestInUow: vi.fn(async (_u, inp) => ({
        changeRequestId: 'cr-bank-1',
        ...inp,
      })),
      createWorkflowInUow: vi.fn(async (_u, inp) => ({
        workflowId: WF_ID,
        ...inp,
        decision: 'PENDING',
      })),
      linkChangeRequestWorkflowInUow: vi.fn().mockResolvedValue(undefined),
      appendWormAudit: vi.fn().mockResolvedValue('worm-1'),
    };

    const registry = new ApprovalRegistryService();
    registry.registerMutationExecutor({
      actionId: 'core-hr.employees.bank.update',
      entityType: 'Employee',
      loadBeforeSnapshot: vi.fn(async () => ({
        version: 2,
        snapshot: { phone: '012000111', bankAccount: 'ABA-0001' },
        subjectEmployeeId: EMP_ID,
      })),
      execute: vi.fn(),
    });

    const fallback = new ApproverFallbackResolverService(
      repo as unknown as IApprovalsRepository,
    );
    const staging = new ApprovalEnvelopeStagingService(
      repo as unknown as IApprovalsRepository,
      fallback,
      registry,
      fieldEncryption,
    );
    const engine = new ApprovalEngineService(
      repo as unknown as IApprovalsRepository,
      fallback,
      registry,
      staging,
      fieldEncryption,
    );

    const reflector = {
      getAllAndOverride: vi.fn(),
    } as unknown as Reflector;
    const interceptor = new UniversalApprovalInterceptor(reflector, engine);

    const makeCtx = (params: {
      method: string;
      actionId: string;
      userId: string;
      body: Record<string, unknown>;
    }) => {
      (reflector.getAllAndOverride as ReturnType<typeof vi.fn>).mockImplementation(
        (key: string) => (key === ACTION_KEY_META ? params.actionId : undefined),
      );
      const statusSpy = vi.fn();
      const ctx = {
        getType: () => 'http',
        getHandler: () => ({}),
        getClass: () => ({}),
        switchToHttp: () => ({
          getRequest: () => ({
            method: params.method,
            params: { id: EMP_ID },
            body: params.body,
            user: { tenantId: TENANT_ID, userId: params.userId },
          }),
          getResponse: () => ({ status: statusSpy }),
        }),
      } as unknown as ExecutionContext;
      return { ctx, statusSpy };
    };

    // 1. DIRECT_ONLY passes straight through
    const directHandler = vi.fn(() => of({ ok: true }));
    const direct = makeCtx({
      method: 'POST',
      actionId: 'approvals.inbox.decide',
      userId: USER_ID,
      body: {},
    });
    await firstValueFrom(interceptor.intercept(direct.ctx, { handle: directHandler }));
    expect(directHandler).toHaveBeenCalledTimes(1);

    // 2. Pattern A NATIVE_WORKFLOW passes straight through (no double-interception!)
    const nativeHandler = vi.fn(() => of({ leaveId: 'lv-1' }));
    const native = makeCtx({
      method: 'POST',
      actionId: 'leave.requests.create',
      userId: USER_ID,
      body: { days: 3 },
    });
    await firstValueFrom(interceptor.intercept(native.ctx, { handle: nativeHandler }));
    expect(nativeHandler).toHaveBeenCalledTimes(1);

    // 3. Routine phone-only edit on core-hr.employees.update passes straight through!
    const phoneHandler = vi.fn(() => of({ updated: 'phone' }));
    const phoneEdit = makeCtx({
      method: 'PATCH',
      actionId: 'core-hr.employees.update',
      userId: USER_ID,
      body: { phone: '099888777', bankAccount: 'ABA-0001' }, // unchanged echoed bankAccount!
    });
    const phoneRes = await firstValueFrom(
      interceptor.intercept(phoneEdit.ctx, { handle: phoneHandler }),
    );
    expect(phoneRes).toEqual({ updated: 'phone' });
    expect(phoneHandler).toHaveBeenCalledTimes(1);

    // 4. Genuine bankAccount edit by HR_ADMIN intercepts -> 202 Accepted PENDING_APPROVAL!
    const bankHandler = vi.fn(() => of({ shouldNotRun: true }));
    const bankEdit = makeCtx({
      method: 'PATCH',
      actionId: 'core-hr.employees.update',
      userId: USER_ID,
      body: { bankAccount: 'ABA-9999' },
    });
    const bankRes = await firstValueFrom(
      interceptor.intercept(bankEdit.ctx, { handle: bankHandler }),
    );
    expect(bankHandler).not.toHaveBeenCalled();
    expect(bankEdit.statusSpy).toHaveBeenCalledWith(HttpStatus.ACCEPTED);
    expect(bankRes).toMatchObject({
      status: 'PENDING_APPROVAL',
      workflowId: WF_ID,
      actionKey: 'core-hr.employees.bank.update',
    });

    // 5. Same bankAccount edit by active system-default OWNER bypasses optional policy + logs WORM!
    const ownerHandler = vi.fn(() => of({ updatedByOwner: true }));
    const ownerEdit = makeCtx({
      method: 'PATCH',
      actionId: 'core-hr.employees.update',
      userId: OWNER_ID,
      body: { bankAccount: 'ABA-9999' },
    });
    const ownerRes = await firstValueFrom(
      interceptor.intercept(ownerEdit.ctx, { handle: ownerHandler }),
    );
    expect(ownerRes).toEqual({ updatedByOwner: true });
    expect(repo.appendWormAudit).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'APPROVAL_OWNER_BYPASS' }),
    );
  });

  it('emits zero bare type:object nodes in OpenAPI 3.1, registers static routes before :id, and enforces strict DTO/Zod validation', async () => {
    @Module({
      controllers: [ApprovalsController],
      providers: [
        { provide: ApprovalEngineService, useValue: {} },
        { provide: ApprovalInboxQueryService, useValue: {} },
        { provide: ApprovalPolicyService, useValue: {} },
        { provide: ApprovalDelegationService, useValue: {} },
      ],
    })
    class ApprovalsOpenApiTestModule {}

    const app = await NestFactory.create(ApprovalsOpenApiTestModule, {
      logger: false,
    });
    app.setGlobalPrefix('api/v1');
    await app.init();

    const rawDoc = SwaggerModule.createDocument(app, createOpenApiConfig(), {
      extraModels: [ProblemDetailsDto],
    });
    const doc = normalizeOpenApi31Document(rawDoc);
    await app.close();

    const schemas = (doc.components?.schemas ?? {}) as Record<
      string,
      Record<string, unknown>
    >;
    const bareViolations: string[] = [];
    const inspect = (node: unknown, path: string): void => {
      if (!node || typeof node !== 'object' || Array.isArray(node)) return;
      const rec = node as Record<string, unknown>;
      const t = rec.type;
      const isObj = t === 'object' || (Array.isArray(t) && t.includes('object'));
      if (
        isObj &&
        !rec.properties &&
        rec.additionalProperties === undefined &&
        !rec.$ref &&
        !rec.allOf &&
        !rec.anyOf &&
        !rec.oneOf
      ) {
        bareViolations.push(path);
      }
      for (const [k, v] of Object.entries(rec)) {
        if (Array.isArray(v)) v.forEach((item, i) => inspect(item, `${path}.${k}[${i}]`));
        else if (v && typeof v === 'object') inspect(v, `${path}.${k}`);
      }
    };
    for (const [name, obj] of Object.entries(schemas)) inspect(obj, name);
    expect(bareViolations).toEqual([]);

    // Static routes strictly registered before parameterized :id routes
    const methods = Object.getOwnPropertyNames(ApprovalsController.prototype);
    expect(methods.indexOf('listInbox')).toBeLessThan(methods.indexOf('getDetail'));
    expect(methods.indexOf('getInboxCounts')).toBeLessThan(methods.indexOf('getDetail'));
    expect(methods.indexOf('bulkDecide')).toBeLessThan(methods.indexOf('getDetail'));
    expect(methods.indexOf('listPolicies')).toBeLessThan(methods.indexOf('getDetail'));
    expect(methods.indexOf('applyGovernancePreset')).toBeLessThan(methods.indexOf('upsertPolicy'));
    expect(methods.indexOf('simulatePolicy')).toBeLessThan(methods.indexOf('upsertPolicy'));
    expect(methods.indexOf('listDelegations')).toBeLessThan(methods.indexOf('getDetail'));

    // .strict() Zod checks reject spoofed/unknown properties
    expect(
      decideWorkflowBodySchema.safeParse({
        decision: 'APPROVED',
        stepUpVerified: true,
      }).success,
    ).toBe(false);
    expect(
      bulkDecideWorkflowBodySchema.safeParse({
        items: [{ id: WF_ID, expectedTargetVersion: 1 }],
        decision: 'APPROVED',
        extra: 1,
      }).success,
    ).toBe(false);
    expect(
      upsertApprovalPolicyBodySchema.safeParse({
        stages: [{ stageOrder: 1, approverType: 'ROLE', approverRef: 'OWNER' }],
        unknown: true,
      }).success,
    ).toBe(false);
    expect(
      createDelegationBodySchema.safeParse({
        toUserId: OWNER_ID,
        validFrom: '2026-01-01T00:00:00Z',
        validTo: '2026-01-10T00:00:00Z',
        extra: 1,
      }).success,
    ).toBe(false);

    // ValidationPipe(whitelist + forbidNonWhitelisted) check
    const pipe = new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    });
    expect(
      await pipe.transform(
        { decision: 'APPROVED', expectedTargetVersion: 1 },
        { type: 'body', metatype: DecideWorkflowDto },
      ),
    ).toBeInstanceOf(DecideWorkflowDto);
    await expect(
      pipe.transform(
        { decision: 'APPROVED', injected: true },
        { type: 'body', metatype: DecideWorkflowDto },
      ),
    ).rejects.toThrow(BadRequestException);
    expect(
      await pipe.transform(
        { items: [{ id: WF_ID, expectedTargetVersion: 1 }], decision: 'APPROVED' },
        { type: 'body', metatype: BulkDecideWorkflowDto },
      ),
    ).toBeInstanceOf(BulkDecideWorkflowDto);
    expect(
      await pipe.transform(
        { preset: 'lean_sme' },
        { type: 'body', metatype: ApplyGovernancePresetDto },
      ),
    ).toBeInstanceOf(ApplyGovernancePresetDto);
    expect(
      await pipe.transform(
        { actionKey: 'leave.requests.create', employeeId: EMP_ID },
        { type: 'body', metatype: SimulateApprovalPolicyDto },
      ),
    ).toBeInstanceOf(SimulateApprovalPolicyDto);
    expect(
      await pipe.transform(
        {
          stages: [
            { stageOrder: 1, mode: 'SEQ', quorum: 1, approverType: 'ROLE', approverRef: 'OWNER' },
          ],
        },
        { type: 'body', metatype: UpsertApprovalPolicyDto },
      ),
    ).toBeInstanceOf(UpsertApprovalPolicyDto);
    expect(
      await pipe.transform(
        {
          toUserId: OWNER_ID,
          validFrom: '2026-01-01T00:00:00Z',
          validTo: '2026-01-10T00:00:00Z',
        },
        { type: 'body', metatype: CreateApprovalDelegationDto },
      ),
    ).toBeInstanceOf(CreateApprovalDelegationDto);
  });
});
