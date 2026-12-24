import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Put,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBody,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import {
  CurrentTenant,
  CurrentUser,
  RequirePermission,
  type AuthenticatedUser,
} from '../../../common/decorators';
import { ProblemDetailsDto } from '../../../common/dto/problem-details.dto';
import type { BreakGlassLeaseRecord } from '../data-access/interfaces/auth-rbac.repository.interface';
import { AuthIamService } from '../services/auth-iam.service';
import {
  BreakGlassLeaseResponseDto,
  CreateBreakGlassRequestDto,
  CreateRoleRequestDto,
  RbacEvaluateRequestDto,
  RbacEvaluateResponseDto,
  ReplaceRoleGrantsRequestDto,
  RevokeBreakGlassRequestDto,
  RoleGrantResponseDto,
  RoleResponseDto,
  createBreakGlassSchema,
  createRoleSchema,
  rbacEvaluateSchema,
  replaceRoleGrantsSchema,
  revokeBreakGlassSchema,
} from './dto/auth-iam.dto';

@ApiTags('rbac')
@Controller()
export class RbacController {
  constructor(private readonly authIamService: AuthIamService) {}

  @Get('roles')
  @RequirePermission('rbac:roles:read', 'TENANT')
  @ApiOperation({
    summary: 'List all roles and full role grants in the active tenant',
  })
  @ApiOkResponse({ type: [RoleResponseDto] })
  @ApiUnauthorizedResponse({
    type: ProblemDetailsDto,
    description: 'Authentication required',
  })
  @ApiForbiddenResponse({
    type: ProblemDetailsDto,
    description: 'Missing rbac:roles:read permission',
  })
  async listRoles(
    @CurrentTenant() tenantId: string | null,
  ): Promise<RoleResponseDto[]> {
    const resolvedTenantId = this.requireTenant(tenantId);
    return this.authIamService.listRoles(resolvedTenantId);
  }

