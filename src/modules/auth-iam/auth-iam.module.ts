import { Global, Module } from '@nestjs/common';
import { AuthIamController } from './api/auth-iam.controller';
import { RbacController } from './api/rbac.controller';
import { AUTH_RBAC_REPOSITORY } from './data-access/interfaces/auth-rbac.repository.interface';
import { PrismaAuthRbacRepository } from './data-access/prisma/prisma-auth-rbac.repository';
import { AuthIamService } from './services/auth-iam.service';
import { BreakGlassJitService } from './services/sub-modules/break-glass-jit.service';
import { DynamicRbacEngineService } from './services/sub-modules/dynamic-rbac-engine.service';
import { LeanNestAuthRtrService } from './services/sub-modules/lean-nest-auth-rtr.service';
import { RbacManagementService } from './services/sub-modules/rbac-management.service';
import { RbacSafetyGuardService } from './services/sub-modules/rbac-safety-guard.service';
import { UserPreferencesBrandingService } from './services/sub-modules/user-preferences-branding.service';
import { WebAuthnPasskeyService } from './services/sub-modules/webauthn-passkey.service';

@Global()
@Module({
  controllers: [AuthIamController, RbacController],
  providers: [
    AuthIamService,
    LeanNestAuthRtrService,
    WebAuthnPasskeyService,
    DynamicRbacEngineService,
    BreakGlassJitService,
    RbacSafetyGuardService,
    RbacManagementService,
    UserPreferencesBrandingService,
    {
      provide: AUTH_RBAC_REPOSITORY,
      useClass: PrismaAuthRbacRepository,
    },
  ],
  exports: [
    AuthIamService,
    LeanNestAuthRtrService,
    WebAuthnPasskeyService,
    DynamicRbacEngineService,
    BreakGlassJitService,
    RbacSafetyGuardService,
    RbacManagementService,
    UserPreferencesBrandingService,
    AUTH_RBAC_REPOSITORY,
  ],
})
export class AuthIamModule {}
