import { Module } from '@nestjs/common';
import { AuditLogsController } from './api/audit-logs.controller';
import { DynamicConfigAuditController } from './api/dynamic-config-audit.controller';
import { DYNAMIC_CONFIG_REPOSITORY } from './data-access/interfaces/dynamic-config.repository.interface';
import { PrismaDynamicConfigRepository } from './data-access/prisma/prisma-dynamic-config.repository';
import { DynamicConfigAuditService } from './services/dynamic-config-audit.service';
import { ApprovalWorkflowDagService } from './services/sub-modules/approval-workflow-dag.service';
import { JsonbZodCustomFieldsService } from './services/sub-modules/jsonb-zod-custom-fields.service';
import { MetaConfigService } from './services/sub-modules/meta-config.service';
import { SandboxRollbackGovernanceService } from './services/sub-modules/sandbox-rollback-governance.service';
import { WormAuditReportBuilderService } from './services/sub-modules/worm-audit-report-builder.service';

@Module({
  controllers: [DynamicConfigAuditController, AuditLogsController],
  providers: [
    {
      provide: DYNAMIC_CONFIG_REPOSITORY,
      useClass: PrismaDynamicConfigRepository,
    },
    JsonbZodCustomFieldsService,
    ApprovalWorkflowDagService,
    SandboxRollbackGovernanceService,
    WormAuditReportBuilderService,
    MetaConfigService,
    DynamicConfigAuditService,
  ],
  exports: [
    DynamicConfigAuditService,
    DYNAMIC_CONFIG_REPOSITORY,
    JsonbZodCustomFieldsService,
    ApprovalWorkflowDagService,
    MetaConfigService,
  ],
})
export class DynamicConfigAuditModule {}