  @Post('roles')
  @HttpCode(HttpStatus.CREATED)
  @RequirePermission('rbac:roles:write', 'TENANT')
  @ApiOperation({ summary: 'Create a role in the active tenant' })
  @ApiBody({ type: CreateRoleRequestDto })
  @ApiCreatedResponse({ type: RoleResponseDto })
  @ApiBadRequestResponse({
    type: ProblemDetailsDto,
    description: 'Invalid role payload',
  })
  @ApiUnauthorizedResponse({
    type: ProblemDetailsDto,
    description: 'Authentication required',
  })
  @ApiForbiddenResponse({
    type: ProblemDetailsDto,
    description: 'Missing rbac:roles:write permission or PRM-13 escalation blocked',
  })
  async createRole(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Body() body: unknown,
  ): Promise<RoleResponseDto> {
    const resolvedTenantId = this.requireTenant(tenantId);
    const parsed = createRoleSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException('Invalid role payload.');
    }
    return this.authIamService.createRole(
      resolvedTenantId,
      parsed.data.roleName,
      parsed.data.permissionStrings,
      user?.userId,
    );
  }

  @Put('roles/:id/grants')
  @RequirePermission('rbac:grants:write', 'TENANT')
  @ApiOperation({
    summary:
      'Replace all grants on a role, enforce PRM-13 subset rules, and bump role_ver',
  })
  @ApiParam({ name: 'id', type: String })
  @ApiBody({ type: ReplaceRoleGrantsRequestDto })
  @ApiOkResponse({ type: [RoleGrantResponseDto] })
  @ApiBadRequestResponse({
    type: ProblemDetailsDto,
    description: 'Invalid role grants payload',
  })
  @ApiUnauthorizedResponse({
    type: ProblemDetailsDto,
    description: 'Authentication required',
  })
  @ApiForbiddenResponse({
    type: ProblemDetailsDto,
    description:
      'Missing rbac:grants:write permission, immutable OWNER role, or PRM-13 escalation violation',
  })
  @ApiNotFoundResponse({
    type: ProblemDetailsDto,
    description: 'Role not found',
  })
  async replaceRoleGrants(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param('id') roleId: string,
    @Body() body: unknown,
  ): Promise<RoleGrantResponseDto[]> {
    const resolvedTenantId = this.requireTenant(tenantId);
    const parsed = replaceRoleGrantsSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException('Invalid role grants payload.');
    }
    return this.authIamService.replaceRoleGrants(
      resolvedTenantId,
      roleId,
      parsed.data.grants,
      user?.userId,
    );
  }

  @Post('rbac/evaluate')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('rbac:evaluate', 'TENANT')
  @ApiOperation({
    summary: 'Evaluate an RBAC permission decision with explanation',
  })
  @ApiBody({ type: RbacEvaluateRequestDto })
  @ApiOkResponse({ type: RbacEvaluateResponseDto })
  @ApiBadRequestResponse({
    type: ProblemDetailsDto,
    description: 'Invalid RBAC evaluate payload',
  })
  @ApiUnauthorizedResponse({
    type: ProblemDetailsDto,
    description: 'Authentication required',
  })
  @ApiForbiddenResponse({
    type: ProblemDetailsDto,
    description: 'Missing rbac:evaluate permission',
  })
  async evaluate(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: unknown,
  ): Promise<RbacEvaluateResponseDto> {
    const resolvedTenantId = this.requireTenant(tenantId);
    const parsed = rbacEvaluateSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException('Invalid RBAC evaluate payload.');
    }
    return this.authIamService.explainPermission({
      tenantId: resolvedTenantId,
      userId: parsed.data.userId ?? user.userId,
      permissionTarget: parsed.data.permissionTarget,
      requestedScope: parsed.data.requestedScope,
      fieldSensitivity: parsed.data.fieldSensitivity,
    });
  }

  @Get('rbac/break-glass')
  @RequirePermission('rbac:break-glass:read', 'TENANT')
  @ApiOperation({ summary: 'List break-glass JIT leases in the active tenant' })
  @ApiOkResponse({ type: [BreakGlassLeaseResponseDto] })
  @ApiUnauthorizedResponse({
    type: ProblemDetailsDto,
    description: 'Authentication required',
  })
  @ApiForbiddenResponse({
    type: ProblemDetailsDto,
    description: 'Missing rbac:break-glass:read permission',
  })
  async listBreakGlass(
    @CurrentTenant() tenantId: string | null,
  ): Promise<BreakGlassLeaseResponseDto[]> {
    const resolvedTenantId = this.requireTenant(tenantId);
    const leases =
      await this.authIamService.listBreakGlassLeases(resolvedTenantId);
    return leases.map((lease) => this.toBreakGlassResponseDto(lease));
  }

  @Post('rbac/break-glass')
  @HttpCode(HttpStatus.CREATED)
  @RequirePermission('rbac:break-glass:request', 'TENANT')
  @ApiOperation({ summary: 'Request an emergency break-glass JIT lease' })
  @ApiBody({ type: CreateBreakGlassRequestDto })
  @ApiCreatedResponse({ type: BreakGlassLeaseResponseDto })
  @ApiBadRequestResponse({
    type: ProblemDetailsDto,
    description: 'Invalid break-glass request payload or wildcard scope forbidden',
  })
  @ApiUnauthorizedResponse({
    type: ProblemDetailsDto,
    description: 'Authentication required',
  })
  @ApiForbiddenResponse({
    type: ProblemDetailsDto,
    description: 'Missing rbac:break-glass:request permission',
  })
  async requestBreakGlass(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: unknown,
  ): Promise<BreakGlassLeaseResponseDto> {
    const resolvedTenantId = this.requireTenant(tenantId);
    const parsed = createBreakGlassSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException('Invalid break-glass request payload.');
    }
    const lease = await this.authIamService.requestBreakGlassLease({
      tenantId: resolvedTenantId,
      requesterUserId: user.userId,
      reason: parsed.data.reason,
      ttlMinutes: parsed.data.ttlMinutes,
      grantedScopes: parsed.data.grantedScopes,
    });
    return this.toBreakGlassResponseDto(lease);
  }

  @Post('rbac/break-glass/:id/approve')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('rbac:break-glass:approve', 'TENANT')
  @ApiOperation({ summary: 'Approve a pending break-glass lease (dual-custody)' })
  @ApiParam({ name: 'id', type: String })
  @ApiOkResponse({ type: BreakGlassLeaseResponseDto })
  @ApiUnauthorizedResponse({
    type: ProblemDetailsDto,
    description: 'Authentication required',
  })
  @ApiForbiddenResponse({
    type: ProblemDetailsDto,
    description: 'Dual-custody violation or missing permission',
  })
  @ApiNotFoundResponse({
    type: ProblemDetailsDto,
    description: 'Break-glass lease not found',
  })
  @ApiConflictResponse({
    type: ProblemDetailsDto,
    description: 'Break-glass lease is not in PENDING_APPROVAL status',
  })
  async approveBreakGlass(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') leaseId: string,
  ): Promise<BreakGlassLeaseResponseDto> {
    const resolvedTenantId = this.requireTenant(tenantId);
    const lease = await this.authIamService.approveBreakGlassLease(
      resolvedTenantId,
      leaseId,
      user.userId,
    );
    return this.toBreakGlassResponseDto(lease);
  }

  @Post('rbac/break-glass/:id/revoke')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('rbac:break-glass:revoke', 'TENANT')
  @ApiOperation({
    summary: 'Revoke an active or pending break-glass JIT lease immediately',
  })
  @ApiParam({ name: 'id', type: String })
  @ApiBody({ type: RevokeBreakGlassRequestDto, required: false })
  @ApiOkResponse({ type: BreakGlassLeaseResponseDto })
  @ApiBadRequestResponse({
    type: ProblemDetailsDto,
    description: 'Invalid revoke payload',
  })
  @ApiUnauthorizedResponse({
    type: ProblemDetailsDto,
    description: 'Authentication required',
  })
  @ApiForbiddenResponse({
    type: ProblemDetailsDto,
    description: 'Missing rbac:break-glass:revoke permission',
  })
  @ApiNotFoundResponse({
    type: ProblemDetailsDto,
    description: 'Break-glass lease not found',
  })
  @ApiConflictResponse({
    type: ProblemDetailsDto,
    description: 'Break-glass lease is already revoked',
  })
  async revokeBreakGlass(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') leaseId: string,
    @Body() body?: unknown,
  ): Promise<BreakGlassLeaseResponseDto> {
    const resolvedTenantId = this.requireTenant(tenantId);
    const parsed = revokeBreakGlassSchema.safeParse(body ?? {});
    if (!parsed.success) {
      throw new BadRequestException('Invalid break-glass revoke payload.');
    }
    const lease = await this.authIamService.revokeBreakGlassLease(
      resolvedTenantId,
      leaseId,
      user.userId,
      parsed.data.reason,
    );
    return this.toBreakGlassResponseDto(lease);
  }

  private toBreakGlassResponseDto(
    lease: BreakGlassLeaseRecord,
  ): BreakGlassLeaseResponseDto {
    return {
      leaseId: lease.leaseId,
      tenantId: lease.tenantId,
      requesterUserId: lease.requesterUserId,
      approverUserId: lease.approverUserId,
      revokedByUserId: lease.revokedByUserId ?? null,
      revokedAt: lease.revokedAt ? lease.revokedAt.toISOString() : null,
      reason: lease.reason,
      ttlMinutes: lease.ttlMinutes,
      grantedScopes: lease.grantedScopes,
      status: lease.status,
      expiresAt: lease.expiresAt.toISOString(),
      createdAt: lease.createdAt.toISOString(),
    };
  }

  private requireTenant(tenantId: string | null): string {
    if (!tenantId) {
      throw new ForbiddenException('Active tenant context is required.');
    }
    return tenantId;
  }
}
