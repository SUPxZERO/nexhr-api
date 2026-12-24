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
  @ApiOkResponse({ type: [DepartmentResponseDto] })
  async listDepartments(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Req() req: CoreHrRequestLike,
  ): Promise<DepartmentResponseDto[]> {
    const resolvedTenantId = requireTenant(tenantId);
    const rbac = resolveRbacContext(req, user);
    const departments =
      await this.coreHrService.listDepartments(resolvedTenantId);
    if (rbac.effectiveScope === 'BRANCH') {
      return departments.filter(
        (d) => d.branchId === null || d.branchId === rbac.actorBranchId,
      );
    }
    if (rbac.effectiveScope === 'GROUP') {
      return departments.filter(
        (d) => d.departmentId === rbac.actorDepartmentId,
      );
    }
    if (rbac.effectiveScope === 'SELF') {
      return rbac.actorDepartmentId
        ? departments.filter((d) => d.departmentId === rbac.actorDepartmentId)
        : [];
    }
    return departments;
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
