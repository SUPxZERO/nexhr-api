import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
  Optional,
  UnprocessableEntityException,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import Decimal from 'decimal.js';
import { createHash } from 'node:crypto';
import type { UnitOfWork } from '../../../../common/types/unit-of-work';
import {
  ApprovalRegistryService,
  sanitizeTelegramApprovalSummary,
  type BeforeSnapshotResult,
  type MutationExecutionContext,
  type MutationExecutionResult,
  type MutationExecutor,
} from '../../../../core/approvals';
import { NOTIFICATIONS_QUEUE } from '../../../../core/queues/queues.tokens';
import { R2StorageService } from '../../../../core/storage/r2-storage.service';
import {
  TypstTemplateCompilerService,
  type DocumentBodyBlock,
  type DocumentLayoutPresetKey,
  type DocumentTemplateTypeKey,
  type MergeTokenContext,
  type TenantBrandSnapshot,
} from '../../../../core/typst';
import { HolidayCalendarClashService } from '../../../attendance-leave/services/sub-modules/holiday-calendar-clash.service';
import type { BreakGlassLeaseRecord } from '../../../auth-iam/data-access/interfaces/auth-rbac.repository.interface';
import { BreakGlassJitService } from '../../../auth-iam/services/sub-modules/break-glass-jit.service';
import { getCambodiaStandardTemplate } from '../../../dynamic-config-audit/services/sub-modules/document-template-defaults.util';
import { DocumentTemplateService } from '../../../dynamic-config-audit/services/sub-modules/document-template.service';
import {
  IntegrationsService,
  type RecruitmentCandidateConvertedEvent,
} from '../../../integrations/services/integrations.service';
import { TelegramBotReportingService } from '../../../integrations/services/sub-modules/telegram-bot-reporting.service';
import {
  INTEGRATIONS_TELEGRAM_CV_RECEIVED_EVENT,
  type TelegramCvReceivedEvent,
} from '../../../integrations/services/sub-modules/telegram-self-link.service';
import {
  DEFAULT_PAY_GROUP_DIVISOR,
  FDC_SEVERANCE_RATE,
  parseStrictIsoCalendarDate,
  roundToNearest100Khr,
} from '../../../payroll-compliance/services/constants/cambodian-statutory.constants';
import { CambodianStatutoryEnginesService } from '../../../payroll-compliance/services/sub-modules/cambodian-statutory-engines.service';
import { StatutoryInheritanceFormulaService } from '../../../payroll-compliance/services/sub-modules/statutory-inheritance-formula.service';
import {
  RECRUITMENT_REPOSITORY,
  type CreateJobInput,
  type IRecruitmentRepository,
  type RecruitmentContractType,
  type RecruitmentJobStatus,
  type RecruitmentRankTier,
  type UpdateJobInput,
} from '../../data-access/interfaces/recruitment.repository.interface';
import { normalizeRubricConfig } from './hybrid-scoring-taxonomy.service';
import {
  JobPipelineBlindScreeningService,
  type AtsStage,
} from './job-pipeline-blind-screening.service';

export const RECRUITMENT_CANDIDATE_CONVERTED_EVENT =
  'recruitment.candidate.converted' as const;
export const RECRUITMENT_APPROVAL_DELEGATE = Symbol.for(
  'NEXHR_RECRUITMENT_APPROVAL_DELEGATE',
);

export {
  INTEGRATIONS_TELEGRAM_CV_RECEIVED_EVENT,
  type RecruitmentCandidateConvertedEvent,
  type TelegramCvReceivedEvent,
};

export const FDC_ART67_MAX_MONTHS = 24;
export const MIN_BLIND_UNMASK_TTL_MINUTES = 15;
export const MAX_BLIND_UNMASK_TTL_MINUTES = 120;
export const DEFAULT_BLIND_UNMASK_TTL_MINUTES = 30;
const PRESIGNED_DOC_TTL_SECONDS = 900; // 15 minutes
const PHNOM_PENH_UTC_OFFSET_HOURS = 7;
const PRAKAS_443_ANNUAL_DAYS = new Decimal('15');
const MONTHS_PER_YEAR = new Decimal('12');
const TELEGRAM_BOT_USERNAME_RE = /^[A-Za-z0-9_]{5,32}$/;
const TELEGRAM_JOB_CODE_RE = /^[A-Za-z0-9_-]{1,48}$/;
const VALID_ATS_STAGES: ReadonlySet<string> = new Set<AtsStage>([
  'APPLIED',
  'SCREENING',
  'SCREENED',
  'SHORTLISTED',
  'INTERVIEW',
  'OFFER',
  'HIRED',
  'REJECTED',
  'WITHDRAWN',
]);

export interface RecruitmentApprovalDelegate {
  createJob?(
    tenantId: string,
    actorUserId: string,
    input: CreateJobInput,
  ): Promise<{ jobId: string; jobTitle: string; status: string; headcount: number }>;
  updateJob?(
    jobId: string,
    tenantId: string,
    actorUserId: string,
    input: UpdateJobInput,
  ): Promise<{ jobId: string; jobTitle: string; status: string; headcount: number }>;
  transitionCandidateStage?(
    applicationId: string,
    tenantId: string,
    actorUserId: string,
    toStage: AtsStage,
    fromStageOverride?: AtsStage,
    reason?: string,
  ): Promise<{ applicationId: string; fromStage: string; toStage: string }>;
  convertCandidateToEmployee?(cmd: Record<string, unknown>): Promise<{
    applicationId: string;
    employeeId: string;
    employeeCode: string;
    contractId: string;
    contractType: string;
    jobStatus: string;
    jobAutoClosed: boolean;
  }>;
}

export interface NotificationsQueuePort {
  add(
    name: string,
    data: { tenantId: string; outboxId?: string; batchSize?: number },
    opts?: Record<string, unknown>,
  ): Promise<unknown>;
}

export interface RequestTimeBoxedBlindUnmaskInput {
  readonly tenantId: string;
  readonly requesterUserId: string;
  readonly reason: string;
  readonly ttlMinutes?: number;
  readonly applicationId?: string;
  readonly jobId?: string;
  readonly approverUserId?: string | null;
}

export interface TimeBoxedBlindUnmaskResult {
  readonly lease: BreakGlassLeaseRecord;
  readonly grantedScope: 'recruitment:pii:unmask';
  readonly ttlMinutes: number;
  readonly expiresAt: Date;
}

export interface CompileOfferLetterPdfInput {
  readonly tenantId: string;
  readonly jobId: string;
  readonly applicationId: string;
  readonly branchId?: string | null;
  readonly candidateFullNameEn: string;
  readonly candidateFullNameKh?: string | null;
  readonly positionTitle: string;
  readonly departmentName?: string | null;
  readonly branchName?: string | null;
  readonly contractType: RecruitmentContractType;
  readonly baseSalaryUsd: number | string;
  readonly salaryCurrency?: string;
  readonly startDate: string;
  readonly validTo?: string | null;
  readonly probationMonths?: number;
  readonly referenceNo?: string;
  readonly issueDate?: string;
  readonly layoutPreset?: DocumentLayoutPresetKey;
  readonly brandOverride?: TenantBrandSnapshot;
  readonly bodyBlocksOverride?: readonly DocumentBodyBlock[];
}

export interface CompileEmploymentContractPdfInput {
  readonly tenantId: string;
  readonly employeeId: string;
  readonly employeeCode: string;
  readonly contractId: string;
  readonly branchId?: string | null;
  readonly fullNameEn: string;
  readonly fullNameKh: string;
  readonly positionTitle: string;
  readonly departmentName?: string | null;
  readonly branchName?: string | null;
  readonly contractType: RecruitmentContractType;
  readonly baseSalaryUsd: number | string;
  readonly salaryCurrency?: string;
  readonly validFrom: string;
  readonly validTo?: string | null;
  readonly hireDate?: string;
  readonly referenceNo?: string;
  readonly layoutPreset?: DocumentLayoutPresetKey;
  readonly brandOverride?: TenantBrandSnapshot;
  readonly bodyBlocksOverride?: readonly DocumentBodyBlock[];
}

export interface StoredRecruitmentPdfResult {
  readonly docType: DocumentTemplateTypeKey;
  readonly objectKey: string;
  readonly sha256: string;
  readonly downloadUrl: string;
  readonly fileName: string;
  readonly byteLength: number;
  readonly renderer: 'typst' | 'fallback-dev-pdf';
  readonly verificationHash: string;
  readonly referenceNo: string;
}

export interface SimulateCambodianOfferCostInput {
  readonly baseSalary: number | string;
  readonly salaryCurrency?: 'USD' | 'KHR';
  readonly contractType: RecruitmentContractType;
  readonly residencyStatus?: 'RESIDENT' | 'NON_RESIDENT';
  readonly dependentsCount?: number;
  readonly enableSalaryTax?: boolean;
  readonly fringeBenefitMonthly?: number | string;
  readonly validFrom?: string;
  readonly validTo?: string | null;
  readonly effectiveDate?: string;
  readonly nbcRateOverride?: number | string;
}

