import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { EventEmitterModule } from '@nestjs/event-emitter';
import { ClsModule } from 'nestjs-cls';
import { HealthController } from './common/health/health.controller';
import { KnowledgePrepModule } from './core/knowledge-prep/knowledge-prep.module';
import { PrismaModule } from './core/prisma/prisma.module';
import { RuleEngineModule } from './core/rule-engine/rule-engine.module';
import { AttendanceLeaveModule } from './modules/attendance-leave/attendance-leave.module';
import { AuthIamModule } from './modules/auth-iam/auth-iam.module';
import { CoreHrModule } from './modules/core-hr/core-hr.module';
import { DynamicConfigAuditModule } from './modules/dynamic-config-audit/dynamic-config-audit.module';
import { IntegrationsModule } from './modules/integrations/integrations.module';
import { PayrollComplianceModule } from './modules/payroll-compliance/payroll-compliance.module';
import { RecruitmentModule } from './modules/recruitment/recruitment.module';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    ClsModule.forRoot({
      global: true,
      middleware: { mount: true },
    }),
    EventEmitterModule.forRoot(),
    PrismaModule,
    RuleEngineModule,
    KnowledgePrepModule,
    AuthIamModule,
    CoreHrModule,
    AttendanceLeaveModule,
    PayrollComplianceModule,
    RecruitmentModule,
    IntegrationsModule,
    DynamicConfigAuditModule,
  ],
  controllers: [HealthController],
})
export class AppModule {}
