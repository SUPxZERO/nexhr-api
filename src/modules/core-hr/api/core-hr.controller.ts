import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type {
  BranchRecord,
  EmployeeRecord,
  OffboardingBundleResult,
  TenantRecord,
} from '../data-access/interfaces/core-hr.repository.interface';
import { CoreHrService } from '../services/core-hr.service';
import type { FdcTenureEvaluation } from '../services/sub-modules/bitemporal-contract-fdc.service';
import type { ExtendedModuleCapability } from '../services/sub-modules/extended-employee-assets.service';
import {
  ExecuteOffboardingBundleDto,
  SaveOpeningBalancesDto,
  UpsertBranchDto,
  UpsertEmployeeDto,
} from './dto/core-hr.dto';

@ApiTags('core-hr')
@Controller('employees')
export class CoreHrController {
  constructor(private readonly coreHrService: CoreHrService) {}

  @Get('tenants/:tenantId')
  @ApiOperation({ summary: 'Find tenant organization profile by ID' })
  findTenantById(@Param('tenantId') tenantId: string): Promise<TenantRecord> {
    return this.coreHrService.findTenantById(tenantId);
  }

  @Post('branches')
  @ApiOperation({ summary: 'Create or update a tenant branch' })
  upsertBranch(@Body() dto: UpsertBranchDto): Promise<BranchRecord> {
    return this.coreHrService.upsertBranch(dto);
  }

  @Post()
  @ApiOperation({ summary: 'Create or update an employee canonical profile' })
  upsertEmployee(@Body() dto: UpsertEmployeeDto): Promise<EmployeeRecord> {
    return this.coreHrService.upsertEmployee({
      ...dto,
      hireDate: new Date(dto.hireDate),
    });
  }

  @Get('capabilities/extended')
  @ApiOperation({ summary: 'List extended HR/asset module capabilities' })
  listExtendedCapabilities(): readonly ExtendedModuleCapability[] {
    return this.coreHrService.listExtendedCapabilities();
  }

  @Get(':employeeId/fdc-tenure')
  @ApiOperation({
    summary: 'Evaluate cumulative FDC tenure against the 24-month statutory cap',
  })
  evaluateFdcTenure(
    @Param('employeeId') employeeId: string,
    @Query('tenantId') tenantId: string,
  ): Promise<FdcTenureEvaluation> {
    return this.coreHrService.evaluateFdcTenure(tenantId, employeeId);
  }

  @Put(':employeeId/opening-balances')
  @ApiOperation({ summary: 'Save Day-1 migration opening balances' })
  saveOpeningBalances(
    @Param('employeeId') employeeId: string,
    @Body() dto: SaveOpeningBalancesDto,
  ): Promise<EmployeeRecord> {
    return this.coreHrService.saveOpeningBalances({
      tenantId: dto.tenantId,
      employeeId,
      opening6mWageHistory: dto.opening6mWageHistory,
      openingWorkedDaysInSemester: dto.openingWorkedDaysInSemester,
      openingLeaveBalances: dto.openingLeaveBalances,
      priorCumulativeFdcMonths: dto.priorCumulativeFdcMonths,
      priorFdcStartDate: dto.priorFdcStartDate
        ? new Date(dto.priorFdcStartDate)
        : null,
      priorFdcGrossWagesTotal: dto.priorFdcGrossWagesTotal,
    });
  }

  @Post(':employeeId/offboard')
  @ApiOperation({
    summary: 'Execute single-action atomic offboarding kill switch (EMP-20)',
  })
  executeOffboardingBundle(
    @Param('employeeId') employeeId: string,
    @Body() dto: ExecuteOffboardingBundleDto,
  ): Promise<OffboardingBundleResult> {
    return this.coreHrService.executeOffboardingBundle({
      tenantId: dto.tenantId,
      employeeId,
      terminationDate: new Date(dto.terminationDate),
      departureReason: dto.departureReason,
      actorUserId: dto.actorUserId,
      reasonNote: dto.reasonNote,
    });
  }
}
