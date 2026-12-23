import { Inject, Injectable } from '@nestjs/common';
import {
  AUTH_RBAC_REPOSITORY,
  type ActiveUserRoleRecord,
  type IAuthRbacRepository,
} from '../data-access/interfaces/auth-rbac.repository.interface';
import {
  BreakGlassJitService,
  MAX_BREAK_GLASS_TTL_MINUTES,
} from './sub-modules/break-glass-jit.service';
import {
  DynamicRbacEngineService,
  type PermissionEvaluationExplanation,
  type PermissionEvaluationRequest,
} from './sub-modules/dynamic-rbac-engine.service';
import { LeanNestAuthRtrService } from './sub-modules/lean-nest-auth-rtr.service';
import { WebAuthnPasskeyService } from './sub-modules/webauthn-passkey.service';

export interface AuthModuleStatusView {
  module: 'auth-iam';
  status: 'ok';
  subModules: string[];
  tokenAlgorithm: 'RS256' | 'EdDSA';
  refreshTtlDays: number;
  maxBreakGlassTtlMinutes: number;
}

export interface AuthenticatedIdentityView {
  authenticated: boolean;
  tenantId: string | null;
  userId: string | null;
  roleVersion: number | null;
  roles: Array<{ roleId: string; roleName: string; roleVersion: number }>;
}

@Injectable()
export class AuthIamService {
  constructor(
    @Inject(AUTH_RBAC_REPOSITORY)
    private readonly authRbacRepo: IAuthRbacRepository,
    private readonly leanAuthRtr: LeanNestAuthRtrService,
    private readonly webAuthnPasskey: WebAuthnPasskeyService,
    private readonly dynamicRbac: DynamicRbacEngineService,
    private readonly breakGlassJit: BreakGlassJitService,
  ) {}

  getModuleStatus(): AuthModuleStatusView {
    const tokenPolicy = this.leanAuthRtr.getTokenPolicy();
    return {
      module: 'auth-iam',
      status: 'ok',
      subModules: [
        'lean-nest-auth-rtr',
        'webauthn-passkey',
        'dynamic-rbac-engine',
        'break-glass-jit',
      ],
      tokenAlgorithm: tokenPolicy.algorithm,
      refreshTtlDays: tokenPolicy.refreshTtlDays,
      maxBreakGlassTtlMinutes: MAX_BREAK_GLASS_TTL_MINUTES,
    };
  }

  async getCurrentIdentity(
    tenantId?: string,
    userId?: string,
  ): Promise<AuthenticatedIdentityView> {
    if (!tenantId || !userId) {
      return {
        authenticated: false,
        tenantId: tenantId ?? null,
        userId: userId ?? null,
        roleVersion: null,
        roles: [],
      };
    }

    const [activeRoles, roleVersion] = await Promise.all([
      this.authRbacRepo.findActiveUserRoles(tenantId, userId),
      this.authRbacRepo.getTenantRoleVersion(tenantId),
    ]);

    return {
      authenticated: true,
      tenantId,
      userId,
      roleVersion,
      roles: activeRoles.map((r: ActiveUserRoleRecord) => ({
        roleId: r.roleId,
        roleName: r.roleName,
        roleVersion: r.roleVersion,
      })),
    };
  }

  async explainPermission(
    request: PermissionEvaluationRequest,
  ): Promise<PermissionEvaluationExplanation> {
    return this.dynamicRbac.evaluatePermission(request);
  }

  getSubModules(): {
    leanAuthRtr: LeanNestAuthRtrService;
    webAuthnPasskey: WebAuthnPasskeyService;
    dynamicRbac: DynamicRbacEngineService;
    breakGlassJit: BreakGlassJitService;
  } {
    return {
      leanAuthRtr: this.leanAuthRtr,
      webAuthnPasskey: this.webAuthnPasskey,
      dynamicRbac: this.dynamicRbac,
      breakGlassJit: this.breakGlassJit,
    };
  }
}
