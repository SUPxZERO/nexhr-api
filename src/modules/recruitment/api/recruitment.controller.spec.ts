import 'reflect-metadata';
import {
  BadRequestException,
  ForbiddenException,
  HttpStatus,
} from '@nestjs/common';
import {
  HTTP_CODE_METADATA,
  PATH_METADATA,
  ROUTE_ARGS_METADATA,
} from '@nestjs/common/constants';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { describe, expect, it, vi } from 'vitest';
import { REQUIRE_PERMISSION_KEY } from '../../../common/decorators';
import { ACTION_KEY_META } from '../../../common/decorators/action.decorator';
import { BulkItemStatus } from '../../../common/dto/bulk-action.dto';
import {
  CSV_MIME_TYPE,
  XLSX_MIME_TYPE,
  type SpreadsheetHttpResponseLike,
} from '../../../common/utils/excel-workbook.util';
import { StrictUuidPipe } from '../../../common/utils/uuid.util';
import type { DynamicRbacEngineService } from '../../auth-iam/services/sub-modules/dynamic-rbac-engine.service';
import type { RecruitmentService } from '../services/recruitment.service';
import type { RecruitmentIntelligenceOrchestratorService } from '../services/sub-modules/recruitment-intelligence-orchestrator.service';
import * as RecruitmentIntelligenceDtos from './dto/recruitment-intelligence.dto';
import * as RecruitmentDtos from './dto/recruitment.dto';
import { RecruitmentController } from './recruitment.controller';

