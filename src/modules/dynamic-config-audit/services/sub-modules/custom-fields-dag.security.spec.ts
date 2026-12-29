import {
  BadRequestException,
  ForbiddenException,
  UnauthorizedException,
} from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type { KnowledgePrepService } from '../../../../core/knowledge-prep/knowledge-prep.service';
import type {
  IDynamicConfigRepository,
  WorkflowDagRecord,
} from '../../data-access/interfaces/dynamic-config.repository.interface';
import {
  ApprovalWorkflowDagService,
  DEFAULT_BACKDATE_EXTRA_STAGE_DAYS,
  isBackdateBeyondThreshold,
  resolveApprovalHmacSecret,
  resolveBackdateExtraStageDays,
  signApprovalToken,
  validateWorkflowDagGraph,
  verifyApprovalToken,
} from './approval-workflow-dag.service';
import {
  JsonbZodCustomFieldsService,
  assertSafeEntityType,
  assertSafeFieldKey,
  assertSafeJsonValue,
  assertSafeRegexPattern,
  normalizeCustomFieldValidationRules,
} from './jsonb-zod-custom-fields.service';

const TENANT_ID = '11111111-1111-4111-8111-111111111111';
const REQUESTER_ID = '22222222-2222-4222-8222-222222222222';
const APPROVER_ID = '33333333-3333-4333-8333-333333333333';
const WORKFLOW_ID = '55555555-5555-4555-8555-555555555555';
const HMAC_SECRET = '0123456789abcdef0123456789abcdef_secret_key';

function createDag(stages: WorkflowDagRecord['stages']): WorkflowDagRecord {
  return {
    policy: {
      policyId: 'pol-1',
      tenantId: TENANT_ID,
      actionKey: 'PAYROLL_RULE_CHANGE',
      requireApproval: true,
      allowTelegramTap: true,
      requireStepUpMfa: false,
      conditionsJson: null,
      priority: 1,
      validFrom: new Date('2026-01-01T00:00:00Z'),
      validTo: null,
      version: 1,
    },
    stages,
    activeDelegations: [],
  };
}

