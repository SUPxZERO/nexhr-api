import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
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
  ApiQuery,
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
import {
  normalizeBilingualQuery,
  resolveSortField,
} from '../../../common/utils/bilingual-search.util';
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
  @ApiQuery({ name: 'q', required: false, type: String })
  @ApiQuery({
    name: 'sortBy',
    required: false,
    enum: ['branchName', 'createdAt', 'updatedAt', 'radiusMeters', 'isPilot'],
    type: String,
  })
  @ApiQuery({
    name: 'sortDir',
    required: false,
    enum: ['asc', 'desc'],
    type: String,
  })
  @ApiQuery({ name: 'limit', required: false, type: Number })
  @ApiOkResponse({ type: [BranchResponseDto] })
  async listBranches(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Req() req: CoreHrRequestLike,
    @Query('q') rawQ?: string,
    @Query('sortBy') sortBy?: string,
    @Query('sortDir') sortDir?: string,
    @Query('limit') rawLimit?: string,
  ): Promise<BranchResponseDto[]> {
    const resolvedTenantId = requireTenant(tenantId);
    const rbac = resolveRbacContext(req, user);
    const branches = await this.coreHrService.listBranches(resolvedTenantId);
    let visible = branches;
    if (rbac.effectiveScope === 'BRANCH') {
      visible = branches.filter((b) => b.branchId === rbac.actorBranchId);
    } else if (
      rbac.effectiveScope === 'GROUP' ||
      rbac.effectiveScope === 'SELF'
    ) {
      visible = rbac.actorBranchId
        ? branches.filter((b) => b.branchId === rbac.actorBranchId)
        : [];
    }

    const q = normalizeBilingualQuery(rawQ)?.toLowerCase();
    if (q) {
      visible = visible.filter((b) =>
        b.branchName.normalize('NFC').toLowerCase().includes(q),
      );
    }

    const sortField = resolveSortField(
      sortBy,
      {
        branchName: 'branchName',
        createdAt: 'createdAt',
        updatedAt: 'updatedAt',
        radiusMeters: 'radiusMeters',
        isPilot: 'isPilot',
      } as const,
      'createdAt',
    );
    const dir = sortDir?.trim().toLowerCase() === 'desc' ? -1 : 1;
    visible = [...visible].sort((a, b) => {
      const av = a[sortField];
      const bv = b[sortField];
      if (av instanceof Date && bv instanceof Date) {
        return (av.getTime() - bv.getTime()) * dir;
      }
      if (typeof av === 'number' && typeof bv === 'number') {
        return (av - bv) * dir;
      }
      if (typeof av === 'boolean' && typeof bv === 'boolean') {
        return (Number(av) - Number(bv)) * dir;
      }
      return String(av).localeCompare(String(bv)) * dir;
    });

    if (rawLimit !== undefined && rawLimit !== '') {
      const parsedLimit = Number(rawLimit);
      if (Number.isFinite(parsedLimit) && parsedLimit >= 1) {
        visible = visible.slice(0, Math.min(200, Math.trunc(parsedLimit)));
      }
    }

    return visible;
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
