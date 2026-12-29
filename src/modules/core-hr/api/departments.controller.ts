import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  Header,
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
import { ProblemDetailsDto } from '../../../common/dto/problem-details.dto';
import {
  normalizeBilingualQuery,
  resolveSortField,
} from '../../../common/utils/bilingual-search.util';
import {
  StrictUuidPipe,
  assertUuid,
  parseOptionalUuid,
} from '../../../common/utils/uuid.util';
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
  DEPARTMENTS_EXPORT_CONTENT_DISPOSITION,
  buildDepartmentsExportCsv,
} from './dto/core-hr-export.dto';
import {
  CreateDepartmentDto,
  DepartmentResponseDto,
  UpdateDepartmentDto,
  createDepartmentSchema,
  updateDepartmentSchema,
} from './dto/core-hr.dto';

const DEPARTMENT_SORT_ALLOWLIST = {
  deptName: 'deptName',
  costCenterCode: 'costCenterCode',
  createdAt: 'createdAt',
  updatedAt: 'updatedAt',
} as const;

@ApiTags('departments')
@ApiUnauthorizedResponse({ type: ProblemDetailsDto })
@ApiForbiddenResponse({ type: ProblemDetailsDto })
@Controller('departments')
export class DepartmentsController {
  constructor(private readonly coreHrService: CoreHrService) {}

  private async loadVisibleDepartments(
    tenantId: string,
    rbac: CoreHrRbacContext,
    rawQ?: string,
    rawBranchId?: string,
    rawParentDeptId?: string,
    sortBy?: string,
    sortDir?: string,
  ): Promise<DepartmentResponseDto[]> {
    const boundedQ = parseBoundedQueryString(rawQ, 'q', 200);
    const branchId = parseOptionalUuid(rawBranchId, 'branchId');
    const parentDeptId = parseOptionalUuid(rawParentDeptId, 'parentDeptId');
    const boundedSortBy = parseBoundedQueryString(sortBy, 'sortBy', 64);
    const resolvedDir = parseSortDirection(sortDir, 'asc');

    if (
      rbac.effectiveScope === 'BRANCH' &&
      branchId &&
      branchId !== rbac.actorBranchId
    ) {
      throw new ForbiddenException('Access denied outside BRANCH scope.');
    }

    const departments = await this.coreHrService.listDepartments(tenantId);
    let visible = departments;
    if (rbac.effectiveScope === 'BRANCH') {
      visible = departments.filter(
        (d) => d.branchId === null || d.branchId === rbac.actorBranchId,
      );
    } else if (rbac.effectiveScope === 'GROUP') {
      visible = departments.filter(
        (d) => d.departmentId === rbac.actorDepartmentId,
      );
    } else if (rbac.effectiveScope === 'SELF') {
      visible = rbac.actorDepartmentId
        ? departments.filter((d) => d.departmentId === rbac.actorDepartmentId)
        : [];
    }

    if (branchId) {
      visible = visible.filter((d) => d.branchId === branchId);
    }
    if (parentDeptId) {
      visible = visible.filter((d) => d.parentDeptId === parentDeptId);
    }

    const q = normalizeBilingualQuery(boundedQ)?.toLowerCase();
    if (q) {
      visible = visible.filter(
        (d) =>
          d.deptName.normalize('NFC').toLowerCase().includes(q) ||
          (d.costCenterCode?.normalize('NFC').toLowerCase().includes(q) ??
            false),
      );
    }

    const sortField = resolveSortField(
      boundedSortBy,
      DEPARTMENT_SORT_ALLOWLIST,
      'createdAt',
    );
    const dir = resolvedDir === 'desc' ? -1 : 1;
    return [...visible].sort((a, b) => {
      const av = a[sortField];
      const bv = b[sortField];
      if (av instanceof Date && bv instanceof Date) {
        return (av.getTime() - bv.getTime()) * dir;
      }
      return String(av ?? '').localeCompare(String(bv ?? '')) * dir;
    });
  }

