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
  Res,
  SetMetadata,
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
  ApiParam,
  ApiProduces,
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
import {
  ACTION_KEY_META,
  Action,
} from '../../../common/decorators/action.decorator';
import { ProblemDetailsDto } from '../../../common/dto/problem-details.dto';
import { SPREADSHEET_FORMATS } from '../../../common/dto/spreadsheet-io.dto';
import {
  normalizeBilingualQuery,
  resolveSortField,
} from '../../../common/utils/bilingual-search.util';
import {
  CSV_MIME_TYPE,
  XLSX_MIME_TYPE,
  parseSpreadsheetFormat,
  sendSpreadsheetResponse,
  type SpreadsheetHttpResponseLike,
} from '../../../common/utils/excel-workbook.util';
import { StrictUuidPipe, assertUuid } from '../../../common/utils/uuid.util';
import { CoreHrService } from '../services/core-hr.service';
import {
  parseStrictIsoCalendarDate,
  type DecryptedContractView,
} from '../services/sub-modules/bitemporal-contract-fdc.service';
import {
  assertEmployeeInRbacScope,
  canViewSensitiveSalary,
  parseBody,
  parseBoundedLimit,
  parseBoundedQueryString,
  parseSortDirection,
  requireTenant,
  resolveRbacContext,
  type CoreHrRequestLike,
} from './core-hr-context.util';
import {
  CONTRACTS_EXPORT_FILENAME_BASE,
  buildContractsExportCsv,
  buildContractsExportXlsx,
} from './dto/core-hr-export.dto';
import {
  ContractResponseDto,
  CreateContractDto,
  UpdateContractDto,
  createContractSchema,
  updateContractSchema,
} from './dto/core-hr.dto';

const MAX_CONTRACTS_LIMIT = 200;