describe('JsonbZodCustomFieldsService security hardening', () => {
  const mockRepo = {
    listCustomFieldDefinitions: vi.fn().mockResolvedValue([]),
    findCustomFieldDefinitionById: vi.fn(),
    saveCustomFieldDefinition: vi.fn().mockImplementation(async (input) => ({
      fieldDefId: 'fd-1',
      ...input,
      version: input.version ?? 1,
      createdAt: new Date(),
    })),
    updateCustomFieldDefinition: vi.fn(),
  } as unknown as IDynamicConfigRepository;

  const service = new JsonbZodCustomFieldsService(mockRepo);

  it('rejects forbidden prototype keys on raw JSON payloads and nested objects', () => {
    const withProto = JSON.parse('{"__proto__":{"polluted":true}}') as Record<
      string,
      unknown
    >;
    expect(() => assertSafeJsonValue(withProto)).toThrow(BadRequestException);
    expect(() => service.validatePayload(TENANT_ID, [], withProto)).toThrow(
      BadRequestException,
    );

    const withConstructor = { nested: { constructor: { prototype: {} } } };
    expect(() => assertSafeJsonValue(withConstructor)).toThrow(
      BadRequestException,
    );
    expect(() =>
      normalizeCustomFieldValidationRules({
        defaultValue: JSON.parse('{"prototype":{"x":1}}'),
      }),
    ).toThrow(BadRequestException);
  });

  it('rejects excessive nesting depth, key count, array length, circular refs, and byte size', () => {
    let deep: Record<string, unknown> = { leaf: true };
    for (let i = 0; i < 10; i += 1) {
      deep = { next: deep };
    }
    expect(() => assertSafeJsonValue(deep)).toThrow(BadRequestException);

    const manyKeys: Record<string, number> = {};
    for (let i = 0; i < 105; i += 1) {
      manyKeys[`k_${i}`] = i;
    }
    expect(() => assertSafeJsonValue(manyKeys)).toThrow(BadRequestException);

    expect(() => assertSafeJsonValue({ items: new Array(501).fill(1) })).toThrow(
      BadRequestException,
    );

    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(() => assertSafeJsonValue(circular)).toThrow(BadRequestException);

    expect(() =>
      assertSafeJsonValue({ blob: 'a'.repeat(70_000) }),
    ).toThrow(BadRequestException);
  });

  it('rejects forbidden prototype fieldKey names and unallowlisted entityTypes', async () => {
    expect(() => assertSafeFieldKey('constructor')).toThrow(BadRequestException);
    expect(() => assertSafeFieldKey('prototype')).toThrow(BadRequestException);
    expect(() => assertSafeFieldKey('__proto__')).toThrow(BadRequestException);
    expect(() => assertSafeEntityType('users; DROP TABLE employees;--')).toThrow(
      BadRequestException,
    );
    expect(() => assertSafeEntityType('unknown_entity')).toThrow(
      BadRequestException,
    );

    await expect(
      service.registerCustomField({
        tenantId: TENANT_ID,
        entityType: 'arbitrary_table',
        fieldKey: 'valid_key',
        labelEn: 'Test',
        labelKh: 'Test',
        dataType: 'STRING',
        sensitivity: 'Basic',
      }),
    ).rejects.toThrow(BadRequestException);

    expect(() =>
      service.validatePayload(
        TENANT_ID,
        [
          {
            fieldDefId: '1',
            entityType: 'employees',
            fieldKey: 'constructor',
            labelEn: 'Bad',
            labelKh: 'Bad',
            dataType: 'STRING',
            validationJson: null,
            sensitivity: 'Basic',
            version: 1,
            createdAt: new Date(),
          },
        ],
        {},
      ),
    ).toThrow(BadRequestException);
  });

  it('hardens regex checks against null bytes, named backrefs, lookarounds, large repeat bounds, nested quantifiers, and definition count cap', () => {
    expect(() => assertSafeRegexPattern('abc\0def')).toThrow(
      BadRequestException,
    );
    expect(() => assertSafeRegexPattern('(?<dup>a)\\k<dup>')).toThrow(
      BadRequestException,
    );
    expect(() => assertSafeRegexPattern('(?=a+)+')).toThrow(
      BadRequestException,
    );
    expect(() => assertSafeRegexPattern('(?!admin).*')).toThrow(
      BadRequestException,
    );
    expect(() => assertSafeRegexPattern('(?<=foo)bar')).toThrow(
      BadRequestException,
    );
    expect(() => assertSafeRegexPattern('a{1,50000}')).toThrow(
      BadRequestException,
    );
    expect(() => assertSafeRegexPattern('(a+)+$')).toThrow(BadRequestException);
    expect(() => assertSafeRegexPattern('([a-z]+)+')).toThrow(
      BadRequestException,
    );
    expect(assertSafeRegexPattern('^[A-Z]{2,5}-\\d{3}$')).toBeInstanceOf(
      RegExp,
    );

    const tooManyDefs = Array.from({ length: 101 }, (_, i) => ({
      fieldDefId: `fd-${i}`,
      entityType: 'employees',
      fieldKey: `field_${i}`,
      labelEn: `Field ${i}`,
      labelKh: `វាល ${i}`,
      dataType: 'STRING' as const,
      validationJson: null,
      sensitivity: 'Basic' as const,
      version: 1,
      createdAt: new Date(),
    }));
    expect(() => service.compileSchema(TENANT_ID, tooManyDefs)).toThrow(
      BadRequestException,
    );
  });

  it('rejects duplicate/empty enumValues, min > max, and invalid calendar dates', () => {
    expect(() =>
      normalizeCustomFieldValidationRules({ enumValues: ['A', 'A'] }),
    ).toThrow(BadRequestException);
    expect(() =>
      normalizeCustomFieldValidationRules({ enumValues: ['   '] }),
    ).toThrow(BadRequestException);
    expect(() =>
      normalizeCustomFieldValidationRules({ min: 10, max: 5 }),
    ).toThrow(BadRequestException);

    const dateRes = service.validatePayload(
      TENANT_ID,
      [
        {
          fieldDefId: 'd1',
          entityType: 'employees',
          fieldKey: 'start_date',
          labelEn: 'Start Date',
          labelKh: 'Start Date',
          dataType: 'DATE',
          validationJson: null,
          sensitivity: 'Basic',
          version: 1,
          createdAt: new Date(),
        },
      ],
      { start_date: '2026-02-30' },
    );
    expect(dateRes.valid).toBe(false);
  });
});

