import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { z } from 'zod';

// --- Zod Schemas ---

export const loginRequestSchema = z.object({
  email: z.string().trim().email(),
  password: z.string().min(1),
  totpCode: z.string().trim().min(6).max(8).optional(),
});

export const switchTenantSchema = z.object({
  tenantId: z.string().uuid(),
});

export const totpVerifySchema = z.object({
  code: z.string().trim().min(6).max(8),
});

export const webAuthnLoginOptionsSchema = z.object({
  email: z.string().trim().email(),
});

export const webAuthnLoginVerifySchema = z.object({
  email: z.string().trim().email(),
  response: z.record(z.unknown()),
});

export const webAuthnRegisterVerifySchema = z.object({
  response: z.record(z.unknown()),
});

export const telegramResetRequestSchema = z.object({
  email: z.string().trim().email(),
});

export const telegramResetConfirmSchema = z.object({
  email: z.string().trim().email(),
  otp: z.string().trim().min(4).max(16),
  newPassword: z.string().min(8),
});

export const createRoleSchema = z.object({
  roleName: z.string().trim().min(2).max(128),
  permissionStrings: z.array(z.string().min(1)).default([]),
});

export const replaceRoleGrantsSchema = z.object({
  grants: z.array(
    z.object({
      effect: z.enum(['ALLOW', 'DENY']),
      permissionTarget: z.string().min(1).max(255),
      scopeTier: z.enum(['SELF', 'GROUP', 'BRANCH', 'TENANT']).default('SELF'),
      conditionsJson: z.record(z.unknown()).nullable().optional(),
    }),
  ),
});

export const rbacEvaluateSchema = z.object({
  userId: z.string().uuid().optional(),
  permissionTarget: z.string().min(1).max(255),
  requestedScope: z
    .enum(['SELF', 'GROUP', 'BRANCH', 'TENANT'])
    .default('TENANT'),
  fieldSensitivity: z.enum(['Basic', 'Personal', 'Sensitive']).optional(),
});

export const createBreakGlassSchema = z.object({
  reason: z.string().trim().min(10).max(500),
  ttlMinutes: z.number().int().min(1).max(240),
  grantedScopes: z.array(z.string().min(1)).min(1),
});

// --- Swagger DTOs ---

export class LoginRequestDto {
  @ApiProperty({ example: 'owner@jl-enterprise.local' })
  email!: string;

  @ApiProperty({ example: 'ChangeMe123!' })
  password!: string;

  @ApiPropertyOptional({ example: '123456' })
  totpCode?: string;
}

export class SwitchTenantRequestDto {
  @ApiProperty({ example: '00000000-0000-0000-0000-000000000001' })
  tenantId!: string;
}

export class TotpVerifyRequestDto {
  @ApiProperty({ example: '123456' })
  code!: string;
}

export class TotpSetupResponseDto {
  @ApiProperty({ example: 'JBSWY3DPEHPK3PXP' })
  secret!: string;

  @ApiProperty({
    example: 'otpauth://totp/NEXHR:owner@jl-enterprise.local?secret=...',
  })
  otpauthUrl!: string;
}

export class TotpVerifyResponseDto {
  @ApiProperty({ example: true })
  enabled!: boolean;
}

export class WebAuthnEmailRequestDto {
  @ApiProperty({ example: 'owner@jl-enterprise.local' })
  email!: string;
}

export class WebAuthnVerifyResponseDto {
  @ApiProperty({ example: true })
  verified!: boolean;

  @ApiPropertyOptional({ example: 'cred-id-base64url' })
  credentialId?: string;
}

export class TelegramResetRequestDto {
  @ApiProperty({ example: 'owner@jl-enterprise.local' })
  email!: string;
}

export class TelegramResetConfirmDto {
  @ApiProperty({ example: 'owner@jl-enterprise.local' })
  email!: string;

  @ApiProperty({ example: '123456' })
  otp!: string;

  @ApiProperty({ example: 'NewStrongPassword123!' })
  newPassword!: string;
}

export class OkResponseDto {
  @ApiProperty({ example: true })
  ok!: boolean;
}

export class MembershipSummaryDto {
  @ApiProperty({ example: '00000000-0000-0000-0000-000000000010' })
  membershipId!: string;

