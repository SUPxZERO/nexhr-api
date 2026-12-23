import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { z } from 'zod';

export const loginRequestSchema = z.object({
  email: z.string().trim().email(),
  password: z.string().min(1),
});

export class LoginRequestDto {
  @ApiProperty({ example: 'owner@jl-enterprise.local' })
  email!: string;

  @ApiProperty({ example: 'ChangeMe123!' })
  password!: string;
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
}

export class AuthMeUserResponseDto {
  @ApiProperty({ type: AuthUserDto })
  user!: AuthUserDto;
}

export class LogoutResponseDto {
  @ApiProperty({ example: true })
  ok!: boolean;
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

  @ApiProperty({ example: 'HS256', enum: ['RS256', 'EdDSA', 'HS256'] })
  tokenAlgorithm!: 'RS256' | 'EdDSA' | 'HS256';

  @ApiProperty({ example: 30 })
  refreshTtlDays!: number;

  @ApiProperty({ example: 240 })
  maxBreakGlassTtlMinutes!: number;
}

export class RoleSummaryDto {
  @ApiProperty({ example: '00000000-0000-0000-0000-000000000001' })
  roleId!: string;

  @ApiProperty({ example: 'HR_ADMIN' })
  roleName!: string;

  @ApiProperty({ example: 1 })
  roleVersion!: number;
}

export class AuthMeResponseDto {
  @ApiProperty({ example: false })
  authenticated!: boolean;

  @ApiPropertyOptional({ nullable: true, example: null })
  tenantId!: string | null;

  @ApiPropertyOptional({ nullable: true, example: null })
  userId!: string | null;

  @ApiPropertyOptional({ nullable: true, example: null })
  roleVersion!: number | null;

  @ApiProperty({ type: [RoleSummaryDto] })
  roles!: RoleSummaryDto[];
}