export interface CambodianOfferFdcCompliance {
  readonly isFdc: boolean;
  readonly durationMonths: number | null;
  readonly maxAllowedMonths: number;
  readonly compliant: boolean;
  readonly warningEn: string | null;
  readonly warningKh: string | null;
}

export interface CambodianOfferCostSimulation {
  readonly contractType: RecruitmentContractType;
  readonly residencyStatus: 'RESIDENT' | 'NON_RESIDENT';
  readonly dependentsCount: number;
  readonly salaryCurrency: 'USD' | 'KHR';
  readonly nbcRate: string;
  readonly nbcRateSource: 'NBC_PUBLISHED' | 'OVERRIDE';
  readonly effectiveDate: string;
  readonly grossUsd: string;
  readonly grossKhr: string;
  readonly employeeNssfKhr: string;
  readonly employeeNssfUsd: string;
  readonly gdtTaxOnSalaryKhr: string;
  readonly gdtTaxOnSalaryUsd: string;
  readonly appliedTaxBracketRatePct: string;
  readonly candidateNetTakeHomeKhr: string;
  readonly candidateNetTakeHomeRoundedKhr: string;
  readonly candidateNetTakeHomeUsd: string;
  readonly employerNssfKhr: string;
  readonly employerNssfUsd: string;
  readonly employerFbtKhr: string;
  readonly employerFbtUsd: string;
  readonly prakas443SeniorityAccrualKhr: string;
  readonly prakas443SeniorityAccrualUsd: string;
  readonly art73SeveranceAccrualKhr: string;
  readonly art73SeveranceAccrualUsd: string;
  readonly totalTrueEmployerCostKhr: string;
  readonly totalTrueEmployerCostUsd: string;
  readonly employerOverheadPct: string;
  readonly fdcCompliance: CambodianOfferFdcCompliance;
}

export interface SuggestInterviewSlotsOptions {
  readonly branchId?: string | null;
  readonly startDate?: string;
  readonly daysAhead?: number;
  readonly slotHoursPhnomPenh?: readonly number[];
  readonly slotDurationMinutes?: number;
  readonly weekendRestDayIndexes?: readonly number[];
}

export interface SuggestedInterviewSlot {
  readonly date: string;
  readonly startTimeLocal: string;
  readonly endTimeLocal: string;
  readonly timezone: 'Asia/Phnom_Penh';
  readonly isoStartUtc: string;
  readonly isoEndUtc: string;
  readonly labelEn: string;
  readonly labelKh: string;
}

export interface SkippedInterviewDay {
  readonly date: string;
  readonly reason: 'CAMBODIA_PUBLIC_HOLIDAY' | 'WEEKEND_REST_DAY';
  readonly clashCase: string;
  readonly holidayNameEn: string | null;
  readonly holidayNameKh: string | null;
  readonly warningEn: string;
  readonly warningKh: string;
}

export interface SuggestedInterviewSlotsResult {
  readonly tenantId: string;
  readonly branchId: string | null;
  readonly startDate: string;
  readonly daysAhead: number;
  readonly timezone: 'Asia/Phnom_Penh';
  readonly slots: readonly SuggestedInterviewSlot[];
  readonly skippedDays: readonly SkippedInterviewDay[];
}

export interface TelegramApplyLinkResult {
  readonly botUsername: string;
  readonly jobCode: string;
  readonly startPayload: string;
  readonly deepLinkUrl: string;
  readonly qrPayload: string;
}

export interface EnqueueBlindTierAAlertInput {
  readonly tenantId: string;
  readonly jobId: string;
  readonly jobTitle: string;
  readonly applicationId: string;
  readonly anonymizedCode?: string;
  readonly compositeScore: number;
  readonly rankTier: RecruitmentRankTier;
  readonly detScore?: number | null;
  readonly bm25Score?: number | null;
  readonly semanticScore?: number | null;
  readonly matchedSkillsCount?: number;
  readonly requiredSkillsCount?: number;
  readonly sourceChannel?: string;
  readonly chatIdOverride?: string | null;
  readonly actorUserId?: string;
}

export interface EnqueueBlindTierAAlertResult {
  readonly queued: boolean;
  readonly dispatched: boolean;
  readonly attemptId: string | null;
  readonly chatId: string | null;
  readonly anonymizedCode: string;
  readonly dedupeKey: string;
  readonly messagePreview: string;
  readonly skippedReason?: string;
}

function addClampedUtcMonths(
  year: number,
  monthIndex: number,
  day: number,
  monthsToAdd: number,
): number {
  const totalMonths = year * 12 + monthIndex + monthsToAdd;
  const targetYear = Math.floor(totalMonths / 12);
  const targetMonth = ((totalMonths % 12) + 12) % 12;
  const daysInTargetMonth = new Date(
    Date.UTC(targetYear, targetMonth + 1, 0),
  ).getUTCDate();
  const clampedDay = Math.min(day, daysInTargetMonth);
  return Date.UTC(targetYear, targetMonth, clampedDay);
}

/**
 * Exact inclusive calendar-month duration matching Cambodia Labor Law Art. 67
 * (1:1 parity with Core HR & RecruitmentService `computeFdcDurationMonths`).
 */
export function computeOfferFdcDurationMonths(
  validFrom: Date,
  validTo: Date,
): number {
  const sY = validFrom.getUTCFullYear();
  const sM = validFrom.getUTCMonth();
  const sD = validFrom.getUTCDate();
  const startMs = Date.UTC(sY, sM, sD);
  const endExclusiveDate = new Date(
    Date.UTC(
      validTo.getUTCFullYear(),
      validTo.getUTCMonth(),
      validTo.getUTCDate() + 1,
    ),
  );
  const endExclusiveMs = endExclusiveDate.getTime();
  if (endExclusiveMs <= startMs) {
    return 0;
  }

  let wholeMonths =
    (endExclusiveDate.getUTCFullYear() - sY) * 12 +
    (endExclusiveDate.getUTCMonth() - sM);
  if (addClampedUtcMonths(sY, sM, sD, wholeMonths) > endExclusiveMs) {
    wholeMonths = Math.max(0, wholeMonths - 1);
  }

  const anchorMs = addClampedUtcMonths(sY, sM, sD, wholeMonths);
  const nextAnchorMs = addClampedUtcMonths(sY, sM, sD, wholeMonths + 1);
  const spanDays = Math.max(
    1,
    Math.round((nextAnchorMs - anchorMs) / 86_400_000),
  );
  const remainderDays = Math.max(
    0,
    Math.round((endExclusiveMs - anchorMs) / 86_400_000),
  );

  return new Decimal(wholeMonths)
    .plus(new Decimal(remainderDays).div(spanDays))
    .toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
    .toNumber();
}

function formatMoneyUsd(amount: Decimal): string {
  return amount.toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN).toFixed(2);
}

function formatMoneyKhr(amount: Decimal): string {
  return amount.toDecimalPlaces(0, Decimal.ROUND_HALF_EVEN).toFixed(0);
}

function formatSalaryDisplay(
  rawAmount: number | string,
  currency = 'USD',
): string {
  const cleaned = String(rawAmount ?? '').trim();
  const cur = (currency || 'USD').trim().toUpperCase();
  try {
    const dec = new Decimal(cleaned);
    if (dec.isFinite()) {
      return cur === 'USD'
        ? `$${dec.toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN).toFixed(2)}`
        : `${dec.toDecimalPlaces(0, Decimal.ROUND_HALF_EVEN).toFixed(0)} ${cur}`;
    }
  } catch {
    // Fall through to raw string formatting
  }
  return cur === 'USD' ? `$${cleaned}` : `${cleaned} ${cur}`;
}

function buildVerificationHash(parts: readonly string[]): string {
  return createHash('sha256')
    .update(parts.join('|'), 'utf8')
    .digest('hex')
    .slice(0, 24)
    .toUpperCase();
}

function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

function sanitizePathId(raw: string, label: string): string {
  const trimmed = String(raw ?? '').trim();
  if (
    !trimmed ||
    trimmed.includes('/') ||
    trimmed.includes('\\') ||
    trimmed.includes('..') ||
    hasControlChars(trimmed)
  ) {
    throw new BadRequestException(`Invalid ${label} for storage object path.`);
  }
  return trimmed;
}

