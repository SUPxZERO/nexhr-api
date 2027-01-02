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
  Res,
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
import { Action } from '../../../common/decorators/action.decorator';
import { BulkActionResponseDto } from '../../../common/dto/bulk-action.dto';
import {
  type ListEnvelope,
  parseListQuery,
} from '../../../common/dto/list-query.dto';
import { ProblemDetailsDto } from '../../../common/dto/problem-details.dto';
import { SPREADSHEET_FORMATS } from '../../../common/dto/spreadsheet-io.dto';
import { normalizeBilingualQuery } from '../../../common/utils/bilingual-search.util';
import {
  CSV_MIME_TYPE,
  XLSX_MIME_TYPE,
  parseSpreadsheetFormat,
  sendSpreadsheetResponse,
  type SpreadsheetHttpResponseLike,
} from '../../../common/utils/excel-workbook.util';
import { resolveEffectiveOrgFilter } from '../../../common/utils/org-scope-resolver';
import { StrictUuidPipe, assertUuid } from '../../../common/utils/uuid.util';
import { CoreHrService } from '../services/core-hr.service';
import type {
  EmployeeDetailView,
  EmployeePublicView,
  ImportEmployeesCsvResult,
  OrgTreeResult,
} from '../services/sub-modules/employee-lifecycle.service';
import type { ExtendedModuleCapability } from '../services/sub-modules/extended-employee-assets.service';
import type { ImportOpeningBalancesResult } from '../services/sub-modules/migration-opening-balances.service';
import {
  assertEmployeeInRbacScope,
  parseBody,
  parseBoundedQueryString,
  requireActorUser,
  requireTenant,
  resolveEmployeePiiClearance,
  resolveRbacContext,
  type CoreHrRbacContext,
  type CoreHrRequestLike,
} from './core-hr-context.util';
import {
  BulkEmployeesActionDto,
  CONTRACT_TYPES,
  CreateEmployeeDto,
  EMPLOYEE_SORT_FIELDS,
  EMPLOYEE_STATUSES,
  EmployeeDetailResponseDto,
  EmployeeListEnvelopeDto,
  EmployeePublicResponseDto,
  ExecuteOffboardingBundleDto,
  ExtendedModuleCapabilityDto,
  FDC_ALERT_FILTERS,
  FdcTenureEvaluationResponseDto,
  ImportEmployeesCsvDto,
  ImportEmployeesCsvResponseDto,
  ImportOpeningBalancesDto,
  ImportOpeningBalancesResponseDto,
  OffboardingBundleResponseDto,
  OrgTreeResponseDto,
  SaveOpeningBalancesDto,
  UpdateEmployeeDto,
  bulkEmployeesActionSchema,
  createEmployeeSchema,
  executeOffboardingBundleSchema,
  exportEmployeesQuerySchema,
  importEmployeesCsvSchema,
  importOpeningBalancesSchema,
  listEmployeesQuerySchema,
  saveOpeningBalancesSchema,
  updateEmployeeSchema,
} from './dto/core-hr.dto';

const EMPLOYEES_EXPORT_FILENAME_BASE = 'nexhr-employees';
const EMPLOYEES_IMPORT_TEMPLATE_FILENAME_BASE =
  'nexhr-employees-import-template';
const OPENING_BALANCES_TEMPLATE_FILENAME_BASE =
  'nexhr-opening-balances-template';

@ApiTags('employees')
@ApiUnauthorizedResponse({ type: ProblemDetailsDto })
@ApiForbiddenResponse({ type: ProblemDetailsDto })
@Controller('employees')
export class EmployeesController {
  constructor(private readonly coreHrService: CoreHrService) {}