  @ApiProperty({ example: '00000000-0000-0000-0000-000000000001' })
  tenantId!: string;

  @ApiProperty({ example: 'JL Enterprise' })
  companyName!: string;

  @ApiPropertyOptional({ type: String, nullable: true, example: 'សិប្បកម្ម ជេអិល' })
  khmerName!: string | null;

  @ApiProperty({ example: 'jl-enterprise' })
  domainSlug!: string;

  @ApiProperty({ example: true })
  isDefault!: boolean;

  @ApiProperty({ example: 'ACTIVE' })
  status!: string;
}

export class AuthUserDto {
  @ApiProperty({ example: '00000000-0000-0000-0000-000000000001' })
  userId!: string;

  @ApiProperty({ example: 'owner@jl-enterprise.local' })
  email!: string;

  @ApiProperty({ example: false })
  mfaEnabled!: boolean;

  @ApiProperty({ example: false })
  isSystemPrincipal!: boolean;

  @ApiProperty({ example: 'ACTIVE' })
  status!: string;
}

export class AuthSessionResponseDto {
  @ApiProperty({ type: AuthUserDto })
  user!: AuthUserDto;

  @ApiProperty({ example: 'a1b2c3d4...' })
  csrfToken!: string;

  @ApiProperty({
    type: String,
    nullable: true,
    example: '00000000-0000-0000-0000-000000000001',
  })
  activeTenantId!: string | null;

  @ApiProperty({ type: [String], example: ['OWNER'] })
  roleKeys!: string[];

  @ApiProperty({ type: [String], example: ['*:*', 'core-hr:employees:read'] })
  permissions!: string[];

  @ApiProperty({
    type: String,
    nullable: true,
    example: '00000000-0000-0000-0000-000000000099',
  })
  employeeId!: string | null;

  @ApiProperty({ type: [MembershipSummaryDto] })
  memberships!: MembershipSummaryDto[];
}

export class AuthMeUserResponseDto {
  @ApiProperty({ type: AuthUserDto })
  user!: AuthUserDto;

  @ApiProperty({
    type: String,
    nullable: true,
    example: '00000000-0000-0000-0000-000000000001',
  })
  activeTenantId!: string | null;

  @ApiProperty({ type: [String], example: ['OWNER'] })
  roleKeys!: string[];

  @ApiProperty({ type: [String], example: ['*:*', 'core-hr:employees:read'] })
  permissions!: string[];

  @ApiProperty({
    type: String,
    nullable: true,
    example: '00000000-0000-0000-0000-000000000099',
  })
  employeeId!: string | null;

  @ApiProperty({ type: [MembershipSummaryDto] })
  memberships!: MembershipSummaryDto[];
}

export class AuthStatusResponseDto {
  @ApiProperty({ example: 'auth-iam' })
  module!: string;

  @ApiProperty({ example: 'ok' })
  status!: string;

  @ApiProperty({
    type: [String],
    example: [
      'lean-nest-auth-rtr',
      'webauthn-passkey',
      'dynamic-rbac-engine',
      'break-glass-jit',
    ],
  })
  subModules!: string[];

  @ApiProperty({ example: 'RS256', enum: ['RS256'] })
  tokenAlgorithm!: 'RS256';

  @ApiProperty({ example: 30 })
  refreshTtlDays!: number;

  @ApiProperty({ example: 240 })
  maxBreakGlassTtlMinutes!: number;
}

export class CreateRoleRequestDto {
  @ApiProperty({ example: 'HR_MANAGER' })
  roleName!: string;

  @ApiProperty({ type: [String], example: ['employee:read', 'leave:approve'] })
  permissionStrings!: string[];
}

export class RoleResponseDto {
  @ApiProperty({ example: '00000000-0000-0000-0000-000000000001' })
  roleId!: string;

  @ApiProperty({ example: '00000000-0000-0000-0000-000000000001' })
  tenantId!: string;

  @ApiProperty({ example: 'HR_ADMIN' })
  roleName!: string;

  @ApiProperty({ type: [String], example: ['employee:read'] })
  permissionStrings!: string[];

  @ApiProperty({ example: 1 })
  roleVersion!: number;

