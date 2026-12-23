import { Module } from '@nestjs/common';
import { RecruitmentController } from './api/recruitment.controller';
import { RecruitmentService } from './services/recruitment.service';
import { JobPipelineBlindScreeningService } from './services/sub-modules/job-pipeline-blind-screening.service';
import { ZeroCostParserOcrService } from './services/sub-modules/zero-cost-parser-ocr.service';
import { HybridScoringTaxonomyService } from './services/sub-modules/hybrid-scoring-taxonomy.service';
import { RECRUITMENT_REPOSITORY } from './data-access/interfaces/recruitment.repository.interface';
import { PrismaRecruitmentRepository } from './data-access/prisma/prisma-recruitment.repository';

@Module({
  controllers: [RecruitmentController],
  providers: [
    RecruitmentService,
    JobPipelineBlindScreeningService,
    ZeroCostParserOcrService,
    HybridScoringTaxonomyService,
    {
      provide: RECRUITMENT_REPOSITORY,
      useClass: PrismaRecruitmentRepository,
    },
  ],
  exports: [RecruitmentService, RECRUITMENT_REPOSITORY],
})
export class RecruitmentModule {}
