import { Global, Module } from '@nestjs/common';
import { KnowledgePrepService } from './knowledge-prep.service';

@Global()
@Module({
  providers: [KnowledgePrepService],
  exports: [KnowledgePrepService],
})
export class KnowledgePrepModule {}