  @ApiProperty({ example: false })
  isSystemDefault!: boolean;
}

export class RoleGrantItemDto {
  @ApiProperty({ enum: ['ALLOW', 'DENY'], example: 'ALLOW' })
  effect!: 'ALLOW' | 'DENY';

  @ApiProperty({ example: 'payroll:read' })
  permissionTarget!: string;

  @ApiProperty({
    enum: ['SELF', 'GROUP', 'BRANCH', 'TENANT'],
    example: 'BRANCH',
  })
  scopeTier!: 'SELF' | 'GROUP' | 'BRANCH' | 'TENANT';

  @ApiPropertyOptional({ type: Object, nullable: true })
  conditionsJson?: Record<string, unknown> | null;
}

export class ReplaceRoleGrantsRequestDto {
  @ApiProperty({ type: [RoleGrantItemDto] })
  grants!: RoleGrantItemDto[];
}

export class RoleGrantResponseDto extends RoleGrantItemDto {
  @ApiProperty({ example: '00000000-0000-0000-0000-000000000001' })
  grantId!: string;

  @ApiProperty({ example: '00000000-0000-0000-0000-000000000001' })
  tenantId!: string;

  @ApiProperty({ example: '00000000-0000-0000-0000-000000000001' })
  roleId!: string;

  @ApiProperty({ example: 1 })
  version!: number;
}

export class RbacEvaluateRequestDto {
  @ApiPropertyOptional({ example: '00000000-0000-0000-0000-000000000001' })
  userId?: string;

  @ApiProperty({ example: 'employee:read' })
  permissionTarget!: string;

  @ApiPropertyOptional({
    enum: ['SELF', 'GROUP', 'BRANCH', 'TENANT'],
    example: 'TENANT',
  })
  requestedScope?: 'SELF' | 'GROUP' | 'BRANCH' | 'TENANT';

  @ApiPropertyOptional({
    enum: ['Basic', 'Personal', 'Sensitive'],
    example: 'Personal',
  })
  fieldSensitivity?: 'Basic' | 'Personal' | 'Sensitive';
}

export class RbacEvaluateResponseDto {
  @ApiProperty({ example: true })
  allowed!: boolean;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    enum: ['SELF', 'GROUP', 'BRANCH', 'TENANT'],
  })
  effectiveScope!: 'SELF' | 'GROUP' | 'BRANCH' | 'TENANT' | null;

  @ApiProperty({ example: 1 })
  roleVersion!: number;

  @ApiProperty({ example: 'ALLOWED' })
  decisionCode!: string;

  @ApiProperty({ type: [String] })
  matchedAllowGrantIds!: string[];

  @ApiProperty({ type: [String] })
  matchedDenyGrantIds!: string[];

  @ApiProperty({ type: [String] })
  evaluatedRoles!: string[];
}

export class CreateBreakGlassRequestDto {
  @ApiProperty({ example: 'Emergency payroll correction for period close.' })
  reason!: string;

  @ApiProperty({ example: 60 })
  ttlMinutes!: number;

  @ApiProperty({ type: [String], example: ['payroll:override'] })
  grantedScopes!: string[];
}

export class BreakGlassLeaseResponseDto {
  @ApiProperty({ example: '00000000-0000-0000-0000-000000000001' })
  leaseId!: string;

  @ApiProperty({ example: '00000000-0000-0000-0000-000000000001' })
  tenantId!: string;

  @ApiProperty({ example: '00000000-0000-0000-0000-000000000002' })
  requesterUserId!: string;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    example: '00000000-0000-0000-0000-000000000003',
  })
  approverUserId!: string | null;

  @ApiProperty({ example: 'Emergency payroll correction' })
  reason!: string;

  @ApiProperty({ example: 60 })
  ttlMinutes!: number;

  @ApiProperty({ type: [String] })
  grantedScopes!: string[];

  @ApiProperty({ enum: ['PENDING_APPROVAL', 'APPROVED'] })
  status!: 'PENDING_APPROVAL' | 'APPROVED';

  @ApiProperty({ example: '2026-12-24T00:00:00.000Z' })
  expiresAt!: string;

  @ApiProperty({ example: '2026-12-23T23:00:00.000Z' })
  createdAt!: string;
}
