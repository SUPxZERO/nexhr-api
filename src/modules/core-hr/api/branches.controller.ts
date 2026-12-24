import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Req,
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
import { CoreHrService } from '../services/core-hr.service';
import {
  parseBody,
  requireTenant,
  resolveRbacContext,
  type CoreHrRequestLike,
} from './core-hr-context.util';
import {
  BranchResponseDto,
  CreateBranchDto,
  UpdateBranchDto,
  createBranchSchema,
  updateBranchSchema,
} from './dto/core-hr.dto';

@ApiTags('branches')
@ApiUnauthorizedResponse({ type: ProblemDetailsDto })
@ApiForbiddenResponse({ type: ProblemDetailsDto })
@Controller('branches')
export class BranchesController {
  constructor(private readonly coreHrService: CoreHrService) {}

  @Get()
  @RequirePermission('core-hr:branches:read', 'SELF')
  @ApiOperation({
    summary: 'List branches visible to caller scope in the active tenant',
  })
  @ApiOkResponse({ type: [BranchResponseDto] })
  async listBranches(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Req() req: CoreHrRequestLike,
  ): Promise<BranchResponseDto[]> {
    const resolvedTenantId = requireTenant(tenantId);
    const rbac = resolveRbacContext(req, user);
    const branches = await this.coreHrService.listBranches(resolvedTenantId);
    if (rbac.effectiveScope === 'BRANCH') {
      return branches.filter((b) => b.branchId === rbac.actorBranchId);
    }
    if (rbac.effectiveScope === 'GROUP' || rbac.effectiveScope === 'SELF') {
      return rbac.actorBranchId
        ? branches.filter((b) => b.branchId === rbac.actorBranchId)
        : [];
    }
    return branches;
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @RequirePermission('core-hr:branches:write', 'TENANT')
  @ApiOperation({ summary: 'Create a branch in the active tenant' })
  @ApiBody({ type: CreateBranchDto })
  @ApiCreatedResponse({ type: BranchResponseDto })
  @ApiBadRequestResponse({ type: ProblemDetailsDto })
  createBranch(
    @CurrentTenant() tenantId: string | null,
    @Body() body: unknown,
  ): Promise<BranchResponseDto> {
    const resolvedTenantId = requireTenant(tenantId);
    const dto = parseBody(createBranchSchema, body);
    return this.coreHrService.createBranch({
      tenantId: resolvedTenantId,
      branchName: dto.branchName,
      isPilot: dto.isPilot,
      radiusMeters: dto.radiusMeters,
      deviceIps: dto.deviceIps,
      latitude: dto.latitude,
      longitude: dto.longitude,
      geofencePolygon: dto.geofencePolygon,
    });
  }

  @Patch(':id')
  @RequirePermission('core-hr:branches:write', 'TENANT')
  @ApiOperation({ summary: 'Update a branch in the active tenant' })
  @ApiBody({ type: UpdateBranchDto })
  @ApiOkResponse({ type: BranchResponseDto })
  @ApiBadRequestResponse({ type: ProblemDetailsDto })
  @ApiNotFoundResponse({ type: ProblemDetailsDto })
  updateBranch(
    @CurrentTenant() tenantId: string | null,
    @Param('id') id: string,
    @Body() body: unknown,
  ): Promise<BranchResponseDto> {
    const resolvedTenantId = requireTenant(tenantId);
    const dto = parseBody(updateBranchSchema, body);
    return this.coreHrService.updateBranch(resolvedTenantId, id, {
      branchName: dto.branchName,
      isPilot: dto.isPilot,
      radiusMeters: dto.radiusMeters,
      deviceIps: dto.deviceIps,
      latitude: dto.latitude,
      longitude: dto.longitude,
      geofencePolygon: dto.geofencePolygon,
    });
  }
}
