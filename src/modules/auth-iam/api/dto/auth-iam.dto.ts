import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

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

  @ApiProperty({ example: 'RS256', enum: ['RS256', 'EdDSA'] })
  tokenAlgorithm!: 'RS256' | 'EdDSA';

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
