import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { z } from 'zod';
import {
  RoleGrantItemDto,
  RoleResponseDto,
  replaceRoleGrantsSchema,
} from './auth-iam.dto';

const ALL_SCOPE_TIERS = [
  'SELF',
  'TEAM',
  'DEPARTMENT',
  'GROUP',
  'BRANCH',
  'TENANT',
] as const;

function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) {
      return true;
    }
  }
  return false;
}

const safeText = (min: number, max: number) =>
  z
    .string()
    .trim()
    .min(min)
    .max(max)
    .refine((v) => !hasControlChars(v), {
      message: 'Value must not contain control characters.',
    });

const safeRouteSchema = z
  .string()
  .trim()
  .min(1)
  .max(128)
  .refine((v) => v.startsWith('/') && !v.startsWith('//') && !hasControlChars(v), {
    message: 'landingRoute must be a relative app path starting with "/".',
  });

export const scopeBindingsSchema = z
  .object({
    branchIds: z.array(z.string().uuid()).max(100).optional(),
    departmentIds: z.array(z.string().uuid()).max(100).optional(),
    includeSubDepts: z.boolean().optional(),
  })
  .strict();

export const updateRoleSchema = z
  .object({
    roleName: safeText(2, 128).optional(),
    displayNameKh: safeText(1, 128).nullable().optional(),
    descriptionEn: safeText(1, 500).nullable().optional(),
    descriptionKh: safeText(1, 500).nullable().optional(),
    landingRoute: safeRouteSchema.nullable().optional(),
    version: z.number().int().min(1).optional(),
  })
  .strict();

export const cloneRoleSchema = z
  .object({
    roleName: safeText(2, 128),
    displayNameKh: safeText(1, 128).nullable().optional(),
    descriptionEn: safeText(1, 500).nullable().optional(),
    descriptionKh: safeText(1, 500).nullable().optional(),
    landingRoute: safeRouteSchema.nullable().optional(),
  })
  .strict();

export const assignUserRolesSchema = z
  .object({
    roles: z
      .array(
        z
          .object({
            roleId: z.string().uuid(),
            scopeBindingsJson: scopeBindingsSchema.nullable().optional(),
          })
          .strict(),
      )
      .min(1)
      .max(20),
  })
  .strict();

export const listRbacUsersQuerySchema = z
  .object({
    q: z.string().trim().max(120).optional(),
    roleId: z.string().uuid().optional(),
    branchId: z.string().uuid().optional(),
    page: z.coerce.number().int().min(1).max(1000).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(25),
  })
  .strict();

export const simulateRbacSchema = z
  .object({
    roleId: z.string().uuid().optional(),
    userId: z.string().uuid().optional(),
    draftGrants: replaceRoleGrantsSchema.shape.grants.optional(),
    draftScopeBindings: scopeBindingsSchema.nullable().optional(),
  })
  .strict()
  .refine(
    (data) =>
      Boolean(data.roleId || data.userId || Array.isArray(data.draftGrants)),
    {
      message: 'Provide at least one of roleId, userId, or draftGrants.',
    },
  );

// --- Swagger DTOs (Strict OpenAPI 3.1) ---

export class ScopeBindingsDto {
  @ApiPropertyOptional({ type: [String], format: 'uuid' })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @IsUUID(undefined, { each: true })
  branchIds?: string[];

  @ApiPropertyOptional({ type: [String], format: 'uuid' })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @IsUUID(undefined, { each: true })
  departmentIds?: string[];

  @ApiPropertyOptional({ example: false })
  @IsOptional()
  @IsBoolean()
  includeSubDepts?: boolean;
}

export class PiiTiersFlagsDto {
  @ApiProperty({ example: false })
  identityBanking!: boolean;

  @ApiProperty({ example: false })
  compensationPayroll!: boolean;
}

export class UpdateRoleRequestDto {
  @ApiPropertyOptional({ example: 'Shift Supervisor', minLength: 2, maxLength: 128 })
  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(128)
  roleName?: string;

  @ApiPropertyOptional({ type: String, nullable: true, example: 'ប្រធានវេន' })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  displayNameKh?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  descriptionEn?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  descriptionKh?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true, example: '/attendance' })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  landingRoute?: string | null;

  @ApiPropertyOptional({ example: 1, minimum: 1 })
  @IsOptional()
  @IsInt()
  @Min(1)
  version?: number;
}

export class CloneRoleRequestDto {
  @ApiProperty({ example: 'Regional Branch Manager', minLength: 2, maxLength: 128 })
  @IsString()
  @MinLength(2)
  @MaxLength(128)
  roleName!: string;

  @ApiPropertyOptional({ type: String, nullable: true, example: 'ប្រធានសាខាតំបន់' })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  displayNameKh?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  descriptionEn?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  descriptionKh?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true, example: '/approvals' })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  landingRoute?: string | null;
}

export class DeleteRoleResponseDto {
  @ApiProperty({ example: true })
  deleted!: boolean;

  @ApiProperty({ format: 'uuid' })
  roleId!: string;
}

export class AssignUserRoleEntryDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  roleId!: string;

  @ApiPropertyOptional({ type: () => ScopeBindingsDto, nullable: true })
  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => ScopeBindingsDto)
  scopeBindingsJson?: ScopeBindingsDto | null;
}

export class AssignUserRolesRequestDto {
  @ApiProperty({ type: () => [AssignUserRoleEntryDto] })
  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => AssignUserRoleEntryDto)
  roles!: AssignUserRoleEntryDto[];
}

