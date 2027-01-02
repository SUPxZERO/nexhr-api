import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type { TenantPrismaService } from '../prisma/tenant-prisma.service';
import {
  KNOWLEDGE_REPOSITORY_TOKEN as RULE_ENGINE_REPO_TOKEN,
  type IKnowledgeRepository as IRuleEngineKnowledgeRepo,
} from '../rule-engine/rule-engine.interfaces';
import { KnowledgePrepService } from './knowledge-prep.service';
import {
  KNOWLEDGE_REPOSITORY_TOKEN as KNOWLEDGE_PREP_REPO_TOKEN,
  PrismaKnowledgeRepository,
} from './prisma-knowledge.repository';

const TENANT_ID = '11111111-1111-4111-8111-111111111111';
const CREATOR_ID = '22222222-2222-4222-8222-222222222222';
const FREEZER_ID = '33333333-3333-4333-8333-333333333333';
const PRIOR_SNAP_ID = '44444444-4444-4444-8444-444444444444';
const SANDBOX_SNAP_ID = '55555555-5555-4555-8555-555555555555';
const ROLLBACK_TARGET_ID = '66666666-6666-4666-8666-666666666666';
const CHANGE_REQ_ID = '77777777-7777-4777-8777-777777777777';
const WORKFLOW_ID = '88888888-8888-4888-8888-888888888888';