  private buildOrgScopedEmployeeFilters(
    req: CoreHrRequestLike,
    rbac: CoreHrRbacContext,
    query: { branchId?: string; departmentId?: string },
  ): {
    branchId?: string;
    branchIds?: string[];
    departmentId?: string;
    departmentIds?: string[];
    includeSubDepts?: boolean;
    teamManagerEmployeeId?: string;
    employeeId?: string;
    userId?: string;
  } {
    const orgFilter = resolveEffectiveOrgFilter({
      effectiveScope: req.rbacContext?.effectiveScope ?? rbac.effectiveScope,
      actorUserId: rbac.actorUserId,
      actorEmployeeId: rbac.actorEmployeeId,
      actorBranchId: rbac.actorBranchId,
      actorDepartmentId: rbac.actorDepartmentId,
      scopeBindings: rbac.scopeBindings ?? null,
    });

    const inAllowed = (
      allowed: readonly string[] | undefined,
      target: string,
    ): boolean =>
      Boolean(
        allowed &&
          allowed.some((id) => id.toLowerCase() === target.toLowerCase()),
      );

    if (orgFilter.unrestricted || orgFilter.scope === 'TENANT') {
      return {
        ...(query.branchId ? { branchId: query.branchId } : {}),
        ...(query.departmentId ? { departmentId: query.departmentId } : {}),
      };
    }

    if (orgFilter.scope === 'BRANCH') {
      const allowedBranches = orgFilter.branchIds ?? [];
      if (allowedBranches.length === 0) {
        throw new ForbiddenException('Access denied outside BRANCH scope.');
      }
      if (query.branchId && !inAllowed(allowedBranches, query.branchId)) {
        throw new ForbiddenException('Access denied outside BRANCH scope.');
      }
      if (
        orgFilter.departmentIds &&
        orgFilter.departmentIds.length > 0 &&
        query.departmentId &&
        !inAllowed(orgFilter.departmentIds, query.departmentId)
      ) {
        throw new ForbiddenException('Access denied outside BRANCH scope.');
      }
      return {
        ...(query.branchId
          ? { branchId: query.branchId }
          : allowedBranches.length === 1
            ? { branchId: allowedBranches[0] }
            : { branchIds: allowedBranches }),
        ...(query.departmentId
          ? { departmentId: query.departmentId }
          : orgFilter.departmentIds && orgFilter.departmentIds.length === 1
            ? { departmentId: orgFilter.departmentIds[0] }
            : orgFilter.departmentIds && orgFilter.departmentIds.length > 1
              ? { departmentIds: orgFilter.departmentIds }
              : {}),
        ...(orgFilter.includeSubDepts ? { includeSubDepts: true } : {}),
      };
    }

    if (orgFilter.scope === 'DEPARTMENT') {
      const allowedDepts = orgFilter.departmentIds ?? [];
      if (allowedDepts.length === 0) {
        throw new ForbiddenException('Access denied outside GROUP scope.');
      }
      if (query.departmentId && !inAllowed(allowedDepts, query.departmentId)) {
        throw new ForbiddenException('Access denied outside GROUP scope.');
      }
      if (
        orgFilter.branchIds &&
        orgFilter.branchIds.length > 0 &&
        query.branchId &&
        !inAllowed(orgFilter.branchIds, query.branchId)
      ) {
        throw new ForbiddenException('Access denied outside BRANCH scope.');
      }
      return {
        ...(query.branchId
          ? { branchId: query.branchId }
          : orgFilter.branchIds && orgFilter.branchIds.length === 1
            ? { branchId: orgFilter.branchIds[0] }
            : orgFilter.branchIds && orgFilter.branchIds.length > 1
              ? { branchIds: orgFilter.branchIds }
              : {}),
        ...(query.departmentId
          ? { departmentId: query.departmentId }
          : allowedDepts.length === 1
            ? { departmentId: allowedDepts[0] }
            : { departmentIds: allowedDepts }),
        ...(orgFilter.includeSubDepts ? { includeSubDepts: true } : {}),
      };
    }

    if (orgFilter.scope === 'TEAM') {
      if (
        orgFilter.branchIds &&
        orgFilter.branchIds.length > 0 &&
        query.branchId &&
        !inAllowed(orgFilter.branchIds, query.branchId)
      ) {
        throw new ForbiddenException('Access denied outside BRANCH scope.');
      }
      if (
        orgFilter.departmentIds &&
        orgFilter.departmentIds.length > 0 &&
        query.departmentId &&
        !inAllowed(orgFilter.departmentIds, query.departmentId)
      ) {
        throw new ForbiddenException('Access denied outside TEAM scope.');
      }
      if (orgFilter.managerEmployeeId) {
        return {
          teamManagerEmployeeId: orgFilter.managerEmployeeId,
          ...(query.branchId
            ? { branchId: query.branchId }
            : orgFilter.branchIds && orgFilter.branchIds.length === 1
              ? { branchId: orgFilter.branchIds[0] }
              : orgFilter.branchIds && orgFilter.branchIds.length > 1
                ? { branchIds: orgFilter.branchIds }
                : {}),
          ...(query.departmentId ? { departmentId: query.departmentId } : {}),
        };
      }
      const allowedDepts = orgFilter.departmentIds ?? [];
      if (allowedDepts.length === 0) {
        throw new ForbiddenException('Access denied outside TEAM scope.');
      }
      return {
        ...(query.departmentId
          ? { departmentId: query.departmentId }
          : allowedDepts.length === 1
            ? { departmentId: allowedDepts[0] }
            : { departmentIds: allowedDepts }),
        ...(orgFilter.includeSubDepts ? { includeSubDepts: true } : {}),
      };
    }

    // SELF scope
    return orgFilter.employeeId
      ? { employeeId: orgFilter.employeeId }
      : { userId: orgFilter.userId };
  }

