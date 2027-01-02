import { Module } from '@nestjs/common';
import { AttendanceLeaveModule } from '../attendance-leave/attendance-leave.module';
import { HolidayCalendarClashService } from '../attendance-leave/services/sub-modules/holiday-calendar-clash.service';
import { DynamicConfigAuditModule } from '../dynamic-config-audit/dynamic-config-audit.module';
import { IntegrationsModule } from '../integrations/integrations.module';
import { PayrollComplianceModule } from '../payroll-compliance/payroll-compliance.module';
import { CambodianStatutoryEnginesService } from '../payroll-compliance/services/sub-modules/cambodian-statutory-engines.service';
import { StatutoryInheritanceFormulaService } from '../payroll-compliance/services/sub-modules/statutory-inheritance-formula.service';
import { RecruitmentController } from './api/recruitment.controller';
import { RECRUITMENT_REPOSITORY } from './data-access/interfaces/recruitment.repository.interface';
import { PrismaRecruitmentRepository } from './data-access/prisma/prisma-recruitment.repository';
import { RecruitmentService } from './services/recruitment.service';
import { BilingualSkillGraphService } from './services/sub-modules/bilingual-skill-graph.service';
import { CriteriaInterviewIntelService } from './services/sub-modules/criteria-interview-intel.service';
import { CvAuthenticityExtractorService } from './services/sub-modules/cv-authenticity-extractor.service';
import { HybridScoringTaxonomyService } from './services/sub-modules/hybrid-scoring-taxonomy.service';
import { JobPipelineBlindScreeningService } from './services/sub-modules/job-pipeline-blind-screening.service';
import {
  EMBEDDING_PROVIDER_PORT,
  LOCAL_RERANKER_PORT,
  LocalOnnxEmbeddingService,
} from './services/sub-modules/local-onnx-embedding.service';
import {
  RecruitmentApprovalExecutorsService,
  RecruitmentEcosystemService,
} from './services/sub-modules/recruitment-ecosystem.service';
import { RecruitmentIntelligenceOrchestratorService } from './services/sub-modules/recruitment-intelligence-orchestrator.service';
import { RubricSimulatorService } from './services/sub-modules/rubric-simulator.service';
import { ZeroCostParserOcrService } from './services/sub-modules/zero-cost-parser-ocr.service';

@Module({
  imports: [
    DynamicConfigAuditModule,
    IntegrationsModule,
    AttendanceLeaveModule,
    PayrollComplianceModule,
  ],
  controllers: [RecruitmentController],
  providers: [
    RecruitmentService,
    RecruitmentIntelligenceOrchestratorService,
    JobPipelineBlindScreeningService,
    ZeroCostParserOcrService,
    HybridScoringTaxonomyService,
    LocalOnnxEmbeddingService,
    {
      provide: EMBEDDING_PROVIDER_PORT,
      useExisting: LocalOnnxEmbeddingService,
    },
    {
      provide: LOCAL_RERANKER_PORT,
      useExisting: LocalOnnxEmbeddingService,
    },
    BilingualSkillGraphService,
    CvAuthenticityExtractorService,
    CriteriaInterviewIntelService,
    RubricSimulatorService,
    HolidayCalendarClashService,
    CambodianStatutoryEnginesService,
    StatutoryInheritanceFormulaService,
    RecruitmentEcosystemService,
    RecruitmentApprovalExecutorsService,
    {
      provide: RECRUITMENT_REPOSITORY,
      useClass: PrismaRecruitmentRepository,
    },
  ],
  exports: [
    RecruitmentService,
    RecruitmentIntelligenceOrchestratorService,
    RecruitmentEcosystemService,
    RECRUITMENT_REPOSITORY,
  ],
})
export class RecruitmentModule {}
