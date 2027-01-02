import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { EventEmitterModule } from '@nestjs/event-emitter';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { ClsModule } from 'nestjs-cls';
import { CsrfGuard, JwtAuthGuard, RbacGuard } from './common/guards';
import { IdempotencyInterceptor } from './common/interceptors/idempotency.interceptor';
import { UniversalApprovalInterceptor } from './common/interceptors/universal-approval.interceptor';
import { ApprovalsCoreModule } from './core/approvals';
import { validateEnv } from './core/config/env.schema';
import { CryptoModule } from './core/crypto/crypto.module';
import { KnowledgePrepModule } from './core/knowledge-prep/knowledge-prep.module';
import { PrismaModule } from './core/prisma/prisma.module';
import { QueuesModule } from './core/queues/queues.module';
import { RuleEngineModule } from './core/rule-engine/rule-engine.module';
import { StorageModule } from './core/storage/storage.module';
import { TypstModule } from './core/typst/typst.module';
import { ApprovalsModule } from './modules/approvals/approvals.module';
import { AttendanceLeaveModule } from './modules/attendance-leave/attendance-leave.module';
import { AuthIamModule } from './modules/auth-iam/auth-iam.module';
import { CoreHrModule } from './modules/core-hr/core-hr.module';
import { DynamicConfigAuditModule } from './modules/dynamic-config-audit/dynamic-config-audit.module';
import { HealthModule } from './modules/health/health.module';
import { IntegrationsModule } from './modules/integrations/integrations.module';
import { PayrollComplianceModule } from './modules/payroll-compliance/payroll-compliance.module';
import { RecruitmentModule } from './modules/recruitment/recruitment.module';
import { SearchModule } from './modules/search/search.module';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      validate: (config) => validateEnv(config),
    }),
    ClsModule.forRoot({
      global: true,
      middleware: { mount: true },
    }),
    EventEmitterModule.forRoot(),
    ThrottlerModule.forRoot([{ ttl: 60000, limit: 120 }]),
    PrismaModule,
    CryptoModule,
    StorageModule,
    TypstModule,
    QueuesModule,
    RuleEngineModule,
    KnowledgePrepModule,
    ApprovalsCoreModule,
    ApprovalsModule,
    HealthModule,
    AuthIamModule,
    CoreHrModule,
    AttendanceLeaveModule,
    PayrollComplianceModule,
    RecruitmentModule,
    IntegrationsModule,
    DynamicConfigAuditModule,
    SearchModule,
  ],
  providers: [
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: APP_GUARD, useClass: CsrfGuard },
    { provide: APP_GUARD, useClass: RbacGuard },
    { provide: APP_INTERCEPTOR, useClass: IdempotencyInterceptor },
    { provide: APP_INTERCEPTOR, useClass: UniversalApprovalInterceptor },
  ],
})
export class AppModule {}
