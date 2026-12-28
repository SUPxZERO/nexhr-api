import {
  BadRequestException,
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
  ApiConflictResponse,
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

const MAX_CONTRACTS_LIMIT = 200;
const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function assertUuidParam(value: string, fieldName: string): string {
  if (!UUID_REGEX.test(value)) {
    throw new BadRequestException(`${fieldName} must be a valid UUID.`);
  }
  return value;
}

function parseContractsLimit(rawLimit?: string): number {
  if (rawLimit === undefined || rawLimit.trim() === '') {
    return MAX_CONTRACTS_LIMIT;
  }
  const parsed = Number(rawLimit);
  if (!Number.isFinite(parsed) || !Number.isInteger(parsed) || parsed < 1) {
    throw new BadRequestException(
      'limit must be a positive integer between 1 and 200.',
    );
  }
  return Math.min(MAX_CONTRACTS_LIMIT, parsed);
}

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
  @ApiQuery({ name: 'q', required: false, type: String })
  @ApiQuery({
    name: 'sortBy',
    required: false,
    enum: ['validFrom', 'validTo', 'contractType', 'status', 'createdAt', 'version'],
    type: String,
  })
  @ApiQuery({
    name: 'sortDir',
    required: false,
    enum: ['asc', 'desc'],
    type: String,
  })
  @ApiQuery({ name: 'limit', required: false, type: Number })
  @ApiOkResponse({ type: [ContractResponseDto] })
  @ApiNotFoundResponse({ type: ProblemDetailsDto })
  async listContracts(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Req() req: CoreHrRequestLike,
    @Param('employeeId') employeeId: string,
    @Query('q') rawQ?: string,
    @Query('sortBy') sortBy?: string,
    @Query('sortDir') sortDir?: string,
    @Query('limit') rawLimit?: string,
  ): Promise<DecryptedContractView[]> {
    const resolvedTenantId = requireTenant(tenantId);
    assertUuidParam(employeeId, 'employeeId');
    const limit = parseContractsLimit(rawLimit);
    const rbac = await this.assertEmployeeInScope(
      resolvedTenantId,
      employeeId,
      req,
      user,
    );
    const includeSalary = canViewSensitiveSalary(rbac, user);
    let contracts = await this.coreHrService.listContracts(
      resolvedTenantId,
      employeeId,
      {
        includeSalary,
      },
    );

    const q = normalizeBilingualQuery(rawQ)?.toLowerCase();
    if (q) {
      contracts = contracts.filter(
        (c) =>
          c.contractType.toLowerCase().includes(q) ||
          c.payBasis.toLowerCase().includes(q) ||
          c.status.toLowerCase().includes(q),
      );
    }

    const sortField = resolveSortField(
      sortBy,
      {
        validFrom: 'validFrom',
        validTo: 'validTo',
        contractType: 'contractType',
        status: 'status',
        createdAt: 'createdAt',
        version: 'version',
      } as const,
      'validFrom',
    );
    const dir = sortDir?.trim().toLowerCase() === 'asc' ? 1 : -1;
    contracts = [...contracts].sort((a, b) => {
      const av = a[sortField];
      const bv = b[sortField];
      if (av === null && bv === null) return 0;
      if (av === null) return 1;
      if (bv === null) return -1;
      if (av instanceof Date && bv instanceof Date) {
        return (av.getTime() - bv.getTime()) * dir;
      }
      if (typeof av === 'number' && typeof bv === 'number') {
        return (av - bv) * dir;
      }
      return String(av ?? '').localeCompare(String(bv ?? '')) * dir;
    });

    return contracts.slice(0, limit);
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
    assertUuidParam(employeeId, 'employeeId');
    await this.assertEmployeeInScope(resolvedTenantId, employeeId, req, user);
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
    assertUuidParam(employeeId, 'employeeId');
    assertUuidParam(contractId, 'contractId');
    await this.assertEmployeeInScope(resolvedTenantId, employeeId, req, user);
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
