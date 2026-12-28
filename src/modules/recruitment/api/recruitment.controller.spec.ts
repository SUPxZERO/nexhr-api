import 'reflect-metadata';
import { ForbiddenException, HttpStatus } from '@nestjs/common';
import { HTTP_CODE_METADATA } from '@nestjs/common/constants';
import { describe, expect, it, vi } from 'vitest';
import { REQUIRE_PERMISSION_KEY } from '../../../common/decorators';
import type { DynamicRbacEngineService } from '../../auth-iam/services/sub-modules/dynamic-rbac-engine.service';
import type { RecruitmentService } from '../services/recruitment.service';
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
        { blindMode: 'false' } as RecruitmentDtos.ListCandidatesQueryDto,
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
    });
    expect(Reflect.getMetadata(REQUIRE_PERMISSION_KEY, proto.getJobWithRubric)).toEqual({
      target: 'recruitment:jobs:read',
      scope: 'TENANT',
    });
    expect(Reflect.getMetadata(REQUIRE_PERMISSION_KEY, proto.updateJob)).toEqual({
      target: 'recruitment:jobs:write',
      scope: 'TENANT',
    });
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
      target: 'recruitment:candidates:write',
      scope: 'TENANT',
    });
    expect(
      Reflect.getMetadata(REQUIRE_PERMISSION_KEY, proto.convertCandidateToEmployee),
    ).toEqual({
      target: 'recruitment:candidates:write',
      scope: 'TENANT',
      sensitivity: 'Sensitive',
    });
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

    for (const [exportName, exportedVal] of Object.entries(RecruitmentDtos)) {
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
});
