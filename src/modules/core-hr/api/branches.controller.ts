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
  BranchResponseDto,
  CreateBranchDto,
  UpdateBranchDto,
  createBranchSchema,
  updateBranchSchema,
} from './dto/core-hr.dto';

@ApiTags('branches')
@Controller('branches')
export class BranchesController {
  constructor(private readonly coreHrService: CoreHrService) {}

  @Get()
  @RequirePermission('core-hr:branches:read', 'TENANT')
  @ApiOperation({ summary: 'List all branches in the active tenant' })
  @ApiOkResponse({ type: [BranchResponseDto] })
  listBranches(
    @CurrentTenant() tenantId: string | null,
  ): Promise<BranchResponseDto[]> {
    return this.coreHrService.listBranches(requireTenant(tenantId));
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @RequirePermission('core-hr:branches:write', 'TENANT')
  @ApiOperation({ summary: 'Create a branch in the active tenant' })
  @ApiBody({ type: CreateBranchDto })
  @ApiCreatedResponse({ type: BranchResponseDto })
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
    });
  }

  @Patch(':id')
  @RequirePermission('core-hr:branches:write', 'TENANT')
  @ApiOperation({ summary: 'Update a branch in the active tenant' })
  @ApiBody({ type: UpdateBranchDto })
  @ApiOkResponse({ type: BranchResponseDto })
  updateBranch(
    @CurrentTenant() tenantId: string | null,
    @Param('id') id: string,
    @Body() body: unknown,
  ): Promise<BranchResponseDto> {
    const resolvedTenantId = requireTenant(tenantId);
    const dto = parseBody(updateBranchSchema, body);
    return this.coreHrService.updateBranch(resolvedTenantId, id, dto);
  }
}