describe('RecruitmentController RBAC & OpenAPI HTTP Contract', () => {
  it('gates blindMode=false behind recruitment:pii:unmask (Sensitive) permission', async () => {
    const emptyEnvelope = {
      items: [],
      pageInfo: { nextCursor: null, hasNextPage: false, limit: 25, total: 0 },
    };
    const service = {
      listCandidatesForJob: vi.fn(async () => emptyEnvelope),
    } as unknown as RecruitmentService;

    const rbacDeny = {
      evaluatePermission: vi.fn(async () => ({
        allowed: false,
        decisionCode: 'DENY_NO_GRANT',
      })),
    } as unknown as DynamicRbacEngineService;

    const controller = new RecruitmentController(service, rbacDeny);

    await expect(
      controller.listCandidatesForJob(
        'tenant-jl-001',
        { userId: 'u-1', tenantId: 'tenant-jl-001' } as never,
        '11111111-1111-1111-1111-111111111111',
        { blindMode: 'false' } as unknown as RecruitmentDtos.ListCandidatesQueryDto,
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
        { blindMode: false } as RecruitmentDtos.ListCandidatesQueryDto,
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);

    // blindMode=true (default) succeeds without needing pii:unmask and returns ListEnvelope
    await expect(
      controllerNoRbac.listCandidatesForJob(
        'tenant-jl-001',
        { userId: 'u-1', tenantId: 'tenant-jl-001' } as never,
        '11111111-1111-1111-1111-111111111111',
        {} as RecruitmentDtos.ListCandidatesQueryDto,
      ),
    ).resolves.toEqual(emptyEnvelope);
  });

  it('forwards parsed list query params for candidates, additive params for jobs, and returns analytics object', async () => {
    const service = {
      listJobs: vi.fn(async () => []),
      listCandidatesForJob: vi.fn(async () => ({
        items: [],
        pageInfo: { nextCursor: null, hasNextPage: false, limit: 10, total: 0 },
        facets: { rankTier: [{ value: 'A', count: 2 }], stage: [] },
      })),
      getChannelAnalytics: vi.fn(async () => ({
        channels: [],
        openJobsCount: 2,
        jobStatusCounts: { DRAFT: 1, OPEN: 2, CLOSED: 3 },
      })),
    } as unknown as RecruitmentService;

    const controller = new RecruitmentController(service);

    await controller.listJobs('tenant-jl-001', {
      status: 'OPEN',
      q: 'HR',
      sortBy: 'jobTitle',
      sortDir: 'asc' as never,
      limit: 15,
    });
    expect(service.listJobs).toHaveBeenCalledWith('tenant-jl-001', {
      status: 'OPEN',
      q: 'HR',
      sortBy: 'jobTitle',
      sortDir: 'asc',
      limit: 15,
    });

    const candidatesRes = await controller.listCandidatesForJob(
      'tenant-jl-001',
      { userId: 'u-1', tenantId: 'tenant-jl-001' } as never,
      '11111111-1111-1111-1111-111111111111',
      {
        q: '  TELEGRAM\u200B ',
        stage: 'INTERVIEW',
        rankTier: 'A',
        sortBy: 'compositeScore',
        sortDir: 'asc',
        limit: 10,
        includeFacets: true,
      } as RecruitmentDtos.ListCandidatesQueryDto,
    );
    expect(candidatesRes.facets?.rankTier).toEqual([{ value: 'A', count: 2 }]);
    expect(service.listCandidatesForJob).toHaveBeenCalledWith(
      '11111111-1111-1111-1111-111111111111',
      'tenant-jl-001',
      expect.objectContaining({
        blindMode: true,
        q: 'TELEGRAM',
        stage: 'INTERVIEW',
        rankTier: 'A',
        sortBy: 'compositeScore',
        sortDir: 'asc',
        limit: 10,
        includeFacets: true,
      }),
    );

    const analytics = await controller.channelAnalytics('tenant-jl-001', {});
    expect(analytics.openJobsCount).toBe(2);
    expect(analytics.jobStatusCounts).toEqual({ DRAFT: 1, OPEN: 2, CLOSED: 3 });
  });

  it('decorates query @Post routes with HttpStatus.OK (200) and canonical granular RBAC permissions', () => {
    const proto = RecruitmentController.prototype;

    expect(Reflect.getMetadata(HTTP_CODE_METADATA, proto.previewBlindScreen)).toBe(
      HttpStatus.OK,
    );
    expect(Reflect.getMetadata(HTTP_CODE_METADATA, proto.semanticSearch)).toBe(
      HttpStatus.OK,
    );
    expect(Reflect.getMetadata(HTTP_CODE_METADATA, proto.semanticQuery)).toBe(
      HttpStatus.OK,
    );

    expect(Reflect.getMetadata(REQUIRE_PERMISSION_KEY, proto.listJobs)).toEqual({
      target: 'recruitment:jobs:read',
      scope: 'TENANT',
    });
    expect(Reflect.getMetadata(REQUIRE_PERMISSION_KEY, proto.createJob)).toEqual({
      target: 'recruitment:jobs:write',
      scope: 'TENANT',
      sensitivity: 'Basic',
    });
    expect(Reflect.getMetadata(ACTION_KEY_META, proto.createJob)).toBe(
      'recruitment.jobs.write',
    );
    expect(Reflect.getMetadata(REQUIRE_PERMISSION_KEY, proto.getJobWithRubric)).toEqual({
      target: 'recruitment:jobs:read',
      scope: 'TENANT',
    });
    expect(Reflect.getMetadata(REQUIRE_PERMISSION_KEY, proto.updateJob)).toEqual({
      target: 'recruitment:jobs:write',
      scope: 'TENANT',
      sensitivity: 'Basic',
    });
    expect(Reflect.getMetadata(ACTION_KEY_META, proto.updateJob)).toBe(
      'recruitment.jobs.write',
    );
    expect(
      Reflect.getMetadata(REQUIRE_PERMISSION_KEY, proto.listCandidatesForJob),
    ).toEqual({
      target: 'recruitment:candidates:read',
      scope: 'TENANT',
    });
    expect(Reflect.getMetadata(REQUIRE_PERMISSION_KEY, proto.uploadCandidateCv)).toEqual({
      target: 'recruitment:candidates:write',
      scope: 'TENANT',
      sensitivity: 'Sensitive',
    });
    expect(Reflect.getMetadata(REQUIRE_PERMISSION_KEY, proto.evaluateCandidate)).toEqual({
      target: 'recruitment:candidates:write',
      scope: 'TENANT',
      sensitivity: 'Sensitive',
    });
    expect(Reflect.getMetadata(REQUIRE_PERMISSION_KEY, proto.transitionStage)).toEqual({
      target: 'recruitment:candidates:stage',
      scope: 'TENANT',
      sensitivity: 'Personal',
    });
    expect(Reflect.getMetadata(ACTION_KEY_META, proto.transitionStage)).toBe(
      'recruitment.candidates.stage-update',
    );
    expect(
      Reflect.getMetadata(REQUIRE_PERMISSION_KEY, proto.convertCandidateToEmployee),
    ).toEqual({
      target: 'recruitment:candidates:convert',
      scope: 'TENANT',
      sensitivity: 'Sensitive',
    });
    expect(
      Reflect.getMetadata(ACTION_KEY_META, proto.convertCandidateToEmployee),
    ).toBe('recruitment.candidates.convert-to-employee');
    expect(Reflect.getMetadata(ACTION_KEY_META, proto.batchUploadCandidates)).toBe(
      'recruitment.candidates.upload',
    );
    expect(Reflect.getMetadata(REQUIRE_PERMISSION_KEY, proto.semanticQuery)).toEqual({
      target: 'recruitment:candidates:read',
      scope: 'TENANT',
    });
    expect(Reflect.getMetadata(REQUIRE_PERMISSION_KEY, proto.semanticSearch)).toEqual({
      target: 'recruitment:candidates:read',
      scope: 'TENANT',
    });
    expect(Reflect.getMetadata(REQUIRE_PERMISSION_KEY, proto.channelAnalytics)).toEqual({
      target: 'recruitment:analytics:read',
      scope: 'TENANT',
    });
  });

  it('removes duplicate ProblemDetailsDto from recruitment.dto.ts and eliminates bare Object Swagger metadata', () => {
    expect('ProblemDetailsDto' in RecruitmentDtos).toBe(false);
    expect('ProblemDetailsErrorDto' in RecruitmentDtos).toBe(false);

    for (const dtoModule of [RecruitmentDtos, RecruitmentIntelligenceDtos]) {
      for (const [exportName, exportedVal] of Object.entries(dtoModule)) {
        if (typeof exportedVal !== 'function' || !exportedVal.prototype) continue;
        const fields: string[] =
          Reflect.getMetadata(
            'swagger/apiModelPropertiesArray',
            exportedVal.prototype,
          ) ?? [];
        for (const rawField of fields) {
          const propName = rawField.replace(/^:/, '');
          const meta = Reflect.getMetadata(
            'swagger/apiModelProperties',
            exportedVal.prototype,
            propName,
          ) as { type?: unknown } | undefined;
          expect(
            meta?.type,
            `${exportName}.${propName} must declare an explicit non-Object Swagger type`,
          ).toBeDefined();
          expect(
            meta?.type,
            `${exportName}.${propName} must not use bare Object in @ApiProperty`,
          ).not.toBe(Object);
        }
      }
    }
  });

  it('delegates semanticQuery and convertCandidateToEmployee to RecruitmentService', async () => {
    const service = {
      semanticQueryByText: vi.fn(async () => [
        {
          applicationId: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
          jobId: '11111111-1111-1111-1111-111111111111',
          sourceChannel: 'TELEGRAM',
          stage: 'INTERVIEW',
          rankTier: 'A',
          compositeScore: 88.5,
          cosineSimilarity: 0.91,
        },
      ]),
      convertCandidateToEmployee: vi.fn(async () => ({
        applicationId: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
        jobId: '11111111-1111-1111-1111-111111111111',
        employeeId: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
        employeeCode: 'JL-031',
        contractId: 'cccccccc-cccc-cccc-cccc-cccccccccccc',
        contractType: 'UDC',
        contractStatus: 'RUNNING',
        branchId: 'dddddddd-dddd-dddd-dddd-dddddddddddd',
        departmentId: 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee',
        hireDate: new Date('2026-12-01T00:00:00Z'),
        validTo: null,
        hiredCount: 1,
        headcount: 1,
        jobStatus: 'CLOSED',
        jobAutoClosed: true,
      })),
    } as unknown as RecruitmentService;

    const controller = new RecruitmentController(service);

    const matches = await controller.semanticQuery('tenant-jl-001', {
      textQuery: 'Cambodia Labor Law NSSF',
      jobId: '11111111-1111-1111-1111-111111111111',
      limit: 5,
    });
    expect(matches).toHaveLength(1);
    expect(service.semanticQueryByText).toHaveBeenCalledWith(
      'tenant-jl-001',
      'Cambodia Labor Law NSSF',
      '11111111-1111-1111-1111-111111111111',
      5,
    );

    const converted = await controller.convertCandidateToEmployee(
      'tenant-jl-001',
      { userId: 'u-hr-1', tenantId: 'tenant-jl-001' } as never,
      'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
      {
        employeeCode: 'JL-031',
        fullNameEn: 'Chan Dara',
        fullNameKh: 'ចាន់ ដារ៉ា',
        branchId: 'dddddddd-dddd-dddd-dddd-dddddddddddd',
        hireDate: '2026-12-01',
        contractType: 'UDC',
        baseSalary: 700,
      },
    );
    expect(converted.jobAutoClosed).toBe(true);
    expect(service.convertCandidateToEmployee).toHaveBeenCalledTimes(1);
  });

  it('rejects whitespace-only tenant/actor context and clamps list/semantic limits to safe bounds', async () => {
    const service = {
      listJobs: vi.fn(async () => []),
      semanticQueryByText: vi.fn(async () => []),
      findSemanticTopK: vi.fn(async () => []),
    } as unknown as RecruitmentService;

    const controller = new RecruitmentController(service);

    await expect(controller.listJobs('   ', {})).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    await expect(
      controller.createJob(
        'tenant-jl-001',
        { userId: '   ', tenantId: 'tenant-jl-001' } as never,
        {} as RecruitmentDtos.CreateJobDto,
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);

    await controller.listJobs('tenant-jl-001', { limit: 9999 });
    expect(service.listJobs).toHaveBeenCalledWith('tenant-jl-001', {
      limit: 200,
    });

    await controller.listJobs('tenant-jl-001', { limit: 0 });
    expect(service.listJobs).toHaveBeenCalledWith('tenant-jl-001', {
      limit: 1,
    });

    await controller.semanticQuery('tenant-jl-001', {
      textQuery: 'Payroll',
      limit: 500,
    });
    expect(service.semanticQueryByText).toHaveBeenCalledWith(
      'tenant-jl-001',
      'Payroll',
      undefined,
      100,
    );

    await controller.semanticSearch(
      'tenant-jl-001',
      '11111111-1111-1111-1111-111111111111',
      {
        queryEmbedding: new Array(384).fill(0),
        topK: 500,
      },
    );
    expect(service.findSemanticTopK).toHaveBeenCalledWith(
      '11111111-1111-1111-1111-111111111111',
      expect.any(Array),
      100,
      'tenant-jl-001',
    );
  });

  it('binds StrictUuidPipe on every parameterized :jobId and :applicationId route and registers static paths before parameterized routes', () => {
    const proto = RecruitmentController.prototype;
    const parameterizedMethods: Array<{
      method: keyof RecruitmentController;
      paramName: string;
    }> = [
      { method: 'getJobWithRubric', paramName: 'jobId' },
      { method: 'updateJob', paramName: 'jobId' },
      { method: 'listCandidatesForJob', paramName: 'jobId' },
      { method: 'exportCandidatesForJob', paramName: 'jobId' },
      { method: 'bulkTransitionCandidateStages', paramName: 'jobId' },
      { method: 'uploadCandidateCv', paramName: 'jobId' },
      { method: 'transitionStage', paramName: 'applicationId' },
      { method: 'convertCandidateToEmployee', paramName: 'applicationId' },
      { method: 'semanticSearch', paramName: 'jobId' },
    ];

    for (const { method, paramName } of parameterizedMethods) {
      const routeArgs = Reflect.getMetadata(
        ROUTE_ARGS_METADATA,
        RecruitmentController,
        method,
      ) as Record<string, { data?: string; pipes?: unknown[] }> | undefined;
      expect(routeArgs, `${String(method)} must declare route params`).toBeDefined();
      const paramEntry = Object.values(routeArgs ?? {}).find(
        (entry) => entry.data === paramName,
      );
      expect(
        paramEntry,
        `${String(method)} must bind @Param('${paramName}')`,
      ).toBeDefined();
      const strictPipe = (paramEntry?.pipes ?? []).find(
        (p): p is StrictUuidPipe => p instanceof StrictUuidPipe,
      );
      expect(
        strictPipe,
        `${String(method)} must bind StrictUuidPipe on :${paramName}`,
      ).toBeInstanceOf(StrictUuidPipe);

      expect(() => strictPipe!.transform('not-a-uuid')).toThrow(
        BadRequestException,
      );
      expect(() =>
        strictPipe!.transform('11111111-1111-1111-1111-111111111111 '),
      ).toThrow(BadRequestException);
      expect(
        strictPipe!.transform('11111111-1111-1111-1111-111111111111'),
      ).toBe('11111111-1111-1111-1111-111111111111');
    }

    // Verify static routes appear BEFORE parameterized routes on prototype
    const methodOrder = Object.getOwnPropertyNames(proto).filter(
      (name) => name !== 'constructor',
    );
    expect(methodOrder.indexOf('getJobFacets')).toBeLessThan(
      methodOrder.indexOf('getJobWithRubric'),
    );
    expect(methodOrder.indexOf('exportJobs')).toBeLessThan(
      methodOrder.indexOf('getJobWithRubric'),
    );
    expect(methodOrder.indexOf('semanticQuery')).toBeLessThan(
      methodOrder.indexOf('transitionStage'),
    );

    // Verify exact route paths & security headers for all 3 new Perspective 2 routes
    expect(Reflect.getMetadata(PATH_METADATA, proto.exportJobs)).toBe('jobs/export');
    expect(Reflect.getMetadata(PATH_METADATA, proto.exportCandidatesForJob)).toBe(
      'jobs/:jobId/candidates/export',
    );
    expect(
      Reflect.getMetadata(PATH_METADATA, proto.bulkTransitionCandidateStages),
    ).toBe('jobs/:jobId/candidates/bulk-stage');

    expect(Reflect.getMetadata(REQUIRE_PERMISSION_KEY, proto.exportJobs)).toEqual({
      target: 'recruitment:jobs:read',
      scope: 'TENANT',
    });
    expect(
      Reflect.getMetadata(REQUIRE_PERMISSION_KEY, proto.exportCandidatesForJob),
    ).toEqual({
      target: 'recruitment:candidates:read',
      scope: 'TENANT',
    });
    expect(
      Reflect.getMetadata(
        REQUIRE_PERMISSION_KEY,
        proto.bulkTransitionCandidateStages,
      ),
    ).toEqual({
      target: 'recruitment:candidates:write',
      scope: 'TENANT',
      sensitivity: 'Sensitive',
    });
    expect(
      Reflect.getMetadata(HTTP_CODE_METADATA, proto.bulkTransitionCandidateStages),
    ).toBe(HttpStatus.OK);

    const jobsProduces = Reflect.getMetadata(
      'swagger/apiProduces',
      proto.exportJobs,
    ) as string[] | undefined;
    expect(jobsProduces).toEqual([XLSX_MIME_TYPE, CSV_MIME_TYPE]);

    const candProduces = Reflect.getMetadata(
      'swagger/apiProduces',
      proto.exportCandidatesForJob,
    ) as string[] | undefined;
    expect(candProduces).toEqual([XLSX_MIME_TYPE, CSV_MIME_TYPE]);

    const jobsResponses = Reflect.getMetadata(
      'swagger/apiResponse',
      proto.exportJobs,
    ) as Record<string, { content?: Record<string, unknown> }> | undefined;
    expect(Object.keys(jobsResponses?.['200']?.content ?? {})).toEqual(
      expect.arrayContaining([XLSX_MIME_TYPE, CSV_MIME_TYPE]),
    );

    const candResponses = Reflect.getMetadata(
      'swagger/apiResponse',
      proto.exportCandidatesForJob,
    ) as Record<string, { content?: Record<string, unknown> }> | undefined;
    expect(Object.keys(candResponses?.['200']?.content ?? {})).toEqual(
      expect.arrayContaining([XLSX_MIME_TYPE, CSV_MIME_TYPE]),
    );
  });

  it('enforces ADM-15 rbacContext.hasPiiUnmask on listCandidatesForJob and blind-mode-safe exportCandidatesForJob (.xlsx default + ?format=csv), and delegates exportJobs and bulkTransitionCandidateStages', async () => {
    const emptyEnvelope = {
      items: [],
      pageInfo: { nextCursor: null, hasNextPage: false, limit: 25, total: 0 },
    };
    const bulkResult = {
      total: 2,
      succeeded: 1,
      failed: 1,
      results: [
        {
          id: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa1',
          status: BulkItemStatus.SUCCEEDED,
          ok: true,
          errorCode: null,
          message: null,
        },
        {
          id: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa2',
          status: BulkItemStatus.FAILED,
          ok: false,
          errorCode: 'CROSS_JOB_MISMATCH',
          message: 'Cross-job rejected',
        },
      ],
    };
    const fakeXlsxBuffer = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00]);
    const service = {
      listCandidatesForJob: vi.fn(async () => emptyEnvelope),
      exportJobsXlsx: vi.fn(async () => fakeXlsxBuffer),
      exportJobsCsv: vi.fn(async () => '\uFEFFjobId,jobTitle\r\n'),
      exportCandidatesXlsx: vi.fn(async () => fakeXlsxBuffer),
      exportCandidatesCsv: vi.fn(
        async () => '\uFEFFapplicationId,anonymizedCode,candidateName\r\n',
      ),
      bulkTransitionCandidateStages: vi.fn(async () => bulkResult),
    } as unknown as RecruitmentService;

    const createMockRes = () => {
      const headers = new Map<string, string>();
      let body: Buffer | string | undefined;
      const res: SpreadsheetHttpResponseLike = {
        setHeader: vi.fn((name: string, value: string) => {
          headers.set(name, value);
        }),
        send: vi.fn((payload: Buffer | string) => {
          body = payload;
        }),
      };
      return { res, headers, getBody: () => body };
    };

    const controller = new RecruitmentController(service);
    const jobId = '11111111-1111-1111-1111-111111111111';
    const user = { userId: 'u-1', tenantId: 'tenant-jl-001' } as never;

    // 1. listCandidatesForJob honors rbacContext.hasPiiUnmask === false (403) vs true (allowed)
    await expect(
      controller.listCandidatesForJob(
        'tenant-jl-001',
        user,
        jobId,
        { blindMode: false } as RecruitmentDtos.ListCandidatesQueryDto,
        { rbacContext: { hasPiiUnmask: false } },
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);

    await controller.listCandidatesForJob(
      'tenant-jl-001',
      user,
      jobId,
      { blindMode: false } as RecruitmentDtos.ListCandidatesQueryDto,
      { rbacContext: { hasPiiUnmask: true } },
    );
    expect(service.listCandidatesForJob).toHaveBeenLastCalledWith(
      jobId,
      'tenant-jl-001',
      expect.objectContaining({ blindMode: false, hasPiiUnmask: true }),
    );

    // 2a. exportJobs defaults to styled .xlsx with hardened download headers
    const jobsXlsxMock = createMockRes();
    await controller.exportJobs(
      'tenant-jl-001',
      {
        status: 'OPEN',
        q: 'HR',
        sortBy: 'jobTitle',
        sortDir: 'asc' as never,
      },
      jobsXlsxMock.res,
    );
    expect(service.exportJobsXlsx).toHaveBeenCalledWith('tenant-jl-001', {
      status: 'OPEN',
      q: 'HR',
      sortBy: 'jobTitle',
      sortDir: 'asc',
    });
    expect(jobsXlsxMock.headers.get('Content-Type')).toBe(XLSX_MIME_TYPE);
    expect(jobsXlsxMock.headers.get('Content-Disposition')).toContain(
      'nexhr-recruitment-jobs.xlsx',
    );
    expect(jobsXlsxMock.headers.get('Cache-Control')).toBe('no-store');
    expect(jobsXlsxMock.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(Buffer.isBuffer(jobsXlsxMock.getBody())).toBe(true);
    expect((jobsXlsxMock.getBody() as Buffer).subarray(0, 4)).toEqual(
      Buffer.from([0x50, 0x4b, 0x03, 0x04]),
    );

    // 2b. exportJobs supports ?format=csv fallback
    const jobsCsvMock = createMockRes();
    await controller.exportJobs(
      'tenant-jl-001',
      {
        format: 'csv',
        status: 'OPEN',
        q: 'HR',
        sortBy: 'jobTitle',
        sortDir: 'asc' as never,
      },
      jobsCsvMock.res,
    );
    expect(service.exportJobsCsv).toHaveBeenCalledWith('tenant-jl-001', {
      status: 'OPEN',
      q: 'HR',
      sortBy: 'jobTitle',
      sortDir: 'asc',
    });
    expect(jobsCsvMock.headers.get('Content-Type')).toBe(CSV_MIME_TYPE);
    expect(jobsCsvMock.headers.get('Content-Disposition')).toContain(
      'nexhr-recruitment-jobs.csv',
    );
    expect(String(jobsCsvMock.getBody()).startsWith('\uFEFF')).toBe(true);

    // 2c. exportJobs rejects invalid format fail-closed
    await expect(
      controller.exportJobs(
        'tenant-jl-001',
        { format: 'pdf' as never },
        createMockRes().res,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);

    // 3. exportCandidatesForJob (.xlsx default): blindMode=false WITHOUT hasPiiUnmask forces hasPiiUnmask=false (blind-safe!)
    const candBlindXlsxMock = createMockRes();
    await controller.exportCandidatesForJob(
      'tenant-jl-001',
      user,
      jobId,
      { blindMode: false, stage: 'SCREENING' } as RecruitmentDtos.ExportCandidatesQueryDto,
      candBlindXlsxMock.res,
      { rbacContext: { hasPiiUnmask: false } },
    );
    expect(service.exportCandidatesXlsx).toHaveBeenLastCalledWith(
      jobId,
      'tenant-jl-001',
      expect.objectContaining({
        blindMode: false,
        hasPiiUnmask: false,
        stage: 'SCREENING',
      }),
    );
    expect(candBlindXlsxMock.headers.get('Content-Type')).toBe(XLSX_MIME_TYPE);
    expect(candBlindXlsxMock.headers.get('Content-Disposition')).toContain(
      'nexhr-recruitment-candidates.xlsx',
    );
    expect(candBlindXlsxMock.headers.get('Cache-Control')).toBe('no-store');
    expect(candBlindXlsxMock.headers.get('X-Content-Type-Options')).toBe('nosniff');

    // 4. exportCandidatesForJob (.xlsx): blindMode=false WITH hasPiiUnmask=true passes hasPiiUnmask=true
    await controller.exportCandidatesForJob(
      'tenant-jl-001',
      user,
      jobId,
      { blindMode: false } as RecruitmentDtos.ExportCandidatesQueryDto,
      createMockRes().res,
      { rbacContext: { hasPiiUnmask: true } },
    );
    expect(service.exportCandidatesXlsx).toHaveBeenLastCalledWith(
      jobId,
      'tenant-jl-001',
      expect.objectContaining({ blindMode: false, hasPiiUnmask: true }),
    );

    // 5. exportCandidatesForJob (?format=csv): default blindMode=true forces hasPiiUnmask=false even when actor has grant
    const candCsvMock = createMockRes();
    await controller.exportCandidatesForJob(
      'tenant-jl-001',
      user,
      jobId,
      { format: 'csv' } as RecruitmentDtos.ExportCandidatesQueryDto,
      candCsvMock.res,
      { rbacContext: { hasPiiUnmask: true } },
    );
    expect(service.exportCandidatesCsv).toHaveBeenLastCalledWith(
      jobId,
      'tenant-jl-001',
      expect.objectContaining({ blindMode: true, hasPiiUnmask: false }),
    );
    expect(candCsvMock.headers.get('Content-Type')).toBe(CSV_MIME_TYPE);
    expect(candCsvMock.headers.get('Content-Disposition')).toContain(
      'nexhr-recruitment-candidates.csv',
    );

    // 6. bulkTransitionCandidateStages delegates strictly
    const bulkRes = await controller.bulkTransitionCandidateStages(
      'tenant-jl-001',
      user,
      jobId,
      {
        ids: [
          'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa1',
          'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa2',
        ],
        targetStage: 'SHORTLISTED',
        reason: 'Batch review',
      },
    );
    expect(bulkRes).toEqual(bulkResult);
    expect(service.bulkTransitionCandidateStages).toHaveBeenCalledWith({
      tenantId: 'tenant-jl-001',
      actorUserId: 'u-1',
      jobId,
      ids: [
        'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa1',
        'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa2',
      ],
      targetStage: 'SHORTLISTED',
      reason: 'Batch review',
    });
  });

  it('strictly validates BulkStageCandidatesDto, ExportJobsQueryDto, ExportCandidatesQueryDto, and rejects malformed base64 upload', async () => {
    // BulkStageCandidatesDto rejects case-insensitive duplicate UUIDs & > 200 items & invalid stage
    const dupBulk = plainToInstance(RecruitmentDtos.BulkStageCandidatesDto, {
      ids: [
        '44444444-4444-4444-8444-444444444441',
        '44444444-4444-4444-8444-444444444441'.toUpperCase(),
      ],
      targetStage: 'SHORTLISTED',
    });
    expect((await validate(dupBulk)).length).toBeGreaterThan(0);

    const dupHexBulk = plainToInstance(RecruitmentDtos.BulkStageCandidatesDto, {
      ids: [
        'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1',
        'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAA1',
      ],
      targetStage: 'SHORTLISTED',
    });
    expect((await validate(dupHexBulk)).length).toBeGreaterThan(0);

    const badStageBulk = plainToInstance(RecruitmentDtos.BulkStageCandidatesDto, {
      ids: ['44444444-4444-4444-8444-444444444441'],
      targetStage: 'BOGUS_STAGE',
    });
    expect((await validate(badStageBulk)).length).toBeGreaterThan(0);

    const validBulk = plainToInstance(RecruitmentDtos.BulkStageCandidatesDto, {
      ids: ['44444444-4444-4444-8444-444444444441'],
      targetStage: 'shortlisted',
      reason: 'Promoted',
    });
    expect(await validate(validBulk)).toHaveLength(0);
    expect(validBulk.targetStage).toBe('SHORTLISTED');

    // ExportJobsQueryDto validates format enum and rejects non-allowlisted sortBy
    const validJobsFormat = plainToInstance(RecruitmentDtos.ExportJobsQueryDto, {
      format: '  XLSX  ',
      sortBy: 'jobTitle',
    });
    expect(await validate(validJobsFormat)).toHaveLength(0);
    expect(validJobsFormat.format).toBe('xlsx');

    const badFormatJobs = plainToInstance(RecruitmentDtos.ExportJobsQueryDto, {
      format: 'xls',
    });
    expect((await validate(badFormatJobs)).length).toBeGreaterThan(0);

    const badSortJobs = plainToInstance(RecruitmentDtos.ExportJobsQueryDto, {
      sortBy: 'sql_injection; DROP TABLE',
    });
    expect((await validate(badSortJobs)).length).toBeGreaterThan(0);

    // ExportCandidatesQueryDto parses 'false' -> false, format enum, and rejects non-boolean strings
    const validBlindFalse = plainToInstance(
      RecruitmentDtos.ExportCandidatesQueryDto,
      { blindMode: 'false', format: 'CSV', sortBy: 'compositeScore' },
    );
    expect(await validate(validBlindFalse)).toHaveLength(0);
    expect(validBlindFalse.blindMode).toBe(false);
    expect(validBlindFalse.format).toBe('csv');

    const badFormatCand = plainToInstance(
      RecruitmentDtos.ExportCandidatesQueryDto,
      { format: 'json' },
    );
    expect((await validate(badFormatCand)).length).toBeGreaterThan(0);

    const invalidBlind = plainToInstance(
      RecruitmentDtos.ExportCandidatesQueryDto,
      { blindMode: 'not-a-bool' },
    );
    expect((await validate(invalidBlind)).length).toBeGreaterThan(0);

    // uploadCandidateCv rejects invalid non-base64 content
    const service = {} as unknown as RecruitmentService;
    const controller = new RecruitmentController(service);
    await expect(
      controller.uploadCandidateCv(
        'tenant-jl-001',
        { userId: 'u-1', tenantId: 'tenant-jl-001' } as never,
        '11111111-1111-1111-1111-111111111111',
        undefined,
        { fileName: 'cv.txt', fileBase64: '!!!not-base64!!!' },
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('wires all 20 flagship intelligence endpoints with StrictUuidPipe, static-before-parameterized order, fail-closed BR-22 blind gates, and orchestrator delegation', async () => {
    const proto = RecruitmentController.prototype;
    const methodOrder = Object.getOwnPropertyNames(proto).filter(
      (name) => name !== 'constructor',
    );
    expect(methodOrder.indexOf('naturalLanguageSearch')).toBeLessThan(
      methodOrder.indexOf('getCandidateDossier'),
    );
    expect(methodOrder.indexOf('semanticQuery')).toBeLessThan(
      methodOrder.indexOf('getCandidateDossier'),
    );

    const flagshipUuidRoutes: Array<{
      method: keyof RecruitmentController;
      paramName: string;
    }> = [
      { method: 'batchUploadCandidates', paramName: 'jobId' },
      { method: 'compareCandidates', paramName: 'jobId' },
      { method: 'simulateRubric', paramName: 'jobId' },
      { method: 'rescoreJob', paramName: 'jobId' },
      { method: 'rediscoverTalent', paramName: 'jobId' },
      { method: 'getTelegramApplyLink', paramName: 'jobId' },
      { method: 'getCandidateDossier', paramName: 'applicationId' },
      { method: 'getCandidateTraces', paramName: 'applicationId' },
      { method: 'getCandidateCvPreview', paramName: 'applicationId' },
      { method: 'overrideCandidateCriterion', paramName: 'applicationId' },
      { method: 'getCandidateInterviewGuide', paramName: 'applicationId' },
      { method: 'listCandidateScorecards', paramName: 'applicationId' },
      { method: 'upsertCandidateScorecard', paramName: 'applicationId' },
      { method: 'generateOfferLetterPdf', paramName: 'applicationId' },
      { method: 'requestBlindUnmask', paramName: 'applicationId' },
      { method: 'deleteSkillGraphEdge', paramName: 'edgeId' },
    ];

    for (const { method, paramName } of flagshipUuidRoutes) {
      const routeArgs = Reflect.getMetadata(
        ROUTE_ARGS_METADATA,
        RecruitmentController,
        method,
      ) as Record<string, { data?: string; pipes?: unknown[] }> | undefined;
      const paramEntry = Object.values(routeArgs ?? {}).find(
        (entry) => entry.data === paramName,
      );
      expect(paramEntry, `${String(method)} must bind :${paramName}`).toBeDefined();
      const strictPipe = (paramEntry?.pipes ?? []).find(
        (p): p is StrictUuidPipe => p instanceof StrictUuidPipe,
      );
      expect(
        strictPipe,
        `${String(method)} must bind StrictUuidPipe on :${paramName}`,
      ).toBeInstanceOf(StrictUuidPipe);
    }

    const orchestrator = {
      batchUploadCandidates: vi.fn(async () => ({
        jobId: '11111111-1111-1111-1111-111111111111',
        totalFiles: 1,
        succeeded: 1,
        failed: 0,
        asyncMode: false,
        results: [],
      })),
      getCandidateDossier: vi.fn(async () => ({
        applicationId: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
        blindMode: true,
      })),
      getCandidateTraces: vi.fn(async () => ({
        applicationId: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
        traces: [],
      })),
      getCandidateCvPreview: vi.fn(async () => ({
        applicationId: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
        presignedDownloadUrl: null,
      })),
      overrideCandidateCriterion: vi.fn(async () => ({ verdicts: [] })),
      getCandidateInterviewGuide: vi.fn(async () => ({ guide: { cards: [] } })),
      listCandidateScorecards: vi.fn(async () => ({ blindCalibrationActive: true })),
      upsertCandidateScorecard: vi.fn(async () => ({ blindCalibrationActive: false })),
      compareJobCandidates: vi.fn(async () => ({ candidates: [] })),
      simulateJobRubric: vi.fn(async () => ({ processingMs: 2 })),
      rescoreJobCandidates: vi.fn(async () => ({ mode: 'SYNC_SAFE', rescoredCount: 2 })),
      rediscoverTalentForJob: vi.fn(async () => ({ candidates: [] })),
      naturalLanguageSearch: vi.fn(async () => ({ totalMatches: 0, candidates: [] })),
      simulateOfferCost: vi.fn(async () => ({ grossUsd: '850.00' })),
      generateOfferLetterPdf: vi.fn(async () => ({ sha256: 'abc' })),
      requestBlindUnmaskLease: vi.fn(async () => ({ grantedScope: 'recruitment:pii:unmask' })),
      getTelegramApplyLink: vi.fn(async () => ({ deepLinkUrl: 'https://t.me/nexhr_bot?start=apply_123' })),
      listSkillGraph: vi.fn(async () => ({ curatedCount: 159, curatedSkills: [], customEdges: [] })),
      upsertSkillGraphEdge: vi.fn(async () => ({ edgeId: 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee' })),
      deleteSkillGraphEdge: vi.fn(async () => ({ deleted: true, edgeId: 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee' })),
    } as unknown as RecruitmentIntelligenceOrchestratorService;

    const controller = new RecruitmentController(
      {} as RecruitmentService,
      undefined,
      orchestrator,
    );
    const tenantId = '22222222-2222-2222-2222-222222222222';
    const jobId = '11111111-1111-1111-1111-111111111111';
    const appId = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
    const edgeId = 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee';
    const user = { userId: 'u-hr-1', tenantId } as never;

    // Fail-closed BR-22 blind gates on dossier, cv preview, compare, rediscover, nl-search
    for (const call of [
      () => controller.getCandidateDossier(tenantId, user, appId, { blindMode: false }, { rbacContext: { hasPiiUnmask: false } }),
      () => controller.getCandidateCvPreview(tenantId, user, appId, { blindMode: false }, { rbacContext: { hasPiiUnmask: false } }),
      () => controller.compareCandidates(tenantId, user, jobId, { applicationIds: [appId, edgeId], blindMode: false }, { rbacContext: { hasPiiUnmask: false } }),
      () => controller.rediscoverTalent(tenantId, user, jobId, { blindMode: false }, { rbacContext: { hasPiiUnmask: false } }),
      () => controller.naturalLanguageSearch(tenantId, user, { query: 'HR', blindMode: false }, { rbacContext: { hasPiiUnmask: false } }),
    ]) {
      await expect(call()).rejects.toBeInstanceOf(ForbiddenException);
    }

    // Happy-path delegations across all flagship routes
    await controller.batchUploadCandidates(tenantId, user, jobId, [], {});
    await controller.getCandidateDossier(tenantId, user, appId, {}, { rbacContext: { hasPiiUnmask: false } });
    await controller.getCandidateTraces(tenantId, appId);
    await controller.getCandidateCvPreview(tenantId, user, appId, { blindMode: false }, { rbacContext: { hasPiiUnmask: true } });
    await controller.overrideCandidateCriterion(tenantId, user, appId, 'skill:nssf', { verdict: 'MEETS', reason: 'Verified' });
    await controller.getCandidateInterviewGuide(tenantId, appId, {});
    await controller.listCandidateScorecards(tenantId, user, appId);
    await controller.upsertCandidateScorecard(tenantId, user, appId, { criteriaRatingsJson: { tech: 4.5 }, overallRating: 4.5, recommendation: 'HIRE' });
    await controller.compareCandidates(tenantId, user, jobId, { applicationIds: [appId, edgeId] });
    await controller.simulateRubric(tenantId, jobId, { detWeight: 0.5, bm25Weight: 0.3, semanticWeight: 0.2 });
    await controller.rescoreJob(tenantId, user, jobId, { asyncMode: false });
    await controller.rediscoverTalent(tenantId, user, jobId, { topK: 5 });
    await controller.naturalLanguageSearch(tenantId, user, { query: 'Workshop supervisor 3+ years' });
    await controller.simulateOfferCost(tenantId, { baseSalary: 850, contractType: 'UDC' });
    await controller.generateOfferLetterPdf(tenantId, user, appId, { contractType: 'UDC', baseSalaryUsd: 850, startDate: '2026-07-01' });
    await controller.requestBlindUnmask(tenantId, user, appId, { reason: 'Panel interview' });
    await controller.getTelegramApplyLink(tenantId, jobId, {});
    await controller.listSkillGraph(tenantId, {});
    await controller.upsertSkillGraphEdge(tenantId, user, { sourceSkill: 'nestjs', targetSkill: 'typescript', relationType: 'IMPLIES' });
    await controller.deleteSkillGraphEdge(tenantId, user, edgeId);

    expect(orchestrator.batchUploadCandidates).toHaveBeenCalledTimes(1);
    expect(orchestrator.getCandidateDossier).toHaveBeenCalledTimes(1);
    expect(orchestrator.getCandidateTraces).toHaveBeenCalledTimes(1);
    expect(orchestrator.getCandidateCvPreview).toHaveBeenCalledWith(tenantId, appId, { blindMode: false, hasPiiUnmask: true });
    expect(orchestrator.overrideCandidateCriterion).toHaveBeenCalledTimes(1);
    expect(orchestrator.getCandidateInterviewGuide).toHaveBeenCalledTimes(1);
    expect(orchestrator.listCandidateScorecards).toHaveBeenCalledTimes(1);
    expect(orchestrator.upsertCandidateScorecard).toHaveBeenCalledTimes(1);
    expect(orchestrator.compareJobCandidates).toHaveBeenCalledTimes(1);
    expect(orchestrator.simulateJobRubric).toHaveBeenCalledTimes(1);
    expect(orchestrator.rescoreJobCandidates).toHaveBeenCalledTimes(1);
    expect(orchestrator.rediscoverTalentForJob).toHaveBeenCalledTimes(1);
    expect(orchestrator.naturalLanguageSearch).toHaveBeenCalledTimes(1);
    expect(orchestrator.simulateOfferCost).toHaveBeenCalledTimes(1);
    expect(orchestrator.generateOfferLetterPdf).toHaveBeenCalledTimes(1);
    expect(orchestrator.requestBlindUnmaskLease).toHaveBeenCalledTimes(1);
    expect(orchestrator.getTelegramApplyLink).toHaveBeenCalledTimes(1);
    expect(orchestrator.listSkillGraph).toHaveBeenCalledTimes(1);
    expect(orchestrator.upsertSkillGraphEdge).toHaveBeenCalledTimes(1);
    expect(orchestrator.deleteSkillGraphEdge).toHaveBeenCalledWith(tenantId, 'u-hr-1', edgeId);
  });

  it('DEF-M11-003 & DEF-M07-002: marks bulkTransitionCandidateStages and upsertCandidateScorecard Sensitive and streams CV/offer downloads safely', async () => {
    const bulkMeta = Reflect.getMetadata(
      REQUIRE_PERMISSION_KEY,
      RecruitmentController.prototype.bulkTransitionCandidateStages,
    ) as { target: string; scope: string; sensitivity?: string };
    const scorecardMeta = Reflect.getMetadata(
      REQUIRE_PERMISSION_KEY,
      RecruitmentController.prototype.upsertCandidateScorecard,
    ) as { target: string; scope: string; sensitivity?: string };
    expect(bulkMeta).toEqual({
      target: 'recruitment:candidates:write',
      scope: 'TENANT',
      sensitivity: 'Sensitive',
    });
    expect(scorecardMeta).toEqual({
      target: 'recruitment:candidates:write',
      scope: 'TENANT',
      sensitivity: 'Sensitive',
    });

    const fakePdf = Buffer.from('%PDF-1.4\n%offer', 'utf8');
    const orchestrator = {
      downloadCandidateCv: vi.fn().mockResolvedValue({
        buffer: fakePdf,
        fileName: 'candidate-cv.pdf',
        mimeType: 'application/pdf',
      }),
      downloadOfferLetterPdf: vi.fn().mockResolvedValue({
        buffer: fakePdf,
        fileName: 'nexhr-offer-letter-11111111.pdf',
        mimeType: 'application/pdf',
      }),
    };
    const controller = new RecruitmentController(
      {} as RecruitmentService,
      undefined,
      orchestrator as unknown as RecruitmentIntelligenceOrchestratorService,
    );

    const makeRes = () => {
      const headers = new Map<string, string>();
      let statusCode = 0;
      let sent: Buffer | undefined;
      return {
        headers,
        get statusCode() {
          return statusCode;
        },
        get sent() {
          return sent;
        },
        res: {
          setHeader: (name: string, value: string) => headers.set(name, value),
          status: (code: number) => {
            statusCode = code;
            return {
              send: (body: Buffer) => {
                sent = body;
              },
            };
          },
        },
      };
    };

    const cvRes = makeRes();
    await controller.downloadCandidateCv(
      'tenant-jl-001',
      { userId: 'u-hr-1', tenantId: 'tenant-jl-001' } as never,
      '11111111-1111-4111-8111-111111111111',
      { blindMode: false },
      cvRes.res,
      { rbacContext: { hasPiiUnmask: true } },
    );
    expect(cvRes.statusCode).toBe(200);
    expect(cvRes.headers.get('Content-Type')).toBe('application/pdf');
    expect(cvRes.headers.get('Content-Disposition')).toBe(
      'attachment; filename="candidate-cv.pdf"',
    );
    expect(cvRes.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(cvRes.headers.get('Cache-Control')).toBe('private, no-store');
    expect(cvRes.sent?.equals(fakePdf)).toBe(true);

    const offerRes = makeRes();
    await controller.downloadOfferLetterPdf(
      'tenant-jl-001',
      '11111111-1111-4111-8111-111111111111',
      offerRes.res,
    );
    expect(offerRes.statusCode).toBe(200);
    expect(offerRes.headers.get('Content-Type')).toBe('application/pdf');
    expect(offerRes.headers.get('Content-Disposition')).toBe(
      'attachment; filename="nexhr-offer-letter-11111111.pdf"',
    );
    expect(offerRes.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(offerRes.headers.get('Cache-Control')).toBe('private, no-store');
    expect(offerRes.sent?.equals(fakePdf)).toBe(true);
  });
});
