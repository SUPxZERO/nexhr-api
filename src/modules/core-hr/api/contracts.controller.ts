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
import type { DecryptedContractView } from '../services/sub-modules/bitemporal-contract-fdc.service';
import { parseBody, requireTenant } from './core-hr-context.util';
import {
  ContractResponseDto,
  CreateContractDto,
  UpdateContractDto,
  createContractSchema,
  updateContractSchema,
} from './dto/core-hr.dto';

@ApiTags('contracts')
@Controller('employees/:employeeId/contracts')
export class ContractsController {
  constructor(private readonly coreHrService: CoreHrService) {}

  @Get()
  @RequirePermission('core-hr:contracts:read', 'TENANT', 'Sensitive')
  @ApiOperation({
    summary: 'List bi-temporal UDC/FDC contracts for an employee',
  })
  @ApiOkResponse({ type: [ContractResponseDto] })
  listContracts(
    @CurrentTenant() tenantId: string | null,
    @Param('employeeId') employeeId: string,
  ): Promise<DecryptedContractView[]> {
    return this.coreHrService.listContracts(
      requireTenant(tenantId),
      employeeId,
    );
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @RequirePermission('core-hr:contracts:write', 'TENANT', 'Sensitive')
  @ApiOperation({
    summary: 'Create a bi-temporal UDC/FDC contract (salary encrypted server-side)',
  })
  @ApiBody({ type: CreateContractDto })
  @ApiCreatedResponse({ type: ContractResponseDto })
  createContract(
    @CurrentTenant() tenantId: string | null,
    @Param('employeeId') employeeId: string,
    @Body() body: unknown,
  ): Promise<DecryptedContractView> {
    const resolvedTenantId = requireTenant(tenantId);
    const dto = parseBody(createContractSchema, body);
    return this.coreHrService.createContract({
      tenantId: resolvedTenantId,
      employeeId,
      contractType: dto.contractType,
      payBasis: dto.payBasis ?? 'MONTHLY_FIXED',
      baseSalary: String(dto.baseSalary),
      salaryCurrency: dto.salaryCurrency,
      validFrom: new Date(dto.validFrom),
      validTo: dto.validTo ? new Date(dto.validTo) : null,
      supersedesContractId: dto.supersedesContractId ?? null,
      cumulativeFdcMonths: dto.cumulativeFdcMonths,
      priorCumulativeFdcMonths: dto.priorCumulativeFdcMonths,
      priorFdcStartDate: dto.priorFdcStartDate
        ? new Date(dto.priorFdcStartDate)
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
  updateContract(
    @CurrentTenant() tenantId: string | null,
    @Param('employeeId') employeeId: string,
    @Param('contractId') contractId: string,
    @Body() body: unknown,
  ): Promise<DecryptedContractView> {
    const resolvedTenantId = requireTenant(tenantId);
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
        validFrom: dto.validFrom ? new Date(dto.validFrom) : undefined,
        validTo:
          dto.validTo === undefined
            ? undefined
            : dto.validTo === null
              ? null
              : new Date(dto.validTo),
        cumulativeFdcMonths: dto.cumulativeFdcMonths,
        priorCumulativeFdcMonths: dto.priorCumulativeFdcMonths,
        priorFdcStartDate:
          dto.priorFdcStartDate === undefined
            ? undefined
            : dto.priorFdcStartDate === null
              ? null
              : new Date(dto.priorFdcStartDate),
        priorFdcGrossWagesTotal: dto.priorFdcGrossWagesTotal,
        probationMonths: dto.probationMonths,
        tacitUdcConversionPending: dto.tacitUdcConversionPending,
        status: dto.status,
      },
    );
  }
}