export class AssignedRoleSummaryDto {
  @ApiProperty({ format: 'uuid' })
  userRoleId!: string;

  @ApiProperty({ format: 'uuid' })
  roleId!: string;

  @ApiProperty({ example: 'BRANCH_MANAGER' })
  roleName!: string;

  @ApiPropertyOptional({ type: String, nullable: true })
  displayNameKh!: string | null;

  @ApiProperty({ example: true })
  isSystemDefault!: boolean;

  @ApiPropertyOptional({ type: () => ScopeBindingsDto, nullable: true })
  scopeBindingsJson!: ScopeBindingsDto | null;

  @ApiProperty({ example: '2026-12-29T00:00:00.000Z' })
  assignedAt!: string;
}

export class TenantUserWithRolesDto {
  @ApiProperty({ format: 'uuid' })
  membershipId!: string;

  @ApiProperty({ format: 'uuid' })
  userId!: string;

  @ApiProperty({ example: 'manager@jl-enterprise.kh' })
  email!: string;

  @ApiProperty({ example: 'ACTIVE' })
  status!: string;

  @ApiProperty({ example: false })
  mfaEnabled!: boolean;

  @ApiPropertyOptional({ type: String, nullable: true, format: 'uuid' })
  employeeId!: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  employeeCode!: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  fullNameEn!: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  fullNameKh!: string | null;

  @ApiPropertyOptional({ type: String, nullable: true, format: 'uuid' })
  branchId!: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  branchName!: string | null;

  @ApiPropertyOptional({ type: String, nullable: true, format: 'uuid' })
  departmentId!: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  deptName!: string | null;

  @ApiProperty({ type: () => [AssignedRoleSummaryDto] })
  roles!: AssignedRoleSummaryDto[];
}

export class PaginatedTenantUsersResponseDto {
  @ApiProperty({ type: () => [TenantUserWithRolesDto] })
  items!: TenantUserWithRolesDto[];

  @ApiProperty({ example: 4 })
  total!: number;

  @ApiProperty({ example: 1 })
  page!: number;

  @ApiProperty({ example: 25 })
  limit!: number;
}

export class AssignUserRolesResponseDto {
  @ApiProperty({ format: 'uuid' })
  userId!: string;

  @ApiProperty({ format: 'uuid' })
  tenantId!: string;

  @ApiProperty({ example: 2 })
  rbacVersion!: number;

  @ApiProperty({ type: () => [AssignedRoleSummaryDto] })
  roles!: AssignedRoleSummaryDto[];
}

export class RbacSimulateRequestDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  roleId?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  userId?: string;

  @ApiPropertyOptional({ type: () => [RoleGrantItemDto] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(500)
  @ValidateNested({ each: true })
  @Type(() => RoleGrantItemDto)
  draftGrants?: RoleGrantItemDto[];

  @ApiPropertyOptional({ type: () => ScopeBindingsDto, nullable: true })
  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => ScopeBindingsDto)
  draftScopeBindings?: ScopeBindingsDto | null;
}

export class RbacSimulateSummaryDto {
  @ApiProperty({ example: 98 })
  totalActions!: number;

  @ApiProperty({ example: 24 })
  grantedActions!: number;

  @ApiProperty({ example: 2 })
  sensitiveGrantedActions!: number;

  @ApiProperty({ example: 1 })
  deniedActions!: number;
}

export class RbacSimulateResponseDto {
  @ApiProperty({ type: [String] })
  effectivePermissions!: string[];

  @ApiProperty({
    type: 'object',
    additionalProperties: true,
    description:
      'Map of permissionTarget to effective scope tier (SELF | TEAM | DEPARTMENT | GROUP | BRANCH | TENANT)',
  })
  scopeByTarget!: Record<string, string>;

  @ApiProperty({ type: () => PiiTiersFlagsDto })
  piiTiers!: PiiTiersFlagsDto;

  @ApiProperty({ type: [String] })
  visibleRoutes!: string[];

  @ApiPropertyOptional({ type: () => ScopeBindingsDto, nullable: true })
  scopeBindings!: ScopeBindingsDto | null;

  @ApiProperty({ type: () => RbacSimulateSummaryDto })
  summary!: RbacSimulateSummaryDto;
}

export class RbacCatalogResponseDto {
  @ApiProperty({
    type: 'array',
    items: { type: 'object', additionalProperties: true },
  })
  modules!: readonly unknown[];

  @ApiProperty({
    type: 'array',
    items: { type: 'object', additionalProperties: true },
  })
  tree!: readonly unknown[];

  @ApiProperty({
    type: 'array',
    items: { type: 'object', additionalProperties: true },
  })
  presets!: readonly unknown[];

  @ApiProperty({
    type: [String],
    enum: ['BASIC_DIRECTORY', 'IDENTITY_BANKING', 'COMPENSATION_PAYROLL'],
  })
  piiTiers!: readonly string[];
}

export class ResetRoleResponseDto extends RoleResponseDto {}

export class ListRbacUsersQueryDto {
  @ApiPropertyOptional({ maxLength: 120 })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  q?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  roleId?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  branchId?: string;

  @ApiPropertyOptional({ example: 1, minimum: 1, maximum: 1000 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(1000)
  page?: number;

  @ApiPropertyOptional({ example: 25, minimum: 1, maximum: 100 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}

export const ALL_SCOPE_TIER_VALUES = ALL_SCOPE_TIERS;
export { IsIn };
