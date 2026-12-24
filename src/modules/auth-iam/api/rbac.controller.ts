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
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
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
import { AuthIamService } from '../services/auth-iam.service';
import {
  BreakGlassLeaseResponseDto,
  CreateBreakGlassRequestDto,
  CreateRoleRequestDto,
  RbacEvaluateRequestDto,
  RbacEvaluateResponseDto,
  ReplaceRoleGrantsRequestDto,
  RoleGrantResponseDto,
  RoleResponseDto,
  createBreakGlassSchema,
  createRoleSchema,
  rbacEvaluateSchema,
  replaceRoleGrantsSchema,
} from './dto/auth-iam.dto';

@ApiTags('rbac')
@Controller()
export class RbacController {
  constructor(private readonly authIamService: AuthIamService) {}

  @Get('roles')
  @RequirePermission('rbac:roles:read', 'TENANT')
  @ApiOperation({ summary: 'List all roles in the active tenant' })
  @ApiOkResponse({ type: [RoleResponseDto] })
  @ApiUnauthorizedResponse({ type: ProblemDetailsDto, description: 'Authentication required' })
  @ApiForbiddenResponse({ type: ProblemDetailsDto, description: 'Missing rbac:roles:read permission' })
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
  @ApiBadRequestResponse({ type: ProblemDetailsDto, description: 'Invalid role payload' })
  @ApiUnauthorizedResponse({ type: ProblemDetailsDto, description: 'Authentication required' })
  @ApiForbiddenResponse({ type: ProblemDetailsDto, description: 'Missing rbac:roles:write permission' })
  async createRole(
    @CurrentTenant() tenantId: string | null,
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
    );
  }

  @Put('roles/:id/grants')
  @RequirePermission('rbac:grants:write', 'TENANT')
  @ApiOperation({ summary: 'Replace all grants on a role and bump role_ver' })
  @ApiBody({ type: ReplaceRoleGrantsRequestDto })
  @ApiOkResponse({ type: [RoleGrantResponseDto] })
  @ApiBadRequestResponse({ type: ProblemDetailsDto, description: 'Invalid role grants payload' })
  @ApiUnauthorizedResponse({ type: ProblemDetailsDto, description: 'Authentication required' })
  @ApiForbiddenResponse({ type: ProblemDetailsDto, description: 'Missing rbac:grants:write permission' })
  async replaceRoleGrants(
    @CurrentTenant() tenantId: string | null,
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
    );
  }

  @Post('rbac/evaluate')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('rbac:evaluate', 'TENANT')
  @ApiOperation({ summary: 'Evaluate an RBAC permission decision with explanation' })
  @ApiBody({ type: RbacEvaluateRequestDto })
  @ApiOkResponse({ type: RbacEvaluateResponseDto })
  @ApiBadRequestResponse({ type: ProblemDetailsDto, description: 'Invalid RBAC evaluate payload' })
  @ApiUnauthorizedResponse({ type: ProblemDetailsDto, description: 'Authentication required' })
  @ApiForbiddenResponse({ type: ProblemDetailsDto, description: 'Missing rbac:evaluate permission' })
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
  @ApiUnauthorizedResponse({ type: ProblemDetailsDto, description: 'Authentication required' })
  @ApiForbiddenResponse({ type: ProblemDetailsDto, description: 'Missing rbac:break-glass:read permission' })
  async listBreakGlass(
    @CurrentTenant() tenantId: string | null,
  ): Promise<BreakGlassLeaseResponseDto[]> {
    const resolvedTenantId = this.requireTenant(tenantId);
    const leases = await this.authIamService.listBreakGlassLeases(resolvedTenantId);
    return leases.map((lease) => ({
      ...lease,
      expiresAt: lease.expiresAt.toISOString(),
      createdAt: lease.createdAt.toISOString(),
    }));
  }

  @Post('rbac/break-glass')
  @HttpCode(HttpStatus.CREATED)
  @RequirePermission('rbac:break-glass:request', 'TENANT')
  @ApiOperation({ summary: 'Request an emergency break-glass JIT lease' })
  @ApiBody({ type: CreateBreakGlassRequestDto })
  @ApiCreatedResponse({ type: BreakGlassLeaseResponseDto })
  @ApiBadRequestResponse({ type: ProblemDetailsDto, description: 'Invalid break-glass request payload' })
  @ApiUnauthorizedResponse({ type: ProblemDetailsDto, description: 'Authentication required' })
  @ApiForbiddenResponse({ type: ProblemDetailsDto, description: 'Missing rbac:break-glass:request permission' })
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
    return {
      ...lease,
      expiresAt: lease.expiresAt.toISOString(),
      createdAt: lease.createdAt.toISOString(),
    };
  }

  @Post('rbac/break-glass/:id/approve')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('rbac:break-glass:approve', 'TENANT')
  @ApiOperation({ summary: 'Approve a pending break-glass lease (dual-custody)' })
  @ApiOkResponse({ type: BreakGlassLeaseResponseDto })
  @ApiUnauthorizedResponse({ type: ProblemDetailsDto, description: 'Authentication required' })
  @ApiForbiddenResponse({ type: ProblemDetailsDto, description: 'Dual-custody violation or missing permission' })
  @ApiNotFoundResponse({ type: ProblemDetailsDto, description: 'Break-glass lease not found' })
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
    return {
      ...lease,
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
