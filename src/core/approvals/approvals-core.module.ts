import { Global, Module } from '@nestjs/common';
import { ApprovalRegistryService } from './approval-registry.service';

/**
 * Global core module exposing `ApprovalRegistryService` so domain modules
 * register Pattern A (`ApprovalEntityAdapter`) and Pattern B (`MutationExecutor`)
 * handlers during `OnModuleInit` with zero circular NestJS dependencies.
 */
@Global()
@Module({
  providers: [ApprovalRegistryService],
  exports: [ApprovalRegistryService],
})
export class ApprovalsCoreModule {}