  @Get()
  @RequirePermission('core-hr:departments:read', 'SELF')
  @ApiOperation({
    summary: 'List departments visible to caller scope in the active tenant',
  })
  @ApiQuery({ name: 'q', required: false, type: String })
  @ApiQuery({ name: 'branchId', required: false, type: String })
  @ApiQuery({ name: 'parentDeptId', required: false, type: String })
  @ApiQuery({
    name: 'sortBy',
    required: false,
    enum: ['deptName', 'costCenterCode', 'createdAt', 'updatedAt'],
    type: String,
  })
  @ApiQuery({
    name: 'sortDir',
    required: false,
    enum: ['asc', 'desc'],
    type: String,
  })
  @ApiQuery({ name: 'limit', required: false, type: Number })
  @ApiOkResponse({ type: [DepartmentResponseDto] })
  @ApiBadRequestResponse({ type: ProblemDetailsDto })
  async listDepartments(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Req() req: CoreHrRequestLike,
    @Query('q') rawQ?: string,
    @Query('sortBy') sortBy?: string,
    @Query('sortDir') sortDir?: string,
    @Query('limit') rawLimit?: string,
    @Query('branchId') rawBranchId?: string,
    @Query('parentDeptId') rawParentDeptId?: string,
  ): Promise<DepartmentResponseDto[]> {
    const resolvedTenantId = requireTenant(tenantId);
    const rbac = resolveRbacContext(req, user);
    const limit = parseBoundedLimit(rawLimit, 200);
    const visible = await this.loadVisibleDepartments(
      resolvedTenantId,
      rbac,
      rawQ,
      rawBranchId,
      rawParentDeptId,
      sortBy,
      sortDir,
    );
    return limit !== undefined ? visible.slice(0, limit) : visible;
  }

  @Get('export')
  @RequirePermission('core-hr:departments:read', 'SELF')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Content-Disposition', DEPARTMENTS_EXPORT_CONTENT_DISPOSITION)
  @Header('Cache-Control', 'no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  @ApiOperation({
    summary: 'Export visible departments as a UTF-8 BOM CWE-1236-safe CSV',
  })
  @ApiQuery({ name: 'q', required: false, type: String })
  @ApiQuery({ name: 'branchId', required: false, type: String })
  @ApiQuery({ name: 'parentDeptId', required: false, type: String })
  @ApiQuery({
    name: 'sortBy',
    required: false,
    enum: ['deptName', 'costCenterCode', 'createdAt', 'updatedAt'],
    type: String,
  })
  @ApiQuery({
    name: 'sortDir',
    required: false,
    enum: ['asc', 'desc'],
    type: String,
  })
  @ApiProduces('text/csv')
  @ApiOkResponse({
    description: 'UTF-8 BOM CSV export of departments visible to caller scope',
    schema: { type: 'string' },
  })
  @ApiBadRequestResponse({ type: ProblemDetailsDto })
  async exportDepartments(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Req() req: CoreHrRequestLike,
    @Query('q') rawQ?: string,
    @Query('branchId') rawBranchId?: string,
    @Query('parentDeptId') rawParentDeptId?: string,
    @Query('sortBy') sortBy?: string,
    @Query('sortDir') sortDir?: string,
  ): Promise<string> {
    const resolvedTenantId = requireTenant(tenantId);
    const rbac = resolveRbacContext(req, user);
    const visible = await this.loadVisibleDepartments(
      resolvedTenantId,
      rbac,
      rawQ,
      rawBranchId,
      rawParentDeptId,
      sortBy,
      sortDir,
    );
    return buildDepartmentsExportCsv(resolvedTenantId, visible);
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @RequirePermission('core-hr:departments:write', 'TENANT')
  @ApiOperation({ summary: 'Create a department in the active tenant' })
  @ApiBody({ type: CreateDepartmentDto })
  @ApiCreatedResponse({ type: DepartmentResponseDto })
  @ApiBadRequestResponse({ type: ProblemDetailsDto })
  createDepartment(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Body() body: unknown,
  ): Promise<DepartmentResponseDto> {
    const resolvedTenantId = requireTenant(tenantId);
    const actor = requireActorUser(user);
    const dto = parseBody(createDepartmentSchema, body);
    return this.coreHrService.createDepartment({
      tenantId: resolvedTenantId,
      branchId: dto.branchId ?? null,
      parentDeptId: dto.parentDeptId ?? null,
      deptName: dto.deptName,
      costCenterCode: dto.costCenterCode ?? null,
      actorUserId: actor.userId,
    });
  }

  @Patch(':id')
  @RequirePermission('core-hr:departments:write', 'TENANT')
  @ApiOperation({ summary: 'Update a department in the active tenant' })
  @ApiParam({
    name: 'id',
    type: String,
    format: 'uuid',
    description: 'Department UUID',
  })
  @ApiBody({ type: UpdateDepartmentDto })
  @ApiOkResponse({ type: DepartmentResponseDto })
  @ApiBadRequestResponse({ type: ProblemDetailsDto })
  @ApiNotFoundResponse({ type: ProblemDetailsDto })
  updateDepartment(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param('id', new StrictUuidPipe('id')) id: string,
    @Body() body: unknown,
  ): Promise<DepartmentResponseDto> {
    const resolvedTenantId = requireTenant(tenantId);
    const actor = requireActorUser(user);
    const departmentId = assertUuid(id, 'id');
    const dto = parseBody(updateDepartmentSchema, body);
    return this.coreHrService.updateDepartment(resolvedTenantId, departmentId, {
      ...dto,
      actorUserId: actor.userId,
    });
  }
}
