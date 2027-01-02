import { BadRequestException, ConflictException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type { TenantPrismaService } from '../../../../core/prisma/tenant-prisma.service';
import { PrismaRecruitmentRepository } from './prisma-recruitment.repository';

describe('PrismaRecruitmentRepository Transactional Hardening', () => {
  it('sets hnsw.iterative_scan = relaxed_order inside runInTenantTransaction during semantic top-K search', async () => {
    const executedSql: string[] = [];
    const mockTx = {
      $executeRaw: vi.fn(async (strings: TemplateStringsArray) => {
        executedSql.push(strings.join('?'));
        return 0;
      }),
      $queryRaw: vi.fn(async (strings: TemplateStringsArray) => {
        executedSql.push(strings.join('?'));
        return [
          {
            application_id: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
            job_id: '11111111-1111-1111-1111-111111111111',
            source_channel: 'TELEGRAM',
            stage: 'INTERVIEW',
            rank_tier: 'A',
            composite_score: '89.5000',
            cosine_similarity: '0.9215',
          },
        ];
      }),
    };

    const tenantPrisma = {
      runInTenantTransaction: vi.fn(
        async <T>(fn: (tx: unknown) => Promise<T>, _tenantId?: string) => fn(mockTx),
      ),
    } as unknown as TenantPrismaService;

    const repo = new PrismaRecruitmentRepository(tenantPrisma);
    const vec = new Array<number>(384).fill(0);
    vec[0] = 1;

    const rows = await repo.querySemanticTopK(
      undefined,
      vec,
      10,
      '22222222-2222-2222-2222-222222222222',
    );

    expect(rows).toHaveLength(1);
    expect(rows[0].cosineSimilarity).toBeCloseTo(0.9215, 4);
    expect(executedSql[0]).toContain("SET LOCAL hnsw.iterative_scan = 'relaxed_order'");
    expect(executedSql[1]).toContain('WHERE tenant_id =');
  });

  it('executes stage transition + WORM audit in one transaction and converts HIRED candidate atomically with 409 idempotency', async () => {
    let candidateState = {
      applicationId: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
      tenantId: '22222222-2222-2222-2222-222222222222',
      jobId: '11111111-1111-1111-1111-111111111111',
      candidatePiiEnc: 'v1:iv:tag:ct',
      sourceChannel: 'DIRECT',
      cvObjectKey: 'tenants/22222222-2222-2222-2222-222222222222/cvs/a.pdf',
      detScore: 85,
      bm25Score: 80,
      semanticScore: 78,
      compositeScore: 81.75,
      rankTier: 'A',
      knockoutPassed: true,
      stage: 'OFFER',
      convertedEmployeeId: null as string | null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    let jobStatus = 'OPEN';
    const audits: unknown[] = [];

    const mockTx = {
      branch: {
        findFirst: vi.fn(async () => ({
          branchId: '55555555-5555-5555-5555-555555555555',
        })),
      },
      department: {
        findFirst: vi.fn(async () => ({
          departmentId: '33333333-3333-3333-3333-333333333333',
        })),
      },
      employee: {
        findFirst: vi.fn(async () => null),
        create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({
          employeeId: 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee',
          employeeCode: String(data.employeeCode),
          branchId: String(data.branchId),
          departmentId: String(data.departmentId),
          hireDate: data.hireDate as Date,
        })),
      },
      employmentContract: {
        create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({
          contractId: 'cccccccc-cccc-cccc-cccc-cccccccccccc',
          contractType: String(data.contractType),
          status: 'RUNNING',
          validTo: (data.validTo as Date | null) ?? null,
        })),
      },
      jobRequisition: {
        findFirst: vi.fn(async () => ({
          jobId: candidateState.jobId,
          tenantId: candidateState.tenantId,
          departmentId: '33333333-3333-3333-3333-333333333333',
          snapshotId: '44444444-4444-4444-4444-444444444444',
          jobTitle: 'HR Officer',
          requiredSkills: ['NSSF'],
          rubricWeights: {},
          headcount: 1,
          status: jobStatus,
          createdAt: new Date(),
          updatedAt: new Date(),
        })),
        update: vi.fn(async ({ data }: { data: { status?: string } }) => {
          if (data.status) jobStatus = data.status;
          return {};
        }),
      },
      candidateApplication: {
        findFirst: vi.fn(async () => ({ ...candidateState })),
        count: vi.fn(async () => (candidateState.stage === 'HIRED' ? 1 : 0)),
      },
      wormAuditLog: {
        create: vi.fn(async ({ data }: { data: unknown }) => {
          audits.push(data);
          return {};
        }),
      },
      $executeRaw: vi.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => {
        const sql = strings.join('?');
        if (sql.includes('SET stage =')) {
          const toStage = String(values[0]);
          const expectedStage = String(values[3]);
          if (candidateState.stage !== expectedStage) return 0;
          candidateState = { ...candidateState, stage: toStage, updatedAt: new Date() };
          return 1;
        }
        if (sql.includes('SET converted_employee_id =')) {
          if (candidateState.convertedEmployeeId || candidateState.stage !== 'HIRED') {
            return 0;
          }
          candidateState = {
            ...candidateState,
            convertedEmployeeId: String(values[0]),
            updatedAt: new Date(),
          };
          return 1;
        }
        return 1;
      }),
    };

    let txCalls = 0;
    const tenantPrisma = {
      runInTenantTransaction: vi.fn(
        async <T>(fn: (tx: unknown) => Promise<T>, _tenantId?: string) => {
          txCalls += 1;
          return fn(mockTx);
        },
      ),
    } as unknown as TenantPrismaService;

    const repo = new PrismaRecruitmentRepository(tenantPrisma);

    // 1. Atomic stage transition + WORM audit in a SINGLE transaction
    const stageRes = await repo.transitionCandidateStageAtomic({
      tenantId: candidateState.tenantId,
      applicationId: candidateState.applicationId,
      expectedFromStage: 'OFFER',
      toStage: 'HIRED',
      actorUserId: '77777777-7777-7777-7777-777777777777',
      reason: 'Signed offer',
    });
    expect(stageRes.outcome).toBe('UPDATED');
    expect(txCalls).toBe(1);
    expect(audits).toHaveLength(1);

    // 2. Atomic RCT-03 conversion in a SINGLE transaction
    const converted = await repo.convertHiredCandidateToEmployeeAtomic({
      tenantId: candidateState.tenantId,
      applicationId: candidateState.applicationId,
      actorUserId: '77777777-7777-7777-7777-777777777777',
      employeeCode: 'JL-031',
      fullNameEn: 'Chan Dara',
      fullNameKh: 'ចាន់ ដារ៉ា',
      branchId: '55555555-5555-5555-5555-555555555555',
      hireDate: new Date('2026-12-01T00:00:00Z'),
      nationalIdEnc: 'v1:iv:tag:nid',
      customFields: { phoneEnc: 'v1:iv:tag:ph' },
      contractType: 'UDC',
      payBasis: 'MONTHLY_FIXED',
      baseSalaryEnc: 'v1:iv:tag:sal',
      salaryCurrency: 'USD',
      validTo: null,
      cumulativeFdcMonths: 0,
      probationMonths: 3,
      handoffMetadata: { action: 'RCT-03_CONVERT_CANDIDATE' },
    });
    expect(txCalls).toBe(2);
    expect(converted.employeeId).toBe('eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee');
    expect(converted.jobAutoClosed).toBe(true);
    expect(jobStatus).toBe('CLOSED');
    expect(audits).toHaveLength(2);

    // 3. Duplicate conversion throws 409 ConflictException
    await expect(
      repo.convertHiredCandidateToEmployeeAtomic({
        tenantId: candidateState.tenantId,
        applicationId: candidateState.applicationId,
        actorUserId: '77777777-7777-7777-7777-777777777777',
        employeeCode: 'JL-032',
        fullNameEn: 'Chan Dara',
        fullNameKh: 'ចាន់ ដារ៉ា',
        branchId: '55555555-5555-5555-5555-555555555555',
        hireDate: new Date('2026-12-01T00:00:00Z'),
        nationalIdEnc: null,
        customFields: {},
        contractType: 'UDC',
        payBasis: 'MONTHLY_FIXED',
        baseSalaryEnc: 'v1:iv:tag:sal',
        salaryCurrency: 'USD',
        validTo: null,
        cumulativeFdcMonths: 0,
        probationMonths: 3,
        handoffMetadata: {},
      }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('supports additive listJobs filter/sort/limit and server-computed getJobStatusCounts', async () => {
    const findMany = vi.fn(async () => [
      { status: 'OPEN' },
      { status: 'OPEN' },
      { status: 'DRAFT' },
      { status: 'CLOSED' },
    ]);
    const mockTx = {
      jobRequisition: { findMany },
    };
    const tenantPrisma = {
      runInTenantTransaction: vi.fn(
        async <T>(fn: (tx: unknown) => Promise<T>) => fn(mockTx),
      ),
    } as unknown as TenantPrismaService;

    const repo = new PrismaRecruitmentRepository(tenantPrisma);

    const counts = await repo.getJobStatusCounts('tenant-1');
    expect(counts).toEqual({ DRAFT: 1, OPEN: 2, CLOSED: 1 });

    await repo.listJobs('tenant-1', {
      status: 'OPEN',
      q: '  Payroll\u200B ',
      sortBy: 'jobTitle',
      sortDir: 'asc',
      limit: 10,
    });
    expect(findMany).toHaveBeenLastCalledWith({
      where: {
        tenantId: 'tenant-1',
        status: 'OPEN',
        OR: [
          { jobTitle: { contains: 'Payroll', mode: 'insensitive' } },
          { jobDescription: { contains: 'Payroll', mode: 'insensitive' } },
        ],
      },
      orderBy: { jobTitle: 'asc' },
      take: 10,
    });
  });

  it('rejects non-384d embeddings and guards NaN topK in querySemanticTopK', async () => {
    const queryRaw = vi.fn(async () => []);
    const executeRaw = vi.fn(async () => 0);
    const tenantPrisma = {
      runInTenantTransaction: vi.fn(
        async <T>(fn: (tx: unknown) => Promise<T>) => fn({ $executeRaw: executeRaw, $queryRaw: queryRaw }),
      ),
    } as unknown as TenantPrismaService;

    const repo = new PrismaRecruitmentRepository(tenantPrisma);

    await expect(
      repo.querySemanticTopK(undefined, [0.1, 0.2], 5, '22222222-2222-2222-2222-222222222222'),
    ).rejects.toBeInstanceOf(BadRequestException);

    await expect(
      repo.upsertCvVectorPgvector(
        'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
        [0.1],
        '22222222-2222-2222-2222-222222222222',
      ),
    ).rejects.toBeInstanceOf(BadRequestException);

    const vec = new Array<number>(384).fill(0);
    vec[0] = 1;
    await repo.querySemanticTopK(
      undefined,
      vec,
      Number.NaN,
      '22222222-2222-2222-2222-222222222222',
    );
    expect(queryRaw).toHaveBeenCalledTimes(1);
    const callArgs = queryRaw.mock.calls[0] as unknown[];
    // LIMIT parameter is the last interpolated value and should default to 10 (never NaN)
    expect(callArgs[callArgs.length - 1]).toBe(10);
  });

  it('scopes updateJob and saveEvaluationTrace aggregate strictly by tenantId', async () => {
    const jobUpdate = vi.fn(async () => ({
      jobId: '11111111-1111-1111-1111-111111111111',
      tenantId: '22222222-2222-2222-2222-222222222222',
      departmentId: '33333333-3333-3333-3333-333333333333',
      snapshotId: '44444444-4444-4444-4444-444444444444',
      jobTitle: 'Updated HR',
      requiredSkills: ['NSSF'],
      rubricWeights: { detWeight: 999, bm25Weight: -5, semanticWeight: Number.NaN },
      headcount: 2,
      status: 'OPEN',
      createdAt: new Date(),
      updatedAt: new Date(),
    }));
    const traceAggregate = vi.fn(async () => ({ _max: { traceSeq: 3 } }));
    const traceCreate = vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({
      snapshotId: String(data.snapshotId),
      traceSeq: Number(data.traceSeq),
      tenantId: String(data.tenantId),
      targetRecordId: String(data.targetRecordId),
      filterVerdict: String(data.filterVerdict),
      rankPosition: null,
      executedAt: new Date(),
    }));

    const mockTx = {
      jobRequisition: {
        findFirst: vi.fn(async () => ({ jobId: '11111111-1111-1111-1111-111111111111' })),
        update: jobUpdate,
      },
      ruleExecutionTrace: {
        aggregate: traceAggregate,
        create: traceCreate,
      },
      $executeRaw: vi.fn(async () => 0),
    };
    const tenantPrisma = {
      runInTenantTransaction: vi.fn(
        async <T>(fn: (tx: unknown) => Promise<T>) => fn(mockTx),
      ),
    } as unknown as TenantPrismaService;

    const repo = new PrismaRecruitmentRepository(tenantPrisma);

    const updated = await repo.updateJob(
      '11111111-1111-1111-1111-111111111111',
      { jobTitle: 'Updated HR' },
      '22222222-2222-2222-2222-222222222222',
    );
    expect(jobUpdate).toHaveBeenCalledWith({
      where: {
        jobId: '11111111-1111-1111-1111-111111111111',
        tenantId: '22222222-2222-2222-2222-222222222222',
      },
      data: {
        jobTitle: 'Updated HR',
        version: { increment: 1 },
      },
    });
    expect(updated?.rubricWeights.detWeight).toBe(100);
    expect(updated?.rubricWeights.bm25Weight).toBe(0);
    expect(updated?.rubricWeights.semanticWeight).toBe(0.25);

    const trace = await repo.saveEvaluationTrace({
      snapshotId: '44444444-4444-4444-4444-444444444444',
      tenantId: '22222222-2222-2222-2222-222222222222',
      targetRecordId: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
      factsSummary: {},
      filterVerdict: 'PASS',
      explainJson: {},
    });
    expect(trace.traceSeq).toBe(4);
    expect(traceAggregate).toHaveBeenCalledWith({
      where: {
        snapshotId: '44444444-4444-4444-4444-444444444444',
        tenantId: '22222222-2222-2222-2222-222222222222',
      },
      _max: { traceSeq: true },
    });
  });

  it('fails closed when tenantId is omitted/mismatched and enforces expectedJobId ownership in transitionCandidateStageAtomic', async () => {
    const executedSql: string[] = [];
    const mockTx = {
      jobRequisition: {
        findFirst: vi.fn(async () => null),
      },
      candidateApplication: {
        findFirst: vi.fn(async () => ({
          applicationId: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
          tenantId: '22222222-2222-2222-2222-222222222222',
          jobId: '99999999-9999-9999-9999-999999999999',
          stage: 'SCREENING',
        })),
      },
      $executeRaw: vi.fn(async (strings: TemplateStringsArray) => {
        executedSql.push(strings.join('?'));
        return 0;
      }),
    };
    const tenantPrisma = {
      runInTenantTransaction: vi.fn(
        async <T>(fn: (tx: unknown) => Promise<T>) => fn(mockTx),
      ),
    } as unknown as TenantPrismaService;

    const repo = new PrismaRecruitmentRepository(tenantPrisma);

    // Omitted or blank tenantId in findJobWithRubric MUST throw BadRequestException (never unscoped!)
    await expect(
      repo.findJobWithRubric('11111111-1111-1111-1111-111111111111'),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      repo.findJobWithRubric('11111111-1111-1111-1111-111111111111', '   '),
    ).rejects.toBeInstanceOf(BadRequestException);

    // Cross-tenant mismatch between payload tenantId and parameter tenantId rejected
    await expect(
      repo.saveEvaluationTrace(
        {
          snapshotId: '44444444-4444-4444-4444-444444444444',
          tenantId: '22222222-2222-2222-2222-222222222222',
          targetRecordId: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
          factsSummary: {},
          filterVerdict: 'PASS',
          explainJson: {},
        },
        '33333333-3333-3333-3333-333333333333',
      ),
    ).rejects.toBeInstanceOf(BadRequestException);

    // expectedJobId enforces job_id predicate in SQL and rejects cross-job candidate as NOT_FOUND
    const crossJobOutcome = await repo.transitionCandidateStageAtomic({
      tenantId: '22222222-2222-2222-2222-222222222222',
      applicationId: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
      expectedJobId: '11111111-1111-1111-1111-111111111111',
      expectedFromStage: 'SCREENING',
      toStage: 'SHORTLISTED',
      actorUserId: '77777777-7777-7777-7777-777777777777',
    });
    expect(crossJobOutcome).toEqual({ outcome: 'NOT_FOUND' });
    expect(executedSql[0]).toContain('AND job_id =');
  });

  it('aggregates tenant-scoped candidate counts by jobIds via countCandidatesByJobIds', async () => {
    const mockTx = {
      candidateApplication: {
        findMany: vi.fn(async () => [
          { jobId: '11111111-1111-1111-1111-111111111111' },
          { jobId: '11111111-1111-1111-1111-111111111111' },
          { jobId: '22222222-2222-2222-2222-222222222222' },
        ]),
      },
    };
    const tenantPrisma = {
      runInTenantTransaction: vi.fn(
        async <T>(fn: (tx: unknown) => Promise<T>) => fn(mockTx),
      ),
    } as unknown as TenantPrismaService;

    const repo = new PrismaRecruitmentRepository(tenantPrisma);

    expect(
      await repo.countCandidatesByJobIds(
        'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
        [],
      ),
    ).toEqual({});

    const counts = await repo.countCandidatesByJobIds(
      'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
      [
        '11111111-1111-1111-1111-111111111111',
        '22222222-2222-2222-2222-222222222222',
      ],
    );
    expect(counts).toEqual({
      '11111111-1111-1111-1111-111111111111': 2,
      '22222222-2222-2222-2222-222222222222': 1,
    });
  });

  it('persists jobDescription/customFields, enforces optimistic locking on updateJob, and writes 384d job embeddings', async () => {
    const TENANT_ID = '22222222-2222-4222-8222-222222222222';
    const JOB_ID = '11111111-1111-4111-8111-111111111111';
    let storedJob = {
      jobId: JOB_ID,
      tenantId: TENANT_ID,
      departmentId: '33333333-3333-4333-8333-333333333333',
      snapshotId: '44444444-4444-4444-8444-444444444444',
      defaultRoleId: null,
      jobTitle: 'Workshop Lead',
      jobDescription: 'Lead CNC & welding floor operations.' as string | null,
      requiredSkills: ['CNC', 'Safety Compliance'],
      rubricWeights: { detWeight: 0.45, bm25Weight: 0.3, semanticWeight: 0.25 },
      customFields: { shiftType: 'DAY' } as Record<string, unknown> | null,
      headcount: 2,
      status: 'OPEN',
      version: 1,
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    const executedSql: string[] = [];
    const mockTx = {
      jobRequisition: {
        create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
          storedJob = {
            ...storedJob,
            jobTitle: String(data.jobTitle),
            jobDescription: (data.jobDescription as string | null) ?? null,
            customFields: (data.customFields as Record<string, unknown> | null) ?? null,
            version: 1,
          };
          return { ...storedJob };
        }),
        findFirst: vi.fn(async () => ({ ...storedJob })),
        updateMany: vi.fn(
          async ({
            where,
            data,
          }: {
            where: { version?: number };
            data: Record<string, unknown>;
          }) => {
            if (where.version !== undefined && where.version !== storedJob.version) {
              return { count: 0 };
            }
            storedJob = {
              ...storedJob,
              ...(data.jobTitle !== undefined ? { jobTitle: String(data.jobTitle) } : {}),
              ...(data.jobDescription !== undefined
                ? { jobDescription: data.jobDescription as string | null }
                : {}),
              version: storedJob.version + 1,
              updatedAt: new Date(),
            };
            return { count: 1 };
          },
        ),
        update: vi.fn(async () => ({ ...storedJob })),
      },
      $executeRaw: vi.fn(async (strings: TemplateStringsArray) => {
        executedSql.push(strings.join('?'));
        return 1;
      }),
    };

    const tenantPrisma = {
      runInTenantTransaction: vi.fn(
        async <T>(fn: (tx: unknown) => Promise<T>) => fn(mockTx),
      ),
    } as unknown as TenantPrismaService;

    const repo = new PrismaRecruitmentRepository(tenantPrisma);

    const created = await repo.createJob(
      {
        departmentId: storedJob.departmentId,
        snapshotId: storedJob.snapshotId,
        jobTitle: 'Workshop Lead',
        jobDescription: 'Lead CNC & welding floor operations.',
        requiredSkills: ['CNC'],
        rubricWeights: { detWeight: 0.45, bm25Weight: 0.3, semanticWeight: 0.25 },
        customFields: { shiftType: 'DAY' },
        headcount: 2,
      },
      TENANT_ID,
    );
    expect(created.jobDescription).toBe('Lead CNC & welding floor operations.');
    expect(created.customFields).toEqual({ shiftType: 'DAY' });
    expect(created.version).toBe(1);

    const fetched = await repo.findJobById(TENANT_ID, JOB_ID);
    expect(fetched?.jobId).toBe(JOB_ID);
    expect(fetched?.version).toBe(1);

    // Matching expectedVersion succeeds and increments version -> 2
    const updated = await repo.updateJob(
      JOB_ID,
      {
        jobTitle: 'Senior Workshop Lead',
        jobDescription: 'Updated CNC + QC scope',
        expectedVersion: 1,
      },
      TENANT_ID,
    );
    expect(updated?.version).toBe(2);
    expect(updated?.jobTitle).toBe('Senior Workshop Lead');

    // Stale expectedVersion=1 now throws 409 ConflictException
    await expect(
      repo.updateJob(
        JOB_ID,
        { jobTitle: 'Stale Write', expectedVersion: 1 },
        TENANT_ID,
      ),
    ).rejects.toBeInstanceOf(ConflictException);

    // Invalid expectedVersion throws 400 BadRequestException
    await expect(
      repo.updateJob(JOB_ID, { expectedVersion: 0 }, TENANT_ID),
    ).rejects.toBeInstanceOf(BadRequestException);

    // Valid 384d embedding writes vector(384); wrong dimension throws 400
    const vec384 = new Array<number>(384).fill(0);
    vec384[0] = 1;
    await repo.updateJobEmbedding(TENANT_ID, JOB_ID, vec384);
    expect(executedSql[0]).toContain('SET job_embedding =');
    expect(executedSql[0]).toContain('::vector(384)');

    await expect(
      repo.updateJobEmbedding(TENANT_ID, JOB_ID, [0.1, 0.2]),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('safely updates candidate evaluation without clobbering manual HR stages and records stage events atomically', async () => {
    const TENANT_ID = '22222222-2222-4222-8222-222222222222';
    const JOB_ID = '11111111-1111-4111-8111-111111111111';
    const APP_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const ACTOR_ID = '77777777-7777-4777-8777-777777777777';

    let row = {
      applicationId: APP_ID,
      tenantId: TENANT_ID,
      jobId: JOB_ID,
      candidatePiiEnc: 'v2:enc',
      sourceChannel: 'TELEGRAM',
      cvObjectKey: `tenants/${TENANT_ID}/recruitment/${JOB_ID}/cv.pdf`,
      detScore: null as number | null,
      bm25Score: null as number | null,
      semanticScore: null as number | null,
      compositeScore: null as number | null,
      rankTier: null as string | null,
      knockoutPassed: true,
      stage: 'APPLIED',
      evalStatus: 'QUEUED',
      parsedCvJson: null as Record<string, unknown> | null,
      scrubbedText: null as string | null,
      evidenceSpansJson: null as unknown,
      authenticityFlagsJson: null as Record<string, unknown> | null,
      criteriaVerdictsJson: null as unknown,
      customFields: null as Record<string, unknown> | null,
      offerLetterObjectKey: null as string | null,
      offerLetterSha256: null as string | null,
      offerMetadataJson: null as Record<string, unknown> | null,
      convertedEmployeeId: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    const stageEvents: Array<Record<string, unknown>> = [];

    const mockTx = {
      candidateApplication: {
        updateMany: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
          row = { ...row, ...(data as Partial<typeof row>), updatedAt: new Date() };
          return { count: 1 };
        }),
        findFirst: vi.fn(async () => ({ ...row })),
      },
      candidateStageEvent: {
        create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
          const ev = {
            eventId: `ev-${stageEvents.length + 1}`,
            ...data,
            createdAt: new Date(),
          };
          stageEvents.push(ev);
          return ev;
        }),
        findMany: vi.fn(async () => [...stageEvents].reverse()),
      },
      wormAuditLog: {
        create: vi.fn(async () => ({})),
      },
      $executeRaw: vi.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => {
        const sql = strings.join('?');
        if (sql.includes("AND stage = 'APPLIED'")) {
          if (row.stage !== 'APPLIED') return 0;
          row = { ...row, stage: String(values[0]), updatedAt: new Date() };
          return 1;
        }
        if (sql.includes('SET stage =')) {
          const toStage = String(values[0]);
          const expectedStage = String(values[3]);
          if (row.stage !== expectedStage) return 0;
          row = { ...row, stage: toStage, updatedAt: new Date() };
          return 1;
        }
        return 1;
      }),
    };

    const tenantPrisma = {
      runInTenantTransaction: vi.fn(
        async <T>(fn: (tx: unknown) => Promise<T>) => fn(mockTx),
      ),
    } as unknown as TenantPrismaService;

    const repo = new PrismaRecruitmentRepository(tenantPrisma);

    const vec = new Array<number>(384).fill(0);
    vec[0] = 1;

    // 1. Initial evaluation advances APPLIED -> SCREENED and logs stage event
    const first = await repo.updateCandidateEvaluationSafe(TENANT_ID, APP_ID, {
      detScore: 88,
      bm25Score: 81,
      semanticScore: 84,
      compositeScore: 84.9,
      rankTier: 'B',
      knockoutPassed: true,
      evalStatus: 'SCORED',
      parsedCvJson: { inferredYearsExperience: 5 },
      scrubbedText: 'Experienced HR officer NSSF',
      evidenceSpansJson: [{ criterionKey: 'nssf', page: 1 }],
      authenticityFlagsJson: { riskLevel: 'CLEAN', trustScore: 98 },
      criteriaVerdictsJson: [{ criterionKey: 'nssf', verdict: 'MEETS' }],
      cvEmbedding: vec,
    });
    expect(first?.stage).toBe('SCREENED');
    expect(first?.evalStatus).toBe('SCORED');
    expect(first?.parsedCvJson).toEqual({ inferredYearsExperience: 5 });
    expect(stageEvents).toHaveLength(1);
    expect(stageEvents[0].toStage).toBe('SCREENED');

    // 2. HR moves candidate to SHORTLISTED (records 2nd stage event atomically)
    const hrMove = await repo.transitionCandidateStageAtomic({
      tenantId: TENANT_ID,
      applicationId: APP_ID,
      expectedFromStage: 'SCREENED',
      toStage: 'SHORTLISTED',
      actorUserId: ACTOR_ID,
      reason: 'Strong bilingual payroll skills',
      reasonCode: 'HR_SHORTLIST',
    });
    expect(hrMove.outcome).toBe('UPDATED');
    expect(stageEvents).toHaveLength(2);
    expect(stageEvents[1].toStage).toBe('SHORTLISTED');

    // 3. Subsequent async worker re-score MUST NOT clobber SHORTLISTED back to SCREENED!
    const rescored = await repo.updateCandidateEvaluationSafe(TENANT_ID, APP_ID, {
      detScore: 92,
      compositeScore: 90.5,
      rankTier: 'A',
      knockoutPassed: true,
      evalStatus: 'SCORED',
    });
    expect(rescored?.stage).toBe('SHORTLISTED');
    expect(rescored?.rankTier).toBe('A');
    expect(stageEvents).toHaveLength(2);

    // 4. Offer letter & criteria verdicts & evalStatus updates validate invariants
    await expect(
      repo.updateCandidateOfferLetter(TENANT_ID, APP_ID, {
        offerLetterObjectKey: 'tenants/other-tenant/offer.pdf',
        offerLetterSha256: 'a'.repeat(64),
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    await expect(
      repo.updateCandidateOfferLetter(TENANT_ID, APP_ID, {
        offerLetterObjectKey: `tenants/${TENANT_ID}/recruitment/${JOB_ID}/offers/${APP_ID}.pdf`,
        offerLetterSha256: 'not-a-sha256',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    const withOffer = await repo.updateCandidateOfferLetter(TENANT_ID, APP_ID, {
      offerLetterObjectKey: `tenants/${TENANT_ID}/recruitment/${JOB_ID}/offers/${APP_ID}.pdf`,
      offerLetterSha256: 'a'.repeat(64),
      offerMetadataJson: { salaryUsd: 850, contractType: 'UDC' },
    });
    expect(withOffer?.offerLetterSha256).toBe('a'.repeat(64));
    expect(withOffer?.offerMetadataJson).toEqual({
      salaryUsd: 850,
      contractType: 'UDC',
    });

    const withVerdicts = await repo.updateCandidateCriteriaVerdicts(
      TENANT_ID,
      APP_ID,
      [{ criterionKey: 'nssf', verdict: 'MEETS' }],
    );
    expect(withVerdicts?.criteriaVerdictsJson).toEqual([
      { criterionKey: 'nssf', verdict: 'MEETS' },
    ]);

    const statusUpdated = await repo.updateCandidateEvalStatus(
      TENANT_ID,
      APP_ID,
      'FAILED',
    );
    expect(statusUpdated?.evalStatus).toBe('FAILED');

    // Stage event append validates stage allowlist fail-closed
    await expect(
      repo.appendCandidateStageEvent(TENANT_ID, {
        applicationId: APP_ID,
        jobId: JOB_ID,
        toStage: 'INVALID_STAGE',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    const appended = await repo.appendCandidateStageEvent(TENANT_ID, {
      applicationId: APP_ID,
      jobId: JOB_ID,
      fromStage: 'SHORTLISTED',
      toStage: 'INTERVIEW',
      reasonCode: 'PANEL_SCHEDULED',
      reasonNote: 'Tuesday 10:00 ICT',
      actorUserId: ACTOR_ID,
    });
    expect(appended.toStage).toBe('INTERVIEW');
    const history = await repo.listCandidateStageEvents(TENANT_ID, APP_ID);
    expect(history).toHaveLength(3);
  });

  it('supports scorecards, skill graph CRUD, traces, comparison lookup, corpus stats, and cross-job talent rediscovery', async () => {
    const TENANT_ID = '22222222-2222-4222-8222-222222222222';
    const JOB_A = '11111111-1111-4111-8111-111111111111';
    const JOB_B = '11111111-1111-4111-8111-111111111112';
    const APP_1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
    const APP_2 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2';
    const INTERVIEWER = '77777777-7777-4777-8777-777777777777';

    const executedSql: string[] = [];
    const mockTx = {
      candidateApplication: {
        findMany: vi.fn(async ({ select }: { select?: Record<string, boolean> }) => {
          if (select?.scrubbedText) {
            return [
              { applicationId: APP_1, scrubbedText: 'Cambodia Labor Law NSSF' },
              { applicationId: APP_2, scrubbedText: '   ' },
            ];
          }
          return [
            {
              applicationId: APP_2,
              tenantId: TENANT_ID,
              jobId: JOB_A,
              candidatePiiEnc: 'v2:2',
              sourceChannel: 'DIRECT',
              cvObjectKey: `tenants/${TENANT_ID}/2.pdf`,
              detScore: 72,
              bm25Score: 68,
              semanticScore: 70,
              compositeScore: 70.3,
              rankTier: 'B',
              knockoutPassed: true,
              stage: 'SCREENED',
              evalStatus: 'SCORED',
              createdAt: new Date(),
              updatedAt: new Date(),
            },
            {
              applicationId: APP_1,
              tenantId: TENANT_ID,
              jobId: JOB_A,
              candidatePiiEnc: 'v2:1',
              sourceChannel: 'TELEGRAM',
              cvObjectKey: `tenants/${TENANT_ID}/1.pdf`,
              detScore: 90,
              bm25Score: 88,
              semanticScore: 86,
              compositeScore: 88.4,
              rankTier: 'A',
              knockoutPassed: true,
              stage: 'INTERVIEW',
              evalStatus: 'SCORED',
              createdAt: new Date(),
              updatedAt: new Date(),
            },
          ];
        }),
        count: vi.fn(async () => 2),
      },
      ruleExecutionTrace: {
        findMany: vi.fn(async () => [
          {
            snapshotId: '44444444-4444-4444-8444-444444444444',
            traceSeq: 2,
            tenantId: TENANT_ID,
            moduleKey: 'RECRUITMENT',
            targetRecordId: APP_1,
            factsSummary: { matchedSkillsCount: 4 },
            filterVerdict: 'PASS',
            rankPosition: 1,
            explainJson: { tier: 'A', explainLines: ['All must-haves met'] },
            executedAt: new Date('2026-06-01T00:00:00Z'),
          },
        ]),
      },
      interviewScorecard: {
        upsert: vi.fn(async ({ create }: { create: Record<string, unknown> }) => ({
          scorecardId: '99999999-9999-4999-8999-999999999999',
          ...create,
          createdAt: new Date(),
          updatedAt: new Date(),
        })),
        findMany: vi.fn(async () => [
          {
            scorecardId: '99999999-9999-4999-8999-999999999999',
            tenantId: TENANT_ID,
            applicationId: APP_1,
            jobId: JOB_A,
            interviewerUserId: INTERVIEWER,
            criteriaRatingsJson: { technical: 4.5 },
            overallRating: '4.50',
            recommendation: 'STRONG_HIRE',
            strengthsNote: 'Strong NSSF mastery',
            concernsNote: null,
            blindModeUsed: true,
            submittedAt: new Date(),
            createdAt: new Date(),
            updatedAt: new Date(),
          },
        ]),
      },
      skillGraphEdge: {
        upsert: vi.fn(async ({ create }: { create: Record<string, unknown> }) => ({
          edgeId: '88888888-8888-4888-8888-888888888888',
          ...create,
          createdAt: new Date(),
          updatedAt: new Date(),
        })),
        findMany: vi.fn(async () => [
          {
            edgeId: '88888888-8888-4888-8888-888888888888',
            tenantId: TENANT_ID,
            sourceSkill: 'nestjs',
            targetSkill: 'typescript',
            relationType: 'IMPLIES',
            transferWeight: '0.750',
            aliasesKm: [],
            aliasesEn: ['nest.js'],
            domainTag: 'ENGINEERING',
            createdAt: new Date(),
            updatedAt: new Date(),
          },
        ]),
        deleteMany: vi.fn(async () => ({ count: 1 })),
      },
      $executeRaw: vi.fn(async (strings: TemplateStringsArray) => {
        executedSql.push(strings.join('?'));
        return 0;
      }),
      $queryRaw: vi.fn(async (strings: TemplateStringsArray) => {
        executedSql.push(strings.join('?'));
        return [
          {
            application_id: APP_1,
            job_id: JOB_A,
            original_job_title: 'HR & Payroll Officer',
            source_channel: 'TELEGRAM',
            stage: 'INTERVIEW',
            rank_tier: 'A',
            det_score: '90.0000',
            bm25_score: '85.0000',
            semantic_score: '89.0000',
            composite_score: '88.2500',
            knockout_passed: true,
            converted_employee_id: null,
            cosine_similarity: '0.9123',
            created_at: new Date('2026-05-01T00:00:00Z'),
          },
        ];
      }),
    };

    const tenantPrisma = {
      runInTenantTransaction: vi.fn(
        async <T>(fn: (tx: unknown) => Promise<T>) => fn(mockTx),
      ),
    } as unknown as TenantPrismaService;

    const repo = new PrismaRecruitmentRepository(tenantPrisma);

    // Comparison lookup preserves requested order [APP_1, APP_2]
    const compared = await repo.listCandidatesByIds(TENANT_ID, [APP_1, APP_2, APP_1]);
    expect(compared.map((c) => c.applicationId)).toEqual([APP_1, APP_2]);

    // Traces
    const traces = await repo.findRuleExecutionTracesForApplication(TENANT_ID, APP_1);
    expect(traces).toHaveLength(1);
    expect(traces[0].explainJson).toEqual({
      tier: 'A',
      explainLines: ['All must-haves met'],
    });

    // Scorecards (validates recommendation & bounds)
    await expect(
      repo.upsertInterviewScorecard(TENANT_ID, {
        applicationId: APP_1,
        jobId: JOB_A,
        interviewerUserId: INTERVIEWER,
        criteriaRatingsJson: {},
        overallRating: -1,
        recommendation: 'HIRE',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    const card = await repo.upsertInterviewScorecard(TENANT_ID, {
      applicationId: APP_1,
      jobId: JOB_A,
      interviewerUserId: INTERVIEWER,
      criteriaRatingsJson: { technical: 4.5 },
      overallRating: 4.5,
      recommendation: 'STRONG_HIRE',
      strengthsNote: 'Strong NSSF mastery',
    });
    expect(card.recommendation).toBe('STRONG_HIRE');
    expect((await repo.listInterviewScorecards(TENANT_ID, APP_1))[0].overallRating).toBe(4.5);

    // Skill graph edges
    await expect(
      repo.upsertSkillGraphEdge(TENANT_ID, {
        sourceSkill: 'nestjs',
        targetSkill: 'typescript',
        relationType: 'IMPLIES',
        transferWeight: 1.5,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    const edge = await repo.upsertSkillGraphEdge(TENANT_ID, {
      sourceSkill: 'nestjs',
      targetSkill: 'typescript',
      relationType: 'IMPLIES',
      transferWeight: 0.75,
      aliasesEn: ['nest.js'],
      domainTag: 'ENGINEERING',
    });
    expect(edge.transferWeight).toBe(0.75);
    expect(await repo.listSkillGraphEdges(TENANT_ID, 'ENGINEERING')).toHaveLength(1);
    expect(await repo.deleteSkillGraphEdge(TENANT_ID, edge.edgeId)).toBe(true);

    // Corpus stats filters blank scrubbedText
    const corpus = await repo.getCorpusDocumentStats(TENANT_ID, JOB_A, 100);
    expect(corpus.totalDocs).toBe(2);
    expect(corpus.scrubbedDocs).toEqual([
      { applicationId: APP_1, scrubbedText: 'Cambodia Labor Law NSSF' },
    ]);

    // Cross-job talent rediscovery sets hnsw.iterative_scan and joins job_requisitions
    const vec = new Array<number>(384).fill(0);
    vec[0] = 1;
    const rediscovered = await repo.queryCrossJobTalentRediscovery(
      TENANT_ID,
      vec,
      JOB_B,
      5,
      70,
    );
    expect(executedSql[0]).toContain("SET LOCAL hnsw.iterative_scan = 'relaxed_order'");
    expect(executedSql[1]).toContain('INNER JOIN job_requisitions');
    expect(executedSql[1]).toContain('AND ca.job_id <>');
    expect(executedSql[1]).toContain('AND ca.composite_score >=');
    expect(rediscovered[0].originalJobTitle).toBe('HR & Payroll Officer');
    expect(rediscovered[0].cosineSimilarity).toBeCloseTo(0.9123, 4);
  });

  it('pushes filtering, sorting, keyset pagination, and groupBy facets to SQL in listCandidatesForJob with blind-mode cvObjectKey isolation', async () => {
    const TENANT_ID = '22222222-2222-4222-8222-222222222222';
    const JOB_ID = '11111111-1111-4111-8111-111111111111';
    const findManyCalls: Array<Record<string, unknown>> = [];

    const makeRow = (id: string, score: number, tier: string) => ({
      applicationId: id,
      tenantId: TENANT_ID,
      jobId: JOB_ID,
      candidatePiiEnc: 'v2:enc',
      sourceChannel: 'TELEGRAM',
      cvObjectKey: `tenants/${TENANT_ID}/recruitment/${JOB_ID}/${id}.pdf`,
      detScore: score,
      bm25Score: score,
      semanticScore: score,
      compositeScore: score,
      rankTier: tier,
      knockoutPassed: true,
      stage: 'SHORTLISTED',
      evalStatus: 'SCORED',
      createdAt: new Date('2026-06-01T00:00:00Z'),
      updatedAt: new Date('2026-06-01T00:00:00Z'),
    });

    const mockTx = {
      candidateApplication: {
        findMany: vi.fn(async (args: Record<string, unknown>) => {
          findManyCalls.push(args);
          return [
            makeRow('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1', 91, 'A'),
            makeRow('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2', 82, 'B'),
          ];
        }),
        count: vi.fn(async () => 2),
        groupBy: vi.fn(async ({ by }: { by: string[] }) => {
          if (by[0] === 'rankTier') {
            return [{ rankTier: 'A', _count: { _all: 1 } }, { rankTier: 'B', _count: { _all: 1 } }];
          }
          if (by[0] === 'stage') {
            return [{ stage: 'SHORTLISTED', _count: { _all: 2 } }];
          }
          return [{ sourceChannel: 'TELEGRAM', _count: { _all: 2 } }];
        }),
      },
      $queryRaw: vi.fn(async () => []),
    };

    const tenantPrisma = {
      runInTenantTransaction: vi.fn(
        async <T>(fn: (tx: unknown) => Promise<T>) => fn(mockTx),
      ),
    } as unknown as TenantPrismaService;

    const repo = new PrismaRecruitmentRepository(tenantPrisma);

    // 1. blindMode=true: MUST NOT include cvObjectKey in search OR clauses
    const blindRes = await repo.listCandidatesForJob(TENANT_ID, JOB_ID, {
      blindMode: true,
      q: 'secret-file-name',
      stage: 'SHORTLISTED',
      rankTier: 'A',
      channel: 'TELEGRAM',
      evalStatus: 'SCORED',
      knockoutPassed: true,
      sortBy: 'compositeScore',
      sortDir: 'desc',
      limit: 1,
      includeFacets: true,
    });

    expect(blindRes.items).toHaveLength(1);
    expect(blindRes.pageInfo.hasNextPage).toBe(true);
    expect(blindRes.pageInfo.nextCursor).toBeTruthy();
    expect(blindRes.pageInfo.total).toBe(2);
    expect(blindRes.facets?.rankTier).toEqual([
      { value: 'A', count: 1 },
      { value: 'B', count: 1 },
      { value: 'C', count: 0 },
      { value: 'D', count: 0 },
    ]);
    expect(JSON.stringify(findManyCalls[0].where)).not.toContain('cvObjectKey');
    expect(findManyCalls[0].take).toBe(2); // limit + 1

    // 2. blindMode=false: allows cvObjectKey search and accepts nextCursor
    await repo.listCandidatesForJob(TENANT_ID, JOB_ID, {
      blindMode: false,
      q: 'cv.pdf',
      cursor: blindRes.pageInfo.nextCursor ?? undefined,
      sortBy: 'compositeScore',
      sortDir: 'desc',
      limit: 10,
    });
    expect(JSON.stringify(findManyCalls[1].where)).toContain('cvObjectKey');
    expect(JSON.stringify(findManyCalls[1].where)).toContain('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1');
  });
});