function formatDateIsoUtc(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

/**
 * Pattern B Universal Maker-Checker MutationExecutors for Recruitment.
 *
 * Registers typed executors on `ApprovalRegistryService` in `OnModuleInit`
 * for the 3 approval-gated actions declared in `payroll-recruitment.registry.ts`:
 *  1) `recruitment.jobs.write` (e.g., headcount >= threshold)
 *  2) `recruitment.candidates.stage-update` (e.g., `targetStage === 'OFFER'` approval)
 *  3) `recruitment.candidates.convert-to-employee` (Four-Eyes + AAD-encrypted salary/NID/bank)
 *
 * Zero circular NestJS imports: delegates live execution cleanly to an optional
 * `RecruitmentApprovalDelegate` (registered by `RecruitmentService` or DI token)
 * with direct repository fallback for jobs and stage transitions.
 */
@Injectable()
export class RecruitmentApprovalExecutorsService implements OnModuleInit {
  private readonly pipelineValidator = new JobPipelineBlindScreeningService();
  private delegate?: RecruitmentApprovalDelegate;

  constructor(
    @Optional()
    private readonly approvalRegistry?: ApprovalRegistryService,
    @Optional()
    @Inject(RECRUITMENT_REPOSITORY)
    private readonly recruitmentRepo?: IRecruitmentRepository,
    @Optional()
    @Inject(RECRUITMENT_APPROVAL_DELEGATE)
    initialDelegate?: RecruitmentApprovalDelegate,
  ) {
    this.delegate = initialDelegate;
  }

  registerDelegate(delegate: RecruitmentApprovalDelegate): void {
    this.delegate = delegate;
  }

  onModuleInit(): void {
    if (!this.approvalRegistry) return;
    const executors: MutationExecutor[] = [
      this.buildJobWriteExecutor(),
      this.buildCandidateStageUpdateExecutor(),
      this.buildCandidateConvertExecutor(),
    ];
    for (const executor of executors) {
      if (!this.approvalRegistry.getMutationExecutor(executor.actionId)) {
        this.approvalRegistry.registerMutationExecutor(executor);
      }
    }
  }

  private async loadJobSnapshot(
    tenantId: string,
    entityId: string | null,
  ): Promise<BeforeSnapshotResult> {
    if (!entityId) {
      return { version: 1, snapshot: null };
    }
    if (!this.recruitmentRepo) {
      return { version: 1, snapshot: null };
    }
    const job = await this.recruitmentRepo.findJobWithRubric(entityId, tenantId);
    if (!job) {
      throw new NotFoundException(`Job requisition ${entityId} not found.`);
    }
    const maybeVersion = (job as { version?: number }).version;
    return {
      version:
        typeof maybeVersion === 'number' && Number.isInteger(maybeVersion)
          ? maybeVersion
          : 1,
      snapshot: {
        jobTitle: job.jobTitle,
        departmentId: job.departmentId,
        snapshotId: job.snapshotId,
        defaultRoleId: job.defaultRoleId ?? null,
        requiredSkills: job.requiredSkills,
        rubricWeights: job.rubricWeights,
        headcount: job.headcount,
        status: job.status,
      },
      departmentId: job.departmentId,
    };
  }

  private async loadCandidateBlindSnapshot(
    tenantId: string,
    entityId: string | null,
  ): Promise<BeforeSnapshotResult> {
    if (!entityId) {
      return { version: 1, snapshot: null };
    }
    if (!this.recruitmentRepo) {
      return { version: 1, snapshot: null };
    }
    const candidate = await this.recruitmentRepo.findCandidateById(
      entityId,
      tenantId,
    );
    if (!candidate) {
      throw new NotFoundException(`Candidate application ${entityId} not found.`);
    }
    const job = await this.recruitmentRepo.findJobWithRubric(
      candidate.jobId,
      tenantId,
    );
    return {
      version: 1,
      // Strictly blind-safe snapshot (BR-22): never expose candidatePiiEnc in ChangeRequest.beforeJson
      snapshot: {
        applicationId: candidate.applicationId,
        anonymizedCode: `ANON-${candidate.applicationId.slice(0, 8).toUpperCase()}`,
        jobId: candidate.jobId,
        jobTitle: job?.jobTitle ?? null,
        stage: candidate.stage,
        rankTier: candidate.rankTier,
        compositeScore: candidate.compositeScore,
        knockoutPassed: candidate.knockoutPassed,
        sourceChannel: candidate.sourceChannel,
        convertedEmployeeId: candidate.convertedEmployeeId,
      },
      departmentId: job?.departmentId ?? null,
    };
  }

  buildJobWriteExecutor(): MutationExecutor {
    return {
      actionId: 'recruitment.jobs.write',
      entityType: 'JobRequisition',
      loadBeforeSnapshot: (_uow: UnitOfWork, tenantId: string, entityId: string | null) =>
        this.loadJobSnapshot(tenantId, entityId),
      execute: async (
        _uow: UnitOfWork,
        tenantId: string,
        ctx: MutationExecutionContext<Record<string, unknown>>,
      ): Promise<MutationExecutionResult> => {
        const p = ctx.payload;
        if (ctx.entityId) {
          const patch: UpdateJobInput = {
            ...(typeof p.jobTitle === 'string' ? { jobTitle: p.jobTitle.trim() } : {}),
            ...(Array.isArray(p.requiredSkills)
              ? {
                  requiredSkills: p.requiredSkills.filter(
                    (s): s is string => typeof s === 'string',
                  ),
                }
              : {}),
            ...(p.rubricWeights !== undefined
              ? { rubricWeights: normalizeRubricConfig(p.rubricWeights) }
              : {}),
            ...(typeof p.headcount === 'number' ? { headcount: p.headcount } : {}),
            ...(typeof p.status === 'string'
              ? { status: p.status as RecruitmentJobStatus }
              : {}),
            ...(p.defaultRoleId !== undefined
              ? {
                  defaultRoleId:
                    p.defaultRoleId === null ? null : String(p.defaultRoleId),
                }
              : {}),
          };

          if (this.delegate?.updateJob) {
            const updated = await this.delegate.updateJob(
              ctx.entityId,
              tenantId,
              ctx.approverUserId,
              patch,
            );
            return {
              entityId: updated.jobId,
              summary: {
                jobTitle: updated.jobTitle,
                status: updated.status,
                headcount: updated.headcount,
                changeRequestId: ctx.changeRequestId,
              },
            };
          }

          if (!this.recruitmentRepo) {
            throw new BadRequestException(
              'Recruitment repository unavailable for recruitment.jobs.write executor.',
            );
          }
          const updated = await this.recruitmentRepo.updateJob(
            ctx.entityId,
            patch,
            tenantId,
          );
          if (!updated) {
            throw new NotFoundException(`Job requisition ${ctx.entityId} not found.`);
          }
          await this.recruitmentRepo.appendWormAuditLog(
            {
              tenantId,
              actorUserId: ctx.approverUserId,
              snapshotId: updated.snapshotId,
              action: 'RECRUITMENT_JOB_APPROVED_UPDATED',
              entityType: 'JobRequisition',
              entityId: updated.jobId,
              summaryEn: `Committed approved update for job requisition "${updated.jobTitle}"`,
              summaryKh: `បានអនុវត្តការកែប្រែសំណើជ្រើសរើសបុគ្គលិក "${updated.jobTitle}"`,
              beforeAfterJson: {
                requesterUserId: ctx.actorUserId,
                approverUserId: ctx.approverUserId,
                changeRequestId: ctx.changeRequestId,
                workflowId: ctx.workflowId ?? null,
                after: {
                  jobTitle: updated.jobTitle,
                  status: updated.status,
                  headcount: updated.headcount,
                },
              },
            },
            tenantId,
          );
          return {
            entityId: updated.jobId,
            summary: {
              jobTitle: updated.jobTitle,
              status: updated.status,
              headcount: updated.headcount,
            },
          };
        }

        const createInput: CreateJobInput = {
          departmentId: String(p.departmentId ?? '').trim(),
          snapshotId: String(p.snapshotId ?? '').trim(),
          jobTitle: String(p.jobTitle ?? '').trim(),
          requiredSkills: Array.isArray(p.requiredSkills)
            ? p.requiredSkills.filter((s): s is string => typeof s === 'string')
            : [],
          rubricWeights: normalizeRubricConfig(p.rubricWeights),
          headcount: typeof p.headcount === 'number' ? p.headcount : 1,
          ...(typeof p.status === 'string'
            ? { status: p.status as RecruitmentJobStatus }
            : {}),
          ...(p.defaultRoleId !== undefined
            ? {
                defaultRoleId:
                  p.defaultRoleId === null ? null : String(p.defaultRoleId),
              }
            : {}),
        };

        if (!createInput.departmentId || !createInput.jobTitle) {
          throw new BadRequestException(
            'departmentId and jobTitle are required to create a job requisition.',
          );
        }

        if (this.delegate?.createJob) {
          const created = await this.delegate.createJob(
            tenantId,
            ctx.approverUserId,
            createInput,
          );
          return {
            entityId: created.jobId,
            summary: {
              jobTitle: created.jobTitle,
              status: created.status,
              headcount: created.headcount,
              changeRequestId: ctx.changeRequestId,
            },
          };
        }

        if (!this.recruitmentRepo) {
          throw new BadRequestException(
            'Recruitment repository unavailable for recruitment.jobs.write executor.',
          );
        }
        const created = await this.recruitmentRepo.createJob(
          createInput,
          tenantId,
        );
        await this.recruitmentRepo.appendWormAuditLog(
          {
            tenantId,
            actorUserId: ctx.approverUserId,
            snapshotId: created.snapshotId,
            action: 'RECRUITMENT_JOB_APPROVED_CREATED',
            entityType: 'JobRequisition',
            entityId: created.jobId,
            summaryEn: `Created approved job requisition "${created.jobTitle}" (headcount=${created.headcount})`,
            summaryKh: `បានបង្កើតសំណើជ្រើសរើសបុគ្គលិកដែលបានអនុម័ត "${created.jobTitle}"`,
            beforeAfterJson: {
              requesterUserId: ctx.actorUserId,
              approverUserId: ctx.approverUserId,
              changeRequestId: ctx.changeRequestId,
              workflowId: ctx.workflowId ?? null,
              after: {
                jobId: created.jobId,
                jobTitle: created.jobTitle,
                status: created.status,
                headcount: created.headcount,
              },
            },
          },
          tenantId,
        );
        return {
          entityId: created.jobId,
          summary: {
            jobTitle: created.jobTitle,
            status: created.status,
            headcount: created.headcount,
          },
        };
      },
    };
  }

  buildCandidateStageUpdateExecutor(): MutationExecutor {
    return {
      actionId: 'recruitment.candidates.stage-update',
      entityType: 'CandidateApplication',
      loadBeforeSnapshot: (_uow: UnitOfWork, tenantId: string, entityId: string | null) =>
        this.loadCandidateBlindSnapshot(tenantId, entityId),
      execute: async (
        _uow: UnitOfWork,
        tenantId: string,
        ctx: MutationExecutionContext<Record<string, unknown>>,
      ): Promise<MutationExecutionResult> => {
        const p = ctx.payload;
        const applicationId =
          ctx.entityId ??
          (typeof p.applicationId === 'string' ? p.applicationId.trim() : '');
        if (!applicationId) {
          throw new BadRequestException(
            'applicationId is required for recruitment.candidates.stage-update.',
          );
        }
        const rawTargetStage = String(p.toStage ?? p.targetStage ?? '').trim();
        if (!VALID_ATS_STAGES.has(rawTargetStage)) {
          throw new BadRequestException(
            `Invalid target ATS stage "${rawTargetStage}".`,
          );
        }
        const toStage = rawTargetStage as AtsStage;
        const fromStageOverride =
          typeof p.fromStage === 'string' && VALID_ATS_STAGES.has(p.fromStage)
            ? (p.fromStage as AtsStage)
            : undefined;
        const reason =
          typeof p.reason === 'string' ? p.reason.trim() : undefined;

        if (this.delegate?.transitionCandidateStage) {
          const moved = await this.delegate.transitionCandidateStage(
            applicationId,
            tenantId,
            ctx.approverUserId,
            toStage,
            fromStageOverride,
            reason,
          );
          return {
            entityId: moved.applicationId,
            summary: {
              applicationId: moved.applicationId,
              anonymizedCode: `ANON-${moved.applicationId.slice(0, 8).toUpperCase()}`,
              fromStage: moved.fromStage,
              toStage: moved.toStage,
            },
          };
        }

        if (!this.recruitmentRepo) {
          throw new BadRequestException(
            'Recruitment repository unavailable for recruitment.candidates.stage-update executor.',
          );
        }
        const existing = await this.recruitmentRepo.findCandidateById(
          applicationId,
          tenantId,
        );
        if (!existing) {
          throw new NotFoundException(
            `Candidate application ${applicationId} not found.`,
          );
        }
        const currentStage = existing.stage as AtsStage;
        const check = this.pipelineValidator.validateStageTransition(
          currentStage,
          toStage,
        );
        if (!check.allowed) {
          throw new BadRequestException(check.reason);
        }
        const res = await this.recruitmentRepo.transitionCandidateStageAtomic({
          tenantId,
          applicationId,
          expectedFromStage: currentStage,
          toStage,
          actorUserId: ctx.approverUserId,
          reason: reason ?? `Approved via workflow ${ctx.workflowId ?? ctx.changeRequestId}`,
        });
        if (res.outcome !== 'UPDATED') {
          throw new BadRequestException(
            `Could not apply approved stage transition to "${toStage}" (outcome=${res.outcome}).`,
          );
        }
        return {
          entityId: applicationId,
          summary: {
            applicationId,
            anonymizedCode: `ANON-${applicationId.slice(0, 8).toUpperCase()}`,
            fromStage: currentStage,
            toStage,
          },
        };
      },
    };
  }

  buildCandidateConvertExecutor(): MutationExecutor {
    return {
      actionId: 'recruitment.candidates.convert-to-employee',
      entityType: 'CandidateApplication',
      loadBeforeSnapshot: (_uow: UnitOfWork, tenantId: string, entityId: string | null) =>
        this.loadCandidateBlindSnapshot(tenantId, entityId),
      execute: async (
        _uow: UnitOfWork,
        tenantId: string,
        ctx: MutationExecutionContext<Record<string, unknown>>,
      ): Promise<MutationExecutionResult> => {
        const applicationId =
          ctx.entityId ??
          (typeof ctx.payload.applicationId === 'string'
            ? ctx.payload.applicationId.trim()
            : '');
        if (!applicationId) {
          throw new BadRequestException(
            'applicationId is required for recruitment.candidates.convert-to-employee.',
          );
        }
        if (!this.delegate?.convertCandidateToEmployee) {
          throw new BadRequestException(
            'Recruitment approval conversion delegate is not registered; wire RecruitmentApprovalExecutorsService.registerDelegate() in RecruitmentModule.',
          );
        }
        const converted = await this.delegate.convertCandidateToEmployee({
          ...ctx.payload,
          tenantId,
          actorUserId: ctx.approverUserId,
          applicationId,
        });
        return {
          entityId: converted.employeeId,
          // Strictly omit salary/nationalId/bankAccount from approval execution summary
          summary: {
            applicationId: converted.applicationId,
            employeeId: converted.employeeId,
            employeeCode: converted.employeeCode,
            contractId: converted.contractId,
            contractType: converted.contractType,
            jobStatus: converted.jobStatus,
            jobAutoClosed: converted.jobAutoClosed,
          },
        };
      },
    };
  }
}

/**
 * Layer-3 NEXHR Recruitment Ecosystem Superpowers Service.
 *
 * Bridges Recruitment cleanly with existing NEXHR subsystems without violating
 * 5-layer SoC or creating circular module dependencies:
 *  - Superpower 1: Dual-custody time-boxed Blind PII Unmask (`BreakGlassJitService`)
 *  - Superpower 2: Bilingual Khmer/EN Typst Offer Letter & FDC/UDC Contract PDFs (`DocumentTemplateService` + `TypstTemplateCompilerService` + `R2StorageService`)
 *  - Superpower 3: Live Cambodian Statutory Offer Cost Simulator (`CambodianStatutoryEnginesService` + `IntegrationsService` NBC FX)
 *  - Superpower 4: Cambodia Holiday-Safe Interview Slots (`HolidayCalendarClashService`) + Telegram Apply Deep-Link + Blind Tier-A HR Alerts (`IntegrationsService` + `TelegramBotReportingService`)
 *  - Superpower 5: EventEmitter2 `recruitment.candidate.converted` emitter -> automatic branch biometric device enrollment
 */
@Injectable()
export class RecruitmentEcosystemService {
  private readonly logger = new Logger(RecruitmentEcosystemService.name);
  private readonly fallbackStatutoryEngines =
    new CambodianStatutoryEnginesService();
  private readonly fallbackStatutoryPolicy =
    new StatutoryInheritanceFormulaService();
  private readonly fallbackTelegramReporting =
    new TelegramBotReportingService();

  constructor(
    @Optional() private readonly breakGlassJit?: BreakGlassJitService,
    @Optional() private readonly documentTemplateService?: DocumentTemplateService,
    @Optional() private readonly typstCompiler?: TypstTemplateCompilerService,
    @Optional() private readonly r2Storage?: R2StorageService,
    @Optional() private readonly statutoryEngines?: CambodianStatutoryEnginesService,
    @Optional()
    private readonly statutoryPolicyService?: StatutoryInheritanceFormulaService,
    @Optional()
    private readonly holidayCalendarClash?: HolidayCalendarClashService,
    @Optional() private readonly integrationsService?: IntegrationsService,
    @Optional()
    private readonly telegramReporting?: TelegramBotReportingService,
    @Optional() private readonly eventEmitter?: EventEmitter2,
    @Optional()
    @Inject(NOTIFICATIONS_QUEUE)
    private readonly notificationsQueue?: NotificationsQueuePort,
  ) {}

  /**
   * Superpower 1: Dual-custody, time-boxed (15–120 min) Break-Glass JIT lease
   * granting strictly `recruitment:pii:unmask` (no wildcards) for blind-screened
   * hiring managers needing temporary identity access for an interview/offer.
   */
  async requestTimeBoxedBlindUnmask(
    input: RequestTimeBoxedBlindUnmaskInput,
  ): Promise<TimeBoxedBlindUnmaskResult> {
    if (!this.breakGlassJit) {
      throw new BadRequestException(
        'BreakGlassJitService is not configured; time-boxed blind unmask leases are unavailable.',
      );
    }

    const rawTtl =
      typeof input.ttlMinutes === 'number' && Number.isFinite(input.ttlMinutes)
        ? Math.trunc(input.ttlMinutes)
        : DEFAULT_BLIND_UNMASK_TTL_MINUTES;
    const ttlMinutes = Math.max(
      MIN_BLIND_UNMASK_TTL_MINUTES,
      Math.min(MAX_BLIND_UNMASK_TTL_MINUTES, rawTtl),
    );

    const baseReason = String(input.reason ?? '').trim();
    if (baseReason.length < 10) {
      throw new BadRequestException(
        'Blind PII unmask request requires a documented reason of at least 10 characters.',
      );
    }

    const scopeTags: string[] = ['BLIND_UNMASK'];
    if (input.jobId?.trim()) scopeTags.push(`job=${input.jobId.trim()}`);
    if (input.applicationId?.trim()) {
      scopeTags.push(`app=${input.applicationId.trim()}`);
    }
    const annotatedReason = `[${scopeTags.join(' ')}] ${baseReason}`.slice(
      0,
      500,
    );

    const lease = await this.breakGlassJit.requestEmergencyLease({
      tenantId: input.tenantId,
      requesterUserId: input.requesterUserId,
      approverUserId: input.approverUserId ?? null,
      reason: annotatedReason,
      ttlMinutes,
      grantedScopes: ['recruitment:pii:unmask'],
    });

    return {
      lease,
      grantedScope: 'recruitment:pii:unmask',
      ttlMinutes,
      expiresAt: lease.expiresAt,
    };
  }

  /**
   * Superpower 2A: Compiles the tenant's active Khmer/EN `OFFER_LETTER` Typst
   * template with real candidate/offer tokens + logo/stamp + SHA-256 verification
   * hash, and persists the immutable PDF into tenant-isolated R2 storage.
   */
  async compileAndStoreOfferLetterPdf(
    input: CompileOfferLetterPdfInput,
  ): Promise<StoredRecruitmentPdfResult> {
    const safeTenant = sanitizePathId(input.tenantId, 'tenantId');
    const safeJobId = sanitizePathId(input.jobId, 'jobId');
    const safeAppId = sanitizePathId(input.applicationId, 'applicationId');

    const issueDate =
      input.issueDate?.trim() || formatDateIsoUtc(new Date());
    const referenceNo =
      input.referenceNo?.trim() ||
      `OFFER-${issueDate.replace(/-/g, '')}-${safeAppId.slice(0, 6).toUpperCase()}`;
    const formattedSalary = formatSalaryDisplay(
      input.baseSalaryUsd,
      input.salaryCurrency ?? 'USD',
    );
    const verificationHash = buildVerificationHash([
      'OFFER_LETTER',
      safeTenant,
      safeJobId,
      safeAppId,
      input.contractType,
      formattedSalary,
      input.startDate,
      referenceNo,
    ]);

    const mergeContext: MergeTokenContext = {
      employee: {
        fullNameEn: input.candidateFullNameEn.trim(),
        fullNameKh: (
          input.candidateFullNameKh?.trim() || input.candidateFullNameEn.trim()
        ),
        code: `ANON-${safeAppId.slice(0, 8).toUpperCase()}`,
        position: input.positionTitle.trim(),
        department: input.departmentName?.trim() || '',
        branch: input.branchName?.trim() || '',
        hireDate: input.startDate,
      },
      contract: {
        type: input.contractType,
        baseSalaryUsd: formattedSalary,
        validFrom: input.startDate,
        validTo: input.validTo ?? null,
      },
      document: {
        issueDate,
        referenceNo,
      },
    };

    const compiled = await this.compileDocumentWithActiveTemplate({
      tenantId: safeTenant,
      branchId: input.branchId ?? null,
      docType: 'OFFER_LETTER',
      layoutPreset: input.layoutPreset,
      mergeContext,
      verificationHash,
      brandOverride: input.brandOverride,
      bodyBlocksOverride: input.bodyBlocksOverride,
    });

    const objectKey = `tenants/${safeTenant}/recruitment/${safeJobId}/offers/${safeAppId}.pdf`;
    const fileName = `nexhr-offer-letter-${safeAppId.slice(0, 8)}.pdf`;
    const sha256 = createHash('sha256').update(compiled.buffer).digest('hex');

    const downloadUrl = await this.persistPdfAndMintUrl(
      safeTenant,
      objectKey,
      compiled.buffer,
      fileName,
    );

    return {
      docType: 'OFFER_LETTER',
      objectKey,
      sha256,
      downloadUrl,
      fileName,
      byteLength: compiled.byteLength,
      renderer: compiled.renderer,
      verificationHash,
      referenceNo,
    };
  }

  /**
   * Superpower 2B: Compiles the tenant's active Cambodian Labor Law `CONTRACT_FDC`
   * (Art. 67 / Art. 73) or `CONTRACT_UDC` (Prakas 443) Typst PDF on candidate hire
   * and persists it immutably into R2.
   */
  async compileAndStoreEmploymentContractPdf(
    input: CompileEmploymentContractPdfInput,
  ): Promise<StoredRecruitmentPdfResult> {
    const safeTenant = sanitizePathId(input.tenantId, 'tenantId');
    const safeEmployeeId = sanitizePathId(input.employeeId, 'employeeId');
    const safeContractId = sanitizePathId(input.contractId, 'contractId');

    const docType: DocumentTemplateTypeKey =
      input.contractType === 'FDC' ? 'CONTRACT_FDC' : 'CONTRACT_UDC';
    const issueDate = formatDateIsoUtc(new Date());
    const referenceNo =
      input.referenceNo?.trim() ||
      `${input.contractType}-${input.employeeCode.trim()}-${safeContractId.slice(0, 6).toUpperCase()}`;
    const formattedSalary = formatSalaryDisplay(
      input.baseSalaryUsd,
      input.salaryCurrency ?? 'USD',
    );
    const verificationHash = buildVerificationHash([
      docType,
      safeTenant,
      safeEmployeeId,
      safeContractId,
      input.contractType,
      formattedSalary,
      input.validFrom,
      input.validTo ?? 'OPEN',
      referenceNo,
    ]);

    const mergeContext: MergeTokenContext = {
      employee: {
        fullNameEn: input.fullNameEn.trim(),
        fullNameKh: input.fullNameKh.trim(),
        code: input.employeeCode.trim(),
        position: input.positionTitle.trim(),
        department: input.departmentName?.trim() || '',
        branch: input.branchName?.trim() || '',
        hireDate: input.hireDate ?? input.validFrom,
      },
      contract: {
        type: input.contractType,
        baseSalaryUsd: formattedSalary,
        validFrom: input.validFrom,
        validTo: input.validTo ?? null,
      },
      document: {
        issueDate,
        referenceNo,
      },
    };

    const compiled = await this.compileDocumentWithActiveTemplate({
      tenantId: safeTenant,
      branchId: input.branchId ?? null,
      docType,
      layoutPreset: input.layoutPreset,
      mergeContext,
      verificationHash,
      brandOverride: input.brandOverride,
      bodyBlocksOverride: input.bodyBlocksOverride,
    });

    const objectKey = `tenants/${safeTenant}/core-hr/${safeEmployeeId}/contracts/${safeContractId}-${input.contractType.toLowerCase()}.pdf`;
    const fileName = `nexhr-contract-${input.employeeCode.trim().toLowerCase()}-${input.contractType.toLowerCase()}.pdf`;
    const sha256 = createHash('sha256').update(compiled.buffer).digest('hex');

    const downloadUrl = await this.persistPdfAndMintUrl(
      safeTenant,
      objectKey,
      compiled.buffer,
      fileName,
    );

    return {
      docType,
      objectKey,
      sha256,
      downloadUrl,
      fileName,
      byteLength: compiled.byteLength,
      renderer: compiled.renderer,
      verificationHash,
      referenceNo,
    };
  }

  private async compileDocumentWithActiveTemplate(params: {
    tenantId: string;
    branchId: string | null;
    docType: DocumentTemplateTypeKey;
    layoutPreset?: DocumentLayoutPresetKey;
    mergeContext: MergeTokenContext;
    verificationHash: string;
    brandOverride?: TenantBrandSnapshot;
    bodyBlocksOverride?: readonly DocumentBodyBlock[];
  }): Promise<{
    buffer: Buffer;
    byteLength: number;
    renderer: 'typst' | 'fallback-dev-pdf';
  }> {
    // Prefer DocumentTemplateService (uses tenant's versioned template + R2 logo & company stamp)
    if (
      this.documentTemplateService &&
      !params.brandOverride &&
      !params.bodyBlocksOverride
    ) {
      const rendered = await this.documentTemplateService.previewTemplatePdf(
        params.tenantId,
        params.docType,
        {
          branchId: params.branchId,
          ...(params.layoutPreset ? { layoutPreset: params.layoutPreset } : {}),
          sampleContext: params.mergeContext,
        },
      );
      return {
        buffer: rendered.buffer,
        byteLength: rendered.byteLength,
        renderer: rendered.renderer,
      };
    }

    const compiler = this.typstCompiler ?? new TypstTemplateCompilerService();
    const standard = getCambodiaStandardTemplate(params.docType);
    const compiled = await compiler.compileDocumentPdf({
      docType: params.docType,
      layoutPreset: params.layoutPreset ?? standard.layoutPreset,
      nameEn: standard.nameEn,
      nameKh: standard.nameKh,
      config: standard.configJson,
      bodyBlocks: params.bodyBlocksOverride ?? standard.bodyBlocksJson,
      brand: params.brandOverride ?? {
        companyName: 'NEXHR Tenant',
        khmerName: 'ក្រុមហ៊ុន NEXHR',
      },
      mergeContext: params.mergeContext,
      verificationHash: params.verificationHash,
    });
    return {
      buffer: compiled.buffer,
      byteLength: compiled.byteLength,
      renderer: compiled.renderer,
    };
  }

  private async persistPdfAndMintUrl(
    tenantId: string,
    objectKey: string,
    pdfBuffer: Buffer,
    fileName: string,
  ): Promise<string> {
    if (!this.r2Storage) {
      return `memory://${objectKey}`;
    }
    await this.r2Storage.putObject(
      objectKey,
      pdfBuffer,
      'application/pdf',
      tenantId,
    );
    return this.r2Storage.getPresignedDownloadUrl(
      objectKey,
      PRESIGNED_DOC_TTL_SECONDS,
      {
        tenantId,
        filename: fileName,
      },
    );
  }

  /**
   * Superpower 3: Live Cambodian Statutory Offer Cost & Candidate Net-Take-Home
   * Simulator using arbitrary-precision `decimal.js`, the live Payroll statutory
   * engines (GDT ToS, NSSF Risk/Health/Pension, FBT, Prakas 443, Art. 73 FDC 5%),
   * and live published NBC USD/KHR FX rates.
   */
  async simulateCambodianOfferCost(
    tenantId: string,
    input: SimulateCambodianOfferCostInput,
  ): Promise<CambodianOfferCostSimulation> {
    const rawSalaryStr = String(input.baseSalary ?? '').trim();
    let baseSalaryDec: Decimal;
    try {
      baseSalaryDec = new Decimal(rawSalaryStr);
    } catch {
      throw new BadRequestException('baseSalary must be a valid decimal number.');
    }
    if (!baseSalaryDec.isFinite() || baseSalaryDec.lte(0)) {
      throw new BadRequestException('baseSalary must be greater than zero.');
    }

    const salaryCurrency: 'USD' | 'KHR' =
      (input.salaryCurrency ?? 'USD').trim().toUpperCase() === 'KHR'
        ? 'KHR'
        : 'USD';
    const contractType: RecruitmentContractType =
      input.contractType === 'FDC' ? 'FDC' : 'UDC';
    const residencyStatus: 'RESIDENT' | 'NON_RESIDENT' =
      input.residencyStatus === 'NON_RESIDENT' ? 'NON_RESIDENT' : 'RESIDENT';
    const dependentsCount =
      typeof input.dependentsCount === 'number' &&
      Number.isInteger(input.dependentsCount) &&
      input.dependentsCount >= 0
        ? Math.min(input.dependentsCount, 20)
        : 0;
    const enableSalaryTax = input.enableSalaryTax !== false;

    const effectiveDate =
      input.effectiveDate?.trim() || formatDateIsoUtc(new Date());

    let nbcRateDec: Decimal;
    let nbcRateSource: 'NBC_PUBLISHED' | 'OVERRIDE';

    if (
      input.nbcRateOverride !== undefined &&
      input.nbcRateOverride !== null &&
      String(input.nbcRateOverride).trim() !== ''
    ) {
      let overrideDec: Decimal;
      try {
        overrideDec = new Decimal(String(input.nbcRateOverride).trim());
      } catch {
        throw new BadRequestException('nbcRateOverride must be a positive number.');
      }
      if (!overrideDec.isFinite() || overrideDec.lte(0)) {
        throw new BadRequestException('nbcRateOverride must be a positive number.');
      }
      nbcRateDec = overrideDec;
      nbcRateSource = 'OVERRIDE';
    } else if (this.integrationsService) {
      let resolvedRate: Decimal | null = null;
      try {
        const rateRes = await this.integrationsService.getEffectiveNbcRate(
          tenantId,
          effectiveDate,
        );
        if (rateRes?.usdToKhr !== undefined && rateRes?.usdToKhr !== null) {
          const parsed = new Decimal(String(rateRes.usdToKhr).trim());
          if (parsed.isFinite() && parsed.gt(0)) {
            resolvedRate = parsed;
          }
        }
      } catch {
        resolvedRate = null;
      }
      if (!resolvedRate) {
        throw new UnprocessableEntityException({
          code: 'NBC_FX_RATE_MISSING',
          title: 'NBC Exchange Rate Missing',
          message: `NBC_FX_RATE_MISSING: No published NBC USD/KHR exchange rate found for ${effectiveDate}. Configure a tenant NBC rate or supply nbcRateOverride.`,
          detail: `NBC_FX_RATE_MISSING: No published NBC USD/KHR exchange rate found for ${effectiveDate}. Configure a tenant NBC rate or supply nbcRateOverride.`,
        });
      }
      nbcRateDec = resolvedRate;
      nbcRateSource = 'NBC_PUBLISHED';
    } else {
      throw new UnprocessableEntityException({
        code: 'NBC_FX_RATE_MISSING',
        title: 'NBC Exchange Rate Missing',
        message: `NBC_FX_RATE_MISSING: No published NBC USD/KHR exchange rate found for ${effectiveDate}. Configure a tenant NBC rate or supply nbcRateOverride.`,
        detail: `NBC_FX_RATE_MISSING: No published NBC USD/KHR exchange rate found for ${effectiveDate}. Configure a tenant NBC rate or supply nbcRateOverride.`,
      });
    }

    const grossKhr =
      salaryCurrency === 'USD'
        ? baseSalaryDec.mul(nbcRateDec).toDecimalPlaces(0, Decimal.ROUND_HALF_EVEN)
        : baseSalaryDec.toDecimalPlaces(0, Decimal.ROUND_HALF_EVEN);
    const grossUsd =
      salaryCurrency === 'USD'
        ? baseSalaryDec.toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN)
        : grossKhr.div(nbcRateDec).toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN);

    let fringeBenefitKhr = new Decimal('0');
    if (
      input.fringeBenefitMonthly !== undefined &&
      input.fringeBenefitMonthly !== null &&
      String(input.fringeBenefitMonthly).trim() !== ''
    ) {
      const fbtRaw = new Decimal(String(input.fringeBenefitMonthly).trim());
      if (!fbtRaw.isFinite() || fbtRaw.lt(0)) {
        throw new BadRequestException(
          'fringeBenefitMonthly must be a non-negative decimal.',
        );
      }
      fringeBenefitKhr =
        salaryCurrency === 'USD'
          ? fbtRaw.mul(nbcRateDec).toDecimalPlaces(0, Decimal.ROUND_HALF_EVEN)
          : fbtRaw.toDecimalPlaces(0, Decimal.ROUND_HALF_EVEN);
    }

    const policyService =
      this.statutoryPolicyService ?? this.fallbackStatutoryPolicy;
    const engines = this.statutoryEngines ?? this.fallbackStatutoryEngines;
    const policy = policyService.resolveEffectivePolicy(null, null, false);

    const nssf = engines.calculateNssf(grossKhr, policy);
    const gdt = engines.calculateGdtTosAndFbt(
      grossKhr,
      nssf.totalEmployeeKhr,
      dependentsCount,
      residencyStatus,
      fringeBenefitKhr,
      enableSalaryTax,
      policy,
    );

    const candidateNetTakeHomeKhr = Decimal.max(
      new Decimal('0'),
      grossKhr.minus(nssf.totalEmployeeKhr).minus(gdt.taxOnSalaryKhr),
    );
    const candidateNetTakeHomeRoundedKhr = roundToNearest100Khr(
      candidateNetTakeHomeKhr,
    );
    const candidateNetTakeHomeUsd = candidateNetTakeHomeKhr.div(nbcRateDec);

    // UDC Prakas 443 monthly seniority accrual: 15 working days / year ÷ 12 months
    const prakas443SeniorityAccrualKhr =
      contractType === 'UDC'
        ? grossKhr
            .div(DEFAULT_PAY_GROUP_DIVISOR)
            .mul(PRAKAS_443_ANNUAL_DAYS)
            .div(MONTHS_PER_YEAR)
            .toDecimalPlaces(0, Decimal.ROUND_HALF_EVEN)
        : new Decimal('0');

    // FDC Art. 73 monthly severance accrual: 5% of monthly gross wages
    const art73SeveranceAccrualKhr =
      contractType === 'FDC'
        ? grossKhr
            .mul(FDC_SEVERANCE_RATE)
            .toDecimalPlaces(0, Decimal.ROUND_HALF_EVEN)
        : new Decimal('0');

    const totalTrueEmployerCostKhr = grossKhr
      .plus(fringeBenefitKhr)
      .plus(nssf.totalEmployerKhr)
      .plus(gdt.fbtEmployerTaxKhr)
      .plus(prakas443SeniorityAccrualKhr)
      .plus(art73SeveranceAccrualKhr);
    const totalTrueEmployerCostUsd = totalTrueEmployerCostKhr.div(nbcRateDec);

    const employerOverheadPct = grossKhr.gt(0)
      ? totalTrueEmployerCostKhr
          .minus(grossKhr)
          .div(grossKhr)
          .mul(100)
          .toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN)
          .toFixed(2)
      : '0.00';

    const fdcCompliance = this.evaluateOfferFdcCompliance(
      contractType,
      input.validFrom,
      input.validTo,
    );

    return {
      contractType,
      residencyStatus,
      dependentsCount,
      salaryCurrency,
      nbcRate: nbcRateDec.toFixed(2),
      nbcRateSource,
      effectiveDate,
      grossUsd: formatMoneyUsd(grossUsd),
      grossKhr: formatMoneyKhr(grossKhr),
      employeeNssfKhr: formatMoneyKhr(nssf.totalEmployeeKhr),
      employeeNssfUsd: formatMoneyUsd(nssf.totalEmployeeKhr.div(nbcRateDec)),
      gdtTaxOnSalaryKhr: formatMoneyKhr(gdt.taxOnSalaryKhr),
      gdtTaxOnSalaryUsd: formatMoneyUsd(gdt.taxOnSalaryKhr.div(nbcRateDec)),
      appliedTaxBracketRatePct: gdt.appliedBracketRate.mul(100).toFixed(2),
      candidateNetTakeHomeKhr: formatMoneyKhr(candidateNetTakeHomeKhr),
      candidateNetTakeHomeRoundedKhr: formatMoneyKhr(
        candidateNetTakeHomeRoundedKhr,
      ),
      candidateNetTakeHomeUsd: formatMoneyUsd(candidateNetTakeHomeUsd),
      employerNssfKhr: formatMoneyKhr(nssf.totalEmployerKhr),
      employerNssfUsd: formatMoneyUsd(nssf.totalEmployerKhr.div(nbcRateDec)),
      employerFbtKhr: formatMoneyKhr(gdt.fbtEmployerTaxKhr),
      employerFbtUsd: formatMoneyUsd(gdt.fbtEmployerTaxKhr.div(nbcRateDec)),
      prakas443SeniorityAccrualKhr: formatMoneyKhr(prakas443SeniorityAccrualKhr),
      prakas443SeniorityAccrualUsd: formatMoneyUsd(
        prakas443SeniorityAccrualKhr.div(nbcRateDec),
      ),
      art73SeveranceAccrualKhr: formatMoneyKhr(art73SeveranceAccrualKhr),
      art73SeveranceAccrualUsd: formatMoneyUsd(
        art73SeveranceAccrualKhr.div(nbcRateDec),
      ),
      totalTrueEmployerCostKhr: formatMoneyKhr(totalTrueEmployerCostKhr),
      totalTrueEmployerCostUsd: formatMoneyUsd(totalTrueEmployerCostUsd),
      employerOverheadPct,
      fdcCompliance,
    };
  }

  private evaluateOfferFdcCompliance(
    contractType: RecruitmentContractType,
    validFrom?: string,
    validTo?: string | null,
  ): CambodianOfferFdcCompliance {
    if (contractType !== 'FDC') {
      return {
        isFdc: false,
        durationMonths: null,
        maxAllowedMonths: FDC_ART67_MAX_MONTHS,
        compliant: true,
        warningEn: null,
        warningKh: null,
      };
    }

    if (!validFrom?.trim() || !validTo?.trim()) {
      return {
        isFdc: true,
        durationMonths: null,
        maxAllowedMonths: FDC_ART67_MAX_MONTHS,
        compliant: false,
        warningEn:
          'FDC contracts under Cambodia Labor Law Art. 67 require explicit validFrom and validTo dates (< 24 months).',
        warningKh:
          'កិច្ចសន្យា FDC តាមមាត្រា 67 នៃច្បាប់ការងារកម្ពុជាតម្រូវឱ្យមានថ្ងៃចាប់ផ្តើម និងថ្ងៃបញ្ចប់ច្បាស់លាស់ (< 24 ខែ)។',
      };
    }

    const parsedFrom = parseStrictIsoCalendarDate(validFrom, 'validFrom');
    const parsedTo = parseStrictIsoCalendarDate(validTo, 'validTo');
    if (parsedTo.utcDate.getTime() <= parsedFrom.utcDate.getTime()) {
      return {
        isFdc: true,
        durationMonths: 0,
        maxAllowedMonths: FDC_ART67_MAX_MONTHS,
        compliant: false,
        warningEn: 'FDC validTo date must be strictly after validFrom.',
        warningKh: 'ថ្ងៃបញ្ចប់កិច្ចសន្យា FDC ត្រូវតែក្រោយថ្ងៃចាប់ផ្តើម។',
      };
    }

    const durationMonths = computeOfferFdcDurationMonths(
      parsedFrom.utcDate,
      parsedTo.utcDate,
    );
    const compliant = durationMonths < FDC_ART67_MAX_MONTHS;

    return {
      isFdc: true,
      durationMonths,
      maxAllowedMonths: FDC_ART67_MAX_MONTHS,
      compliant,
      warningEn: compliant
        ? null
        : `FDC duration (${durationMonths} months) meets or exceeds the ${FDC_ART67_MAX_MONTHS}-month statutory cap (Art. 67); convert to UDC.`,
      warningKh: compliant
        ? null
        : `រយៈពេលកិច្ចសន្យា FDC (${durationMonths} ខែ) ឈានដល់ ឬលើសកម្រិតកំណត់ 24 ខែ (មាត្រា 67) សូមប្តូរទៅ UDC។`,
    };
  }

  /**
   * Superpower 4A: Suggests interview slots in `Asia/Phnom_Penh` (UTC+7) that
   * never collide with official Cambodian public holidays or configured rest days.
   */
  async suggestHolidaySafeInterviewSlots(
    tenantId: string,
    options: SuggestInterviewSlotsOptions = {},
  ): Promise<SuggestedInterviewSlotsResult> {
    const startDateStr =
      options.startDate?.trim() || formatDateIsoUtc(new Date());
    const parsedStart = parseStrictIsoCalendarDate(startDateStr, 'startDate');
    const daysAhead =
      typeof options.daysAhead === 'number' && Number.isFinite(options.daysAhead)
        ? Math.max(1, Math.min(60, Math.trunc(options.daysAhead)))
        : 10;
    const slotHours =
      options.slotHoursPhnomPenh && options.slotHoursPhnomPenh.length > 0
        ? options.slotHoursPhnomPenh.filter(
            (h) => Number.isInteger(h) && h >= 7 && h <= 20,
          )
        : [9, 11, 14, 16];
    const slotDurationMinutes =
      typeof options.slotDurationMinutes === 'number' &&
      Number.isInteger(options.slotDurationMinutes) &&
      options.slotDurationMinutes >= 15 &&
      options.slotDurationMinutes <= 180
        ? options.slotDurationMinutes
        : 45;
    const weekendRestDays = new Set<number>(
      options.weekendRestDayIndexes && options.weekendRestDayIndexes.length > 0
        ? options.weekendRestDayIndexes
        : [0], // Sunday full rest in Cambodia
    );

    const endDate = new Date(parsedStart.utcDate.getTime());
    endDate.setUTCDate(endDate.getUTCDate() + daysAhead - 1);

    const years = new Set<number>([
      parsedStart.year,
      endDate.getUTCFullYear(),
    ]);

    const holidayByIsoDate = new Map<
      string,
      { nameEn: string; nameKh: string }
    >();

    if (this.holidayCalendarClash) {
      for (const year of years) {
        try {
          const rows = await this.holidayCalendarClash.getTenantHolidayCalendar(
            tenantId,
            year,
            { branchId: options.branchId ?? undefined },
          );
          for (const row of rows) {
            const observedIso =
              row.observedDate instanceof Date
                ? formatDateIsoUtc(row.observedDate)
                : String(row.observedDate).slice(0, 10);
            const officialIso =
              row.officialKhDate instanceof Date
                ? formatDateIsoUtc(row.officialKhDate)
                : String(row.officialKhDate).slice(0, 10);
            const entry = {
              nameEn: row.holidayNameEn,
              nameKh: row.holidayNameKh,
            };
            if (observedIso) holidayByIsoDate.set(observedIso, entry);
            if (officialIso && !holidayByIsoDate.has(officialIso)) {
              holidayByIsoDate.set(officialIso, entry);
            }
          }
        } catch (err) {
          this.logger.warn(
            `Holiday calendar lookup failed for tenant=${tenantId} year=${year}: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }
    }

    const slots: SuggestedInterviewSlot[] = [];
    const skippedDays: SkippedInterviewDay[] = [];

    for (let offset = 0; offset < daysAhead; offset += 1) {
      const current = new Date(parsedStart.utcDate.getTime());
      current.setUTCDate(current.getUTCDate() + offset);
      const isoDate = formatDateIsoUtc(current);
      const holiday = holidayByIsoDate.get(isoDate);

      if (holiday) {
        const clash = this.holidayCalendarClash?.resolveClash(current, {
          weekendRestDayIndexes: [...weekendRestDays],
        });
        skippedDays.push({
          date: isoDate,
          reason: 'CAMBODIA_PUBLIC_HOLIDAY',
          clashCase: clash?.clashCase ?? 'WEEKDAY_NORMAL',
          holidayNameEn: holiday.nameEn,
          holidayNameKh: holiday.nameKh,
          warningEn: `Skipped ${isoDate} — Cambodian public holiday: ${holiday.nameEn}.`,
          warningKh: `បានរំលងថ្ងៃទី ${isoDate} — ថ្ងៃឈប់សម្រាកបុណ្យជាតិ៖ ${holiday.nameKh}។`,
        });
        continue;
      }

      if (weekendRestDays.has(current.getUTCDay())) {
        skippedDays.push({
          date: isoDate,
          reason: 'WEEKEND_REST_DAY',
          clashCase: 'SUNDAY_FULL_REST',
          holidayNameEn: null,
          holidayNameKh: null,
          warningEn: `Skipped ${isoDate} — weekly rest day.`,
          warningKh: `បានរំលងថ្ងៃទី ${isoDate} — ថ្ងៃឈប់សម្រាកប្រចាំសប្តាហ៍។`,
        });
        continue;
      }

      for (const localHour of slotHours) {
        const startTotalMin = localHour * 60;
        const endTotalMin = startTotalMin + slotDurationMinutes;
        const endHour = Math.floor(endTotalMin / 60);
        const endMin = endTotalMin % 60;

        const startTimeLocal = `${pad2(localHour)}:00`;
        const endTimeLocal = `${pad2(endHour)}:${pad2(endMin)}`;

        const startUtc = new Date(
          Date.UTC(
            current.getUTCFullYear(),
            current.getUTCMonth(),
            current.getUTCDate(),
            localHour - PHNOM_PENH_UTC_OFFSET_HOURS,
            0,
            0,
          ),
        );
        const endUtc = new Date(
          startUtc.getTime() + slotDurationMinutes * 60_000,
        );

        slots.push({
          date: isoDate,
          startTimeLocal,
          endTimeLocal,
          timezone: 'Asia/Phnom_Penh',
          isoStartUtc: startUtc.toISOString(),
          isoEndUtc: endUtc.toISOString(),
          labelEn: `${isoDate} · ${startTimeLocal}–${endTimeLocal} ICT`,
          labelKh: `ថ្ងៃទី ${isoDate} · ម៉ោង ${startTimeLocal}–${endTimeLocal} (ភ្នំពេញ)`,
        });
      }
    }

    return {
      tenantId,
      branchId: options.branchId ?? null,
      startDate: startDateStr,
      daysAhead,
      timezone: 'Asia/Phnom_Penh',
      slots,
      skippedDays,
    };
  }

  /**
   * Superpower 4B: Builds a verified Telegram deep link (`?start=apply_<jobCode>`)
   * for zero-friction CV drop-in via QR poster, Facebook, or Khmer24 job listings.
   */
  buildTelegramApplyLink(
    botUsername: string,
    jobCode: string,
  ): TelegramApplyLinkResult {
    const cleanBot = String(botUsername ?? '')
      .trim()
      .replace(/^@+/, '');
    if (!TELEGRAM_BOT_USERNAME_RE.test(cleanBot)) {
      throw new BadRequestException(
        'Invalid Telegram botUsername (expected 5–32 letters, digits, or underscores).',
      );
    }

    const sanitizedCode = String(jobCode ?? '')
      .trim()
      .replace(/[^A-Za-z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48);
    if (!sanitizedCode || !TELEGRAM_JOB_CODE_RE.test(sanitizedCode)) {
      throw new BadRequestException(
        'Invalid jobCode for Telegram apply deep link.',
      );
    }

    const startPayload = `apply_${sanitizedCode}`;
    const deepLinkUrl = `https://t.me/${cleanBot}?start=${startPayload}`;

    return {
      botUsername: cleanBot,
      jobCode: sanitizedCode,
      startPayload,
      deepLinkUrl,
      qrPayload: deepLinkUrl,
    };
  }

  /**
   * Superpower 4C: Enqueues a strictly blind-screened (`ANON-XXXX`, zero PII)
   * Tier-A candidate alert into `telegram_outbox` for the tenant's HR group chat.
   */
  async enqueueBlindTierAAlert(
    input: EnqueueBlindTierAAlertInput,
  ): Promise<EnqueueBlindTierAAlertResult> {
    const reporting = this.telegramReporting ?? this.fallbackTelegramReporting;
    const anonymizedCode =
      input.anonymizedCode?.trim() ||
      `ANON-${input.applicationId.slice(0, 8).toUpperCase()}`;
    const dedupeKey = `rec-tier-a:${input.tenantId}:${input.applicationId}`;

    const safeTitle = reporting.escapeHtml(input.jobTitle.trim());
    const safeChannel = reporting.escapeHtml(
      (input.sourceChannel ?? 'DIRECT').trim(),
    );
    const scoreLine = `${Number(input.compositeScore).toFixed(1)}/100 (Tier ${input.rankTier})`;
    const skillsLine =
      typeof input.matchedSkillsCount === 'number' &&
      typeof input.requiredSkillsCount === 'number'
        ? ` | Skills: ${input.matchedSkillsCount}/${input.requiredSkillsCount}`
        : '';

    const rawText = [
      `[NEXHR Blind Screening — Tier ${input.rankTier} Match]`,
      `Position / តំណែង: ${safeTitle}`,
      `Candidate Code / កូដបេក្ខជន: ${anonymizedCode}`,
      `Score / ពិន្ទុ: ${scoreLine}${skillsLine}`,
      `Channel / ប្រភព: ${safeChannel}`,
      `PII Masked (BR-22) — Review in NEXHR Recruitment.`,
    ].join('\n');
    const messagePreview = reporting.capMessageLength(rawText);

    if (!this.integrationsService) {
      return {
        queued: false,
        dispatched: false,
        attemptId: null,
        chatId: null,
        anonymizedCode,
        dedupeKey,
        messagePreview,
        skippedReason: 'INTEGRATIONS_SERVICE_UNAVAILABLE',
      };
    }

    const config = await this.integrationsService.getTelegramGroupConfig(
      input.tenantId,
    );
    const targetChatId =
      input.chatIdOverride?.trim() ||
      (config?.isEnabled ? config.hrGroupChatId?.trim() : null) ||
      null;

    if (!targetChatId) {
      return {
        queued: false,
        dispatched: false,
        attemptId: null,
        chatId: null,
        anonymizedCode,
        dedupeKey,
        messagePreview,
        skippedReason: 'TELEGRAM_HR_GROUP_NOT_CONFIGURED',
      };
    }

    const safePayload = sanitizeTelegramApprovalSummary({
      text: messagePreview,
      jobId: input.jobId,
      applicationId: input.applicationId,
      anonymizedCode,
      rankTier: input.rankTier,
      compositeScore: Number(input.compositeScore),
      detScore: input.detScore ?? null,
      bm25Score: input.bm25Score ?? null,
      semanticScore: input.semanticScore ?? null,
      sourceChannel: input.sourceChannel ?? 'DIRECT',
      blindMode: true,
      triggeredBy: input.actorUserId ?? 'system',
      queuedAt: new Date().toISOString(),
    });

    const attempt = await this.integrationsService.logDeliveryAttempt({
      tenantId: input.tenantId,
      channel: 'TELEGRAM',
      recipient: reporting.validateChatId(targetChatId),
      messageType: 'RECRUITMENT_TIER_A_ALERT',
      dedupeKey,
      status: 'PENDING',
      payload: safePayload,
    });

    let dispatched = false;
    if (this.notificationsQueue) {
      try {
        await this.notificationsQueue.add('notifications-dispatch', {
          tenantId: input.tenantId,
          outboxId: attempt.attemptId,
          batchSize: 1,
        });
        dispatched = true;
      } catch (err) {
        this.logger.warn(
          `BullMQ notifications-dispatch skipped for Tier-A alert ${input.applicationId}: ${reporting.redactBotToken(err instanceof Error ? err.message : String(err))}`,
        );
      }
    }

    return {
      queued: true,
      dispatched,
      attemptId: attempt.attemptId,
      chatId: targetChatId,
      anonymizedCode,
      dedupeKey,
      messagePreview,
    };
  }

  /**
   * Superpower 5: Emits `recruitment.candidate.converted` so IntegrationsService
   * auto-enrolls the new hire on active branch biometric devices (`SET_USER_INFO`)
   * with zero circular NestJS imports.
   */
  emitCandidateConvertedEvent(event: RecruitmentCandidateConvertedEvent): boolean {
    if (!this.eventEmitter) {
      return false;
    }
    return this.eventEmitter.emit(RECRUITMENT_CANDIDATE_CONVERTED_EVENT, event);
  }
}
