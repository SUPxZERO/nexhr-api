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
  ApiConflictResponse,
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
import type { DecryptedContractView } from '../services/sub-modules/bitemporal-contract-fdc.service';
import {
  assertEmployeeInRbacScope,
  canViewSensitiveSalary,
  parseBody,
  requireTenant,
  resolveRbacContext,
  type CoreHrRequestLike,
} from './core-hr-context.util';
import {
  ContractResponseDto,
  CreateContractDto,
  UpdateContractDto,
  createContractSchema,
  updateContractSchema,
} from './dto/core-hr.dto';

@ApiTags('contracts')
@ApiUnauthorizedResponse({ type: ProblemDetailsDto })
@ApiForbiddenResponse({ type: ProblemDetailsDto })
@Controller('employees/:employeeId/contracts')
export class ContractsController {
  constructor(private readonly coreHrService: CoreHrService) {}

  private async assertEmployeeInScope(
    tenantId: string,
    employeeId: string,
    req: CoreHrRequestLike,
    user: AuthenticatedUser | undefined,
  ) {
    const rbac = resolveRbacContext(req, user);
    const employee = await this.coreHrService.getEmployeeById(
      tenantId,
      employeeId,
      { includeSensitive: false },
    );
    assertEmployeeInRbacScope(rbac, employee);
    return rbac;
  }

  @Get()
  @RequirePermission('core-hr:contracts:read', 'SELF', 'Personal')
  @ApiOperation({
    summary: 'List bi-temporal UDC/FDC contracts for an employee',
  })
  @ApiOkResponse({ type: [ContractResponseDto] })
  @ApiNotFoundResponse({ type: ProblemDetailsDto })
  async listContracts(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Req() req: CoreHrRequestLike,
    @Param('employeeId') employeeId: string,
  ): Promise<DecryptedContractView[]> {
    const resolvedTenantId = requireTenant(tenantId);
    const rbac = await this.assertEmployeeInScope(
      resolvedTenantId,
      employeeId,
      req,
      user,
    );
    const includeSalary = canViewSensitiveSalary(rbac, user);
    return this.coreHrService.listContracts(resolvedTenantId, employeeId, {
      includeSalary,
    });
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @RequirePermission('core-hr:contracts:write', 'TENANT', 'Sensitive')
  @ApiOperation({
    summary:
      'Create a bi-temporal UDC/FDC contract (salary encrypted server-side)',
  })
  @ApiBody({ type: CreateContractDto })
  @ApiCreatedResponse({ type: ContractResponseDto })
  @ApiBadRequestResponse({ type: ProblemDetailsDto })
  @ApiConflictResponse({ type: ProblemDetailsDto })
  async createContract(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Req() req: CoreHrRequestLike,
    @Param('employeeId') employeeId: string,
    @Body() body: unknown,
  ): Promise<DecryptedContractView> {
    const resolvedTenantId = requireTenant(tenantId);
    if (req?.rbacContext && req.rbacContext.effectiveScope !== 'TENANT') {
      await this.assertEmployeeInScope(resolvedTenantId, employeeId, req, user);
    }
    const dto = parseBody(createContractSchema, body);
    return this.coreHrService.createContract({
      tenantId: resolvedTenantId,
      employeeId,
      contractType: dto.contractType,
      payBasis: dto.payBasis ?? 'MONTHLY_FIXED',
      baseSalary: String(dto.baseSalary),
      salaryCurrency: dto.salaryCurrency,
      validFrom: new Date(`${dto.validFrom}T00:00:00.000Z`),
      validTo: dto.validTo ? new Date(`${dto.validTo}T00:00:00.000Z`) : null,
      supersedesContractId: dto.supersedesContractId ?? null,
      cumulativeFdcMonths: dto.cumulativeFdcMonths,
      priorCumulativeFdcMonths: dto.priorCumulativeFdcMonths,
      priorFdcStartDate: dto.priorFdcStartDate
        ? new Date(`${dto.priorFdcStartDate}T00:00:00.000Z`)
        : null,
      priorFdcGrossWagesTotal: dto.priorFdcGrossWagesTotal,
      probationMonths: dto.probationMonths,
      status: dto.status,
    });
  }

  @Patch(':contractId')
  @RequirePermission('core-hr:contracts:write', 'TENANT', 'Sensitive')
  @ApiOperation({
    summary: 'Update a bi-temporal UDC/FDC contract',
  })
  @ApiBody({ type: UpdateContractDto })
  @ApiOkResponse({ type: ContractResponseDto })
  @ApiBadRequestResponse({ type: ProblemDetailsDto })
  @ApiNotFoundResponse({ type: ProblemDetailsDto })
  @ApiConflictResponse({ type: ProblemDetailsDto })
  async updateContract(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Req() req: CoreHrRequestLike,
    @Param('employeeId') employeeId: string,
    @Param('contractId') contractId: string,
    @Body() body: unknown,
  ): Promise<DecryptedContractView> {
    const resolvedTenantId = requireTenant(tenantId);
    if (req?.rbacContext && req.rbacContext.effectiveScope !== 'TENANT') {
      await this.assertEmployeeInScope(resolvedTenantId, employeeId, req, user);
    }
    const dto = parseBody(updateContractSchema, body);
    return this.coreHrService.updateContract(
      resolvedTenantId,
      employeeId,
      contractId,
      {
        contractType: dto.contractType,
        payBasis: dto.payBasis,
        baseSalary:
          dto.baseSalary !== undefined ? String(dto.baseSalary) : undefined,
        salaryCurrency: dto.salaryCurrency,
        validFrom: dto.validFrom
          ? new Date(`${dto.validFrom}T00:00:00.000Z`)
          : undefined,
        validTo:
          dto.validTo === undefined
            ? undefined
            : dto.validTo === null
              ? null
              : new Date(`${dto.validTo}T00:00:00.000Z`),
        cumulativeFdcMonths: dto.cumulativeFdcMonths,
        priorCumulativeFdcMonths: dto.priorCumulativeFdcMonths,
        priorFdcStartDate:
          dto.priorFdcStartDate === undefined
            ? undefined
            : dto.priorFdcStartDate === null
              ? null
              : new Date(`${dto.priorFdcStartDate}T00:00:00.000Z`),
        priorFdcGrossWagesTotal: dto.priorFdcGrossWagesTotal,
        probationMonths: dto.probationMonths,
        tacitUdcConversionPending: dto.tacitUdcConversionPending,
        status: dto.status,
      },
    );
  }
}