  private runOpeningBalancesBatchImport(
    tenantId: string | null,
    user: AuthenticatedUser | undefined,
    body: unknown,
  ): Promise<ImportOpeningBalancesResult> {
    const resolvedTenantId = requireTenant(tenantId);
    const actor = requireActorUser(user);
    const dto = parseBody(importOpeningBalancesSchema, body);

    if (
      (typeof dto.fileBase64 === 'string' && dto.fileBase64.trim().length > 0) ||
      (typeof dto.csvText === 'string' && dto.csvText.trim().length > 0)
    ) {
      return this.coreHrService.importOpeningBalancesSpreadsheet(
        resolvedTenantId,
        {
          fileBase64: dto.fileBase64,
          fileName: dto.fileName,
          csvText: dto.csvText,
          dryRun: dto.dryRun,
        },
        actor.userId,
      );
    }

    return this.coreHrService.importOpeningBalances(
      resolvedTenantId,
      (dto.items ?? []).map((item) => ({
        employeeId: item.employeeId,
        employeeCode: item.employeeCode,
        opening6mWageHistory: item.opening6mWageHistory,
        openingWorkedDaysInSemester: item.openingWorkedDaysInSemester,
        openingLeaveBalances: item.openingLeaveBalances,
        priorCumulativeFdcMonths: item.priorCumulativeFdcMonths,
        priorFdcStartDate: item.priorFdcStartDate
          ? new Date(`${item.priorFdcStartDate}T00:00:00.000Z`)
          : null,
        priorFdcGrossWagesTotal: item.priorFdcGrossWagesTotal,
      })),
      actor.userId,
      { dryRun: dto.dryRun },
    );
  }

  @Get()
  @RequirePermission('core-hr:employees:read', 'SELF', 'Personal')
  @ApiOperation({
    summary: 'List employees visible to caller scope in the active tenant',
  })
  @ApiQuery({ name: 'branchId', required: false, type: String })
  @ApiQuery({ name: 'departmentId', required: false, type: String })
  @ApiQuery({
    name: 'status',
    required: false,
    enum: EMPLOYEE_STATUSES,
    type: String,
  })
  @ApiQuery({
    name: 'contractType',
    required: false,
    enum: CONTRACT_TYPES,
    type: String,
  })
  @ApiQuery({
    name: 'fdcAlert',
    required: false,
    enum: FDC_ALERT_FILTERS,
    type: String,
  })
  @ApiQuery({
    name: 'q',
    required: false,
    type: String,
    description:
      'Bilingual EN/KH search across employeeCode, fullNameEn, fullNameKh, and linked userAccount.email.',
  })
  @ApiQuery({
    name: 'search',
    required: false,
    type: String,
    deprecated: true,
  })
  @ApiQuery({
    name: 'sortBy',
    required: false,
    enum: EMPLOYEE_SORT_FIELDS,
    type: String,
  })
  @ApiQuery({
    name: 'sortDir',
    required: false,
    enum: ['asc', 'desc'],
    type: String,
  })
  @ApiQuery({ name: 'cursor', required: false, type: String })
  @ApiQuery({ name: 'limit', required: false, type: Number })
  @ApiQuery({ name: 'includeFacets', required: false, type: Boolean })
  @ApiOkResponse({ type: EmployeeListEnvelopeDto })
  @ApiBadRequestResponse({ type: ProblemDetailsDto })
  listEmployees(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Req() req: CoreHrRequestLike,
    @Query() rawQuery: Record<string, unknown>,
  ): Promise<ListEnvelope<EmployeePublicView>> {
    const resolvedTenantId = requireTenant(tenantId);
    const rbac = resolveRbacContext(req, user);
    const query = parseBody(listEmployeesQuerySchema, rawQuery);
    const parsedList = parseListQuery(rawQuery);
    const piiClearance = resolveEmployeePiiClearance(rbac);
    const orgScoped = this.buildOrgScopedEmployeeFilters(req, rbac, query);

    const hasExplicitSortDir =
      typeof rawQuery.sortDir === 'string' &&
      rawQuery.sortDir.trim().length > 0;

    const scopedQuery = {
      ...orgScoped,
      ...(query.status ? { status: query.status } : {}),
      ...(query.contractType ? { contractType: query.contractType } : {}),
      ...(query.fdcAlert ? { fdcAlert: query.fdcAlert } : {}),
      ...(parsedList.q ? { q: parsedList.q } : {}),
      ...(query.sortBy ? { sortBy: query.sortBy } : {}),
      sortDir: hasExplicitSortDir ? parsedList.sortDir : ('asc' as const),
      ...(parsedList.cursor ? { cursor: parsedList.cursor } : {}),
      limit: parsedList.limit,
      includeFacets: parsedList.includeFacets,
    };

    return this.coreHrService.listEmployeesPage(
      resolvedTenantId,
      scopedQuery,
      piiClearance,
    );
  }

