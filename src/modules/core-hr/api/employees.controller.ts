import {
  Body,
  Controller,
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
import { CoreHrService } from '../services/core-hr.service';
import type {
  EmployeeDetailView,
  EmployeePublicView,
} from '../services/sub-modules/employee-lifecycle.service';
import type { ExtendedModuleCapability } from '../services/sub-modules/extended-employee-assets.service';
import type { ImportOpeningBalancesResult } from '../services/sub-modules/migration-opening-balances.service';
import {
  canViewSensitiveSalary,
  parseBody,
  requireActorUser,
  requireTenant,
  resolveRbacContext,
  type CoreHrRequestLike,
} from './core-hr-context.util';
import {
  CreateEmployeeDto,
  EmployeeDetailResponseDto,
  EmployeePublicResponseDto,
  ExecuteOffboardingBundleDto,
  ExtendedModuleCapabilityDto,
  FdcTenureEvaluationResponseDto,
  ImportOpeningBalancesDto,
  ImportOpeningBalancesResponseDto,
  OffboardingBundleResponseDto,
  SaveOpeningBalancesDto,
  UpdateEmployeeDto,
  createEmployeeSchema,
  executeOffboardingBundleSchema,
  importOpeningBalancesSchema,
  listEmployeesQuerySchema,
  saveOpeningBalancesSchema,
  updateEmployeeSchema,
} from './dto/core-hr.dto';

@ApiTags('employees')
@ApiUnauthorizedResponse({ type: ProblemDetailsDto })
@ApiForbiddenResponse({ type: ProblemDetailsDto })
@Controller('employees')
export class EmployeesController {
  constructor(private readonly coreHrService: CoreHrService) {}

  private assertScopeOnEmployee(
    rbac: ReturnType<typeof resolveRbacContext>,
    employee: Pick<
      EmployeePublicView,
      'employeeId' | 'userId' | 'branchId' | 'departmentId'
    >,
  ): void {
    if (
      rbac.effectiveScope === 'SELF' &&
      employee.employeeId !== rbac.actorEmployeeId &&
      employee.userId !== rbac.actorUserId
    ) {
      throw new ForbiddenException('Access denied outside SELF scope.');
    }
    if (
      rbac.effectiveScope === 'BRANCH' &&
      rbac.actorBranchId &&
      employee.branchId !== rbac.actorBranchId
    ) {
      throw new ForbiddenException('Access denied outside BRANCH scope.');
    }
    if (
      rbac.effectiveScope === 'DEPARTMENT' &&
      rbac.actorDepartmentId &&
      employee.departmentId !== rbac.actorDepartmentId
    ) {
      throw new ForbiddenException('Access denied outside DEPARTMENT scope.');
    }
  }

  @Get()
  @RequirePermission('core-hr:employees:read', 'TENANT', 'Personal')
  @ApiOperation({ summary: 'List employees visible to caller scope in the active tenant' })
  @ApiQuery({ name: 'branchId', required: false, type: String })
  @ApiQuery({ name: 'departmentId', required: false, type: String })
  @ApiQuery({ name: 'status', required: false, type: String })
  @ApiQuery({ name: 'search', required: false, type: String })
  @ApiOkResponse({ type: [EmployeePublicResponseDto] })
  @ApiBadRequestResponse({ type: ProblemDetailsDto })
  listEmployees(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Req() req: CoreHrRequestLike,
    @Query() rawQuery: Record<string, unknown>,
  ): Promise<EmployeePublicView[]> {
    const resolvedTenantId = requireTenant(tenantId);
    const rbac = resolveRbacContext(req, user);
    const query = parseBody(listEmployeesQuerySchema, rawQuery);

    const scopedQuery = {
      ...query,
      ...(rbac.effectiveScope === 'SELF'
        ? rbac.actorEmployeeId
          ? { employeeId: rbac.actorEmployeeId }
          : { userId: rbac.actorUserId }
        : {}),
      ...(rbac.effectiveScope === 'BRANCH' && rbac.actorBranchId
        ? { branchId: rbac.actorBranchId }
        : {}),
      ...(rbac.effectiveScope === 'DEPARTMENT' && rbac.actorDepartmentId
        ? { departmentId: rbac.actorDepartmentId }
        : {}),
    };

    return this.coreHrService.listEmployees(resolvedTenantId, scopedQuery);
  }

  @Get('capabilities/extended')
  @RequirePermission('core-hr:employees:read', 'TENANT')
  @ApiOperation({ summary: 'List extended HR/asset module capabilities' })
  @ApiOkResponse({ type: [ExtendedModuleCapabilityDto] })
  listExtendedCapabilities(): readonly ExtendedModuleCapability[] {
    return this.coreHrService.listExtendedCapabilities();
  }

  @Post('import-opening-balances')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('core-hr:employees:write', 'TENANT', 'Sensitive')
  @ApiOperation({
    summary:
      'Atomically batch import Day-1 migration opening balances for employees',
  })
  @ApiBody({ type: ImportOpeningBalancesDto })
  @ApiOkResponse({ type: ImportOpeningBalancesResponseDto })
  @ApiBadRequestResponse({ type: ProblemDetailsDto })
  @ApiNotFoundResponse({ type: ProblemDetailsDto })
  importOpeningBalances(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Body() body: unknown,
  ): Promise<ImportOpeningBalancesResult> {
    const resolvedTenantId = requireTenant(tenantId);
    const actor = requireActorUser(user);
    const dto = parseBody(importOpeningBalancesSchema, body);
    return this.coreHrService.importOpeningBalances(
      resolvedTenantId,
      dto.items.map((item) => ({
        employeeId: item.employeeId,
        opening6mWageHistory: item.opening6mWageHistory,
        openingWorkedDaysInSemester: item.openingWorkedDaysInSemester,
        openingLeaveBalances: item.openingLeaveBalances,
        priorCumulativeFdcMonths: item.priorCumulativeFdcMonths,
        priorFdcStartDate: item.priorFdcStartDate
          ? new Date(item.priorFdcStartDate)
          : null,
        priorFdcGrossWagesTotal: item.priorFdcGrossWagesTotal,
      })),
      actor.userId,
    );
  }

  @Get(':id')
  @RequirePermission('core-hr:employees:read', 'TENANT', 'Sensitive')
  @ApiOperation({
    summary:
      'Get employee detail with masked PII, active contract, and FDC tenure alert',
  })
  @ApiOkResponse({ type: EmployeeDetailResponseDto })
  @ApiNotFoundResponse({ type: ProblemDetailsDto })
  async getEmployeeById(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Req() req: CoreHrRequestLike,
    @Param('id') id: string,
  ): Promise<EmployeeDetailView> {
    const resolvedTenantId = requireTenant(tenantId);
    const rbac = resolveRbacContext(req, user);
    const includeSensitive = canViewSensitiveSalary(rbac, user);
    const detail = await this.coreHrService.getEmployeeById(
      resolvedTenantId,
      id,
      { includeSensitive },
    );
    this.assertScopeOnEmployee(rbac, detail);
    return detail;
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @RequirePermission('core-hr:employees:write', 'TENANT', 'Sensitive')
  @ApiOperation({
    summary: 'Create an employee canonical profile (PII encrypted server-side)',
  })
  @ApiBody({ type: CreateEmployeeDto })
  @ApiCreatedResponse({ type: EmployeePublicResponseDto })
  @ApiBadRequestResponse({ type: ProblemDetailsDto })
  createEmployee(
    @CurrentTenant() tenantId: string | null,
    @Body() body: unknown,
  ): Promise<EmployeePublicView> {
    const resolvedTenantId = requireTenant(tenantId);
    const dto = parseBody(createEmployeeSchema, body);
    return this.coreHrService.createEmployee({
      tenantId: resolvedTenantId,
      branchId: dto.branchId,
      departmentId: dto.departmentId,
      managerId: dto.managerId ?? null,
      userId: dto.userId ?? null,
      employeeCode: dto.employeeCode,
      fullNameEn: dto.fullNameEn,
      fullNameKh: dto.fullNameKh,
      nationalIdEnc: dto.nationalId ?? dto.nationalIdEnc ?? null,
      nssfId: dto.nssfId ?? null,
      bankCode: dto.bankCode ?? null,
      bankAccountEnc: dto.bankAccount ?? dto.bankAccountEnc ?? null,
      dependentsCount: dto.dependentsCount,
      residencyStatus: dto.residencyStatus,
      enableSalaryTax: dto.enableSalaryTax,
      enableSeniority: dto.enableSeniority,
      payGroupId: dto.payGroupId ?? null,
      devicePin: dto.devicePin ?? null,
      hireDate: new Date(dto.hireDate),
      status: dto.status,
      customFields: dto.customFields ?? null,
    });
  }

  @Patch(':id')
  @RequirePermission('core-hr:employees:write', 'TENANT', 'Sensitive')
  @ApiOperation({
    summary: 'Update an employee canonical profile (PII encrypted server-side)',
  })
  @ApiBody({ type: UpdateEmployeeDto })
  @ApiOkResponse({ type: EmployeePublicResponseDto })
  @ApiBadRequestResponse({ type: ProblemDetailsDto })
  @ApiNotFoundResponse({ type: ProblemDetailsDto })
  updateEmployee(
    @CurrentTenant() tenantId: string | null,
    @Param('id') id: string,
    @Body() body: unknown,
  ): Promise<EmployeePublicView> {
    const resolvedTenantId = requireTenant(tenantId);
    const dto = parseBody(updateEmployeeSchema, body);
    return this.coreHrService.updateEmployee(resolvedTenantId, id, {
      branchId: dto.branchId,
      departmentId: dto.departmentId,
      managerId: dto.managerId,
      userId: dto.userId,
      fullNameEn: dto.fullNameEn,
      fullNameKh: dto.fullNameKh,
      nationalIdEnc:
        dto.nationalId !== undefined ? dto.nationalId : dto.nationalIdEnc,
      nssfId: dto.nssfId,
      bankCode: dto.bankCode,
      bankAccountEnc:
        dto.bankAccount !== undefined ? dto.bankAccount : dto.bankAccountEnc,
      dependentsCount: dto.dependentsCount,
      residencyStatus: dto.residencyStatus,
      enableSalaryTax: dto.enableSalaryTax,
      enableSeniority: dto.enableSeniority,
      payGroupId: dto.payGroupId,
      devicePin: dto.devicePin,
      status: dto.status,
      customFields: dto.customFields,
    });
  }

  @Get(':id/fdc-tenure')
  @RequirePermission('core-hr:employees:read', 'TENANT', 'Personal')
  @ApiOperation({
    summary: 'Evaluate cumulative FDC tenure against the 24-month statutory cap',
  })
  @ApiOkResponse({ type: FdcTenureEvaluationResponseDto })
  @ApiNotFoundResponse({ type: ProblemDetailsDto })
  async evaluateFdcTenure(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Req() req: CoreHrRequestLike,
    @Param('id') id: string,
  ): Promise<FdcTenureEvaluationResponseDto> {
    const resolvedTenantId = requireTenant(tenantId);
    const rbac = resolveRbacContext(req, user);
    const detail = await this.coreHrService.getEmployeeById(
      resolvedTenantId,
      id,
      { includeSensitive: false },
    );
    this.assertScopeOnEmployee(rbac, detail);
    return {
      employeeId: detail.fdcTenure.employeeId,
      tenantId: detail.fdcTenure.tenantId,
      totalCumulativeFdcMonths: detail.fdcTenure.totalCumulativeFdcMonths,
      maxAllowedMonths: detail.fdcTenure.maxAllowedMonths,
      remainingMonths: detail.fdcTenure.remainingMonths,
      tacitUdcConversionPending: detail.fdcTenure.tacitUdcConversionPending,
      fdcCapAlert: detail.fdcTenure.fdcCapAlert,
      probationCapMonths: detail.fdcTenure.probationCapMonths,
      alertThresholdDays: detail.fdcTenure.alertThresholdDays,
    };
  }

  @Put(':id/opening-balances')
  @RequirePermission('core-hr:employees:write', 'TENANT', 'Sensitive')
  @ApiOperation({ summary: 'Save Day-1 migration opening balances' })
  @ApiBody({ type: SaveOpeningBalancesDto })
  @ApiOkResponse({ type: EmployeePublicResponseDto })
  @ApiBadRequestResponse({ type: ProblemDetailsDto })
  @ApiNotFoundResponse({ type: ProblemDetailsDto })
  async saveOpeningBalances(
    @CurrentTenant() tenantId: string | null,
    @Param('id') id: string,
    @Body() body: unknown,
  ): Promise<EmployeePublicView> {
    const resolvedTenantId = requireTenant(tenantId);
    const dto = parseBody(saveOpeningBalancesSchema, body);
    const saved = await this.coreHrService.saveOpeningBalances({
      tenantId: resolvedTenantId,
      employeeId: id,
      opening6mWageHistory: dto.opening6mWageHistory,
      openingWorkedDaysInSemester: dto.openingWorkedDaysInSemester,
      openingLeaveBalances: dto.openingLeaveBalances,
      priorCumulativeFdcMonths: dto.priorCumulativeFdcMonths,
      priorFdcStartDate: dto.priorFdcStartDate
        ? new Date(dto.priorFdcStartDate)
        : null,
      priorFdcGrossWagesTotal: dto.priorFdcGrossWagesTotal,
    });
    const {
      nationalIdEnc: _nationalIdEnc,
      bankAccountEnc: _bankAccountEnc,
      opening6mWageHistory: _opening6mWageHistory,
      devicePin: _devicePin,
      ...rest
    } = saved;
    return {
      ...rest,
      nationalIdMasked: null,
      bankAccountMasked: null,
    };
  }

  @Post(':id/offboard')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('core-hr:employees:offboard', 'TENANT', 'Sensitive')
  @ApiOperation({
    summary:
      'Execute single-action atomic offboarding kill switch with WORM audit log (EMP-20)',
  })
  @ApiBody({ type: ExecuteOffboardingBundleDto })
  @ApiOkResponse({ type: OffboardingBundleResponseDto })
  @ApiBadRequestResponse({ type: ProblemDetailsDto })
  @ApiNotFoundResponse({ type: ProblemDetailsDto })
  executeOffboardingBundle(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param('id') id: string,
    @Body() body: unknown,
  ): Promise<OffboardingBundleResponseDto> {
    const resolvedTenantId = requireTenant(tenantId);
    const actor = requireActorUser(user);
    const dto = parseBody(executeOffboardingBundleSchema, body);
    return this.coreHrService.executeOffboardingBundle({
      tenantId: resolvedTenantId,
      employeeId: id,
      terminationDate: new Date(dto.terminationDate),
      departureReason: dto.departureReason,
      actorUserId: actor.userId,
      reasonNote: dto.reasonNote,
    });
  }
}
