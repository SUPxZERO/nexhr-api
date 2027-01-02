import 'reflect-metadata';
import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { describe, expect, it, vi } from 'vitest';
import { FieldEncryptionService } from '../../core/crypto/field-encryption.service';
import type { TenantPrismaService } from '../../core/prisma/tenant-prisma.service';
import { R2StorageService } from '../../core/storage/r2-storage.service';
import type { IAuthRbacRepository } from '../auth-iam/data-access/interfaces/auth-rbac.repository.interface';
import { DynamicRbacEngineService } from '../auth-iam/services/sub-modules/dynamic-rbac-engine.service';
import { CreateJobDto, UpdateJobDto } from './api/dto/recruitment.dto';
import type {
  IRecruitmentRepository,
  JobWithRubricRecord,
} from './data-access/interfaces/recruitment.repository.interface';
import { PrismaRecruitmentRepository } from './data-access/prisma/prisma-recruitment.repository';
import { RecruitmentService } from './services/recruitment.service';
import { HybridScoringTaxonomyService } from './services/sub-modules/hybrid-scoring-taxonomy.service';
import { JobPipelineBlindScreeningService } from './services/sub-modules/job-pipeline-blind-screening.service';
import { ZeroCostParserOcrService } from './services/sub-modules/zero-cost-parser-ocr.service';

const TENANT_ID = '11111111-1111-4111-8111-111111111111';
const DEPT_ID = '22222222-2222-4222-8222-222222222222';
const SNAP_ID = '33333333-3333-4333-8333-333333333333';
const JOB_ID = '44444444-4444-4444-8444-444444444444';
const ROLE_ID = '55555555-5555-4555-8555-555555555555';
const DEPT_ROLE_ID = '66666666-6666-4666-8666-666666666666';
const FOREIGN_ROLE_ID = '77777777-7777-4777-8777-777777777777';
const ACTOR_ID = '88888888-8888-4888-8888-888888888888';
const APP_ID = '99999999-9999-4999-8999-999999999999';
const BRANCH_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

