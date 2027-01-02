import { Global, Module } from '@nestjs/common';
import { ApprovalsController } from './api/approvals.controller';
import { APPROVALS_REPOSITORY } from './data-access/interfaces/approvals.repository.interface';
import { PrismaApprovalsRepository } from './data-access/prisma/prisma-approvals.repository';
import { ApprovalDelegationService } from './services/approval-delegation.service';
import { ApprovalEngineService } from './services/approval-engine.service';
import { ApprovalEnvelopeStagingService } from './services/approval-envelope-staging.service';
import { ApprovalInboxQueryService } from './services/approval-inbox-query.service';
import { ApprovalPolicyService } from './services/approval-policy.service';
import { ApprovalSlaEscalationService } from './services/approval-sla-escalation.service';
import { ApproverFallbackResolverService } from './services/approver-fallback-resolver.service';

@Global()
@Module({
  controllers: [ApprovalsController],
  providers: [
    PrismaApprovalsRepository,
    {
      provide: APPROVALS_REPOSITORY,
      useExisting: PrismaApprovalsRepository,
    },
    ApproverFallbackResolverService,
    ApprovalPolicyService,
    ApprovalDelegationService,
    ApprovalInboxQueryService,
    ApprovalEnvelopeStagingService,
    ApprovalEngineService,
    ApprovalSlaEscalationService,
  ],
  exports: [
    APPROVALS_REPOSITORY,
    ApproverFallbackResolverService,
    ApprovalPolicyService,
    ApprovalDelegationService,
    ApprovalInboxQueryService,
    ApprovalEnvelopeStagingService,
    ApprovalEngineService,
    ApprovalSlaEscalationService,
  ],
})
export class ApprovalsModule {}
