import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBody,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiProduces,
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
import { Action } from '../../../common/decorators/action.decorator';
import { ProblemDetailsDto } from '../../../common/dto/problem-details.dto';
import { SPREADSHEET_FORMATS } from '../../../common/dto/spreadsheet-io.dto';
import {
  normalizeBilingualQuery,
  resolveSortField,
} from '../../../common/utils/bilingual-search.util';
import {
  CSV_MIME_TYPE,
  XLSX_MIME_TYPE,
  parseSpreadsheetFormat,
  sendSpreadsheetResponse,
  type SpreadsheetHttpResponseLike,
} from '../../../common/utils/excel-workbook.util';
import { StrictUuidPipe, assertUuid } from '../../../common/utils/uuid.util';
import { CoreHrService } from '../services/core-hr.service';
import {
  parseBody,
  parseBoundedLimit,
  parseBoundedQueryString,
  parseSortDirection,
  requireActorUser,
  requireTenant,
  resolveRbacContext,
  type CoreHrRbacContext,
  type CoreHrRequestLike,
} from './core-hr-context.util';
import {
  BRANCHES_EXPORT_FILENAME_BASE,
  buildBranchesExportCsv,
  buildBranchesExportXlsx,
} from './dto/core-hr-export.dto';
import {
  BranchConfigResponseDto,
  BranchResponseDto,
  CreateBranchDto,
  UpdateBranchConfigDto,
  UpdateBranchDto,
  createBranchSchema,
  updateBranchConfigSchema,
  updateBranchSchema,
} from './dto/core-hr.dto';

const BRANCH_SORT_ALLOWLIST = {
  branchName: 'branchName',
  createdAt: 'createdAt',
  updatedAt: 'updatedAt',
  radiusMeters: 'radiusMeters',
  isPilot: 'isPilot',
} as const;

@ApiTags('branches')
@ApiUnauthorizedResponse({ type: ProblemDetailsDto })
@ApiForbiddenResponse({ type: ProblemDetailsDto })
@Controller('branches')
export class BranchesController {
  constructor(private readonly coreHrService: CoreHrService) {}