  @Get('org-tree')
  @RequirePermission('core-hr:employees:read', 'SELF')
  @ApiOperation({
    summary:
      'Get hierarchical branches -> departments -> manager/direct-report org tree plus actor-scoped status summary counts (PEO-08)',
  })
  @ApiQuery({ name: 'q', required: false, type: String })
  @ApiOkResponse({ type: OrgTreeResponseDto })
  @ApiBadRequestResponse({ type: ProblemDetailsDto })
  getOrgTree(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Req() req: CoreHrRequestLike,
    @Query('q') rawQ?: string,
  ): Promise<OrgTreeResult> {
    const resolvedTenantId = requireTenant(tenantId);
    const rbac = resolveRbacContext(req, user);
    const boundedQ = parseBoundedQueryString(rawQ, 'q', 120);
    return this.coreHrService.getOrgTree(
      resolvedTenantId,
      rbac,
      normalizeBilingualQuery(boundedQ),
    );
  }

  @Get('capabilities/extended')
  @RequirePermission('core-hr:employees:read', 'SELF')
  @ApiOperation({ summary: 'List extended HR/asset module capabilities' })
  @ApiOkResponse({ type: [ExtendedModuleCapabilityDto] })
  listExtendedCapabilities(): readonly ExtendedModuleCapability[] {
    return this.coreHrService.listExtendedCapabilities();
  }

