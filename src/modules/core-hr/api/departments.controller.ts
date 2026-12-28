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
  CreateDepartmentDto,
  DepartmentResponseDto,
  UpdateDepartmentDto,
  createDepartmentSchema,
  updateDepartmentSchema,
} from './dto/core-hr.dto';

@ApiTags('departments')
@ApiUnauthorizedResponse({ type: ProblemDetailsDto })
@ApiForbiddenResponse({ type: ProblemDetailsDto })
@Controller('departments')
export class DepartmentsController {
  constructor(private readonly coreHrService: CoreHrService) {}

  @Get()
  @RequirePermission('core-hr:departments:read', 'SELF')
  @ApiOperation({
    summary: 'List departments visible to caller scope in the active tenant',
  })
  @ApiQuery({ name: 'q', required: false, type: String })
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
  async listDepartments(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Req() req: CoreHrRequestLike,
    @Query('q') rawQ?: string,
    @Query('sortBy') sortBy?: string,
    @Query('sortDir') sortDir?: string,
    @Query('limit') rawLimit?: string,
  ): Promise<DepartmentResponseDto[]> {
    const resolvedTenantId = requireTenant(tenantId);
    const rbac = resolveRbacContext(req, user);
    const departments =
      await this.coreHrService.listDepartments(resolvedTenantId);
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

    const q = normalizeBilingualQuery(rawQ)?.toLowerCase();
    if (q) {
      visible = visible.filter(
        (d) =>
          d.deptName.normalize('NFC').toLowerCase().includes(q) ||
          (d.costCenterCode?.normalize('NFC').toLowerCase().includes(q) ??
            false),
      );
    }

    const sortField = resolveSortField(
      sortBy,
      {
        deptName: 'deptName',
        costCenterCode: 'costCenterCode',
        createdAt: 'createdAt',
        updatedAt: 'updatedAt',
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
      return String(av ?? '').localeCompare(String(bv ?? '')) * dir;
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
  @RequirePermission('core-hr:departments:write', 'TENANT')
  @ApiOperation({ summary: 'Create a department in the active tenant' })
  @ApiBody({ type: CreateDepartmentDto })
  @ApiCreatedResponse({ type: DepartmentResponseDto })
  @ApiBadRequestResponse({ type: ProblemDetailsDto })
  createDepartment(
    @CurrentTenant() tenantId: string | null,
    @Body() body: unknown,
  ): Promise<DepartmentResponseDto> {
    const resolvedTenantId = requireTenant(tenantId);
    const dto = parseBody(createDepartmentSchema, body);
    return this.coreHrService.createDepartment({
      tenantId: resolvedTenantId,
      branchId: dto.branchId ?? null,
      parentDeptId: dto.parentDeptId ?? null,
      deptName: dto.deptName,
      costCenterCode: dto.costCenterCode ?? null,
    });
  }

  @Patch(':id')
  @RequirePermission('core-hr:departments:write', 'TENANT')
  @ApiOperation({ summary: 'Update a department in the active tenant' })
  @ApiBody({ type: UpdateDepartmentDto })
  @ApiOkResponse({ type: DepartmentResponseDto })
  @ApiBadRequestResponse({ type: ProblemDetailsDto })
  @ApiNotFoundResponse({ type: ProblemDetailsDto })
  updateDepartment(
    @CurrentTenant() tenantId: string | null,
    @Param('id') id: string,
    @Body() body: unknown,
  ): Promise<DepartmentResponseDto> {
    const resolvedTenantId = requireTenant(tenantId);
    const dto = parseBody(updateDepartmentSchema, body);
    return this.coreHrService.updateDepartment(resolvedTenantId, id, dto);
  }
}