describe('JobRequisition.defaultRoleId CRUD & Tenant Validation (Phase 1B)', () => {
  it('validates defaultRoleId UUID and nullable clear semantics on CreateJobDto and UpdateJobDto', async () => {
    const validCreate = plainToInstance(CreateJobDto, {
      departmentId: DEPT_ID,
      snapshotId: SNAP_ID,
      defaultRoleId: ROLE_ID,
      jobTitle: 'Factory Supervisor',
      requiredSkills: ['Attendance'],
      rubricWeights: { detWeight: 0.5, bm25Weight: 0.3, semanticWeight: 0.2 },
      headcount: 2,
    });
    expect(await validate(validCreate)).toHaveLength(0);

    const invalidCreate = plainToInstance(CreateJobDto, {
      departmentId: DEPT_ID,
      snapshotId: SNAP_ID,
      defaultRoleId: 'not-a-uuid',
      jobTitle: 'Factory Supervisor',
      requiredSkills: ['Attendance'],
      rubricWeights: { detWeight: 0.5, bm25Weight: 0.3, semanticWeight: 0.2 },
      headcount: 2,
    });
    const createErrors = await validate(invalidCreate);
    expect(createErrors.some((e) => e.property === 'defaultRoleId')).toBe(true);

    const clearUpdate = plainToInstance(UpdateJobDto, { defaultRoleId: null });
    expect(await validate(clearUpdate)).toHaveLength(0);

    const invalidUpdate = plainToInstance(UpdateJobDto, {
      defaultRoleId: 'bad-role-id',
    });
    const updateErrors = await validate(invalidUpdate);
    expect(updateErrors.some((e) => e.property === 'defaultRoleId')).toBe(true);
  });

  it('rejects cross-tenant defaultRoleId in PrismaRecruitmentRepository and returns job/department defaultRoleId on hire conversion', async () => {
    const savedJobs = new Map<string, Record<string, unknown>>();
    const audits: Array<Record<string, unknown>> = [];
    let currentJobDefaultRoleId: string | null = ROLE_ID;

    const mockTx = {
      role: {
        findFirst: vi.fn(
          async ({
            where,
          }: {
            where: { roleId: string; tenantId: string };
          }) => {
            if (
              where.tenantId === TENANT_ID &&
              (where.roleId === ROLE_ID || where.roleId === DEPT_ROLE_ID)
            ) {
              return { roleId: where.roleId };
            }
            return null;
          },
        ),
      },
      branch: {
        findFirst: vi.fn(async () => ({ branchId: BRANCH_ID })),
      },
      department: {
        findFirst: vi.fn(async () => ({
          departmentId: DEPT_ID,
          defaultRoleId: DEPT_ROLE_ID,
        })),
      },
      employee: {
        findFirst: vi.fn(async () => null),
        create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({
          employeeId: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
          employeeCode: String(data.employeeCode),
          branchId: String(data.branchId),
          departmentId: String(data.departmentId),
          hireDate: data.hireDate as Date,
        })),
      },
      employmentContract: {
        create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({
          contractId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
          contractType: String(data.contractType),
          status: 'RUNNING',
          validTo: (data.validTo as Date | null) ?? null,
        })),
      },
      jobRequisition: {
        create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
          const row = {
            jobId: JOB_ID,
            tenantId: data.tenantId,
            departmentId: data.departmentId,
            snapshotId: data.snapshotId,
            defaultRoleId: (data.defaultRoleId as string | null) ?? null,
            jobTitle: data.jobTitle,
            requiredSkills: data.requiredSkills,
            rubricWeights: data.rubricWeights,
            headcount: data.headcount,
            status: data.status,
            createdAt: new Date(),
            updatedAt: new Date(),
          };
          savedJobs.set(JOB_ID, row);
          return row;
        }),
        findFirst: vi.fn(async () => {
          const existing = savedJobs.get(JOB_ID);
          if (!existing) return null;
          return { ...existing, defaultRoleId: currentJobDefaultRoleId };
        }),
        update: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
          const existing = savedJobs.get(JOB_ID)!;
          const updated = {
            ...existing,
            ...data,
            updatedAt: new Date(),
          };
          if ('defaultRoleId' in data) {
            currentJobDefaultRoleId = (data.defaultRoleId as string | null) ?? null;
          }
          savedJobs.set(JOB_ID, updated);
          return updated;
        }),
      },
      candidateApplication: {
        findFirst: vi.fn(async () => ({
          applicationId: APP_ID,
          tenantId: TENANT_ID,
          jobId: JOB_ID,
          stage: 'HIRED',
          convertedEmployeeId: null,
        })),
        count: vi.fn(async () => 1),
      },
      wormAuditLog: {
        create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
          audits.push(data);
          return {};
        }),
      },
      $executeRaw: vi.fn(async () => 1),
    };

    const tenantPrisma = {
      runInTenantTransaction: vi.fn(
        async <T>(fn: (tx: unknown) => Promise<T>) => fn(mockTx),
      ),
    } as unknown as TenantPrismaService;

    const repo = new PrismaRecruitmentRepository(tenantPrisma);

    await expect(
      repo.createJob(
        {
          departmentId: DEPT_ID,
          snapshotId: SNAP_ID,
          defaultRoleId: FOREIGN_ROLE_ID,
          jobTitle: 'Line Lead',
          requiredSkills: ['Safety'],
          rubricWeights: { detWeight: 0.45, bm25Weight: 0.3, semanticWeight: 0.25 },
          headcount: 1,
        },
        TENANT_ID,
      ),
    ).rejects.toThrow(BadRequestException);

    const created = await repo.createJob(
      {
        departmentId: DEPT_ID,
        snapshotId: SNAP_ID,
        defaultRoleId: ROLE_ID,
        jobTitle: 'Line Lead',
        requiredSkills: ['Safety'],
        rubricWeights: { detWeight: 0.45, bm25Weight: 0.3, semanticWeight: 0.25 },
        headcount: 2,
      },
      TENANT_ID,
    );
    expect(created.defaultRoleId).toBe(ROLE_ID);

    await expect(
      repo.updateJob(JOB_ID, { defaultRoleId: FOREIGN_ROLE_ID }, TENANT_ID),
    ).rejects.toThrow(BadRequestException);

    const convertedWithJobRole = await repo.convertHiredCandidateToEmployeeAtomic({
      tenantId: TENANT_ID,
      applicationId: APP_ID,
      actorUserId: ACTOR_ID,
      employeeCode: 'JL-101',
      fullNameEn: 'Sok Dara',
      fullNameKh: 'សុខ ដារ៉ា',
      branchId: BRANCH_ID,
      hireDate: new Date('2026-12-01T00:00:00Z'),
      nationalIdEnc: null,
      customFields: {},
      contractType: 'UDC',
      payBasis: 'MONTHLY_FIXED',
      baseSalaryEnc: 'v2:sal',
      salaryCurrency: 'USD',
      validTo: null,
      cumulativeFdcMonths: 0,
      probationMonths: 3,
      handoffMetadata: { defaultRoleId: ROLE_ID },
    });
    expect(convertedWithJobRole.defaultRoleId).toBe(ROLE_ID);

    const cleared = await repo.updateJob(
      JOB_ID,
      { defaultRoleId: null },
      TENANT_ID,
    );
    expect(cleared?.defaultRoleId).toBeNull();

    const convertedWithDeptFallback =
      await repo.convertHiredCandidateToEmployeeAtomic({
        tenantId: TENANT_ID,
        applicationId: APP_ID,
        actorUserId: ACTOR_ID,
        employeeCode: 'JL-102',
        fullNameEn: 'Chan Vanna',
        fullNameKh: 'ចាន់ វណ្ណា',
        branchId: BRANCH_ID,
        hireDate: new Date('2026-12-01T00:00:00Z'),
        nationalIdEnc: null,
        customFields: {},
        contractType: 'UDC',
        payBasis: 'MONTHLY_FIXED',
        baseSalaryEnc: 'v2:sal',
        salaryCurrency: 'USD',
        validTo: null,
        cumulativeFdcMonths: 0,
        probationMonths: 3,
        handoffMetadata: { defaultRoleId: null },
      });
    expect(convertedWithDeptFallback.defaultRoleId).toBe(DEPT_ROLE_ID);
  });

  it('validates defaultRoleId tenant membership in RecruitmentService.createJob and updateJob', async () => {
    const existingJob: JobWithRubricRecord = {
      jobId: JOB_ID,
      tenantId: TENANT_ID,
      departmentId: DEPT_ID,
      snapshotId: SNAP_ID,
      defaultRoleId: ROLE_ID,
      jobTitle: 'Payroll Officer',
      requiredSkills: ['NSSF'],
      rubricWeights: { detWeight: 0.45, bm25Weight: 0.3, semanticWeight: 0.25 },
      headcount: 1,
      status: 'OPEN',
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    const repo: IRecruitmentRepository = {
      roleExistsInTenant: vi.fn(
        async (roleId, tenantId) => tenantId === TENANT_ID && roleId === ROLE_ID,
      ),
      listJobs: vi.fn().mockResolvedValue([existingJob]),
      getJobStatusCounts: vi.fn().mockResolvedValue({ DRAFT: 0, OPEN: 1, CLOSED: 0 }),
      createJob: vi.fn(async (input) => ({
        ...existingJob,
        defaultRoleId: input.defaultRoleId ?? null,
      })),
      updateJob: vi.fn(async (_id, patch) => ({
        ...existingJob,
        defaultRoleId:
          patch.defaultRoleId !== undefined
            ? patch.defaultRoleId
            : existingJob.defaultRoleId,
      })),
      findJobWithRubric: vi.fn().mockResolvedValue(existingJob),
      listCandidatesByJob: vi.fn().mockResolvedValue([]),
      findCandidateById: vi.fn().mockResolvedValue(null),
      updateCandidateStage: vi.fn().mockResolvedValue(null),
      transitionCandidateStageAtomic: vi.fn(),
      convertHiredCandidateToEmployeeAtomic: vi.fn(),
      saveCandidateAndParsedCv: vi.fn(),
      upsertCvVectorPgvector: vi.fn(),
      querySemanticTopK: vi.fn().mockResolvedValue([]),
      saveEvaluationTrace: vi.fn(),
      appendWormAuditLog: vi.fn().mockResolvedValue(undefined),
      listChannelEntries: vi.fn().mockResolvedValue([]),
    };

    const service = new RecruitmentService(
      repo,
      new JobPipelineBlindScreeningService(),
      new ZeroCostParserOcrService(),
      new HybridScoringTaxonomyService(),
      new R2StorageService(),
      new FieldEncryptionService({
        piiKey:
          '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
        telegramKey:
          'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210',
      }),
    );

    await expect(
      service.createJob(TENANT_ID, ACTOR_ID, {
        departmentId: DEPT_ID,
        snapshotId: SNAP_ID,
        defaultRoleId: FOREIGN_ROLE_ID,
        jobTitle: 'Payroll Officer',
        requiredSkills: ['NSSF'],
        rubricWeights: { detWeight: 0.45, bm25Weight: 0.3, semanticWeight: 0.25 },
        headcount: 1,
      }),
    ).rejects.toThrow(BadRequestException);
    expect(repo.createJob).not.toHaveBeenCalled();

    const created = await service.createJob(TENANT_ID, ACTOR_ID, {
      departmentId: DEPT_ID,
      snapshotId: SNAP_ID,
      defaultRoleId: ROLE_ID,
      jobTitle: 'Payroll Officer',
      requiredSkills: ['NSSF'],
      rubricWeights: { detWeight: 0.45, bm25Weight: 0.3, semanticWeight: 0.25 },
      headcount: 1,
    });
    expect(created.defaultRoleId).toBe(ROLE_ID);

    await expect(
      service.updateJob(JOB_ID, TENANT_ID, ACTOR_ID, {
        defaultRoleId: FOREIGN_ROLE_ID,
      }),
    ).rejects.toThrow(BadRequestException);
    expect(repo.updateJob).not.toHaveBeenCalled();
  });

  it('rejects system-default OWNER role and enforces PRM-13 grant ceiling on JobRequisition.defaultRoleId create & update', async () => {
    const OWNER_ROLE_ID = '55555555-5555-4555-8555-555555555501';
    const PAYROLL_ROLE_ID = '55555555-5555-4555-8555-555555555502';
    const STAFF_ROLE_ID = '55555555-5555-4555-8555-555555555503';
    const OWNER_USER_ID = '88888888-8888-4888-8888-888888888801';
    const RECRUITER_USER_ID = '88888888-8888-4888-8888-888888888802';

    const existingJob: JobWithRubricRecord = {
      jobId: JOB_ID,
      tenantId: TENANT_ID,
      departmentId: DEPT_ID,
      snapshotId: SNAP_ID,
      defaultRoleId: null,
      jobTitle: 'Line Operator',
      requiredSkills: ['Safety'],
      rubricWeights: { detWeight: 0.45, bm25Weight: 0.3, semanticWeight: 0.25 },
      headcount: 1,
      status: 'OPEN',
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    const repo: IRecruitmentRepository = {
      roleExistsInTenant: vi.fn().mockResolvedValue(true),
      listJobs: vi.fn().mockResolvedValue([existingJob]),
      getJobStatusCounts: vi.fn().mockResolvedValue({ DRAFT: 0, OPEN: 1, CLOSED: 0 }),
      createJob: vi.fn(async (input) => ({
        ...existingJob,
        defaultRoleId: input.defaultRoleId ?? null,
      })),
      updateJob: vi.fn(async (_id, patch) => ({
        ...existingJob,
        defaultRoleId: patch.defaultRoleId ?? null,
      })),
      findJobWithRubric: vi.fn().mockResolvedValue(existingJob),
      listCandidatesByJob: vi.fn().mockResolvedValue([]),
      findCandidateById: vi.fn().mockResolvedValue(null),
      updateCandidateStage: vi.fn().mockResolvedValue(null),
      transitionCandidateStageAtomic: vi.fn(),
      convertHiredCandidateToEmployeeAtomic: vi.fn(),
      saveCandidateAndParsedCv: vi.fn(),
      upsertCvVectorPgvector: vi.fn(),
      querySemanticTopK: vi.fn().mockResolvedValue([]),
      saveEvaluationTrace: vi.fn(),
      appendWormAuditLog: vi.fn().mockResolvedValue(undefined),
      listChannelEntries: vi.fn().mockResolvedValue([]),
    };

    const authRbacRepo = {
      findRoleById: vi.fn(async (_t: string, roleId: string) => {
        if (roleId === OWNER_ROLE_ID) {
          return {
            roleId: OWNER_ROLE_ID,
            tenantId: TENANT_ID,
            roleName: 'OWNER',
            isSystemDefault: true,
          };
        }
        if (roleId === PAYROLL_ROLE_ID) {
          return {
            roleId: PAYROLL_ROLE_ID,
            tenantId: TENANT_ID,
            roleName: 'PAYROLL_ADMIN',
            isSystemDefault: false,
          };
        }
        if (roleId === STAFF_ROLE_ID) {
          return {
            roleId: STAFF_ROLE_ID,
            tenantId: TENANT_ID,
            roleName: 'EMPLOYEE',
            isSystemDefault: true,
          };
        }
        return null;
      }),
      findActiveUserRoles: vi.fn(async (_t: string, userId: string) => {
        if (userId === OWNER_USER_ID) {
          return [
            { roleId: OWNER_ROLE_ID, roleName: 'OWNER', isSystemDefault: true },
          ];
        }
        return [
          {
            roleId: 'role-recruiter',
            roleName: 'RECRUITER',
            isSystemDefault: false,
          },
        ];
      }),
      findRoleGrants: vi.fn(async (_t: string, roleIds: string[]) => {
        if (roleIds.includes(PAYROLL_ROLE_ID)) {
          return [
            {
              grantId: 'g-pay',
              roleId: PAYROLL_ROLE_ID,
              effect: 'ALLOW' as const,
              permissionTarget: 'payroll:cycles:approve',
              scopeTier: 'TENANT' as const,
              conditionsJson: null,
            },
          ];
        }
        if (roleIds.includes(STAFF_ROLE_ID)) {
          return [
            {
              grantId: 'g-emp',
              roleId: STAFF_ROLE_ID,
              effect: 'ALLOW' as const,
              permissionTarget: 'core-hr:employees:read',
              scopeTier: 'SELF' as const,
              conditionsJson: null,
            },
          ];
        }
        return [
          {
            grantId: 'g-rec',
            roleId: 'role-recruiter',
            effect: 'ALLOW' as const,
            permissionTarget: 'core-hr:employees:read',
            scopeTier: 'BRANCH' as const,
            conditionsJson: null,
          },
        ];
      }),
      logSecurityEvent: vi.fn().mockResolvedValue(undefined),
    } as unknown as IAuthRbacRepository;

    const dynamicRbac = new DynamicRbacEngineService(authRbacRepo);
    const service = new RecruitmentService(
      repo,
      new JobPipelineBlindScreeningService(),
      new ZeroCostParserOcrService(),
      new HybridScoringTaxonomyService(),
      new R2StorageService(),
      new FieldEncryptionService({
        piiKey:
          '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
        telegramKey:
          'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210',
      }),
      undefined,
      undefined,
      dynamicRbac,
      authRbacRepo,
    );

    const baseJobInput = {
      departmentId: DEPT_ID,
      snapshotId: SNAP_ID,
      jobTitle: 'Line Operator',
      requiredSkills: ['Safety'],
      rubricWeights: { detWeight: 0.45, bm25Weight: 0.3, semanticWeight: 0.25 },
      headcount: 1,
    };

    // System-default OWNER role rejected even for OWNER actor
    await expect(
      service.createJob(TENANT_ID, OWNER_USER_ID, {
        ...baseJobInput,
        defaultRoleId: OWNER_ROLE_ID,
      }),
    ).rejects.toThrow(/DEFAULT_ROLE_OWNER_FORBIDDEN/);

    // Recruiter cannot bind PAYROLL_ADMIN (PRM-13 violation)
    await expect(
      service.updateJob(JOB_ID, TENANT_ID, RECRUITER_USER_ID, {
        defaultRoleId: PAYROLL_ROLE_ID,
      }),
    ).rejects.toThrow(ForbiddenException);
    expect(authRbacRepo.logSecurityEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'RBAC_PRIVILEGE_ESCALATION_BLOCKED',
        actorUserId: RECRUITER_USER_ID,
      }),
    );

    // Recruiter CAN bind EMPLOYEE role within their grant ceiling
    const createdByRecruiter = await service.createJob(
      TENANT_ID,
      RECRUITER_USER_ID,
      {
        ...baseJobInput,
        defaultRoleId: STAFF_ROLE_ID,
      },
    );
    expect(createdByRecruiter.defaultRoleId).toBe(STAFF_ROLE_ID);

    // OWNER actor CAN bind PAYROLL_ADMIN (non-OWNER) role
    const updatedByOwner = await service.updateJob(
      JOB_ID,
      TENANT_ID,
      OWNER_USER_ID,
      {
        defaultRoleId: PAYROLL_ROLE_ID,
      },
    );
    expect(updatedByOwner.defaultRoleId).toBe(PAYROLL_ROLE_ID);
  });
});