  @Get('export')
  @RequirePermission('core-hr:employees:read', 'SELF', 'Personal')
  @ApiOperation({
    summary:
      'Export RBAC-scoped and server-filtered employees as executive styled Excel (.xlsx, default) or UTF-8 BOM CSV (?format=csv)',
  })
  @ApiProduces(XLSX_MIME_TYPE, CSV_MIME_TYPE)
  @ApiQuery({ name: 'branchId', required: false, type: String })
  @ApiQuery({ name: 'departmentId', required: false, type: String })
  @ApiQuery({
    name: 'status',
    required: false,
    enum: EMPLOYEE_STATUSES,
    type: String,
  })
  @ApiQuery({
    name: 'contractType',
    required: false,
    enum: CONTRACT_TYPES,
    type: String,
  })
  @ApiQuery({
    name: 'fdcAlert',
    required: false,
    enum: FDC_ALERT_FILTERS,
    type: String,
  })
  @ApiQuery({
    name: 'q',
    required: false,
    type: String,
    description:
      'Bilingual EN/KH search across employeeCode, fullNameEn, fullNameKh, and linked userAccount.email.',
  })
  @ApiQuery({
    name: 'search',
    required: false,
    type: String,
    deprecated: true,
  })
  @ApiQuery({
    name: 'sortBy',
    required: false,
    enum: EMPLOYEE_SORT_FIELDS,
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
  @ApiOkResponse({
    description:
      'Executive styled .xlsx workbook (default) or UTF-8 BOM CSV export of RBAC-scoped and filtered employees (PII/salary masked unless authorized)',
    content: {
      [XLSX_MIME_TYPE]: { schema: { type: 'string', format: 'binary' } },
      [CSV_MIME_TYPE]: { schema: { type: 'string' } },
    },
  })
  @ApiBadRequestResponse({ type: ProblemDetailsDto })
  async exportEmployees(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Req() req: CoreHrRequestLike,
    @Query() rawQuery: Record<string, unknown>,
    @Res() res: SpreadsheetHttpResponseLike,
  ): Promise<void> {
    const resolvedTenantId = requireTenant(tenantId);
    const rbac = resolveRbacContext(req, user);
    const query = parseBody(exportEmployeesQuerySchema, rawQuery);
    const resolvedFormat = parseSpreadsheetFormat(query.format, 'xlsx');
    const piiClearance = resolveEmployeePiiClearance(rbac);
    const orgScoped = this.buildOrgScopedEmployeeFilters(req, rbac, query);

    const qTerm = normalizeBilingualQuery(query.q ?? query.search);
    const scopedQuery = {
      ...orgScoped,
      ...(query.status ? { status: query.status } : {}),
      ...(query.contractType ? { contractType: query.contractType } : {}),
      ...(query.fdcAlert ? { fdcAlert: query.fdcAlert } : {}),
      ...(qTerm ? { q: qTerm } : {}),
      ...(query.sortBy ? { sortBy: query.sortBy } : {}),
      sortDir: query.sortDir ?? ('asc' as const),
    };

    if (resolvedFormat === 'csv') {
      const csvText = await this.coreHrService.exportEmployeesCsv(
        resolvedTenantId,
        scopedQuery,
        piiClearance,
      );
      sendSpreadsheetResponse(res, {
        format: 'csv',
        filenameBase: EMPLOYEES_EXPORT_FILENAME_BASE,
        csvText,
      });
      return;
    }

    const xlsxBuffer = await this.coreHrService.exportEmployeesXlsx(
      resolvedTenantId,
      scopedQuery,
      piiClearance,
    );
    sendSpreadsheetResponse(res, {
      format: 'xlsx',
      filenameBase: EMPLOYEES_EXPORT_FILENAME_BASE,
      xlsxBuffer,
    });
  }

  @Get('import-template')
  @RequirePermission('core-hr:employees:read', 'SELF')
  @ApiOperation({
    summary:
      'Download 2-sheet Excel (.xlsx, default) or UTF-8 BOM CSV (?format=csv) employee bulk import template with exact 12 parser columns, dropdowns & bilingual EN+KH guide',
  })
  @ApiQuery({
    name: 'format',
    required: false,
    enum: [...SPREADSHEET_FORMATS],
    type: String,
    description:
      'Template format: 2-sheet styled Excel (.xlsx, default) or UTF-8 BOM CSV (.csv fallback).',
  })
  @ApiProduces(XLSX_MIME_TYPE, CSV_MIME_TYPE)
  @ApiOkResponse({
    description:
      '2-sheet .xlsx workbook (Template + Instructions) or UTF-8 BOM CSV template matching POST /employees/import-csv parser columns',
    content: {
      [XLSX_MIME_TYPE]: { schema: { type: 'string', format: 'binary' } },
      [CSV_MIME_TYPE]: { schema: { type: 'string' } },
    },
  })
  @ApiBadRequestResponse({ type: ProblemDetailsDto })
  async downloadImportTemplate(
    @CurrentTenant() tenantId: string | null,
    @Res() res: SpreadsheetHttpResponseLike,
    @Query('format') format?: string,
  ): Promise<void> {
    requireTenant(tenantId);
    const resolvedFormat = parseSpreadsheetFormat(format, 'xlsx');

    if (resolvedFormat === 'csv') {
      sendSpreadsheetResponse(res, {
        format: 'csv',
        filenameBase: EMPLOYEES_IMPORT_TEMPLATE_FILENAME_BASE,
        csvText: this.coreHrService.getEmployeesImportTemplateCsv(),
      });
      return;
    }

    const xlsxBuffer =
      await this.coreHrService.getEmployeesImportTemplateXlsx();
    sendSpreadsheetResponse(res, {
      format: 'xlsx',
      filenameBase: EMPLOYEES_IMPORT_TEMPLATE_FILENAME_BASE,
      xlsxBuffer,
    });
  }

  @Get('opening-balances/template')
  @RequirePermission('core-hr:employees:read', 'SELF')
  @ApiOperation({
    summary:
      'Download 2-sheet Excel (.xlsx, default) or UTF-8 BOM CSV (?format=csv) template for Day-1 opening balances import with bilingual EN+KH guide',
  })
  @ApiQuery({
    name: 'format',
    required: false,
    enum: [...SPREADSHEET_FORMATS],
    type: String,
    description:
      'Template format: 2-sheet styled Excel (.xlsx, default) or UTF-8 BOM CSV (.csv fallback).',
  })
  @ApiProduces(XLSX_MIME_TYPE, CSV_MIME_TYPE)
  @ApiOkResponse({
    description:
      '2-sheet .xlsx workbook (Template + Instructions) or UTF-8 BOM CSV template for Day-1 migration opening balances import',
    content: {
      [XLSX_MIME_TYPE]: { schema: { type: 'string', format: 'binary' } },
      [CSV_MIME_TYPE]: { schema: { type: 'string' } },
    },
  })
  @ApiBadRequestResponse({ type: ProblemDetailsDto })
  async downloadOpeningBalancesTemplate(
    @CurrentTenant() tenantId: string | null,
    @Res() res: SpreadsheetHttpResponseLike,
    @Query('format') format?: string,
  ): Promise<void> {
    requireTenant(tenantId);
    const resolvedFormat = parseSpreadsheetFormat(format, 'xlsx');

    if (resolvedFormat === 'csv') {
      sendSpreadsheetResponse(res, {
        format: 'csv',
        filenameBase: OPENING_BALANCES_TEMPLATE_FILENAME_BASE,
        csvText: this.coreHrService.getOpeningBalancesTemplateCsv(),
      });
      return;
    }

    const xlsxBuffer =
      await this.coreHrService.getOpeningBalancesTemplateXlsx();
    sendSpreadsheetResponse(res, {
      format: 'xlsx',
      filenameBase: OPENING_BALANCES_TEMPLATE_FILENAME_BASE,
      xlsxBuffer,
    });
  }

  @Post('bulk')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('core-hr:employees:write', 'BRANCH', 'Sensitive')
  @ApiOperation({
    summary:
      'Execute RBAC-scoped bulk status change or branch/department transfer across up to 200 employees with WORM audit',
  })
  @ApiBody({ type: BulkEmployeesActionDto })
  @ApiOkResponse({ type: BulkActionResponseDto })
  @ApiBadRequestResponse({ type: ProblemDetailsDto })
  bulkUpdateEmployees(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Req() req: CoreHrRequestLike,
    @Body() body: unknown,
  ): Promise<BulkActionResponseDto> {
    const resolvedTenantId = requireTenant(tenantId);
    const rbac = resolveRbacContext(req, user);
    const dto = parseBody(bulkEmployeesActionSchema, body);
    return this.coreHrService.bulkUpdateEmployees({
      tenantId: resolvedTenantId,
      ids: dto.ids,
      action: dto.action,
      targetStatus: dto.targetStatus,
      targetBranchId: dto.targetBranchId,
      targetDepartmentId: dto.targetDepartmentId,
      reason: dto.reason,
      rbac,
    });
  }

  @Post('import-csv')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('core-hr:employees:write', 'TENANT', 'Sensitive')
  @ApiOperation({
    summary:
      'Bulk import employees and initial RUNNING contracts from Excel (.xlsx) or UTF-8 CSV with dryRun preview & atomic commit (PEO-05)',
  })
  @ApiBody({
    type: ImportEmployeesCsvDto,
    description:
      'Provide either fileBase64 (.xlsx recommended, or .csv) + optional fileName, or legacy csvText with 12 columns: employeeCode,fullNameKh,fullNameEn,gender,hireDate,branchCode,departmentCode,contractType,validFrom,validTo,baseSalary,salaryCurrency',
  })
  @ApiOkResponse({ type: ImportEmployeesCsvResponseDto })
  @ApiBadRequestResponse({ type: ProblemDetailsDto })
  @ApiConflictResponse({ type: ProblemDetailsDto })
  importEmployeesCsv(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Body() body: unknown,
  ): Promise<ImportEmployeesCsvResult> {
    const resolvedTenantId = requireTenant(tenantId);
    const actor = requireActorUser(user);
    const dto = parseBody(importEmployeesCsvSchema, body);
    return this.coreHrService.importEmployeesCsv(
      resolvedTenantId,
      dto,
      actor.userId,
    );
  }

  @Post('opening-balances/import')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('core-hr:employees:opening-balances:write', 'TENANT', 'Sensitive')
  @ApiOperation({
    summary:
      'Atomically batch import Day-1 migration opening balances from Excel (.xlsx), CSV, or JSON items with dryRun preview',
  })
  @ApiBody({ type: ImportOpeningBalancesDto })
  @ApiOkResponse({ type: ImportOpeningBalancesResponseDto })
  @ApiBadRequestResponse({ type: ProblemDetailsDto })
  @ApiNotFoundResponse({ type: ProblemDetailsDto })
  importOpeningBalancesByCode(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Body() body: unknown,
  ): Promise<ImportOpeningBalancesResult> {
    return this.runOpeningBalancesBatchImport(tenantId, user, body);
  }

  @Get(':id')
  @RequirePermission('core-hr:employees:read', 'SELF', 'Personal')
  @ApiOperation({
    summary:
      'Get employee detail with masked PII, active contract, and FDC tenure alert',
  })
  @ApiParam({
    name: 'id',
    type: String,
    format: 'uuid',
    description: 'Employee UUID',
  })
  @ApiOkResponse({ type: EmployeeDetailResponseDto })
  @ApiBadRequestResponse({ type: ProblemDetailsDto })
  @ApiNotFoundResponse({ type: ProblemDetailsDto })
  async getEmployeeById(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Req() req: CoreHrRequestLike,
    @Param('id', new StrictUuidPipe('id')) id: string,
  ): Promise<EmployeeDetailView> {
    const resolvedTenantId = requireTenant(tenantId);
    const validatedId = assertUuid(id, 'id');
    const rbac = resolveRbacContext(req, user);
    const piiClearance = resolveEmployeePiiClearance(rbac);
    const detail = await this.coreHrService.getEmployeeById(
      resolvedTenantId,
      validatedId,
      piiClearance,
    );
    assertEmployeeInRbacScope(rbac, detail);
    return detail;
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @RequirePermission('core-hr:employees:write', 'TENANT', 'Sensitive')
  @ApiOperation({
    summary:
      'Create an employee canonical profile (with optional atomic initialContract; PII encrypted server-side)',
  })
  @ApiBody({ type: CreateEmployeeDto })
  @ApiCreatedResponse({ type: EmployeePublicResponseDto })
  @ApiBadRequestResponse({ type: ProblemDetailsDto })
  @ApiConflictResponse({ type: ProblemDetailsDto })
  createEmployee(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Body() body: unknown,
  ): Promise<EmployeePublicView> {
    const resolvedTenantId = requireTenant(tenantId);
    const actor = requireActorUser(user);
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
      hireDate: new Date(`${dto.hireDate}T00:00:00.000Z`),
      status: dto.status,
      customFields: dto.customFields,
      actorUserId: actor.userId,
      initialContract: dto.initialContract
        ? {
            contractType: dto.initialContract.contractType,
            payBasis: dto.initialContract.payBasis ?? 'MONTHLY_FIXED',
            baseSalary: String(dto.initialContract.baseSalary),
            salaryCurrency: dto.initialContract.salaryCurrency,
            validFrom: new Date(`${dto.initialContract.validFrom}T00:00:00.000Z`),
            validTo: dto.initialContract.validTo
              ? new Date(`${dto.initialContract.validTo}T00:00:00.000Z`)
              : null,
            priorCumulativeFdcMonths:
              dto.initialContract.priorCumulativeFdcMonths,
            priorFdcStartDate: dto.initialContract.priorFdcStartDate
              ? new Date(
                  `${dto.initialContract.priorFdcStartDate}T00:00:00.000Z`,
                )
              : null,
            priorFdcGrossWagesTotal:
              dto.initialContract.priorFdcGrossWagesTotal,
            probationMonths: dto.initialContract.probationMonths,
            status: dto.initialContract.status,
          }
        : null,
    });
  }

  @Patch(':id')
  @Action('core-hr.employees.update')
  @ApiOperation({
    summary: 'Update an employee canonical profile (PII encrypted server-side)',
  })
  @ApiParam({
    name: 'id',
    type: String,
    format: 'uuid',
    description: 'Employee UUID',
  })
  @ApiBody({ type: UpdateEmployeeDto })
  @ApiOkResponse({ type: EmployeePublicResponseDto })
  @ApiBadRequestResponse({ type: ProblemDetailsDto })
  @ApiNotFoundResponse({ type: ProblemDetailsDto })
  updateEmployee(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param('id', new StrictUuidPipe('id')) id: string,
    @Body() body: unknown,
  ): Promise<EmployeePublicView> {
    const resolvedTenantId = requireTenant(tenantId);
    const actor = requireActorUser(user);
    const validatedId = assertUuid(id, 'id');
    const dto = parseBody(updateEmployeeSchema, body);
    return this.coreHrService.updateEmployee(resolvedTenantId, validatedId, {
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
      actorUserId: actor.userId,
    });
  }

  @Get(':id/fdc-tenure')
  @RequirePermission('core-hr:employees:read', 'SELF', 'Personal')
  @ApiOperation({
    summary: 'Evaluate cumulative FDC tenure against the 24-month statutory cap',
  })
  @ApiParam({
    name: 'id',
    type: String,
    format: 'uuid',
    description: 'Employee UUID',
  })
  @ApiOkResponse({ type: FdcTenureEvaluationResponseDto })
  @ApiBadRequestResponse({ type: ProblemDetailsDto })
  @ApiNotFoundResponse({ type: ProblemDetailsDto })
  async evaluateFdcTenure(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Req() req: CoreHrRequestLike,
    @Param('id', new StrictUuidPipe('id')) id: string,
  ): Promise<FdcTenureEvaluationResponseDto> {
    const resolvedTenantId = requireTenant(tenantId);
    const validatedId = assertUuid(id, 'id');
    const rbac = resolveRbacContext(req, user);
    const detail = await this.coreHrService.getEmployeeById(
      resolvedTenantId,
      validatedId,
      { includeSensitive: false },
    );
    assertEmployeeInRbacScope(rbac, detail);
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
  @RequirePermission('core-hr:employees:opening-balances:write', 'TENANT', 'Sensitive')
  @ApiOperation({ summary: 'Save Day-1 migration opening balances' })
  @ApiParam({
    name: 'id',
    type: String,
    format: 'uuid',
    description: 'Employee UUID',
  })
  @ApiBody({ type: SaveOpeningBalancesDto })
  @ApiOkResponse({ type: EmployeePublicResponseDto })
  @ApiBadRequestResponse({ type: ProblemDetailsDto })
  @ApiNotFoundResponse({ type: ProblemDetailsDto })
  saveOpeningBalances(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param('id', new StrictUuidPipe('id')) id: string,
    @Body() body: unknown,
  ): Promise<EmployeePublicView> {
    const resolvedTenantId = requireTenant(tenantId);
    const actor = requireActorUser(user);
    const validatedId = assertUuid(id, 'id');
    const dto = parseBody(saveOpeningBalancesSchema, body);
    return this.coreHrService.saveOpeningBalancesView(
      {
        tenantId: resolvedTenantId,
        employeeId: validatedId,
        opening6mWageHistory: dto.opening6mWageHistory,
        openingWorkedDaysInSemester: dto.openingWorkedDaysInSemester,
        openingLeaveBalances: dto.openingLeaveBalances,
        priorCumulativeFdcMonths: dto.priorCumulativeFdcMonths,
        priorFdcStartDate: dto.priorFdcStartDate
          ? new Date(`${dto.priorFdcStartDate}T00:00:00.000Z`)
          : null,
        priorFdcGrossWagesTotal: dto.priorFdcGrossWagesTotal,
        actorUserId: actor.userId,
      },
      { includeSensitive: true },
    );
  }

  @Post(':id/offboard')
  @HttpCode(HttpStatus.OK)
  @Action('core-hr.employees.offboard')
  @ApiOperation({
    summary:
      'Execute single-action atomic offboarding kill switch with WORM audit log (EMP-20)',
  })
  @ApiParam({
    name: 'id',
    type: String,
    format: 'uuid',
    description: 'Employee UUID',
  })
  @ApiBody({ type: ExecuteOffboardingBundleDto })
  @ApiOkResponse({ type: OffboardingBundleResponseDto })
  @ApiBadRequestResponse({ type: ProblemDetailsDto })
  @ApiNotFoundResponse({ type: ProblemDetailsDto })
  @ApiConflictResponse({ type: ProblemDetailsDto })
  executeOffboardingBundle(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Req() req: CoreHrRequestLike,
    @Param('id', new StrictUuidPipe('id')) id: string,
    @Body() body: unknown,
  ): Promise<OffboardingBundleResponseDto> {
    const resolvedTenantId = requireTenant(tenantId);
    const actor = requireActorUser(user);
    const validatedId = assertUuid(id, 'id');
    const dto = parseBody(executeOffboardingBundleSchema, body);
    return this.coreHrService.executeOffboardingBundle({
      tenantId: resolvedTenantId,
      employeeId: validatedId,
      terminationDate: new Date(`${dto.terminationDate}T00:00:00.000Z`),
      departureReason: dto.departureReason,
      actorUserId: actor.userId,
      actorEmployeeId: req?.rbacContext?.actorEmployeeId ?? null,
      reasonNote: dto.reasonNote,
    });
  }
}
