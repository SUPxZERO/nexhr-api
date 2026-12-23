import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
} from '@nestjs/common';
import {
  ApiBody,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { CurrentTenant, RequirePermission } from '../../../common/decorators';
import { CoreHrService } from '../services/core-hr.service';
import { parseBody, requireTenant } from './core-hr-context.util';
import {
  CreateDepartmentDto,
  DepartmentResponseDto,
  UpdateDepartmentDto,
  createDepartmentSchema,
  updateDepartmentSchema,
} from './dto/core-hr.dto';

@ApiTags('departments')
@Controller('departments')
export class DepartmentsController {
  constructor(private readonly coreHrService: CoreHrService) {}

  @Get()
  @RequirePermission('core-hr:departments:read', 'TENANT')
  @ApiOperation({ summary: 'List all departments in the active tenant' })
  @ApiOkResponse({ type: [DepartmentResponseDto] })
  listDepartments(
    @CurrentTenant() tenantId: string | null,
  ): Promise<DepartmentResponseDto[]> {
    return this.coreHrService.listDepartments(requireTenant(tenantId));
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @RequirePermission('core-hr:departments:write', 'TENANT')
  @ApiOperation({ summary: 'Create a department in the active tenant' })
  @ApiBody({ type: CreateDepartmentDto })
  @ApiCreatedResponse({ type: DepartmentResponseDto })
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
