import { Global, Inject, Module, OnModuleInit } from '@nestjs/common';
import { KnowledgePrepService } from './knowledge-prep.service';
import {
  KNOWLEDGE_REPOSITORY_TOKEN,
  PrismaKnowledgeRepository,
  type IKnowledgeRepository,
} from './prisma-knowledge.repository';

@Global()
@Module({
  providers: [
    KnowledgePrepService,
    PrismaKnowledgeRepository,
    {
      provide: KNOWLEDGE_REPOSITORY_TOKEN,
      useExisting: PrismaKnowledgeRepository,
    },
  ],
  exports: [
    KnowledgePrepService,
    PrismaKnowledgeRepository,
    KNOWLEDGE_REPOSITORY_TOKEN,
  ],
})
export class KnowledgePrepModule implements OnModuleInit {
  constructor(
    private readonly knowledgePrep: KnowledgePrepService,
    @Inject(KNOWLEDGE_REPOSITORY_TOKEN)
    private readonly repository: IKnowledgeRepository,
  ) {}

  onModuleInit(): void {
    this.knowledgePrep.registerDryRunHook(this.repository);
    this.knowledgePrep.registerFreezeHook(this.repository);
    this.knowledgePrep.registerWormHook(this.repository);
  }
}
