import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class ApprovalInboxItemDto {
  @ApiProperty({ type: String, format: 'uuid' }) workflowId!: string;
  @ApiProperty({ type: String, nullable: true }) actionKey!: string | null;
  @ApiProperty({ type: String }) targetEntityType!: string;
  @ApiProperty({ type: String }) targetEntityId!: string;
  @ApiProperty({ type: Number }) targetVersion!: number;
  @ApiProperty({ type: String, format: 'uuid' }) requesterId!: string;
  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  subjectUserId!: string | null;
  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  branchId!: string | null;
  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  departmentId!: string | null;
  @ApiProperty({ type: Number }) currentStage!: number;
  @ApiProperty({ type: Number }) totalStages!: number;
  @ApiProperty({ type: String }) decision!: string;
  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  dueAt!: Date | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  escalateAt!: Date | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  decidedAt!: Date | null;
  @ApiProperty({ type: Boolean }) isOverdue!: boolean;
  @ApiProperty({ type: Boolean }) canAct!: boolean;
  @ApiProperty({ type: Boolean }) canViewUpcoming!: boolean;
  @ApiProperty({ type: String }) viewRole!: string;
  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  actedOnBehalfOfId!: string | null;
  @ApiProperty({ type: String }) labelEn!: string;
  @ApiProperty({ type: String }) labelKh!: string;
  @ApiProperty({ type: String, nullable: true }) comment!: string | null;
  @ApiProperty({ type: String, format: 'date-time' }) createdAt!: Date;
}

export class ApprovalInboxPageResponseDto {
  @ApiProperty({ type: () => [ApprovalInboxItemDto] })
  items!: ApprovalInboxItemDto[];
  @ApiProperty({ type: Number }) total!: number;
  @ApiProperty({ type: Number }) page!: number;
  @ApiProperty({ type: Number }) limit!: number;
}

export class ApprovalInboxCountsResponseDto {
  @ApiProperty({ type: Number }) needsMyAction!: number;
  @ApiProperty({ type: Number }) submittedByMe!: number;
  @ApiProperty({ type: Number }) needsRevision!: number;
  @ApiProperty({ type: Number }) teamUpcoming!: number;
  @ApiProperty({ type: Number }) overdue!: number;
}

export class ApprovalReviewMetricDto {
  @ApiProperty({ type: String }) labelEn!: string;
  @ApiProperty({ type: String }) labelKh!: string;
  @ApiProperty({ type: String }) value!: string;
  @ApiPropertyOptional({ type: String }) tone?: string;
}

export class ApprovalDiffItemDto {
  @ApiProperty({ type: String }) field!: string;
  @ApiPropertyOptional({ type: String }) labelEn?: string;
  @ApiPropertyOptional({ type: String }) labelKh?: string;
  @ApiProperty({
    type: 'object',
    additionalProperties: true,
    nullable: true,
    description: 'Previous value (or [REDACTED_SENSITIVE] when reviewer lacks PII clearance).',
  })
  before!: unknown;
  @ApiProperty({
    type: 'object',
    additionalProperties: true,
    nullable: true,
    description: 'Proposed value (or [REDACTED_SENSITIVE] when reviewer lacks PII clearance).',
  })
  after!: unknown;
  @ApiPropertyOptional({ type: Boolean }) redacted?: boolean;
  @ApiPropertyOptional({ type: String }) requiredPiiTier?: string;
}

export class ApprovalReviewContextDto {
  @ApiProperty({ type: String }) titleEn!: string;
  @ApiProperty({ type: String }) titleKh!: string;
  @ApiProperty({ type: String }) summaryEn!: string;
  @ApiProperty({ type: String }) summaryKh!: string;
  @ApiPropertyOptional({ type: String, nullable: true }) requesterName?: string | null;
  @ApiPropertyOptional({ type: String, nullable: true }) subjectName?: string | null;
  @ApiPropertyOptional({ type: String, nullable: true }) subjectEmployeeCode?: string | null;
  @ApiPropertyOptional({ type: () => [ApprovalReviewMetricDto] })
  metrics?: ApprovalReviewMetricDto[];
  @ApiPropertyOptional({ type: [String] }) warnings?: string[];
  @ApiPropertyOptional({ type: () => [ApprovalDiffItemDto] })
  beforeAfterDiff?: ApprovalDiffItemDto[];
  @ApiPropertyOptional({ type: String, nullable: true }) deepLinkPath?: string | null;
}

