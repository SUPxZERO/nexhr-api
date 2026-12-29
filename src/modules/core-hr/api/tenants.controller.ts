import { Body, Controller, Get, Patch } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBody,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
  ApiUnprocessableEntityResponse,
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
  requireActorUser,
  requireTenant,
} from './core-hr-context.util';
import {
  TenantResponseDto,
  TenantSummaryResponseDto,
  UpdateTenantDto,
  updateTenantSchema,
} from './dto/core-hr.dto';

@ApiTags('tenants')
@ApiUnauthorizedResponse({ type: ProblemDetailsDto })
@ApiForbiddenResponse({ type: ProblemDetailsDto })
@Controller('tenants')
export class TenantsController {
  constructor(private readonly coreHrService: CoreHrService) {}

  @Get('current')
  @RequirePermission('core-hr:tenants:read', 'TENANT')
  @ApiOperation({ summary: 'Get active tenant organization profile' })
  @ApiOkResponse({ type: TenantResponseDto })
  @ApiNotFoundResponse({ type: ProblemDetailsDto })
  getCurrentTenant(
    @CurrentTenant() tenantId: string | null,
  ): Promise<TenantResponseDto> {
    return this.coreHrService.findTenantById(requireTenant(tenantId));
  }

  @Patch('current')
  @RequirePermission('core-hr:tenants:write', 'TENANT')
  @ApiOperation({ summary: 'Update active tenant organization profile' })
  @ApiBody({ type: UpdateTenantDto })
  @ApiOkResponse({ type: TenantResponseDto })
  @ApiBadRequestResponse({ type: ProblemDetailsDto })
  @ApiUnprocessableEntityResponse({ type: ProblemDetailsDto })
  @ApiNotFoundResponse({ type: ProblemDetailsDto })
  updateCurrentTenant(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Body() body: unknown,
  ): Promise<TenantResponseDto> {
    const resolvedTenantId = requireTenant(tenantId);
    const actor = requireActorUser(user);
    const dto = parseBody(updateTenantSchema, body);
    return this.coreHrService.updateTenant(resolvedTenantId, {
      ...dto,
      actorUserId: actor.userId,
    });
  }

  @Get('current/summary')
  @RequirePermission('core-hr:tenants:read', 'TENANT')
  @ApiOperation({
    summary: 'Get live dashboard KPI summary for the active tenant',
  })
  @ApiOkResponse({ type: TenantSummaryResponseDto })
  @ApiNotFoundResponse({ type: ProblemDetailsDto })
  getCurrentTenantSummary(
    @CurrentTenant() tenantId: string | null,
  ): Promise<TenantSummaryResponseDto> {
    return this.coreHrService.getTenantSummary(requireTenant(tenantId));
  }
}