const CONTRACT_SORT_ALLOWLIST = {
  validFrom: 'validFrom',
  validTo: 'validTo',
  contractType: 'contractType',
  status: 'status',
  createdAt: 'createdAt',
  version: 'version',
} as const;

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

  private async loadFilteredContracts(
    tenantId: string,
    employeeId: string,
    includeSalary: boolean,
    rawQ?: string,
    sortBy?: string,
    sortDir?: string,
  ): Promise<DecryptedContractView[]> {
    const boundedQ = parseBoundedQueryString(rawQ, 'q', 200);
    const boundedSortBy = parseBoundedQueryString(sortBy, 'sortBy', 64);
    const resolvedDir = parseSortDirection(sortDir, 'desc');

    let contracts = await this.coreHrService.listContracts(
      tenantId,
      employeeId,
      { includeSalary },
    );

    const q = normalizeBilingualQuery(boundedQ)?.toLowerCase();
    if (q) {
      contracts = contracts.filter(
        (c) =>
          c.contractType.toLowerCase().includes(q) ||
          c.payBasis.toLowerCase().includes(q) ||
          c.status.toLowerCase().includes(q),
      );
    }

    const sortField = resolveSortField(
      boundedSortBy,
      CONTRACT_SORT_ALLOWLIST,
      'validFrom',
    );
    const dir = resolvedDir === 'asc' ? 1 : -1;
    return [...contracts].sort((a, b) => {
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
  }

  @Get()
  @RequirePermission('core-hr:contracts:read', 'SELF', 'Personal')
  @ApiOperation({
    summary: 'List bi-temporal UDC/FDC contracts for an employee',
  })
  @ApiParam({
    name: 'employeeId',
    type: String,
    format: 'uuid',
    description: 'Employee UUID',
  })
  @ApiQuery({ name: 'q', required: false, type: String })
  @ApiQuery({
    name: 'sortBy',
    required: false,
    enum: [
      'validFrom',
      'validTo',
      'contractType',
      'status',
      'createdAt',
      'version',
    ],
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
  @ApiBadRequestResponse({ type: ProblemDetailsDto })
  @ApiNotFoundResponse({ type: ProblemDetailsDto })
  async listContracts(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Req() req: CoreHrRequestLike,
    @Param('employeeId', new StrictUuidPipe('employeeId')) employeeId: string,
    @Query('q') rawQ?: string,
    @Query('sortBy') sortBy?: string,
    @Query('sortDir') sortDir?: string,
    @Query('limit') rawLimit?: string,
  ): Promise<DecryptedContractView[]> {
    const resolvedTenantId = requireTenant(tenantId);
    const validatedEmployeeId = assertUuid(employeeId, 'employeeId');
    const limit =
      parseBoundedLimit(rawLimit, MAX_CONTRACTS_LIMIT) ?? MAX_CONTRACTS_LIMIT;
    const rbac = await this.assertEmployeeInScope(
      resolvedTenantId,
      validatedEmployeeId,
      req,
      user,
    );
    const includeSalary = canViewSensitiveSalary(rbac, user);
    const contracts = await this.loadFilteredContracts(
      resolvedTenantId,
      validatedEmployeeId,
      includeSalary,
      rawQ,
      sortBy,
      sortDir,
    );

    return contracts.slice(0, limit);
  }

  @Get('export')
  @RequirePermission('core-hr:contracts:export', 'TENANT', 'Sensitive')
  @ApiOperation({
    summary:
      'Export bi-temporal UDC/FDC contracts for an employee as executive styled Excel (.xlsx, default) or UTF-8 BOM CSV (?format=csv)',
  })
  @ApiParam({
    name: 'employeeId',
    type: String,
    format: 'uuid',
    description: 'Employee UUID',
  })
  @ApiQuery({ name: 'q', required: false, type: String })
  @ApiQuery({
    name: 'sortBy',
    required: false,
    enum: [
      'validFrom',
      'validTo',
      'contractType',
      'status',
      'createdAt',
      'version',
    ],
    type: String,
  })
  @ApiQuery({
    name: 'sortDir',
    required: false,
    enum: ['asc', 'desc'],
    type: String,
  })
  @ApiQuery({
    name: 'format',
    required: false,
    enum: [...SPREADSHEET_FORMATS],
    type: String,
    description:
      'Output format: executive styled Excel (.xlsx, default) or UTF-8 BOM CSV (.csv fallback).',
  })
  @ApiProduces(XLSX_MIME_TYPE, CSV_MIME_TYPE)
  @ApiOkResponse({
    description:
      'Executive styled .xlsx workbook (default) or UTF-8 BOM CSV export of employee contracts (salary strictly masked unless caller holds Sensitive grant)',
    content: {
      [XLSX_MIME_TYPE]: { schema: { type: 'string', format: 'binary' } },
      [CSV_MIME_TYPE]: { schema: { type: 'string' } },
    },
  })
  @ApiBadRequestResponse({ type: ProblemDetailsDto })
  @ApiNotFoundResponse({ type: ProblemDetailsDto })
  async exportContracts(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Req() req: CoreHrRequestLike,
    @Res() res: SpreadsheetHttpResponseLike,
    @Param('employeeId', new StrictUuidPipe('employeeId')) employeeId: string,
    @Query('q') rawQ?: string,
    @Query('sortBy') sortBy?: string,
    @Query('sortDir') sortDir?: string,
    @Query('format') format?: string,
  ): Promise<void> {
    const resolvedTenantId = requireTenant(tenantId);
    const validatedEmployeeId = assertUuid(employeeId, 'employeeId');
    const resolvedFormat = parseSpreadsheetFormat(format, 'xlsx');
    const rbac = await this.assertEmployeeInScope(
      resolvedTenantId,
      validatedEmployeeId,
      req,
      user,
    );
    const includeSalary = canViewSensitiveSalary(rbac, user);
    const contracts = await this.loadFilteredContracts(
      resolvedTenantId,
      validatedEmployeeId,
      includeSalary,
      rawQ,
      sortBy,
      sortDir,
    );

    if (resolvedFormat === 'csv') {
      sendSpreadsheetResponse(res, {
        format: 'csv',
        filenameBase: CONTRACTS_EXPORT_FILENAME_BASE,
        csvText: buildContractsExportCsv(
          resolvedTenantId,
          validatedEmployeeId,
          contracts,
          includeSalary,
        ),
      });
      return;
    }

    const xlsxBuffer = await buildContractsExportXlsx(
      resolvedTenantId,
      validatedEmployeeId,
      contracts,
      includeSalary,
    );
    sendSpreadsheetResponse(res, {
      format: 'xlsx',
      filenameBase: CONTRACTS_EXPORT_FILENAME_BASE,
      xlsxBuffer,
    });
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @Action('core-hr.contracts.create')
  @ApiOperation({
    summary:
      'Create a bi-temporal UDC/FDC contract (salary encrypted server-side)',
  })
  @ApiParam({
    name: 'employeeId',
    type: String,
    format: 'uuid',
    description: 'Employee UUID',
  })
  @ApiBody({ type: CreateContractDto })
  @ApiCreatedResponse({ type: ContractResponseDto })
  @ApiBadRequestResponse({ type: ProblemDetailsDto })
  @ApiConflictResponse({ type: ProblemDetailsDto })
  async createContract(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Req() req: CoreHrRequestLike,
    @Param('employeeId', new StrictUuidPipe('employeeId')) employeeId: string,
    @Body() body: unknown,
  ): Promise<DecryptedContractView> {
    const resolvedTenantId = requireTenant(tenantId);
    const validatedEmployeeId = assertUuid(employeeId, 'employeeId');
    const rbac = await this.assertEmployeeInScope(
      resolvedTenantId,
      validatedEmployeeId,
      req,
      user,
    );
    const dto = parseBody(createContractSchema, body);
    return this.coreHrService.createContract({
      tenantId: resolvedTenantId,
      employeeId: validatedEmployeeId,
      contractType: dto.contractType,
      payBasis: dto.payBasis ?? 'MONTHLY_FIXED',
      baseSalary: String(dto.baseSalary),
      salaryCurrency: dto.salaryCurrency,
      validFrom: parseStrictIsoCalendarDate(dto.validFrom, 'validFrom'),
      validTo: dto.validTo
        ? parseStrictIsoCalendarDate(dto.validTo, 'validTo')
        : null,
      supersedesContractId: dto.supersedesContractId ?? null,
      cumulativeFdcMonths: dto.cumulativeFdcMonths,
      priorCumulativeFdcMonths: dto.priorCumulativeFdcMonths,
      priorFdcStartDate: dto.priorFdcStartDate
        ? parseStrictIsoCalendarDate(dto.priorFdcStartDate, 'priorFdcStartDate')
        : null,
      priorFdcGrossWagesTotal: dto.priorFdcGrossWagesTotal,
      probationMonths: dto.probationMonths,
      status: dto.status,
      actorUserId: rbac.actorUserId,
    });
  }

  @Patch(':contractId')
  @SetMetadata(ACTION_KEY_META, 'core-hr.contracts.salary.update')
  @RequirePermission('core-hr:salary:write', 'TENANT', 'Sensitive')
  @ApiOperation({
    summary: 'Update a bi-temporal UDC/FDC contract',
  })
  @ApiParam({
    name: 'employeeId',
    type: String,
    format: 'uuid',
    description: 'Employee UUID',
  })
  @ApiParam({
    name: 'contractId',
    type: String,
    format: 'uuid',
    description: 'Contract UUID',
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
    @Param('employeeId', new StrictUuidPipe('employeeId')) employeeId: string,
    @Param('contractId', new StrictUuidPipe('contractId')) contractId: string,
    @Body() body: unknown,
  ): Promise<DecryptedContractView> {
    const resolvedTenantId = requireTenant(tenantId);
    const validatedEmployeeId = assertUuid(employeeId, 'employeeId');
    const validatedContractId = assertUuid(contractId, 'contractId');
    const rbac = await this.assertEmployeeInScope(
      resolvedTenantId,
      validatedEmployeeId,
      req,
      user,
    );
    const dto = parseBody(updateContractSchema, body);
    return this.coreHrService.updateContract(
      resolvedTenantId,
      validatedEmployeeId,
      validatedContractId,
      {
        contractType: dto.contractType,
        payBasis: dto.payBasis,
        baseSalary:
          dto.baseSalary !== undefined ? String(dto.baseSalary) : undefined,
        salaryCurrency: dto.salaryCurrency,
        validFrom: dto.validFrom
          ? parseStrictIsoCalendarDate(dto.validFrom, 'validFrom')
          : undefined,
        validTo:
          dto.validTo === undefined
            ? undefined
            : dto.validTo === null
              ? null
              : parseStrictIsoCalendarDate(dto.validTo, 'validTo'),
        cumulativeFdcMonths: dto.cumulativeFdcMonths,
        priorCumulativeFdcMonths: dto.priorCumulativeFdcMonths,
        priorFdcStartDate:
          dto.priorFdcStartDate === undefined
            ? undefined
            : dto.priorFdcStartDate === null
              ? null
              : parseStrictIsoCalendarDate(
                  dto.priorFdcStartDate,
                  'priorFdcStartDate',
                ),
        priorFdcGrossWagesTotal: dto.priorFdcGrossWagesTotal,
        probationMonths: dto.probationMonths,
        tacitUdcConversionPending: dto.tacitUdcConversionPending,
        status: dto.status,
        actorUserId: rbac.actorUserId,
      },
    );
  }
}
