import { Module } from '@nestjs/common';
import { AuditLogsController } from './api/audit-logs.controller';
import { DocumentTemplatesController } from './api/document-templates.controller';
import { DynamicConfigAuditController } from './api/dynamic-config-audit.controller';
import { DOCUMENT_TEMPLATES_REPOSITORY } from './data-access/interfaces/document-templates.repository.interface';
import { DYNAMIC_CONFIG_REPOSITORY } from './data-access/interfaces/dynamic-config.repository.interface';
import { PrismaDocumentTemplatesRepository } from './data-access/prisma/prisma-document-templates.repository';
import { PrismaDynamicConfigRepository } from './data-access/prisma/prisma-dynamic-config.repository';
import { DynamicConfigAuditService } from './services/dynamic-config-audit.service';
import { ApprovalWorkflowDagService } from './services/sub-modules/approval-workflow-dag.service';
import { ConfigApprovalAdaptersService } from './services/sub-modules/config-approval-adapters.service';
import { DocumentTemplateService } from './services/sub-modules/document-template.service';
import { JsonbZodCustomFieldsService } from './services/sub-modules/jsonb-zod-custom-fields.service';
import { MetaConfigService } from './services/sub-modules/meta-config.service';
import { SandboxRollbackGovernanceService } from './services/sub-modules/sandbox-rollback-governance.service';
import { WormAuditReportBuilderService } from './services/sub-modules/worm-audit-report-builder.service';

@Module({
  controllers: [
    DynamicConfigAuditController,
    AuditLogsController,
    DocumentTemplatesController,
  ],
  providers: [
    {
      provide: DYNAMIC_CONFIG_REPOSITORY,
      useClass: PrismaDynamicConfigRepository,
    },
    {
      provide: DOCUMENT_TEMPLATES_REPOSITORY,
      useClass: PrismaDocumentTemplatesRepository,
    },
    JsonbZodCustomFieldsService,
    ApprovalWorkflowDagService,
    SandboxRollbackGovernanceService,
    WormAuditReportBuilderService,
    MetaConfigService,
    ConfigApprovalAdaptersService,
    DocumentTemplateService,
    DynamicConfigAuditService,
  ],
  exports: [
    DynamicConfigAuditService,
    DYNAMIC_CONFIG_REPOSITORY,
    DOCUMENT_TEMPLATES_REPOSITORY,
    JsonbZodCustomFieldsService,
    ApprovalWorkflowDagService,
    MetaConfigService,
    ConfigApprovalAdaptersService,
    DocumentTemplateService,
  ],
})
export class DynamicConfigAuditModule {}