export class FrozenApprovalStageDto {
  @ApiProperty({ type: String }) stageId!: string;
  @ApiProperty({ type: Number }) stageOrder!: number;
  @ApiProperty({ type: Number }) originalStageOrder!: number;
  @ApiProperty({ type: String }) mode!: string;
  @ApiProperty({ type: Number }) quorum!: number;
  @ApiProperty({ type: String }) approverType!: string;
  @ApiProperty({ type: String }) approverRef!: string;
  @ApiProperty({ type: String, nullable: true }) labelEn!: string | null;
  @ApiProperty({ type: String, nullable: true }) labelKh!: string | null;
  @ApiProperty({ type: String }) onRevisionAction!: string;
  @ApiProperty({ type: Number }) slaHours!: number;
  @ApiProperty({ type: String, nullable: true }) escalateToRef!: string | null;
  @ApiProperty({ type: Boolean }) allowTelegramTap!: boolean;
  @ApiProperty({ type: Boolean }) requireStepUpMfa!: boolean;
  @ApiProperty({ type: [String] }) resolvedApproverUserIds!: string[];
  @ApiProperty({ type: String }) fallbackTierUsed!: string;
  @ApiProperty({ type: String, nullable: true }) fallbackReason!: string | null;
  @ApiProperty({ type: [String] }) delegatedFromUserIds!: string[];
}

export class ApprovalActionLogItemDto {
  @ApiProperty({ type: String, format: 'uuid' }) actionLogId!: string;
  @ApiProperty({ type: Number }) stageOrder!: number;
  @ApiProperty({ type: String, format: 'uuid' }) actorUserId!: string;
  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  onBehalfOfId!: string | null;
  @ApiProperty({ type: String }) decision!: string;
  @ApiProperty({ type: String }) channel!: string;
  @ApiProperty({ type: String, nullable: true }) comment!: string | null;
  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  wormAuditId!: string | null;
  @ApiProperty({ type: String, format: 'date-time' }) decidedAt!: Date;
}

export class ApprovalChangeRequestDetailDto {
  @ApiProperty({ type: String, format: 'uuid' }) changeRequestId!: string;
  @ApiProperty({ type: String, nullable: true }) actionKey!: string | null;
  @ApiProperty({ type: String, nullable: true }) operationType!: string | null;
  @ApiProperty({ type: Number }) baseVersion!: number;
  @ApiProperty({ type: String }) status!: string;
  @ApiProperty({ type: String }) summaryEn!: string;
  @ApiProperty({ type: String }) summaryKh!: string;
  @ApiProperty({ type: 'object', additionalProperties: true, nullable: true })
  beforeJson!: Record<string, unknown> | null;
  @ApiProperty({ type: 'object', additionalProperties: true })
  proposedJson!: Record<string, unknown>;
  @ApiProperty({ type: () => [ApprovalDiffItemDto] })
  diffItems!: ApprovalDiffItemDto[];
  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  executedAt!: Date | null;
  @ApiProperty({ type: String, nullable: true }) executionError!: string | null;
}

export class ApprovalWorkflowDetailResponseDto {
  @ApiProperty({ type: 'object', additionalProperties: true })
  workflow!: Record<string, unknown>;
  @ApiProperty({ type: () => [FrozenApprovalStageDto] })
  stages!: FrozenApprovalStageDto[];
  @ApiProperty({ type: () => [ApprovalActionLogItemDto] })
  actionLogs!: ApprovalActionLogItemDto[];
  @ApiProperty({ type: () => ApprovalReviewContextDto })
  reviewContext!: ApprovalReviewContextDto;
  @ApiProperty({ type: Boolean }) canAct!: boolean;
  @ApiProperty({ type: Boolean }) canViewUpcoming!: boolean;
  @ApiProperty({ type: Boolean }) canRebase!: boolean;
  @ApiProperty({ type: String }) viewRole!: string;
  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  actedOnBehalfOfId!: string | null;
  @ApiProperty({ type: () => ApprovalChangeRequestDetailDto, nullable: true })
  changeRequest!: ApprovalChangeRequestDetailDto | null;
}

export class DecideWorkflowResponseDto {
  @ApiProperty({ type: String, format: 'uuid' }) workflowId!: string;
  @ApiProperty({ type: String }) decision!: string;
  @ApiProperty({ type: Number }) currentStage!: number;
  @ApiProperty({ type: Number }) totalStages!: number;
  @ApiPropertyOptional({ type: Boolean }) executed?: boolean;
  @ApiPropertyOptional({ type: 'object', additionalProperties: true })
  executionSummary?: Record<string, unknown>;
}

export class RebaseWorkflowResponseDto {
  @ApiProperty({ type: String, format: 'uuid' }) previousWorkflowId!: string;
  @ApiProperty({ type: String, format: 'uuid' }) workflowId!: string;
  @ApiProperty({ type: String, format: 'uuid' }) changeRequestId!: string;
  @ApiProperty({ type: Number }) targetVersion!: number;
}