function createMockTx() {
  return {
    $queryRaw: vi.fn().mockResolvedValue([{ snapshot_id: SANDBOX_SNAP_ID }]),
    $executeRaw: vi.fn().mockResolvedValue(1),
    knowledgeRuleSnapshot: {
      findFirst: vi.fn(),
      findMany: vi.fn().mockResolvedValue([]),
      create: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn().mockResolvedValue({ count: 0 }),
    },
    changeRequest: {
      findFirst: vi.fn().mockResolvedValue(null),
      findMany: vi.fn().mockResolvedValue([]),
      update: vi.fn(),
    },
    approvalWorkflowInstance: {
      findMany: vi.fn().mockResolvedValue([]),
    },
    wormAuditLog: {
      create: vi.fn().mockResolvedValue({
        auditId: '99999999-9999-4999-8999-999999999999',
        tenantId: TENANT_ID,
        actorUserId: FREEZER_ID,
        snapshotId: SANDBOX_SNAP_ID,
        action: 'SNAPSHOT_FROZEN',
        entityType: 'PAYROLL',
        prevHash: '0'.repeat(64),
        rowHash: 'f'.repeat(64),
        createdAt: new Date('2026-02-01T00:00:00.000Z'),
      }),
    },
    ruleExecutionTrace: {
      aggregate: vi.fn().mockResolvedValue({ _max: { traceSeq: 4 } }),
      createMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
  };
}

describe('Unified IKnowledgeRepository & PrismaKnowledgeRepository', () => {
  it('shares the exact same KNOWLEDGE_REPOSITORY_TOKEN Symbol across core/rule-engine and core/knowledge-prep', () => {
    expect(RULE_ENGINE_REPO_TOKEN).toBe(KNOWLEDGE_PREP_REPO_TOKEN);
  });

  it('loads active PUBLISHED tenant snapshots via findActiveSnapshot and falls back deterministically when absent', async () => {
    const tx = createMockTx();
    const tenantPrisma = {
      runInTenantTransaction: vi.fn(
        async (fn: (client: unknown) => Promise<unknown>) => fn(tx),
      ),
    } as unknown as TenantPrismaService;

    const repo: IRuleEngineKnowledgeRepo = new PrismaKnowledgeRepository(
      tenantPrisma,
    );

    tx.knowledgeRuleSnapshot.findFirst.mockResolvedValueOnce({
      snapshotId: PRIOR_SNAP_ID,
      tenantId: TENANT_ID,
      moduleKey: 'ATTENDANCE_LEAVE',
      versionTag: 'v1-live',
      version: 1,
      status: 'PUBLISHED',
      isStatutoryOverride: false,
      frozenHash: `${'a'.repeat(64)}  `,
      validFrom: new Date('2026-01-01T00:00:00.000Z'),
      validTo: null,
      rulePayload: { debounceSeconds: 90 },
    });

    const loaded = await repo.findActiveSnapshot(
      TENANT_ID,
      'attendance-leave',
      new Date('2026-06-01T00:00:00.000Z'),
    );

    expect(loaded.snapshotId).toBe(PRIOR_SNAP_ID);
    expect(loaded.moduleKey).toBe('ATTENDANCE_LEAVE');
    expect(loaded.frozenHash).toBe('a'.repeat(64));
    expect(loaded.rulesPayload).toEqual({ debounceSeconds: 90 });
    expect(loaded.metadata?.source).toBe('PUBLISHED_SNAPSHOT');

    // Deterministic fallback when tenant has no PUBLISHED snapshot
    tx.knowledgeRuleSnapshot.findFirst.mockResolvedValueOnce(null);
    const fb1 = await repo.findActiveSnapshot(TENANT_ID, 'attendance-leave');
    tx.knowledgeRuleSnapshot.findFirst.mockResolvedValueOnce(null);
    const fb2 = await repo.findActiveSnapshot(TENANT_ID, 'ATTENDANCE_LEAVE');

    expect(fb1.snapshotId).toBe(`fallback:${TENANT_ID}:ATTENDANCE_LEAVE`);
    expect(fb1.frozenHash).toBe(fb2.frozenHash);
    expect(fb1.rulesPayload).toMatchObject({ debounceSeconds: 120 });
    expect(fb1.metadata?.isFallback).toBe(true);
  });

  it('promotes SANDBOXED snapshot to PUBLISHED in one tx, preserves override/supersedes/revertOf, supersedes prior PUBLISHED, and updates ChangeRequest', async () => {
    const tx = createMockTx();
    const tenantPrisma = {
      runInTenantTransaction: vi.fn(
        async (fn: (client: unknown) => Promise<unknown>) => fn(tx),
      ),
    } as unknown as TenantPrismaService;

    const repo = new PrismaKnowledgeRepository(tenantPrisma);
    const knowledgePrep = new KnowledgePrepService(repo);

    const validFrom = new Date('2026-03-01T00:00:00.000Z');
    tx.knowledgeRuleSnapshot.findFirst.mockResolvedValue({
      snapshotId: SANDBOX_SNAP_ID,
      tenantId: TENANT_ID,
      moduleKey: 'PAYROLL',
      versionTag: 'v2-override',
      rulePayload: { otMultiplier: 2.25 },
      validFrom,
      validTo: null,
      frozenHash: 'b'.repeat(64),
      isStatutoryOverride: true,
      status: 'SANDBOXED',
      supersedesId: PRIOR_SNAP_ID,
      revertOfId: ROLLBACK_TARGET_ID,
      approvalWorkflowId: null,
      createdByUserId: CREATOR_ID,
      approvedByUserId: null,
      publishedAt: null,
      version: 2,
      createdAt: new Date('2026-02-20T00:00:00.000Z'),
    });

    tx.changeRequest.findFirst.mockResolvedValue({
      changeRequestId: CHANGE_REQ_ID,
      tenantId: TENANT_ID,
      entityType: 'statutory_policy',
      entityId: SANDBOX_SNAP_ID,
      status: 'SANDBOXED',
      requestedById: CREATOR_ID,
    });

    tx.knowledgeRuleSnapshot.findMany.mockResolvedValue([
      { snapshotId: PRIOR_SNAP_ID },
    ]);

    tx.knowledgeRuleSnapshot.update.mockImplementation(
      async ({ data }: { data: Record<string, unknown> }) => ({
        snapshotId: SANDBOX_SNAP_ID,
        tenantId: TENANT_ID,
        moduleKey: 'PAYROLL',
        versionTag: 'v2-override',
        rulePayload: { otMultiplier: 2.25 },
        validFrom,
        validTo: null,
        frozenHash: String(data.frozenHash),
        isStatutoryOverride: data.isStatutoryOverride,
        status: data.status,
        supersedesId: data.supersedesId,
        revertOfId: data.revertOfId,
        approvalWorkflowId: data.approvalWorkflowId,
        createdByUserId: CREATOR_ID,
        approvedByUserId: data.approvedByUserId,
        publishedAt: data.publishedAt,
        version: 2,
        createdAt: new Date('2026-02-20T00:00:00.000Z'),
      }),
    );

    const promoted = await knowledgePrep.freezeSnapshot({
      tenantId: TENANT_ID,
      moduleKey: 'PAYROLL',
      payload: { otMultiplier: 2.25 },
      validFrom,
      createdBy: CREATOR_ID,
      frozenBy: FREEZER_ID,
      snapshotId: SANDBOX_SNAP_ID,
      changeRequestId: CHANGE_REQ_ID,
      recordWormAudit: true,
    });

    // Executed inside ONE single tenant transaction
    expect(tenantPrisma.runInTenantTransaction).toHaveBeenCalledTimes(1);

    // Prior PUBLISHED snapshot marked SUPERSEDED with validTo = now
    expect(tx.knowledgeRuleSnapshot.updateMany).toHaveBeenCalledWith({
      where: {
        tenantId: TENANT_ID,
        snapshotId: { in: [PRIOR_SNAP_ID] },
      },
      data: expect.objectContaining({
        status: 'SUPERSEDED',
        validTo: expect.any(Date),
      }),
    });

    // SANDBOXED row promoted in-place (not duplicated!) preserving metadata
    expect(tx.knowledgeRuleSnapshot.create).not.toHaveBeenCalled();
    expect(tx.knowledgeRuleSnapshot.update).toHaveBeenCalledWith({
      where: { snapshotId: SANDBOX_SNAP_ID },
      data: expect.objectContaining({
        status: 'PUBLISHED',
        isStatutoryOverride: true,
        supersedesId: PRIOR_SNAP_ID,
        revertOfId: ROLLBACK_TARGET_ID,
        approvedByUserId: FREEZER_ID,
      }),
    });

    // Linked ChangeRequest updated -> PUBLISHED
    expect(tx.changeRequest.update).toHaveBeenCalledWith({
      where: { changeRequestId: CHANGE_REQ_ID },
      data: expect.objectContaining({ status: 'PUBLISHED' }),
    });

    // WORM audit appended in same transaction
    expect(tx.wormAuditLog.create).toHaveBeenCalledTimes(1);
    expect(promoted.isStatutoryOverride).toBe(true);
    expect(promoted.supersedesId).toBe(PRIOR_SNAP_ID);
    expect(promoted.revertOfId).toBe(ROLLBACK_TARGET_ID);
  });

  it('enforces Four-Eyes SoD in PrismaKnowledgeRepository.freeze unless an APPROVED rule.publish workflow exists', async () => {
    const tx = createMockTx();
    const tenantPrisma = {
      runInTenantTransaction: vi.fn(
        async (fn: (client: unknown) => Promise<unknown>) => fn(tx),
      ),
    } as unknown as TenantPrismaService;
    const repo = new PrismaKnowledgeRepository(tenantPrisma);

    tx.knowledgeRuleSnapshot.findFirst.mockResolvedValue({
      snapshotId: SANDBOX_SNAP_ID,
      tenantId: TENANT_ID,
      moduleKey: 'PAYROLL',
      versionTag: 'v2',
      rulePayload: { rate: 1.5 },
      validFrom: new Date('2026-03-01T00:00:00.000Z'),
      validTo: null,
      frozenHash: 'b'.repeat(64),
      isStatutoryOverride: false,
      status: 'SANDBOXED',
      supersedesId: null,
      revertOfId: null,
      approvalWorkflowId: null,
      createdByUserId: CREATOR_ID,
      approvedByUserId: null,
      publishedAt: null,
      version: 2,
      createdAt: new Date('2026-02-20T00:00:00.000Z'),
    });

    // Creator attempts unilateral freeze without APPROVED rule.publish workflow -> 403 Forbidden
    await expect(
      repo.freeze(
        {
          tenantId: TENANT_ID,
          moduleKey: 'PAYROLL',
          payload: { rate: 1.5 },
          validFrom: new Date('2026-03-01T00:00:00.000Z'),
          createdBy: CREATOR_ID,
          frozenBy: CREATOR_ID,
          snapshotId: SANDBOX_SNAP_ID,
        },
        'b'.repeat(64),
      ),
    ).rejects.toThrow(ForbiddenException);

    // Creator freezes AFTER distinct approver APPROVED rule.publish workflow -> succeeds
    tx.approvalWorkflowInstance.findMany.mockResolvedValueOnce([
      {
        workflowId: WORKFLOW_ID,
        tenantId: TENANT_ID,
        snapshotId: SANDBOX_SNAP_ID,
        requesterId: CREATOR_ID,
        approverId: FREEZER_ID,
        targetEntityType: 'rule.publish',
        targetEntityId: SANDBOX_SNAP_ID,
        stepsSnapshot: { actionKey: 'rule.publish' },
        decision: 'APPROVED',
      },
    ]);
    tx.knowledgeRuleSnapshot.update.mockResolvedValueOnce({
      snapshotId: SANDBOX_SNAP_ID,
      tenantId: TENANT_ID,
      moduleKey: 'PAYROLL',
      versionTag: 'v2',
      rulePayload: { rate: 1.5 },
      validFrom: new Date('2026-03-01T00:00:00.000Z'),
      validTo: null,
      frozenHash: 'b'.repeat(64),
      isStatutoryOverride: false,
      status: 'PUBLISHED',
      supersedesId: null,
      revertOfId: null,
      approvalWorkflowId: WORKFLOW_ID,
      createdByUserId: CREATOR_ID,
      approvedByUserId: CREATOR_ID,
      publishedAt: new Date(),
      version: 2,
      createdAt: new Date('2026-02-20T00:00:00.000Z'),
    });

    const frozen = await repo.freeze(
      {
        tenantId: TENANT_ID,
        moduleKey: 'PAYROLL',
        payload: { rate: 1.5 },
        validFrom: new Date('2026-03-01T00:00:00.000Z'),
        createdBy: CREATOR_ID,
        frozenBy: CREATOR_ID,
        snapshotId: SANDBOX_SNAP_ID,
      },
      'b'.repeat(64),
    );
    expect(frozen.approvalWorkflowId).toBe(WORKFLOW_ID);
  });

  it('rejects re-freezing an already PUBLISHED snapshot and rejects non-UUID actors on WORM append', async () => {
    const tx = createMockTx();
    const tenantPrisma = {
      runInTenantTransaction: vi.fn(
        async (fn: (client: unknown) => Promise<unknown>) => fn(tx),
      ),
    } as unknown as TenantPrismaService;
    const repo = new PrismaKnowledgeRepository(tenantPrisma);

    tx.knowledgeRuleSnapshot.findFirst.mockResolvedValueOnce({
      snapshotId: SANDBOX_SNAP_ID,
      tenantId: TENANT_ID,
      moduleKey: 'PAYROLL',
      status: 'PUBLISHED',
    });

    await expect(
      repo.freeze(
        {
          tenantId: TENANT_ID,
          moduleKey: 'PAYROLL',
          payload: {},
          validFrom: new Date(),
          createdBy: CREATOR_ID,
          frozenBy: FREEZER_ID,
          snapshotId: SANDBOX_SNAP_ID,
        },
        'c'.repeat(64),
      ),
    ).rejects.toThrow(ConflictException);

    await expect(
      repo.append({
        tenantId: TENANT_ID,
        moduleKey: 'PAYROLL',
        snapshotId: SANDBOX_SNAP_ID,
        action: 'TEST',
        actorId: 'SYSTEM',
        beforeState: null,
        afterState: null,
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('serializes RuleExecutionTrace sequence allocation under advisory lock', async () => {
    const tx = createMockTx();
    const tenantPrisma = {
      runInTenantTransaction: vi.fn(
        async (fn: (client: unknown) => Promise<unknown>) => fn(tx),
      ),
    } as unknown as TenantPrismaService;
    const repo = new PrismaKnowledgeRepository(tenantPrisma);

    await repo.saveExecutionTraces([
      {
        traceId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        snapshotId: PRIOR_SNAP_ID,
        tenantId: TENANT_ID,
        moduleKey: 'PAYROLL',
        frozenHash: 'a'.repeat(64),
        stageTimingsMs: {
          facts: 1,
          rule: 2,
          filter: 1,
          rank: 1,
          explain: 1,
          total: 6,
        },
        ruleMatchesCount: 10,
        filteredCount: 10,
        rankedCount: 10,
        executedAt: new Date('2026-03-01T00:00:00.000Z'),
        actorId: FREEZER_ID,
      },
    ]);

    expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
    expect(tx.ruleExecutionTrace.createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          snapshotId: PRIOR_SNAP_ID,
          traceSeq: 5,
          tenantId: TENANT_ID,
          targetRecordId: FREEZER_ID,
        }),
      ],
    });
  });

  it('rejects non-UUID tenantId on execute/freeze/append and writes WORM audit in direct mint mode', async () => {
    const tx = createMockTx();
    const tenantPrisma = {
      runInTenantTransaction: vi.fn(
        async (fn: (client: unknown) => Promise<unknown>) => fn(tx),
      ),
    } as unknown as TenantPrismaService;
    const repo = new PrismaKnowledgeRepository(tenantPrisma);

    await expect(
      repo.execute({
        tenantId: 'not-a-uuid',
        moduleKey: 'PAYROLL',
        baseline: {},
        proposed: { a: 1 },
        actorId: CREATOR_ID,
      }),
    ).rejects.toThrow(BadRequestException);

    await expect(
      repo.freeze(
        {
          tenantId: 'not-a-uuid',
          moduleKey: 'PAYROLL',
          payload: {},
          validFrom: new Date(),
          createdBy: CREATOR_ID,
        },
        'a'.repeat(64),
      ),
    ).rejects.toThrow(BadRequestException);

    await expect(
      repo.append({
        tenantId: 'not-a-uuid',
        moduleKey: 'PAYROLL',
        snapshotId: SANDBOX_SNAP_ID,
        action: 'TEST',
        actorId: FREEZER_ID,
        beforeState: null,
        afterState: null,
      }),
    ).rejects.toThrow(BadRequestException);

    tx.knowledgeRuleSnapshot.findMany.mockResolvedValueOnce([]);
    tx.knowledgeRuleSnapshot.findFirst.mockResolvedValueOnce(null);
    tx.knowledgeRuleSnapshot.create.mockResolvedValueOnce({
      snapshotId: SANDBOX_SNAP_ID,
      tenantId: TENANT_ID,
      moduleKey: 'PAYROLL',
      versionTag: 'v1-aaaaaaaa',
      rulePayload: { rate: 1.5 },
      validFrom: new Date('2026-03-01T00:00:00.000Z'),
      validTo: null,
      frozenHash: 'a'.repeat(64),
      isStatutoryOverride: true,
      status: 'PUBLISHED',
      supersedesId: null,
      revertOfId: null,
      approvalWorkflowId: null,
      createdByUserId: CREATOR_ID,
      approvedByUserId: FREEZER_ID,
      publishedAt: new Date(),
      version: 1,
      createdAt: new Date('2026-03-01T00:00:00.000Z'),
    });

    await repo.freeze(
      {
        tenantId: TENANT_ID,
        moduleKey: 'PAYROLL',
        payload: { rate: 1.5 },
        validFrom: new Date('2026-03-01T00:00:00.000Z'),
        createdBy: CREATOR_ID,
        frozenBy: FREEZER_ID,
        isStatutoryOverride: true,
        recordWormAudit: true,
      },
      'a'.repeat(64),
    );
    expect(tx.wormAuditLog.create).toHaveBeenCalledTimes(1);
    expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
  });

  it('hardens canonical hashing against cycles/prototype keys/BigInt and fails closed when recordWormAudit lacks UUID actor', async () => {
    const knowledgePrep = new KnowledgePrepService();

    // Deterministic BigInt & shared non-cyclic object hashing
    const shared = { rate: 1.5 };
    const hashA = knowledgePrep.computeFrozenHash({
      b: shared,
      a: BigInt('9007199254740993'),
      c: shared,
    });
    const hashB = knowledgePrep.computeFrozenHash({
      a: BigInt('9007199254740993'),
      c: { rate: 1.5 },
      b: { rate: 1.5 },
    });
    expect(hashA).toBe(hashB);

    // Rejects circular references instead of overflowing call stack
    const cyclic: Record<string, unknown> = { a: 1 };
    cyclic.self = cyclic;
    expect(() => knowledgePrep.computeFrozenHash(cyclic)).toThrow(
      /Circular reference/,
    );

    // Rejects prototype-pollution keys
    const polluted = JSON.parse('{"__proto__":{"isAdmin":true}}') as Record<
      string,
      unknown
    >;
    expect(() => knowledgePrep.computeFrozenHash(polluted)).toThrow(
      /Forbidden key/,
    );

    // Fails closed if recordWormAudit=true but neither frozenBy nor createdBy is a valid UUID
    const tx = createMockTx();
    const tenantPrisma = {
      runInTenantTransaction: vi.fn(
        async (fn: (client: unknown) => Promise<unknown>) => fn(tx),
      ),
    } as unknown as TenantPrismaService;
    const repo = new PrismaKnowledgeRepository(tenantPrisma);

    await expect(
      repo.freeze(
        {
          tenantId: TENANT_ID,
          moduleKey: 'PAYROLL',
          payload: { rate: 1.5 },
          validFrom: new Date('2026-03-01T00:00:00.000Z'),
          createdBy: 'SYSTEM',
          recordWormAudit: true,
        },
        'a'.repeat(64),
      ),
    ).rejects.toThrow(BadRequestException);
  });

  it('prevents blackout on future-dated snapshot freeze (validFrom > now) by keeping prior active snapshot PUBLISHED with validTo = source.validFrom', async () => {
    const tx = createMockTx();
    const tenantPrisma = {
      runInTenantTransaction: vi.fn(
        async (fn: (client: unknown) => Promise<unknown>) => fn(tx),
      ),
    } as unknown as TenantPrismaService;
    const repo = new PrismaKnowledgeRepository(tenantPrisma);

    const futureValidFrom = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
    const laterScheduledFrom = new Date(Date.now() + 45 * 24 * 60 * 60 * 1000);
    const activeValidFrom = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000);
    const OLD_SCHEDULED_ID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';

    tx.knowledgeRuleSnapshot.findFirst.mockResolvedValueOnce({
      snapshotId: SANDBOX_SNAP_ID,
      tenantId: TENANT_ID,
      moduleKey: 'ATTENDANCE_LEAVE',
      versionTag: 'v3-future',
      rulePayload: { dayOtMultiplier: 1.5, nightOtMultiplier: 2.0 },
      validFrom: futureValidFrom,
      validTo: null,
      frozenHash: 'd'.repeat(64),
      isStatutoryOverride: false,
      status: 'SANDBOXED',
      supersedesId: null,
      revertOfId: null,
      approvalWorkflowId: null,
      createdByUserId: CREATOR_ID,
      approvedByUserId: null,
      publishedAt: null,
      version: 3,
      createdAt: new Date(),
    });

    tx.knowledgeRuleSnapshot.findMany.mockResolvedValueOnce([
      {
        snapshotId: PRIOR_SNAP_ID,
        validFrom: activeValidFrom,
        validTo: null,
      },
      {
        snapshotId: OLD_SCHEDULED_ID,
        validFrom: laterScheduledFrom,
        validTo: null,
      },
    ]);

    tx.knowledgeRuleSnapshot.update.mockImplementation(
      async ({
        where,
        data,
      }: {
        where: { snapshotId: string };
        data: Record<string, unknown>;
      }) => ({
        snapshotId: where.snapshotId,
        tenantId: TENANT_ID,
        moduleKey: 'ATTENDANCE_LEAVE',
        versionTag: 'v3-future',
        rulePayload: { dayOtMultiplier: 1.5, nightOtMultiplier: 2.0 },
        validFrom: futureValidFrom,
        validTo: null,
        frozenHash: String(data.frozenHash ?? 'd'.repeat(64)),
        isStatutoryOverride: false,
        status: String(data.status ?? 'PUBLISHED'),
        supersedesId: (data.supersedesId as string | null) ?? null,
        revertOfId: null,
        approvalWorkflowId: null,
        createdByUserId: CREATOR_ID,
        approvedByUserId: FREEZER_ID,
        publishedAt: new Date(),
        version: 3,
        createdAt: new Date(),
      }),
    );

    await repo.freeze(
      {
        tenantId: TENANT_ID,
        moduleKey: 'ATTENDANCE_LEAVE',
        payload: { dayOtMultiplier: 1.5, nightOtMultiplier: 2.0 },
        validFrom: futureValidFrom,
        createdBy: CREATOR_ID,
        frozenBy: FREEZER_ID,
        snapshotId: SANDBOX_SNAP_ID,
        recordWormAudit: true,
      },
      'd'.repeat(64),
    );

    // Currently active snapshot keeps status='PUBLISHED' and ONLY caps validTo = futureValidFrom!
    expect(tx.knowledgeRuleSnapshot.updateMany).toHaveBeenCalledTimes(1);
    expect(tx.knowledgeRuleSnapshot.updateMany).toHaveBeenCalledWith({
      where: {
        tenantId: TENANT_ID,
        snapshotId: { in: [PRIOR_SNAP_ID] },
      },
      data: {
        validTo: futureValidFrom,
      },
    });
    expect(tx.knowledgeRuleSnapshot.updateMany).not.toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'SUPERSEDED' }),
      }),
    );

    // Previously scheduled overlapping future snapshot IS superseded cleanly without range overlap
    expect(tx.knowledgeRuleSnapshot.update).toHaveBeenCalledWith({
      where: { snapshotId: OLD_SCHEDULED_ID },
      data: {
        status: 'SUPERSEDED',
        validTo: laterScheduledFrom,
      },
    });

    // Direct mint mode with future validFrom also caps prior active snapshot without blackout
    tx.knowledgeRuleSnapshot.updateMany.mockClear();
    tx.knowledgeRuleSnapshot.findMany.mockResolvedValueOnce([
      {
        snapshotId: PRIOR_SNAP_ID,
        validFrom: activeValidFrom,
        validTo: null,
      },
    ]);
    tx.knowledgeRuleSnapshot.findFirst.mockResolvedValueOnce({ version: 3 });
    tx.knowledgeRuleSnapshot.create.mockResolvedValueOnce({
      snapshotId: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
      tenantId: TENANT_ID,
      moduleKey: 'PAYROLL',
      versionTag: 'v4-eeeeeeee',
      rulePayload: { divisorDays: 26 },
      validFrom: futureValidFrom,
      validTo: null,
      frozenHash: 'e'.repeat(64),
      isStatutoryOverride: false,
      status: 'PUBLISHED',
      supersedesId: PRIOR_SNAP_ID,
      revertOfId: null,
      approvalWorkflowId: null,
      createdByUserId: CREATOR_ID,
      approvedByUserId: FREEZER_ID,
      publishedAt: new Date(),
      version: 4,
      createdAt: new Date(),
    });

    await repo.freeze(
      {
        tenantId: TENANT_ID,
        moduleKey: 'PAYROLL',
        payload: { divisorDays: 26 },
        validFrom: futureValidFrom,
        createdBy: CREATOR_ID,
        frozenBy: FREEZER_ID,
      },
      'e'.repeat(64),
    );

    expect(tx.knowledgeRuleSnapshot.updateMany).toHaveBeenCalledWith({
      where: {
        tenantId: TENANT_ID,
        snapshotId: { in: [PRIOR_SNAP_ID] },
      },
      data: {
        validTo: futureValidFrom,
      },
    });
  });
});