  private async loadVisibleBranches(
    tenantId: string,
    rbac: CoreHrRbacContext,
    rawQ?: string,
    sortBy?: string,
    sortDir?: string,
  ): Promise<BranchResponseDto[]> {
    const boundedQ = parseBoundedQueryString(rawQ, 'q', 200);
    const boundedSortBy = parseBoundedQueryString(sortBy, 'sortBy', 64);
    const resolvedDir = parseSortDirection(sortDir, 'asc');

    const branches = await this.coreHrService.listBranches(tenantId);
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

    const q = normalizeBilingualQuery(boundedQ)?.toLowerCase();
    if (q) {
      visible = visible.filter((b) =>
        b.branchName.normalize('NFC').toLowerCase().includes(q),
      );
    }

    const sortField = resolveSortField(
      boundedSortBy,
      BRANCH_SORT_ALLOWLIST,
      'createdAt',
    );
    const dir = resolvedDir === 'desc' ? -1 : 1;
    return [...visible].sort((a, b) => {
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
  }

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
  @ApiBadRequestResponse({ type: ProblemDetailsDto })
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
    const limit = parseBoundedLimit(rawLimit, 200);
    const visible = await this.loadVisibleBranches(
      resolvedTenantId,
      rbac,
      rawQ,
      sortBy,
      sortDir,
    );
    return limit !== undefined ? visible.slice(0, limit) : visible;
  }

  @Get('export')
  @RequirePermission('core-hr:branches:read', 'SELF')
  @ApiOperation({
    summary:
      'Export visible branches as executive styled Excel (.xlsx, default) or UTF-8 BOM CSV (?format=csv)',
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
  @ApiQuery({
    name: 'format',
    required: false,
    enum: [...SPREADSHEET_FORMATS],
    type: String,
    description:
      'Output format: executive styled Excel (.xlsx, default) or UTF-8 BOM CSV (.csv fallback).',
  })
  @ApiProduces(XLSX_MIME_TYPE, CSV_MIME_TYPE)
  @ApiOkResponse({
    description:
      'Executive styled .xlsx workbook (default) or UTF-8 BOM CSV export of branches visible to caller scope',
    content: {
      [XLSX_MIME_TYPE]: { schema: { type: 'string', format: 'binary' } },
      [CSV_MIME_TYPE]: { schema: { type: 'string' } },
    },
  })
  @ApiBadRequestResponse({ type: ProblemDetailsDto })
  async exportBranches(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Req() req: CoreHrRequestLike,
    @Res() res: SpreadsheetHttpResponseLike,
    @Query('q') rawQ?: string,
    @Query('sortBy') sortBy?: string,
    @Query('sortDir') sortDir?: string,
    @Query('format') format?: string,
  ): Promise<void> {
    const resolvedTenantId = requireTenant(tenantId);
    const rbac = resolveRbacContext(req, user);
    const resolvedFormat = parseSpreadsheetFormat(format, 'xlsx');
    const visible = await this.loadVisibleBranches(
      resolvedTenantId,
      rbac,
      rawQ,
      sortBy,
      sortDir,
    );

    if (resolvedFormat === 'csv') {
      sendSpreadsheetResponse(res, {
        format: 'csv',
        filenameBase: BRANCHES_EXPORT_FILENAME_BASE,
        csvText: buildBranchesExportCsv(resolvedTenantId, visible),
      });
      return;
    }

    const xlsxBuffer = await buildBranchesExportXlsx(resolvedTenantId, visible);
    sendSpreadsheetResponse(res, {
      format: 'xlsx',
      filenameBase: BRANCHES_EXPORT_FILENAME_BASE,
      xlsxBuffer,
    });
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @Action('core-hr.branches.create')
  @ApiOperation({ summary: 'Create a branch in the active tenant' })
  @ApiBody({ type: CreateBranchDto })
  @ApiCreatedResponse({ type: BranchResponseDto })
  @ApiBadRequestResponse({ type: ProblemDetailsDto })
  createBranch(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Body() body: unknown,
  ): Promise<BranchResponseDto> {
    const resolvedTenantId = requireTenant(tenantId);
    const actor = requireActorUser(user);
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
      actorUserId: actor.userId,
    });
  }

  @Patch(':id')
  @Action('core-hr.branches.create')
  @ApiOperation({ summary: 'Update a branch in the active tenant' })
  @ApiParam({
    name: 'id',
    type: String,
    format: 'uuid',
    description: 'Branch UUID',
  })
  @ApiBody({ type: UpdateBranchDto })
  @ApiOkResponse({ type: BranchResponseDto })
  @ApiBadRequestResponse({ type: ProblemDetailsDto })
  @ApiNotFoundResponse({ type: ProblemDetailsDto })
  updateBranch(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param('id', new StrictUuidPipe('id')) id: string,
    @Body() body: unknown,
  ): Promise<BranchResponseDto> {
    const resolvedTenantId = requireTenant(tenantId);
    const actor = requireActorUser(user);
    const branchId = assertUuid(id, 'id');
    const dto = parseBody(updateBranchSchema, body);
    return this.coreHrService.updateBranch(resolvedTenantId, branchId, {
      branchName: dto.branchName,
      isPilot: dto.isPilot,
      radiusMeters: dto.radiusMeters,
      deviceIps: dto.deviceIps,
      latitude: dto.latitude,
      longitude: dto.longitude,
      geofencePolygon: dto.geofencePolygon,
      actorUserId: actor.userId,
    });
  }

  private assertBranchConfigScope(
    rbac: CoreHrRbacContext,
    branchId: string,
  ): void {
    if (rbac.effectiveScope === 'TENANT') {
      return;
    }
    const boundBranches = rbac.scopeBindings?.branchIds;
    if (Array.isArray(boundBranches) && boundBranches.length > 0) {
      if (boundBranches.includes(branchId)) {
        return;
      }
      throw new ForbiddenException(
        'Access denied: branch is outside your assigned branch scope.',
      );
    }
    if (rbac.actorBranchId && rbac.actorBranchId === branchId) {
      return;
    }
    throw new ForbiddenException(
      'Access denied: branch is outside your assigned branch scope.',
    );
  }

  @Get(':id/config')
  @RequirePermission('core-hr:branches:read', 'SELF')
  @ApiOperation({
    summary:
      'Get L2 sparse-delta branch configuration with COMPANY vs BRANCH provenance',
  })
  @ApiParam({
    name: 'id',
    type: String,
    format: 'uuid',
    description: 'Branch UUID',
  })
  @ApiOkResponse({ type: BranchConfigResponseDto })
  @ApiBadRequestResponse({ type: ProblemDetailsDto })
  @ApiNotFoundResponse({ type: ProblemDetailsDto })
  getBranchConfig(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Req() req: CoreHrRequestLike,
    @Param('id', new StrictUuidPipe('id')) id: string,
  ): Promise<BranchConfigResponseDto> {
    const resolvedTenantId = requireTenant(tenantId);
    const branchId = assertUuid(id, 'id');
    const rbac = resolveRbacContext(req, user);
    this.assertBranchConfigScope(rbac, branchId);
    return this.coreHrService.getBranchConfig(resolvedTenantId, branchId);
  }

  @Put(':id/config')
  @RequirePermission('core-hr:branches:write', 'BRANCH')
  @ApiOperation({
    summary:
      'Update L2 sparse-delta branch configuration overrides (null fields revert to Company default)',
  })
  @ApiParam({
    name: 'id',
    type: String,
    format: 'uuid',
    description: 'Branch UUID',
  })
  @ApiBody({ type: UpdateBranchConfigDto })
  @ApiOkResponse({ type: BranchConfigResponseDto })
  @ApiBadRequestResponse({ type: ProblemDetailsDto })
  @ApiNotFoundResponse({ type: ProblemDetailsDto })
  updateBranchConfig(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Req() req: CoreHrRequestLike,
    @Param('id', new StrictUuidPipe('id')) id: string,
    @Body() body: unknown,
  ): Promise<BranchConfigResponseDto> {
    const resolvedTenantId = requireTenant(tenantId);
    const actor = requireActorUser(user);
    const branchId = assertUuid(id, 'id');
    const rbac = resolveRbacContext(req, user);
    this.assertBranchConfigScope(rbac, branchId);
    const dto = parseBody(updateBranchConfigSchema, body);
    return this.coreHrService.updateBranchConfig(
      resolvedTenantId,
      branchId,
      dto,
      actor.userId,
    );
  }

  @Delete(':id/config')
  @RequirePermission('core-hr:branches:write', 'BRANCH')
  @ApiOperation({
    summary:
      'Reset all L2 branch configuration overrides cleanly back to inherited Company defaults',
  })
  @ApiParam({
    name: 'id',
    type: String,
    format: 'uuid',
    description: 'Branch UUID',
  })
  @ApiOkResponse({ type: BranchConfigResponseDto })
  @ApiBadRequestResponse({ type: ProblemDetailsDto })
  @ApiNotFoundResponse({ type: ProblemDetailsDto })
  resetBranchConfig(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Req() req: CoreHrRequestLike,
    @Param('id', new StrictUuidPipe('id')) id: string,
  ): Promise<BranchConfigResponseDto> {
    const resolvedTenantId = requireTenant(tenantId);
    const actor = requireActorUser(user);
    const branchId = assertUuid(id, 'id');
    const rbac = resolveRbacContext(req, user);
    this.assertBranchConfigScope(rbac, branchId);
    return this.coreHrService.resetBranchConfig(
      resolvedTenantId,
      branchId,
      actor.userId,
    );
  }
}