export class ApprovalFloorMetadataDto {
  @ApiProperty({ type: Boolean }) fourEyes!: boolean;
  @ApiProperty({ type: Boolean }) stepUpMfa!: boolean;
  @ApiProperty({ type: Boolean }) allowTelegramTap!: boolean;
}

export class MergedApprovalPolicyItemDto {
  @ApiProperty({ type: String }) actionId!: string;
  @ApiProperty({ type: String }) permissionTarget!: string;
  @ApiProperty({ type: String }) module!: string;
  @ApiProperty({ type: String }) subModule!: string;
  @ApiProperty({ type: String }) labelEn!: string;
  @ApiProperty({ type: String }) labelKh!: string;
  @ApiProperty({ type: String }) descriptionEn!: string;
  @ApiProperty({ type: String }) descriptionKh!: string;
  @ApiProperty({ type: String }) approvalMode!: string;
  @ApiProperty({ type: String }) pattern!: string;
  @ApiProperty({ type: String }) sensitivity!: string;
  @ApiProperty({ type: String }) piiTier!: string;
  @ApiProperty({ type: String, nullable: true }) fieldDiffGroup!: string | null;
  @ApiProperty({ type: [String] }) conditionFields!: string[];
  @ApiProperty({ type: () => ApprovalFloorMetadataDto })
  floor!: ApprovalFloorMetadataDto;
  @ApiProperty({ type: Boolean }) isLockedFloor!: boolean;
  @ApiProperty({ type: Boolean }) hasCustomPolicy!: boolean;
  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  policyId!: string | null;
  @ApiProperty({ type: Number }) version!: number;
  @ApiProperty({ type: Boolean }) isActive!: boolean;
  @ApiProperty({ type: Boolean }) requireApproval!: boolean;
  @ApiProperty({ type: Boolean }) ownerBypassOptional!: boolean;
  @ApiProperty({ type: Boolean }) allowTelegramTap!: boolean;
  @ApiProperty({ type: Boolean }) requireStepUpMfa!: boolean;
  @ApiProperty({ type: 'object', additionalProperties: true, nullable: true })
  conditionsJson!: Record<string, unknown> | null;
  @ApiProperty({ type: [String] }) fallbackChainJson!: string[];
  @ApiProperty({
    type: 'array',
    items: { type: 'object', additionalProperties: true },
  })
  stages!: Record<string, unknown>[];
  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  updatedAt!: Date | null;
}

export class ApplyGovernancePresetResponseDto {
  @ApiProperty({ type: String }) preset!: string;
  @ApiProperty({ type: Number }) updatedCount!: number;
  @ApiProperty({ type: [String] }) enabledActions!: string[];
  @ApiProperty({ type: [String] }) disabledActions!: string[];
}

export class SimulateApprovalPolicyResponseDto {
  @ApiProperty({ type: String }) actionKey!: string;
  @ApiProperty({ type: Boolean }) policyActive!: boolean;
  @ApiProperty({ type: Number }) policyVersion!: number;
  @ApiProperty({ type: Boolean }) conditionMatched!: boolean;
  @ApiProperty({ type: Boolean }) ownerBypassOptional!: boolean;
  @ApiProperty({ type: Boolean }) isLockedFloor!: boolean;
  @ApiProperty({ type: Boolean }) soloOwnerRequired!: boolean;
  @ApiProperty({
    type: 'array',
    items: { type: 'object', additionalProperties: true },
  })
  stages!: Record<string, unknown>[];
  @ApiProperty({
    type: 'array',
    items: { type: 'object', additionalProperties: true },
  })
  deduplicatedStages!: Record<string, unknown>[];
  @ApiProperty({
    type: 'array',
    items: { type: 'object', additionalProperties: true },
  })
  activeDelegates!: Record<string, unknown>[];
  @ApiProperty({ type: [String] }) warnings!: string[];
}

export class ApprovalDelegationItemDto {
  @ApiProperty({ type: String, format: 'uuid' }) delegationId!: string;
  @ApiProperty({ type: String, format: 'uuid' }) tenantId!: string;
  @ApiProperty({ type: String, format: 'uuid' }) fromUserId!: string;
  @ApiProperty({ type: String, format: 'uuid' }) toUserId!: string;
  @ApiPropertyOptional({ type: String, nullable: true }) fromUserName?: string | null;
  @ApiPropertyOptional({ type: String, nullable: true }) toUserName?: string | null;
  @ApiProperty({ type: [String] }) actionKeys!: string[];
  @ApiProperty({ type: String, format: 'date-time' }) validFrom!: Date;
  @ApiProperty({ type: String, format: 'date-time' }) validTo!: Date;
  @ApiProperty({ type: Boolean }) isActive!: boolean;
}
