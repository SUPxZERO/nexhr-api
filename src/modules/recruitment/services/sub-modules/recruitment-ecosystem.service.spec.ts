import { EventEmitter2 } from '@nestjs/event-emitter';
import { createHash } from 'node:crypto';
import {
  BadRequestException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { createUnitOfWork } from '../../../../common/types/unit-of-work';
import { ApprovalRegistryService } from '../../../../core/approvals';
import type { R2StorageService } from '../../../../core/storage/r2-storage.service';
import type { TypstTemplateCompilerService } from '../../../../core/typst';
import type { HolidayCalendarClashService } from '../../../attendance-leave/services/sub-modules/holiday-calendar-clash.service';
import type { BreakGlassJitService } from '../../../auth-iam/services/sub-modules/break-glass-jit.service';
import type { DocumentTemplateService } from '../../../dynamic-config-audit/services/sub-modules/document-template.service';
import { IntegrationsService } from '../../../integrations/services/integrations.service';
import type { IIntegrationsRepository } from '../../../integrations/data-access/interfaces/integrations.repository.interface';
import { BiometricProtocolAdapterService } from '../../../integrations/services/sub-modules/biometric-protocol-adapter.service';
import { ResilienceEgressFirewallService } from '../../../integrations/services/sub-modules/resilience-egress-firewall.service';
import { SmsEmailWebhookAdapterService } from '../../../integrations/services/sub-modules/sms-email-webhook-adapter.service';
import { TelegramBotReportingService } from '../../../integrations/services/sub-modules/telegram-bot-reporting.service';
import {
  INTEGRATIONS_TELEGRAM_CV_RECEIVED_EVENT,
  TelegramSelfLinkService,
} from '../../../integrations/services/sub-modules/telegram-self-link.service';
import type { IRecruitmentRepository } from '../../data-access/interfaces/recruitment.repository.interface';
import {
  RECRUITMENT_CANDIDATE_CONVERTED_EVENT,
  RecruitmentApprovalExecutorsService,
  RecruitmentEcosystemService,
  type RecruitmentApprovalDelegate,
} from './recruitment-ecosystem.service';

const TENANT_ID = '11111111-1111-4111-8111-111111111111';
const JOB_ID = '22222222-2222-4222-8222-222222222222';
const APP_ID = 'abcdef12-3333-4333-8333-333333333333';
const EMP_ID = '44444444-4444-4444-8444-444444444444';
const CONTRACT_ID = '55555555-5555-4555-8555-555555555555';
const BRANCH_ID = '66666666-6666-4666-8666-666666666666';
const DEPT_ID = '77777777-7777-4777-8777-777777777777';
const USER_ID = '88888888-8888-4888-8888-888888888888';
const APPROVER_ID = '99999999-9999-4999-8999-999999999999';

describe('RecruitmentApprovalExecutorsService & RecruitmentEcosystemService', () => {
  it('registers all 3 Pattern B Recruitment MutationExecutors and commits approved job/stage/convert actions without PII leakage', async () => {
    const registry = new ApprovalRegistryService();
    const mockRepo: Partial<IRecruitmentRepository> = {
      findJobWithRubric: vi.fn().mockResolvedValue({
        jobId: JOB_ID,
        tenantId: TENANT_ID,
        departmentId: DEPT_ID,
        snapshotId: 'snap-1',
        defaultRoleId: null,
        jobTitle: 'CNC Operator',
        requiredSkills: ['cnc', 'safety compliance'],
        rubricWeights: { detWeight: 0.45, bm25Weight: 0.3, semanticWeight: 0.25 },
        headcount: 2,
        status: 'OPEN',
        createdAt: new Date(),
        updatedAt: new Date(),
      }),
      findCandidateById: vi.fn().mockResolvedValue({
        applicationId: APP_ID,
        tenantId: TENANT_ID,
        jobId: JOB_ID,
        candidatePiiEnc: 'v2:SECRET_ENCRYPTED_PII',
        sourceChannel: 'TELEGRAM_BOT',
        cvObjectKey: `tenants/${TENANT_ID}/recruitment/${JOB_ID}/cv.pdf`,
        detScore: 88,
        bm25Score: 76,
        semanticScore: 82,
        compositeScore: 83.4,
        rankTier: 'A',
        knockoutPassed: true,
        stage: 'INTERVIEW',
        convertedEmployeeId: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      }),
    };

    const delegate: RecruitmentApprovalDelegate = {
      updateJob: vi.fn().mockResolvedValue({
        jobId: JOB_ID,
        jobTitle: 'Senior CNC Operator',
        status: 'OPEN',
        headcount: 5,
      }),
      transitionCandidateStage: vi.fn().mockResolvedValue({
        applicationId: APP_ID,
        fromStage: 'INTERVIEW',
        toStage: 'OFFER',
      }),
      convertCandidateToEmployee: vi.fn().mockResolvedValue({
        applicationId: APP_ID,
        employeeId: EMP_ID,
        employeeCode: 'JL-0099',
        contractId: CONTRACT_ID,
        contractType: 'UDC',
        jobStatus: 'OPEN',
        jobAutoClosed: false,
      }),
    };

    const service = new RecruitmentApprovalExecutorsService(
      registry,
      mockRepo as IRecruitmentRepository,
      delegate,
    );
    service.onModuleInit();

    const jobExec = registry.getMutationExecutor('recruitment.jobs.write');
    const stageExec = registry.getMutationExecutor(
      'recruitment.candidates.stage-update',
    );
    const convertExec = registry.getMutationExecutor(
      'recruitment.candidates.convert-to-employee',
    );
    expect(jobExec).toBeDefined();
    expect(stageExec).toBeDefined();
    expect(convertExec).toBeDefined();

    const uow = createUnitOfWork(TENANT_ID, {});

    // Blind snapshot NEVER includes candidatePiiEnc
    const candSnap = await stageExec!.loadBeforeSnapshot(uow, TENANT_ID, APP_ID);
    expect(candSnap.snapshot).toMatchObject({
      anonymizedCode: 'ANON-ABCDEF12',
      stage: 'INTERVIEW',
      rankTier: 'A',
    });
    expect(candSnap.snapshot).not.toHaveProperty('candidatePiiEnc');

    const jobResult = await jobExec!.execute(uow, TENANT_ID, {
      entityId: JOB_ID,
      payload: { jobTitle: 'Senior CNC Operator', headcount: 5 },
      actorUserId: USER_ID,
      approverUserId: APPROVER_ID,
      changeRequestId: 'cr-1',
    });
    expect(jobResult.entityId).toBe(JOB_ID);
    expect(delegate.updateJob).toHaveBeenCalledTimes(1);

    const stageResult = await stageExec!.execute(uow, TENANT_ID, {
      entityId: APP_ID,
      payload: { toStage: 'OFFER', reason: 'Strong technical round' },
      actorUserId: USER_ID,
      approverUserId: APPROVER_ID,
      changeRequestId: 'cr-2',
    });
    expect(stageResult.summary).toMatchObject({
      anonymizedCode: 'ANON-ABCDEF12',
      toStage: 'OFFER',
    });

    const convResult = await convertExec!.execute(uow, TENANT_ID, {
      entityId: APP_ID,
      payload: {
        employeeCode: 'JL-0099',
        baseSalary: 650,
        nationalId: '010203040',
      },
      actorUserId: USER_ID,
      approverUserId: APPROVER_ID,
      changeRequestId: 'cr-3',
    });
    expect(convResult.entityId).toBe(EMP_ID);
    expect(convResult.summary).not.toHaveProperty('baseSalary');
    expect(convResult.summary).not.toHaveProperty('nationalId');
  });

  it('requests a clamped time-boxed Break-Glass JIT lease for recruitment:pii:unmask', async () => {
    const expiresAt = new Date(Date.now() + 120 * 60_000);
    const requestEmergencyLease = vi.fn().mockResolvedValue({
      leaseId: 'lease-1',
      tenantId: TENANT_ID,
      requesterUserId: USER_ID,
      approverUserId: null,
      reason: 'Interview verification',
      ttlMinutes: 120,
      grantedScopes: ['recruitment:pii:unmask'],
      status: 'PENDING_APPROVAL',
      expiresAt,
      createdAt: new Date(),
    });

    const ecosystem = new RecruitmentEcosystemService({
      requestEmergencyLease,
    } as unknown as BreakGlassJitService);

    // TTL above 120 gets clamped to 120
    const res = await ecosystem.requestTimeBoxedBlindUnmask({
      tenantId: TENANT_ID,
      requesterUserId: USER_ID,
      jobId: JOB_ID,
      applicationId: APP_ID,
      reason: 'Need phone number to schedule final on-site workshop test',
      ttlMinutes: 240,
    });

    expect(res.grantedScope).toBe('recruitment:pii:unmask');
    expect(res.ttlMinutes).toBe(120);
    expect(requestEmergencyLease).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: TENANT_ID,
        requesterUserId: USER_ID,
        ttlMinutes: 120,
        grantedScopes: ['recruitment:pii:unmask'],
      }),
    );

    // TTL below 15 gets clamped up to 15
    const shortRes = await ecosystem.requestTimeBoxedBlindUnmask({
      tenantId: TENANT_ID,
      requesterUserId: USER_ID,
      reason: 'Quick identity verification for offer letter review',
      ttlMinutes: 5,
    });
    expect(shortRes.ttlMinutes).toBe(15);

    // Short reason rejected
    await expect(
      ecosystem.requestTimeBoxedBlindUnmask({
        tenantId: TENANT_ID,
        requesterUserId: USER_ID,
        reason: 'too short',
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('compiles Khmer/EN Offer Letter & FDC/UDC Contract PDFs and stores them in tenant-isolated R2 with SHA-256', async () => {
    const fakePdf = Buffer.from('%PDF-1.4\nNEXHR OFFER PDF CONTENT\n%%EOF');
    const previewTemplatePdf = vi.fn().mockResolvedValue({
      buffer: fakePdf,
      renderer: 'typst' as const,
      contentType: 'application/pdf' as const,
      byteLength: fakePdf.byteLength,
      filename: 'nexhr-offer_letter-sample.pdf',
    });
    const putObject = vi.fn().mockResolvedValue({
      key: `tenants/${TENANT_ID}/recruitment/${JOB_ID}/offers/${APP_ID}.pdf`,
      storage: 'r2',
      size: fakePdf.byteLength,
      contentType: 'application/pdf',
    });
    const getPresignedDownloadUrl = vi
      .fn()
      .mockResolvedValue('https://r2.nexhr.example/signed-offer.pdf');

    const ecosystem = new RecruitmentEcosystemService(
      undefined,
      { previewTemplatePdf } as unknown as DocumentTemplateService,
      undefined as unknown as TypstTemplateCompilerService,
      { putObject, getPresignedDownloadUrl } as unknown as R2StorageService,
    );

    const offerRes = await ecosystem.compileAndStoreOfferLetterPdf({
      tenantId: TENANT_ID,
      jobId: JOB_ID,
      applicationId: APP_ID,
      candidateFullNameEn: 'Sok Chantha',
      candidateFullNameKh: 'សុខ ចាន់ថា',
      positionTitle: 'Production Supervisor',
      branchName: 'JL Enterprise PP',
      contractType: 'UDC',
      baseSalaryUsd: 650,
      startDate: '2026-06-01',
    });

    expect(offerRes.docType).toBe('OFFER_LETTER');
    expect(offerRes.objectKey).toBe(
      `tenants/${TENANT_ID}/recruitment/${JOB_ID}/offers/${APP_ID}.pdf`,
    );
    expect(offerRes.sha256).toBe(
      createHash('sha256').update(fakePdf).digest('hex'),
    );
    expect(offerRes.downloadUrl).toBe('https://r2.nexhr.example/signed-offer.pdf');
    expect(previewTemplatePdf).toHaveBeenCalledWith(
      TENANT_ID,
      'OFFER_LETTER',
      expect.objectContaining({
        sampleContext: expect.objectContaining({
          contract: expect.objectContaining({
            type: 'UDC',
            baseSalaryUsd: '$650.00',
          }),
        }),
      }),
    );
    expect(putObject).toHaveBeenCalledWith(
      offerRes.objectKey,
      fakePdf,
      'application/pdf',
      TENANT_ID,
    );

    const contractRes = await ecosystem.compileAndStoreEmploymentContractPdf({
      tenantId: TENANT_ID,
      employeeId: EMP_ID,
      employeeCode: 'JL-0099',
      contractId: CONTRACT_ID,
      fullNameEn: 'Sok Chantha',
      fullNameKh: 'សុខ ចាន់ថា',
      positionTitle: 'Production Supervisor',
      contractType: 'FDC',
      baseSalaryUsd: 650,
      validFrom: '2026-06-01',
      validTo: '2027-05-31',
    });

    expect(contractRes.docType).toBe('CONTRACT_FDC');
    expect(contractRes.objectKey).toBe(
      `tenants/${TENANT_ID}/core-hr/${EMP_ID}/contracts/${CONTRACT_ID}-fdc.pdf`,
    );
  });

  it('simulates live Cambodian statutory offer costs (GDT ToS, NSSF, Prakas 443 UDC vs Art. 73 FDC 5% + Art. 67 cap)', async () => {
    const getEffectiveNbcRate = vi.fn().mockResolvedValue({
      effectiveDate: '2026-06-01',
      usdToKhr: '4100',
      source: 'NBC_DAILY_FX',
    });

    const ecosystem = new RecruitmentEcosystemService(
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      { getEffectiveNbcRate } as unknown as IntegrationsService,
    );

    // 1. UDC $650 USD resident with 2 dependents
    const udc = await ecosystem.simulateCambodianOfferCost(TENANT_ID, {
      baseSalary: 650,
      salaryCurrency: 'USD',
      contractType: 'UDC',
      residencyStatus: 'RESIDENT',
      dependentsCount: 2,
      effectiveDate: '2026-06-01',
    });

    expect(udc.nbcRateSource).toBe('NBC_PUBLISHED');
    expect(udc.grossKhr).toBe('2665000');
    expect(Number(udc.employeeNssfKhr)).toBeGreaterThan(0);
    expect(Number(udc.employerNssfKhr)).toBeGreaterThan(0);
    expect(Number(udc.gdtTaxOnSalaryKhr)).toBeGreaterThan(0);
    expect(Number(udc.prakas443SeniorityAccrualKhr)).toBeGreaterThan(0);
    expect(udc.art73SeveranceAccrualKhr).toBe('0');
    expect(Number(udc.candidateNetTakeHomeKhr)).toBeLessThan(Number(udc.grossKhr));
    expect(Number(udc.totalTrueEmployerCostKhr)).toBeGreaterThan(Number(udc.grossKhr));
    expect(udc.fdcCompliance.compliant).toBe(true);

    // 2. FDC 24-month cap violation check (Art. 67 >= 24 months)
    const fdcViolation = await ecosystem.simulateCambodianOfferCost(TENANT_ID, {
      baseSalary: 500,
      contractType: 'FDC',
      validFrom: '2026-01-01',
      validTo: '2027-12-31',
      effectiveDate: '2026-06-01',
    });
    expect(fdcViolation.prakas443SeniorityAccrualKhr).toBe('0');
    expect(Number(fdcViolation.art73SeveranceAccrualKhr)).toBe(102500); // 5% of 2,050,000 KHR
    expect(fdcViolation.fdcCompliance.isFdc).toBe(true);
    expect(fdcViolation.fdcCompliance.durationMonths).toBe(24);
    expect(fdcViolation.fdcCompliance.compliant).toBe(false);
    expect(fdcViolation.fdcCompliance.warningEn).toContain('Art. 67');

    // 3. Explicit nbcRateOverride works even without IntegrationsService
    const ecosystemNoIntegrations = new RecruitmentEcosystemService();
    const overrideRes = await ecosystemNoIntegrations.simulateCambodianOfferCost(
      TENANT_ID,
      {
        baseSalary: 500,
        salaryCurrency: 'USD',
        contractType: 'UDC',
        effectiveDate: '2026-06-01',
        nbcRateOverride: '4080',
      },
    );
    expect(overrideRes.nbcRateSource).toBe('OVERRIDE');
    expect(overrideRes.nbcRate).toBe('4080.00');
    expect(overrideRes.grossKhr).toBe('2040000');

    // 4. Fail-closed 422 NBC_FX_RATE_MISSING when no IntegrationsService and no override (INV-02)
    await expect(
      ecosystemNoIntegrations.simulateCambodianOfferCost(TENANT_ID, {
        baseSalary: 500,
        salaryCurrency: 'USD',
        contractType: 'UDC',
        effectiveDate: '2026-06-01',
      }),
    ).rejects.toSatisfy((err: unknown) => {
      expect(err).toBeInstanceOf(UnprocessableEntityException);
      const response = (err as UnprocessableEntityException).getResponse() as Record<
        string,
        unknown
      >;
      expect(response.code).toBe('NBC_FX_RATE_MISSING');
      return true;
    });

    // 5. Fail-closed 422 NBC_FX_RATE_MISSING when tenant NBC FX rate lookup fails/missing
    const failingNbcService = new RecruitmentEcosystemService(
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      {
        getEffectiveNbcRate: vi
          .fn()
          .mockRejectedValue(new UnprocessableEntityException('No NBC rate')),
      } as unknown as IntegrationsService,
    );
    await expect(
      failingNbcService.simulateCambodianOfferCost(TENANT_ID, {
        baseSalary: 500,
        salaryCurrency: 'USD',
        contractType: 'UDC',
        effectiveDate: '2026-06-01',
      }),
    ).rejects.toSatisfy((err: unknown) => {
      expect(err).toBeInstanceOf(UnprocessableEntityException);
      const response = (err as UnprocessableEntityException).getResponse() as Record<
        string,
        unknown
      >;
      expect(response.code).toBe('NBC_FX_RATE_MISSING');
      return true;
    });
  });

  it('suggests holiday-safe Phnom Penh interview slots skipping Cambodia public holidays & Sundays', async () => {
    const mockHolidayService = {
      getTenantHolidayCalendar: vi.fn().mockResolvedValue([
        {
          holidayId: 'h-1',
          tenantId: TENANT_ID,
          branchId: null,
          officialKhDate: new Date('2026-04-14T00:00:00.000Z'),
          observedDate: new Date('2026-04-14T00:00:00.000Z'),
          holidayNameEn: 'Khmer New Year Day 1',
          holidayNameKh: 'ពិធីបុណ្យចូលឆ្នាំថ្មីប្រពៃណីជាតិ ថ្ងៃទី១',
          calendarMode: 'FOLLOW',
          clashRules: {},
          year: 2026,
        },
      ]),
      resolveClash: vi.fn().mockReturnValue({
        clashCase: 'WEEKDAY_NORMAL',
        originalDate: new Date('2026-04-14T00:00:00.000Z'),
        observedDate: new Date('2026-04-14T00:00:00.000Z'),
        compensationAction: 'NONE',
      }),
    };

    const ecosystem = new RecruitmentEcosystemService(
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      mockHolidayService as unknown as HolidayCalendarClashService,
    );

    // 2026-04-12 is Sunday, 2026-04-13 is Monday (open), 2026-04-14 is KNY holiday
    const result = await ecosystem.suggestHolidaySafeInterviewSlots(TENANT_ID, {
      startDate: '2026-04-12',
      daysAhead: 3,
      slotHoursPhnomPenh: [9, 14],
    });

    expect(result.skippedDays).toHaveLength(2);
    expect(result.skippedDays[0]).toMatchObject({
      date: '2026-04-12',
      reason: 'WEEKEND_REST_DAY',
    });
    expect(result.skippedDays[1]).toMatchObject({
      date: '2026-04-14',
      reason: 'CAMBODIA_PUBLIC_HOLIDAY',
      holidayNameEn: 'Khmer New Year Day 1',
    });
    expect(result.skippedDays[1].warningKh).toContain('ពិធីបុណ្យចូលឆ្នាំថ្មី');
    expect(result.slots).toHaveLength(2);
    expect(result.slots[0]).toMatchObject({
      date: '2026-04-13',
      startTimeLocal: '09:00',
      timezone: 'Asia/Phnom_Penh',
    });
  });

  it('builds Telegram apply deep link and enqueues blind-safe Tier-A HR alert without PII', async () => {
    const logDeliveryAttempt = vi.fn().mockResolvedValue({
      attemptId: 'outbox-1',
      tenantId: TENANT_ID,
      channel: 'TELEGRAM',
      recipient: '-100123456789',
      status: 'PENDING',
      retryCount: 0,
      lastError: null,
      updatedAt: new Date(),
    });
    const getTelegramGroupConfig = vi.fn().mockResolvedValue({
      configId: 'cfg-1',
      tenantId: TENANT_ID,
      botUsername: 'nexhr_jl_bot',
      hrGroupChatId: '-100123456789',
      isEnabled: true,
      updatedAt: new Date(),
      botTokenMasked: '1234...5678',
    });
    const queueAdd = vi.fn().mockResolvedValue({ id: 'job-1' });

    const ecosystem = new RecruitmentEcosystemService(
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      {
        getTelegramGroupConfig,
        logDeliveryAttempt,
      } as unknown as IntegrationsService,
      new TelegramBotReportingService(),
      undefined,
      { add: queueAdd },
    );

    const link = ecosystem.buildTelegramApplyLink('@nexhr_jl_bot', 'JL WS 01');
    expect(link.deepLinkUrl).toBe(
      'https://t.me/nexhr_jl_bot?start=apply_JL-WS-01',
    );
    expect(link.startPayload).toBe('apply_JL-WS-01');

    const alert = await ecosystem.enqueueBlindTierAAlert({
      tenantId: TENANT_ID,
      jobId: JOB_ID,
      jobTitle: 'Workshop Supervisor',
      applicationId: APP_ID,
      compositeScore: 91.2,
      rankTier: 'A',
      matchedSkillsCount: 5,
      requiredSkillsCount: 5,
      sourceChannel: 'TELEGRAM_BOT',
    });

    expect(alert.queued).toBe(true);
    expect(alert.dispatched).toBe(true);
    expect(alert.anonymizedCode).toBe('ANON-ABCDEF12');
    expect(alert.messagePreview).toContain('ANON-ABCDEF12');
    expect(alert.messagePreview).toContain('PII Masked (BR-22)');
    expect(logDeliveryAttempt).toHaveBeenCalledWith(
      expect.objectContaining({
        messageType: 'RECRUITMENT_TIER_A_ALERT',
        recipient: '-100123456789',
      }),
    );
    expect(queueAdd).toHaveBeenCalledWith('notifications-dispatch', {
      tenantId: TENANT_ID,
      outboxId: 'outbox-1',
      batchSize: 1,
    });
  });

  it('wires EventEmitter2 end-to-end: Telegram /start apply_<jobCode> + CV attachment emits event AND recruitment.candidate.converted auto-enrolls on active branch biometric devices', async () => {
    const emitter = new EventEmitter2();
    const receivedCvEvents: unknown[] = [];
    emitter.on(INTEGRATIONS_TELEGRAM_CV_RECEIVED_EVENT, (payload) => {
      receivedCvEvents.push(payload);
    });

    const origSecret = process.env.TELEGRAM_WEBHOOK_SECRET;
    process.env.TELEGRAM_WEBHOOK_SECRET = 'test-secret-token-2026';

    try {
      const telegramService = new TelegramSelfLinkService(
        {} as IIntegrationsRepository,
        new TelegramBotReportingService(),
        undefined,
        emitter,
      );

      // Step 1: Candidate taps QR deep link /start apply_JL-CNC-01
      const startRes = await telegramService.handleWebhookUpdate(
        'test-secret-token-2026',
        {
          update_id: 1001,
          message: {
            text: '/start apply_JL-CNC-01',
            chat: { id: 555001, username: 'sok_candidate' },
            from: { id: 555001, username: 'sok_candidate', first_name: 'Sok' },
          },
        },
      );
      expect(startRes.handled).toBe('JOB_APPLY_START');
      expect(startRes.jobCode).toBe('JL-CNC-01');

      // Step 2: Candidate uploads PDF CV -> emits integrations.telegram.cv-received with remembered jobCode
      const cvRes = await telegramService.handleWebhookUpdate(
        'test-secret-token-2026',
        {
          update_id: 1002,
          message: {
            chat: { id: 555001, username: 'sok_candidate' },
            from: { id: 555001, username: 'sok_candidate', first_name: 'Sok' },
            document: {
              file_id: 'BQACAgUAAxkBAAIB2222222222',
              file_unique_id: 'AgAD1234',
              file_name: 'Sok_CV_2026.pdf',
              mime_type: 'application/pdf',
              file_size: 245_000,
            },
          },
        },
      );
      expect(cvRes.handled).toBe('CV_ATTACHMENT_RECEIVED');
      expect(cvRes.jobCode).toBe('JL-CNC-01');
      expect(receivedCvEvents).toHaveLength(1);
      expect(receivedCvEvents[0]).toMatchObject({
        jobCode: 'JL-CNC-01',
        attachmentKind: 'DOCUMENT',
        fileName: 'Sok_CV_2026.pdf',
        telegramApiHost: 'api.telegram.org',
      });
    } finally {
      if (origSecret === undefined) delete process.env.TELEGRAM_WEBHOOK_SECRET;
      else process.env.TELEGRAM_WEBHOOK_SECRET = origSecret;
    }

    // Step 3: Candidate conversion event auto-enrolls on active branch Timmy device
    const createDeviceEnrollment = vi.fn().mockResolvedValue({
      enrollmentId: 'enr-new',
      tenantId: TENANT_ID,
      employeeId: EMP_ID,
      deviceId: 'dev-1',
      enrollId: 43,
      syncState: 'PENDING',
      syncSource: 'RECRUITMENT_AUTO_ONBOARD',
      lastPushedHash: null,
      syncedAt: null,
      graceDeleteAt: null,
      version: 1,
      validFrom: new Date(),
      validTo: null,
    });
    const queueDeviceCommand = vi.fn().mockResolvedValue({
      commandId: 'cmd-1',
      tenantId: TENANT_ID,
      deviceId: 'dev-1',
      cmd: 'SET_USER_INFO',
      payloadRefJson: {},
      dedupeKey: 'dk-1',
      status: 'PENDING',
      attempts: 0,
      lastError: null,
      createdAt: new Date(),
    });

    const mockIntegrationsRepo: Partial<IIntegrationsRepository> = {
      listDevices: vi.fn().mockResolvedValue([
        {
          deviceId: 'dev-1',
          tenantId: TENANT_ID,
          branchId: BRANCH_ID,
          serialNumber: 'TM20-JL-001',
          modelName: 'TM20',
          protocol: 'TIMMY_AIFACE_WS',
          deviceStatus: 'ACTIVE',
          syncMode: 'PUSH_AND_PULL',
          fieldMapProfile: 'TM20',
          hwFingerprint: 'fp-1',
          firmwareVersion: 'v3.2',
          lastSeenIp: null,
          isActive: true,
        },
        {
          deviceId: 'dev-inactive',
          tenantId: TENANT_ID,
          branchId: BRANCH_ID,
          serialNumber: 'TM20-JL-002',
          modelName: 'TM20',
          protocol: 'TIMMY_AIFACE_WS',
          deviceStatus: 'QUARANTINED',
          syncMode: 'PUSH_AND_PULL',
          fieldMapProfile: 'TM20',
          hwFingerprint: null,
          firmwareVersion: 'v3.2',
          lastSeenIp: null,
          isActive: false,
        },
      ]),
      listActiveEnrollmentsForDevice: vi.fn().mockResolvedValue([
        {
          enrollmentId: 'enr-42',
          tenantId: TENANT_ID,
          employeeId: 'other-emp',
          deviceId: 'dev-1',
          enrollId: 42,
          syncSource: 'MANUAL',
          version: 1,
          validFrom: new Date(),
        },
      ]),
      createDeviceEnrollment,
      queueDeviceCommand,
    };

    const integrationsService = new IntegrationsService(
      mockIntegrationsRepo as IIntegrationsRepository,
      new BiometricProtocolAdapterService(),
      new TelegramBotReportingService(),
      new SmsEmailWebhookAdapterService(),
      new ResilienceEgressFirewallService(),
      {} as never,
    );

    const onboardRes = await integrationsService.handleRecruitmentCandidateConverted({
      tenantId: TENANT_ID,
      applicationId: APP_ID,
      jobId: JOB_ID,
      employeeId: EMP_ID,
      employeeCode: 'JL-0099',
      fullNameEn: 'Sok Chantha',
      branchId: BRANCH_ID,
      departmentId: DEPT_ID,
      actorUserId: APPROVER_ID,
    });

    expect(onboardRes.enrolledDevices).toBe(1);
    expect(onboardRes.queuedCommands).toBe(1);
    expect(onboardRes.errors).toEqual([]);
    expect(createDeviceEnrollment).toHaveBeenCalledWith(TENANT_ID, {
      deviceId: 'dev-1',
      employeeId: EMP_ID,
      enrollId: 43,
      syncSource: 'RECRUITMENT_AUTO_ONBOARD',
    });
    expect(queueDeviceCommand).toHaveBeenCalledWith(
      TENANT_ID,
      expect.objectContaining({
        deviceId: 'dev-1',
        cmd: 'SET_USER_INFO',
        payloadRefJson: expect.objectContaining({
          cmd: 'setuserinfo',
          sn: 'TM20-JL-001',
          enrollid: 43,
          name: 'Sok Chantha',
        }),
      }),
    );

    const emitterCheck = vi.fn();
    emitter.on(RECRUITMENT_CANDIDATE_CONVERTED_EVENT, emitterCheck);
    const ecosystem = new RecruitmentEcosystemService(
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      emitter,
    );
    expect(
      ecosystem.emitCandidateConvertedEvent({
        tenantId: TENANT_ID,
        applicationId: APP_ID,
        jobId: JOB_ID,
        employeeId: EMP_ID,
        employeeCode: 'JL-0099',
        fullNameEn: 'Sok Chantha',
        branchId: BRANCH_ID,
      }),
    ).toBe(true);
    expect(emitterCheck).toHaveBeenCalledTimes(1);
  });
});
