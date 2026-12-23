import { Global, Module } from '@nestjs/common';
import { RulePipelineRunner } from './rule-pipeline.runner';

@Global()
@Module({
  providers: [RulePipelineRunner],
  exports: [RulePipelineRunner],
})
export class RuleEngineModule {}
