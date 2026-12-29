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
        jobTitle: { contains: 'Payroll', mode: 'insensitive' },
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
      data: { jobTitle: 'Updated HR' },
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
});