describe('ApprovalWorkflowDagService security hardening', () => {
  const mockRepo = {
    findWorkflowDag: vi.fn(),
    upsertWorkflowPolicy: vi.fn(),
    listPendingApprovals: vi.fn(),
    findWorkflowInstanceById: vi.fn(),
    createWorkflowInstance: vi.fn(),
    countStageApprovals: vi.fn().mockResolvedValue(0),
    recordWorkflowDecision: vi.fn(),
    getActorApprovalContext: vi.fn(),
  } as unknown as IDynamicConfigRepository;

  const mockKnowledgePrep = {
    appendWormRecord: vi.fn().mockResolvedValue({ entryId: 'worm-1' }),
  } as unknown as KnowledgePrepService;

  const service = new ApprovalWorkflowDagService(mockRepo, mockKnowledgePrep);

  it('rejects self-loops, multi-node cycles, orphan nodes, and escalation loops in DAG validation', () => {
    // Self-loop
    expect(() =>
      validateWorkflowDagGraph([
        {
          stageOrder: 1,
          quorum: 1,
          approverRef: 'HR_DIRECTOR',
          nextStageOrder: 1,
        },
      ]),
    ).toThrow(BadRequestException);

    // Multi-node cycle: 1 -> 2 -> 3 -> 1
    expect(() =>
      validateWorkflowDagGraph([
        {
          stageOrder: 1,
          quorum: 1,
          approverRef: 'MANAGER',
          nextStageOrder: 2,
        },
        {
          stageOrder: 2,
          quorum: 1,
          approverRef: 'HR_ADMIN',
          nextStageOrder: 3,
        },
        {
          stageOrder: 3,
          quorum: 1,
          approverRef: 'OWNER',
          nextStageOrder: 1,
        },
      ]),
    ).toThrow(BadRequestException);

    // Unreachable orphan stage
    expect(() =>
      validateWorkflowDagGraph([
        {
          stageOrder: 1,
          quorum: 1,
          approverRef: 'MANAGER',
          nextStageOrder: 2,
        },
        {
          stageOrder: 2,
          quorum: 1,
          approverRef: 'HR_DIRECTOR',
          nextStageOrder: null,
        },
        {
          stageOrder: 3,
          quorum: 1,
          approverRef: 'ORPHAN_ROLE',
          nextStageOrder: null,
        },
      ]),
    ).toThrow(BadRequestException);

    // Self-referential escalation loop
    expect(() =>
      validateWorkflowDagGraph([
        {
          stageOrder: 1,
          quorum: 1,
          approverRef: 'HR_DIRECTOR',
          escalateToRef: 'hr_director',
        },
      ]),
    ).toThrow(BadRequestException);
  });

  it('prevents self-approval even with differing casing or whitespace', async () => {
    const res = await service.evaluateStageTransition({
      actionKey: 'PAYROLL_RULE_CHANGE',
      tenantId: TENANT_ID,
      requesterId: REQUESTER_ID.toLowerCase(),
      actorUserId: `  ${REQUESTER_ID.toUpperCase()}  `,
      currentStageOrder: 1,
      currentState: 'PENDING',
      decision: 'APPROVE',
      expectedTargetVersion: 1,
      actualTargetVersion: 1,
      actorRoles: { roleNames: ['HR_DIRECTOR'], roleIds: [] },
    });

    expect(res.allowed).toBe(false);
    expect(res.denialKind).toBe('FOUR_EYES');
  });

  it('enforces BACKDATE_EXTRA_STAGE_DAYS (default 31d) when approving a single-stage backdated action', async () => {
    expect(resolveBackdateExtraStageDays({})).toBe(
      DEFAULT_BACKDATE_EXTRA_STAGE_DAYS,
    );
    expect(
      isBackdateBeyondThreshold(
        '2026-01-01T00:00:00Z',
        '2026-02-05T00:00:00Z',
        31,
      ),
    ).toBe(true);
    expect(
      isBackdateBeyondThreshold(
        '2026-01-20T00:00:00Z',
        '2026-02-05T00:00:00Z',
        31,
      ),
    ).toBe(false);

    const singleStageDag = createDag([
      {
        stageId: 'st-1',
        tenantId: TENANT_ID,
        policyId: 'pol-1',
        stageOrder: 1,
        mode: 'SEQ',
        quorum: 1,
        approverType: 'ROLE',
        approverRef: 'HR_DIRECTOR',
        slaHours: 24,
        escalateToRef: 'OWNER',
        allowInlineEdit: false,
      },
    ]);

    const res = await service.evaluateStageTransition({
      actionKey: 'PAYROLL_RULE_CHANGE',
      tenantId: TENANT_ID,
      requesterId: REQUESTER_ID,
      actorUserId: APPROVER_ID,
      currentStageOrder: 1,
      currentState: 'PENDING',
      decision: 'APPROVE',
      expectedTargetVersion: 1,
      actualTargetVersion: 1,
      actorRoles: { roleNames: ['HR_DIRECTOR'], roleIds: [] },
      preloadedDag: singleStageDag,
      effectiveDate: '2026-01-01T00:00:00Z',
      referenceDate: '2026-02-15T00:00:00Z',
    });

    expect(res.allowed).toBe(false);
    expect(res.denialKind).toBe('BACKDATE_EXTRA_STAGE');
  });

  it('fails closed when actorRoles is missing for a role-restricted stage', async () => {
    const dag = createDag([
      {
        stageId: 'st-1',
        tenantId: TENANT_ID,
        policyId: 'pol-1',
        stageOrder: 1,
        mode: 'SEQ',
        quorum: 1,
        approverType: 'ROLE',
        approverRef: 'HR_DIRECTOR',
        slaHours: 24,
        escalateToRef: null,
        allowInlineEdit: false,
      },
    ]);

    const res = await service.evaluateStageTransition({
      actionKey: 'PAYROLL_RULE_CHANGE',
      requesterId: REQUESTER_ID,
      actorUserId: APPROVER_ID,
      currentStageOrder: 1,
      currentState: 'PENDING',
      decision: 'APPROVE',
      expectedTargetVersion: 1,
      actualTargetVersion: 1,
      preloadedDag: dag,
    });

    expect(res.allowed).toBe(false);
    expect(res.denialKind).toBe('FORBIDDEN');
  });

  it('signs and verifies approval tokens using timingSafeEqual and fails closed on missing/weak/placeholder secrets (DCA-04)', () => {
    expect(() =>
      resolveApprovalHmacSecret({ NODE_ENV: 'production' }),
    ).toThrow(ForbiddenException);
    expect(() =>
      resolveApprovalHmacSecret({
        NODE_ENV: 'production',
        APPROVAL_HMAC_SECRET: 'too-short',
      }),
    ).toThrow(ForbiddenException);
    expect(() =>
      resolveApprovalHmacSecret({
        NODE_ENV: 'production',
        APPROVAL_TOKEN_SECRET: 'changeme-production-approval-token-secret-12345',
      }),
    ).toThrow(ForbiddenException);
    expect(() =>
      resolveApprovalHmacSecret({
        NODE_ENV: 'production',
        APPROVAL_TOKEN_SECRET: '0'.repeat(64),
      }),
    ).toThrow(ForbiddenException);
    expect(
      resolveApprovalHmacSecret({
        NODE_ENV: 'production',
        APPROVAL_HMAC_SECRET: '   ',
        APPROVAL_TOKEN_SECRET: HMAC_SECRET,
      }),
    ).toBe(HMAC_SECRET);
    expect(() =>
      signApprovalToken(
        {
          workflowId: WORKFLOW_ID,
          stageOrder: 1,
          approverUserId: APPROVER_ID,
          targetVersion: 2,
          expiresAt: Date.now() + 60_000,
        },
        '   ',
      ),
    ).toThrow(ForbiddenException);

    const nowMs = Date.parse('2026-06-01T00:00:00Z');
    const token = signApprovalToken(
      {
        workflowId: WORKFLOW_ID,
        stageOrder: 1,
        approverUserId: APPROVER_ID,
        targetVersion: 2,
        expiresAt: nowMs + 60_000,
      },
      HMAC_SECRET,
    );

    const verified = verifyApprovalToken(
      token,
      {
        workflowId: WORKFLOW_ID,
        stageOrder: 1,
        approverUserId: APPROVER_ID,
        targetVersion: 2,
      },
      { secret: HMAC_SECRET, nowMs },
    );
    expect(verified.workflowId).toBe(WORKFLOW_ID);

    // Tampered signature rejected
    const [payloadPart, sigPart] = token.split('.');
    const tampered = `${payloadPart}.${sigPart.slice(0, -1)}${sigPart.endsWith('A') ? 'B' : 'A'}`;
    expect(() =>
      verifyApprovalToken(
        tampered,
        {
          workflowId: WORKFLOW_ID,
          stageOrder: 1,
          approverUserId: APPROVER_ID,
          targetVersion: 2,
        },
        { secret: HMAC_SECRET, nowMs },
      ),
    ).toThrow(UnauthorizedException);

    // Expired token rejected
    expect(() =>
      verifyApprovalToken(
        token,
        {
          workflowId: WORKFLOW_ID,
          stageOrder: 1,
          approverUserId: APPROVER_ID,
          targetVersion: 2,
        },
        { secret: HMAC_SECRET, nowMs: nowMs + 120_000 },
      ),
    ).toThrow(UnauthorizedException);

    // Wrong approver rejected
    expect(() =>
      verifyApprovalToken(
        token,
        {
          workflowId: WORKFLOW_ID,
          stageOrder: 1,
          approverUserId: REQUESTER_ID,
          targetVersion: 2,
        },
        { secret: HMAC_SECRET, nowMs },
      ),
    ).toThrow(ForbiddenException);
  });
});
