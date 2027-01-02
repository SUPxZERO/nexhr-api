import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Injectable,
  Param,
  Post,
  Query,
  Req,
  Res,
  SetMetadata,
  StreamableFile,
  UnauthorizedException,
  type PipeTransform,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCookieAuth,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiProduces,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import {
  CurrentTenant,
  CurrentUser,
  RequirePermission,
  type AuthenticatedUser,
  type RequiredScopeTier,
} from '../../../common/decorators';
import {
  ACTION_KEY_META,
  ACTION_SCOPE_META,
  Action,
} from '../../../common/decorators/action.decorator';
import type { RbacContext } from '../../../common/guards/rbac.guard';
import { buildContentDispositionHeader } from '../../../common/utils/csv-export.util';
import {
  CSV_MIME_TYPE,
  XLSX_MIME_TYPE,
  parseSpreadsheetFormat,
  sendSpreadsheetResponse,
  type SpreadsheetHttpResponseLike,
} from '../../../common/utils/excel-workbook.util';
import { StrictUuidPipe } from '../../../common/utils/uuid.util';
import {
  PayrollComplianceService,
  type PayslipAccessActor,
} from '../services/payroll-compliance.service';
import {
  ApprovePayrollCycleDto,
  ApprovePayrollCycleResponseDto,
  BulkPayslipPdfRequestDto,
  CalculateFinalSettlementDto,
  CalculatePayrollCycleDto,
  CalculatePayrollCycleResponseDto,
  CreatePayGroupDto,
  CreatePayrollComponentDto,
  CreatePayrollCycleDto,
  ExportArtifactResponseDto,
  ExportBakongKhqrDto,
  ExportBankFileDto,
  ExportGlJournalDto,
  ExportStatutoryDto,
  FinalSettlementResponseDto,
  FormulaValidationResponseDto,
  MarkPayrollCyclePaidDto,
  MarkPayrollCyclePaidResponseDto,
  PayGroupResponseDto,
  PayrollAdditiveListQueryDto,
  PayrollComponentResponseDto,
  PayrollCycleListQueryDto,
  PayrollCycleResponseDto,
  PayrollCyclesExportQueryDto,
  PayslipDetailResponseDto,
  PayslipExplainResponseDto,
  PayslipListEnvelopeDto,
  PayslipListQueryDto,
  PayslipsExportQueryDto,
  ProblemDetailsDto,
  StatutoryParametersResponseDto,
  StatutoryPreviewDto,
  StatutoryPreviewResponseDto,
  ValidateFormulaAstDto,
} from './dto/payroll-compliance.dto';

interface RequestWithRbacContext {
  rbacContext?: RbacContext;
}

const COMPOSITE_PAYSLIP_ID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}:[1-9]\d{0,9}$/i;

/**
 * NestJS pipe enforcing strict composite payslip ID format `<cycleUuid>:<positiveInt>`
 * on `GET /payroll/payslips/:id/pdf` and `GET /payroll/payslips/:id/explain`.
 * Prevents malformed cycle UUIDs from reaching Postgres (returns RFC 9457 400 instead of 500).
 */
@Injectable()
export class StrictPayslipIdPipe implements PipeTransform<unknown, string> {
  constructor(private readonly fieldName = 'id') {}

  transform(value: unknown): string {
    if (typeof value !== 'string' || !COMPOSITE_PAYSLIP_ID_RE.test(value)) {
      throw new BadRequestException({
        type: 'https://docs.nexhr.io/problems/invalid-parameter',
        title: 'Bad Request',
        detail: `${this.fieldName} must be a valid composite payslip identifier "<cycleUuid>:<positiveInt>".`,
        errors: [
          {
            field: this.fieldName,
            code: 'INVALID_PAYSLIP_ID',
            message: `${this.fieldName} must be a valid composite payslip identifier "<cycleUuid>:<positiveInt>".`,
          },
        ],
      });
    }
    return value;
  }
}

@ApiTags('payroll-compliance')
@ApiCookieAuth('cookieAuth')
@ApiBearerAuth()
@Controller('payroll')
export class PayrollComplianceController {
  constructor(private readonly payrollService: PayrollComplianceService) {}

  private requireTenant(tenantId: string | null): string {
    if (!tenantId) {
      throw new UnauthorizedException('Authenticated tenant context is required');
    }
    return tenantId;
  }

  private requireUser(user: AuthenticatedUser | undefined): AuthenticatedUser {
    if (!user?.userId) {
      throw new UnauthorizedException('Authenticated user context is required');
    }
    return user;
  }

  private buildPayslipAccessActor(
    user: AuthenticatedUser | undefined,
    req?: RequestWithRbacContext,
  ): PayslipAccessActor {
    const actor = this.requireUser(user);
    const ctx = req?.rbacContext;
    const effectiveScope: RequiredScopeTier =
      ctx?.effectiveScope === 'TENANT' ||
      ctx?.effectiveScope === 'BRANCH' ||
      ctx?.effectiveScope === 'GROUP' ||
      ctx?.effectiveScope === 'SELF'
        ? ctx.effectiveScope
        : 'SELF';

    return {
      userId: actor.userId,
      roleKeys: actor.roleKeys,
      effectiveScope,
      hasTenantScope: effectiveScope === 'TENANT',
      actorEmployeeId: ctx?.actorEmployeeId ?? null,
      actorBranchId: ctx?.actorBranchId ?? null,
      actorDepartmentId: ctx?.actorDepartmentId ?? null,
    };
  }

  @Get('statutory-parameters')
  @RequirePermission('payroll:cycles:read', 'TENANT')
  @ApiOperation({ summary: 'Get active Cambodian statutory payroll constants (decimal.js)' })
  @ApiOkResponse({
    type: StatutoryParametersResponseDto,
    description: 'Active statutory ruleset parameters (KH-MLVT-GDT-2026.1)',
  })
  @ApiResponse({ status: 401, type: ProblemDetailsDto })
  @ApiResponse({ status: 403, type: ProblemDetailsDto })
  getStatutoryParameters(): StatutoryParametersResponseDto {
    return this.payrollService.getStatutoryParameters();
  }

  @Get('pay-groups')
  @RequirePermission('payroll:cycles:read', 'TENANT')
  @ApiOperation({ summary: 'List tenant pay groups' })
  @ApiOkResponse({ type: [PayGroupResponseDto], description: 'List of configured pay groups' })
  @ApiResponse({ status: 401, type: ProblemDetailsDto })
  @ApiResponse({ status: 403, type: ProblemDetailsDto })
  listPayGroups(
    @CurrentTenant() tenantId: string | null,
    @Query() query?: PayrollAdditiveListQueryDto,
  ) {
    return this.payrollService.listPayGroups(this.requireTenant(tenantId), query);
  }

  @Post('pay-groups')
  @RequirePermission('payroll:pay-groups:write', 'TENANT', 'Sensitive')
  @ApiOperation({ summary: 'Create a pay group for the current tenant' })
  @ApiCreatedResponse({ type: PayGroupResponseDto, description: 'Created pay group' })
  @ApiResponse({ status: 401, type: ProblemDetailsDto })
  @ApiResponse({ status: 403, type: ProblemDetailsDto })
  createPayGroup(
    @CurrentTenant() tenantId: string | null,
    @Body() dto: CreatePayGroupDto,
  ) {
    return this.payrollService.createPayGroup({
      tenantId: this.requireTenant(tenantId),
      ...dto,
    });
  }

  @Get('components')
  @RequirePermission('payroll:cycles:read', 'TENANT')
  @ApiOperation({ summary: 'List tenant payroll component definitions' })
  @ApiOkResponse({
    type: [PayrollComponentResponseDto],
    description: 'List of dynamic payroll components',
  })
  @ApiResponse({ status: 401, type: ProblemDetailsDto })
  @ApiResponse({ status: 403, type: ProblemDetailsDto })
  listComponents(
    @CurrentTenant() tenantId: string | null,
    @Query() query?: PayrollAdditiveListQueryDto,
  ) {
    return this.payrollService.listComponents(this.requireTenant(tenantId), query);
  }

  @Post('components')
  @RequirePermission('payroll:components:write', 'TENANT', 'Sensitive')
  @ApiOperation({ summary: 'Create a dynamic payroll component definition (Kahn DAG validated)' })
  @ApiCreatedResponse({
    type: PayrollComponentResponseDto,
    description: 'Created payroll component',
  })
  @ApiResponse({ status: 403, type: ProblemDetailsDto })
  @ApiResponse({
    status: 422,
    type: ProblemDetailsDto,
    description: 'Invalid formula AST or circular component DAG',
  })
  createComponent(
    @CurrentTenant() tenantId: string | null,
    @Body() dto: CreatePayrollComponentDto,
  ) {
    return this.payrollService.createComponent({
      tenantId: this.requireTenant(tenantId),
      ...dto,
    });
  }

  @Post('formula/validate')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('payroll:cycles:calculate', 'TENANT', 'Sensitive')
  @ApiOperation({
    summary: 'Validate a pure decimal.js AST formula DAG (depth<=8, nodes<=64, zero eval)',
  })
  @ApiOkResponse({
    type: FormulaValidationResponseDto,
    description: 'Validation verdict with depth, node count, and variables',
  })
  @ApiResponse({ status: 403, type: ProblemDetailsDto })
  validateFormula(@Body() dto: ValidateFormulaAstDto) {
    return this.payrollService.validateFormula(dto.ast);
  }

  @Get('cycles')
  @RequirePermission('payroll:cycles:read', 'TENANT')
  @ApiOperation({ summary: 'List payroll cycles for the current tenant' })
  @ApiOkResponse({
    type: [PayrollCycleResponseDto],
    description: 'Payroll cycles ordered by periodMonth descending',
  })
  @ApiResponse({ status: 400, type: ProblemDetailsDto })
  @ApiResponse({ status: 401, type: ProblemDetailsDto })
  @ApiResponse({ status: 403, type: ProblemDetailsDto })
  listCycles(
    @CurrentTenant() tenantId: string | null,
    @Query() query?: PayrollCycleListQueryDto,
  ) {
    return this.payrollService.listCycles(this.requireTenant(tenantId), query);
  }

  @Get('cycles/export')
  @RequirePermission('payroll:cycles:read', 'TENANT')
  @Header('Cache-Control', 'no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  @ApiOperation({
    summary:
      'Export filtered payroll cycles as an executive styled Excel (.xlsx, default) or UTF-8 BOM CWE-1236-safe CSV (?format=csv)',
  })
  @ApiProduces(XLSX_MIME_TYPE, CSV_MIME_TYPE)
  @ApiOkResponse({
    description:
      'Executive styled Excel (.xlsx, default) with exact decimal.js totals or UTF-8 BOM CWE-1236-safe CSV (?format=csv)',
    content: {
      [XLSX_MIME_TYPE]: {
        schema: { type: 'string', format: 'binary' },
      },
      [CSV_MIME_TYPE]: {
        schema: { type: 'string' },
      },
    },
  })
  @ApiResponse({ status: 400, type: ProblemDetailsDto })
  @ApiResponse({ status: 401, type: ProblemDetailsDto })
  @ApiResponse({ status: 403, type: ProblemDetailsDto })
  async exportCycles(
    @CurrentTenant() tenantId: string | null,
    @Query() query: PayrollCyclesExportQueryDto,
    @Res() res: SpreadsheetHttpResponseLike,
  ): Promise<void> {
    const resolvedTenantId = this.requireTenant(tenantId);
    const format = parseSpreadsheetFormat(query?.format, 'xlsx');
    if (format === 'csv') {
      const csvText = await this.payrollService.exportCyclesCsv(
        resolvedTenantId,
        query,
      );
      sendSpreadsheetResponse(res, {
        format: 'csv',
        filenameBase: 'nexhr-payroll-cycles',
        csvText,
      });
      return;
    }

    const excel = await this.payrollService.exportCyclesExcel(
      resolvedTenantId,
      query,
    );
    sendSpreadsheetResponse(res, {
      format: 'xlsx',
      filenameBase: excel.filenameBase,
      xlsxBuffer: excel.buffer,
    });
  }

  @Post('cycles')
  @Action('payroll.cycles.calculate')
  @ApiOperation({ summary: 'Create a new DRAFT payroll cycle for the current tenant' })
  @ApiCreatedResponse({
    type: PayrollCycleResponseDto,
    description: 'Created DRAFT payroll cycle',
  })
  @ApiResponse({ status: 400, type: ProblemDetailsDto })
  @ApiResponse({ status: 403, type: ProblemDetailsDto })
  @ApiResponse({
    status: 409,
    type: ProblemDetailsDto,
    description: 'Duplicate periodMonth + cycleCode',
  })
  @ApiResponse({
    status: 422,
    type: ProblemDetailsDto,
    description: 'Missing FX rate or published snapshot',
  })
  createCycle(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Body() dto: CreatePayrollCycleDto,
  ) {
    return this.payrollService.createCycle({
      tenantId: this.requireTenant(tenantId),
      preparerId: this.requireUser(user).userId,
      ...dto,
    });
  }

  @Get('cycles/:id')
  @RequirePermission('payroll:cycles:read', 'TENANT')
  @ApiOperation({ summary: 'Get a single payroll cycle by ID' })
  @ApiParam({ name: 'id', description: 'Payroll cycle UUID' })
  @ApiOkResponse({ type: PayrollCycleResponseDto, description: 'Payroll cycle summary' })
  @ApiResponse({ status: 400, type: ProblemDetailsDto })
  @ApiResponse({ status: 403, type: ProblemDetailsDto })
  @ApiResponse({
    status: 404,
    type: ProblemDetailsDto,
    description: 'Payroll cycle not found',
  })
  getCycleById(
    @CurrentTenant() tenantId: string | null,
    @Param('id', new StrictUuidPipe('id')) cycleId: string,
  ) {
    return this.payrollService.getCycleById(this.requireTenant(tenantId), cycleId);
  }

  @Post('preview')
  @HttpCode(HttpStatus.OK)
  @Action('payroll.cycles.calculate')
  @ApiOperation({
    summary: 'Preview NSSF, GDT ToS/FBT, Prakas 443, and FDC 5% calculation against tenant snapshot policy',
  })
  @ApiOkResponse({
    type: StatutoryPreviewResponseDto,
    description: 'Statutory payroll preview explanation',
  })
  @ApiResponse({ status: 403, type: ProblemDetailsDto })
  previewCalculation(
    @CurrentTenant() tenantId: string | null,
    @Body() dto: StatutoryPreviewDto,
  ) {
    return this.payrollService.previewCalculation(dto, this.requireTenant(tenantId));
  }

  @Post('cycles/calculate')
  @Action('payroll.cycles.calculate')
  @ApiOperation({
    summary: 'Execute Two-Phase Draft payroll calculation persisting Payslip, PayslipLineItem, and RuleExecutionTrace',
  })
  @ApiCreatedResponse({
    type: CalculatePayrollCycleResponseDto,
    description: 'Payroll calculation completed',
  })
  @ApiResponse({ status: 403, type: ProblemDetailsDto })
  @ApiResponse({
    status: 404,
    type: ProblemDetailsDto,
    description: 'Payroll cycle not found',
  })
  @ApiResponse({
    status: 409,
    type: ProblemDetailsDto,
    description: 'Cycle is not in DRAFT or CALCULATED status',
  })
  @ApiResponse({
    status: 422,
    type: ProblemDetailsDto,
    description: 'Missing/non-positive NBC USD/KHR FX rate or missing pinned snapshot',
  })
  calculateCycle(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Body() dto: CalculatePayrollCycleDto,
  ) {
    return this.payrollService.calculateCycle({
      tenantId: this.requireTenant(tenantId),
      preparerId: this.requireUser(user).userId,
      ...dto,
    });
  }

  @Post('cycles/:id/final-settlement')
  @RequirePermission('payroll:settlement:calculate', 'TENANT', 'Sensitive')
  @ApiOperation({
    summary: 'Compute & persist Cambodian PAY-18/19 employee final settlement (pro-rata wages + Art. 73 FDC 5% / Prakas 443 UDC exit + unused AL encashment - unpaid StaffAdvance)',
  })
  @ApiParam({ name: 'id', description: 'Payroll cycle UUID' })
  @ApiCreatedResponse({
    type: FinalSettlementResponseDto,
    description: 'Consolidated employee final settlement breakdown',
  })
  @ApiResponse({ status: 400, type: ProblemDetailsDto })
  @ApiResponse({ status: 403, type: ProblemDetailsDto })
  @ApiResponse({ status: 404, type: ProblemDetailsDto })
  @ApiResponse({ status: 409, type: ProblemDetailsDto })
  @ApiResponse({ status: 422, type: ProblemDetailsDto })
  calculateFinalSettlement(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param('id', new StrictUuidPipe('id')) cycleId: string,
    @Body() dto: CalculateFinalSettlementDto,
  ) {
    return this.payrollService.calculateFinalSettlement({
      tenantId: this.requireTenant(tenantId),
      cycleId,
      actorUserId: this.requireUser(user).userId,
      ...dto,
    });
  }

  @Post('cycles/:id/approve')
  @Action('payroll.cycles.lock')
  @ApiOperation({
    summary: 'Approve and LOCK payroll cycle enforcing server-side reconciliation, Four-Eyes SoD (or audited Solo-Owner Step-Up MFA override), WORM audit, and PDF queue dispatch',
  })
  @ApiParam({ name: 'id', description: 'Payroll cycle UUID' })
  @ApiCreatedResponse({
    type: ApprovePayrollCycleResponseDto,
    description: 'Cycle approved and locked',
  })
  @ApiResponse({
    status: 400,
    type: ProblemDetailsDto,
    description: 'Invalid UUID, missing solo-owner override reason, or server-side reconciliation blocking errors detected',
  })
  @ApiResponse({
    status: 403,
    type: ProblemDetailsDto,
    description: 'Four-Eyes Segregation of Duties violation or failed Solo-Owner Step-Up MFA check',
  })
  @ApiResponse({
    status: 404,
    type: ProblemDetailsDto,
    description: 'Payroll cycle not found',
  })
  @ApiResponse({
    status: 409,
    type: ProblemDetailsDto,
    description: 'Invalid lifecycle transition to LOCKED',
  })
  approveCycle(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param('id', new StrictUuidPipe('id')) cycleId: string,
    @Body() dto: ApprovePayrollCycleDto,
  ) {
    return this.payrollService.approveCycle(
      this.requireTenant(tenantId),
      cycleId,
      this.requireUser(user).userId,
      dto?.blockingErrors ?? [],
      {
        soloOwnerOverride: dto?.soloOwnerOverride,
        overrideReason: dto?.overrideReason,
        stepUpMfaCode: dto?.stepUpMfaCode,
      },
    );
  }

  @Post('cycles/:id/mark-paid')
  @HttpCode(HttpStatus.OK)
  @SetMetadata(ACTION_KEY_META, 'payroll.cycles.mark-paid')
  @SetMetadata(ACTION_SCOPE_META, 'TENANT')
  @RequirePermission('payroll:cycles:approve', 'TENANT', 'Sensitive')
  @ApiOperation({
    summary: 'Transition a LOCKED payroll cycle to PAID enforcing Four-Eyes SoD and WORM audit',
  })
  @ApiParam({ name: 'id', description: 'Payroll cycle UUID' })
  @ApiOkResponse({
    type: MarkPayrollCyclePaidResponseDto,
    description: 'Cycle marked PAID and WORM-audited',
  })
  @ApiResponse({ status: 400, type: ProblemDetailsDto })
  @ApiResponse({
    status: 403,
    type: ProblemDetailsDto,
    description: 'Four-Eyes Segregation of Duties violation',
  })
  @ApiResponse({ status: 404, type: ProblemDetailsDto })
  @ApiResponse({
    status: 409,
    type: ProblemDetailsDto,
    description: 'Cycle must be LOCKED before transitioning to PAID',
  })
  markCyclePaid(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param('id', new StrictUuidPipe('id')) cycleId: string,
    @Body() dto?: MarkPayrollCyclePaidDto,
  ) {
    return this.payrollService.markCyclePaid({
      tenantId: this.requireTenant(tenantId),
      cycleId,
      actorUserId: this.requireUser(user).userId,
      paymentReference: dto?.paymentReference ?? null,
      paidNote: dto?.paidNote ?? null,
    });
  }

  @Get('cycles/:id/payslips')
  @RequirePermission('payroll:payslips:read', 'SELF', 'Sensitive')
  @ApiOperation({
    summary:
      'List RBAC-scoped paginated payslips for a payroll cycle with bilingual search and facets (SELF/GROUP/BRANCH/TENANT)',
  })
  @ApiParam({ name: 'id', description: 'Payroll cycle UUID' })
  @ApiOkResponse({
    type: PayslipListEnvelopeDto,
    description: 'Paginated ListEnvelope of RBAC-scoped payslips belonging to the specified cycle',
  })
  @ApiResponse({ status: 400, type: ProblemDetailsDto })
  @ApiResponse({ status: 403, type: ProblemDetailsDto })
  listCyclePayslips(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param('id', new StrictUuidPipe('id')) cycleId: string,
    @Query() query?: PayslipListQueryDto,
    @Req() req?: RequestWithRbacContext,
  ) {
    return this.payrollService.listCyclePayslips(
      this.requireTenant(tenantId),
      cycleId,
      query,
      this.buildPayslipAccessActor(user, req),
    );
  }

  @Get('cycles/:id/payslips/export')
  @RequirePermission('payroll:payslips:export', 'TENANT', 'Sensitive')
  @Header('Cache-Control', 'no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  @ApiOperation({
    summary:
      'Export RBAC-scoped payslip register for a payroll cycle as an executive styled Excel (.xlsx, default) or UTF-8 BOM CWE-1236-safe CSV (?format=csv) with exact decimal.js totals',
  })
  @ApiParam({ name: 'id', description: 'Payroll cycle UUID' })
  @ApiProduces(XLSX_MIME_TYPE, CSV_MIME_TYPE)
  @ApiOkResponse({
    description:
      'Executive styled Excel (.xlsx, default) or UTF-8 BOM CWE-1236-safe CSV (?format=csv) payslip register with exact decimal.js totals',
    content: {
      [XLSX_MIME_TYPE]: {
        schema: { type: 'string', format: 'binary' },
      },
      [CSV_MIME_TYPE]: {
        schema: { type: 'string' },
      },
    },
  })
  @ApiResponse({ status: 400, type: ProblemDetailsDto })
  @ApiResponse({ status: 401, type: ProblemDetailsDto })
  @ApiResponse({ status: 403, type: ProblemDetailsDto })
  @ApiResponse({ status: 404, type: ProblemDetailsDto })
  async exportCyclePayslips(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param('id', new StrictUuidPipe('id')) cycleId: string,
    @Query() query: PayslipsExportQueryDto,
    @Req() req: RequestWithRbacContext | undefined,
    @Res() res: SpreadsheetHttpResponseLike,
  ): Promise<void> {
    const resolvedTenantId = this.requireTenant(tenantId);
    const actor = this.buildPayslipAccessActor(user, req);
    const format = parseSpreadsheetFormat(query?.format, 'xlsx');

    if (format === 'csv') {
      const csvArtifact =
        await this.payrollService.exportCyclePayslipsCsvArtifact(
          resolvedTenantId,
          cycleId,
          query,
          actor,
        );
      sendSpreadsheetResponse(res, {
        format: 'csv',
        filenameBase: csvArtifact.filename.replace(/\.csv$/i, ''),
        csvText: csvArtifact.content,
      });
      return;
    }

    const excelArtifact = await this.payrollService.exportCyclePayslipsExcel(
      resolvedTenantId,
      cycleId,
      query,
      actor,
    );
    sendSpreadsheetResponse(res, {
      format: 'xlsx',
      filenameBase: excelArtifact.filenameBase,
      xlsxBuffer: excelArtifact.buffer,
    });
  }

  @Post('cycles/:id/payslips/bulk-pdf')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('payroll:payslips:bulk-pdf', 'TENANT', 'Sensitive')
  @Header('Cache-Control', 'no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  @ApiOperation({
    summary:
      'Generate and download a ZIP archive of up to 200 RBAC-scoped payslip PDFs for a payroll cycle (WORM-audited)',
  })
  @ApiParam({ name: 'id', description: 'Payroll cycle UUID' })
  @ApiProduces('application/zip')
  @ApiOkResponse({
    schema: { type: 'string', format: 'binary' },
    description: 'application/zip binary archive of selected payslip PDFs',
  })
  @ApiResponse({ status: 400, type: ProblemDetailsDto })
  @ApiResponse({ status: 401, type: ProblemDetailsDto })
  @ApiResponse({
    status: 403,
    type: ProblemDetailsDto,
    description: 'RBAC scope violation (one or more requested payslips are out of scope)',
  })
  @ApiResponse({
    status: 404,
    type: ProblemDetailsDto,
    description: 'Payroll cycle or requested payslip not found in cycle',
  })
  async bulkDownloadCyclePayslipsPdf(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param('id', new StrictUuidPipe('id')) cycleId: string,
    @Body() dto: BulkPayslipPdfRequestDto,
    @Req() req?: RequestWithRbacContext,
  ): Promise<StreamableFile> {
    const result = await this.payrollService.bulkDownloadCyclePayslipsZip(
      this.requireTenant(tenantId),
      cycleId,
      dto?.ids ?? [],
      this.buildPayslipAccessActor(user, req),
    );
    return new StreamableFile(result.buffer, {
      type: 'application/zip',
      disposition: buildContentDispositionHeader(
        result.filename,
        'nexhr-payslips.zip',
      ),
      length: result.buffer.byteLength,
    });
  }

  @Get('payslips/me')
  @RequirePermission('payroll:payslips:read', 'SELF', 'Sensitive')
  @ApiOperation({ summary: 'List payslips belonging to the authenticated employee' })
  @ApiOkResponse({
    type: [PayslipDetailResponseDto],
    description: 'Authenticated employee payslips',
  })
  @ApiResponse({ status: 403, type: ProblemDetailsDto })
  listMyPayslips(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Query() query?: PayrollAdditiveListQueryDto,
  ) {
    return this.payrollService.listMyPayslips(
      this.requireTenant(tenantId),
      this.requireUser(user).userId,
      query,
    );
  }

  @Get('payslips/:id/pdf')
  @RequirePermission('payroll:payslips:read', 'SELF', 'Sensitive')
  @Header('Cache-Control', 'no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  @ApiOperation({
    summary:
      'Stream frozen R2 payslip PDF or render exact-KHR Khmer Typst payslip PDF (SELF/GROUP/BRANCH/TENANT scope enforced)',
  })
  @ApiParam({ name: 'id', description: 'Composite payslip id "<cycleUuid>:<payslipSeq>"' })
  @ApiProduces('application/pdf')
  @ApiOkResponse({
    schema: { type: 'string', format: 'binary' },
    description: 'application/pdf binary stream',
  })
  @ApiResponse({ status: 400, type: ProblemDetailsDto })
  @ApiResponse({
    status: 403,
    type: ProblemDetailsDto,
    description: 'RBAC scope violation',
  })
  @ApiResponse({
    status: 404,
    type: ProblemDetailsDto,
    description: 'Payslip not found',
  })
  async getPayslipPdf(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param('id', new StrictPayslipIdPipe('id')) payslipId: string,
    @Req() req?: RequestWithRbacContext,
  ): Promise<StreamableFile> {
    const rendered = await this.payrollService.renderPayslipPdf(
      this.requireTenant(tenantId),
      payslipId,
      this.buildPayslipAccessActor(user, req),
    );
    return new StreamableFile(rendered.buffer, {
      type: rendered.contentType,
      disposition: buildContentDispositionHeader(rendered.filename, 'payslip.pdf').replace(
        /^attachment;/,
        'inline;',
      ),
      length: rendered.byteLength,
    });
  }

  @Get('payslips/:id/explain')
  @RequirePermission('payroll:payslips:explain', 'SELF', 'Sensitive')
  @ApiOperation({
    summary:
      'Get RuleExecutionTrace explanation and dynamic line items for a payslip (SELF/GROUP/BRANCH/TENANT scope enforced)',
  })
  @ApiParam({ name: 'id', description: 'Composite payslip id "<cycleUuid>:<payslipSeq>"' })
  @ApiOkResponse({
    type: PayslipExplainResponseDto,
    description: 'Explainability trace and line items',
  })
  @ApiResponse({ status: 400, type: ProblemDetailsDto })
  @ApiResponse({
    status: 403,
    type: ProblemDetailsDto,
    description: 'RBAC scope violation',
  })
  @ApiResponse({
    status: 404,
    type: ProblemDetailsDto,
    description: 'Payslip not found',
  })
  getPayslipExplain(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param('id', new StrictPayslipIdPipe('id')) payslipId: string,
    @Req() req?: RequestWithRbacContext,
  ) {
    return this.payrollService.getPayslipExplain(
      this.requireTenant(tenantId),
      payslipId,
      this.buildPayslipAccessActor(user, req),
    );
  }

  @Post('cycles/:id/exports/bank-csv')
  @RequirePermission('payroll:exports:read', 'TENANT', 'Sensitive')
  @ApiOperation({
    summary:
      'Generate decrypted bank transfer CSV (default) or executive Excel (.xlsx) artifact (ABA/ACLEDA/etc.) with SHA-256 checksum & WORM audit',
  })
  @ApiParam({ name: 'id', description: 'Payroll cycle UUID' })
  @ApiCreatedResponse({
    type: ExportArtifactResponseDto,
    description: 'Bank transfer export artifact (canonical CSV default or base64 .xlsx when format="xlsx")',
  })
  @ApiResponse({ status: 400, type: ProblemDetailsDto })
  @ApiResponse({ status: 403, type: ProblemDetailsDto })
  @ApiResponse({ status: 404, type: ProblemDetailsDto })
  @ApiResponse({ status: 422, type: ProblemDetailsDto })
  exportBankFile(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param('id', new StrictUuidPipe('id')) cycleId: string,
    @Body() dto: ExportBankFileDto,
  ) {
    return this.payrollService.exportBankFile(
      this.requireTenant(tenantId),
      cycleId,
      dto.periodMonth ?? '',
      dto.bankCode,
      this.requireUser(user).userId,
      dto.format ?? 'csv',
    );
  }

  @Post('cycles/:id/exports/gl-journal')
  @RequirePermission('payroll:exports:read', 'TENANT', 'Sensitive')
  @ApiOperation({
    summary:
      'Generate & persist balanced GL accounting journal export batch in gl_export_batches (JSON default, optional CSV or executive .xlsx)',
  })
  @ApiParam({ name: 'id', description: 'Payroll cycle UUID' })
  @ApiCreatedResponse({
    type: ExportArtifactResponseDto,
    description: 'GL journal export artifact (JSON default, CSV, or base64 .xlsx when format="xlsx")',
  })
  @ApiResponse({ status: 400, type: ProblemDetailsDto })
  @ApiResponse({ status: 403, type: ProblemDetailsDto })
  @ApiResponse({ status: 404, type: ProblemDetailsDto })
  exportGlJournal(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param('id', new StrictUuidPipe('id')) cycleId: string,
    @Body() dto: ExportGlJournalDto,
  ) {
    return this.payrollService.exportGlJournal(
      this.requireTenant(tenantId),
      cycleId,
      dto.periodMonth ?? '',
      this.requireUser(user).userId,
      dto.format ?? 'json',
    );
  }

  @Post('cycles/:id/exports/nssf-portal')
  @RequirePermission('payroll:exports:read', 'TENANT', 'Sensitive')
  @ApiOperation({
    summary:
      'Generate NSSF monthly portal CSV (default) or executive Excel (.xlsx) export artifact with SHA-256 checksum',
  })
  @ApiParam({ name: 'id', description: 'Payroll cycle UUID' })
  @ApiCreatedResponse({
    type: ExportArtifactResponseDto,
    description: 'NSSF portal export artifact (canonical CSV default or base64 .xlsx when format="xlsx")',
  })
  @ApiResponse({ status: 400, type: ProblemDetailsDto })
  @ApiResponse({ status: 403, type: ProblemDetailsDto })
  @ApiResponse({ status: 404, type: ProblemDetailsDto })
  exportNssfPortal(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param('id', new StrictUuidPipe('id')) cycleId: string,
    @Body() dto: ExportStatutoryDto,
  ) {
    return this.payrollService.exportNssfPortal(
      this.requireTenant(tenantId),
      cycleId,
      dto.periodMonth ?? '',
      this.requireUser(user).userId,
      dto.format ?? 'csv',
    );
  }

  @Post('cycles/:id/exports/gdt-etax')
  @RequirePermission('payroll:exports:read', 'TENANT', 'Sensitive')
  @ApiOperation({
    summary:
      'Generate GDT e-Tax monthly ToS/FBT CSV (default) or executive Excel (.xlsx) export artifact with SHA-256 checksum',
  })
  @ApiParam({ name: 'id', description: 'Payroll cycle UUID' })
  @ApiCreatedResponse({
    type: ExportArtifactResponseDto,
    description: 'GDT e-Tax export artifact (canonical CSV default or base64 .xlsx when format="xlsx")',
  })
  @ApiResponse({ status: 400, type: ProblemDetailsDto })
  @ApiResponse({ status: 403, type: ProblemDetailsDto })
  @ApiResponse({ status: 404, type: ProblemDetailsDto })
  exportGdtEtax(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param('id', new StrictUuidPipe('id')) cycleId: string,
    @Body() dto: ExportStatutoryDto,
  ) {
    return this.payrollService.exportGdtEtax(
      this.requireTenant(tenantId),
      cycleId,
      dto.periodMonth ?? '',
      this.requireUser(user).userId,
      dto.format ?? 'csv',
    );
  }

  @Post('cycles/:id/exports/bakong-khqr')
  @RequirePermission('payroll:exports:read', 'TENANT', 'Sensitive')
  @ApiOperation({
    summary: 'Generate EMVCo-compliant Bakong KHQR batch payload export with UTF-8 CRC-16/CCITT-FALSE and SHA-256 checksum (strictly JSON)',
  })
  @ApiParam({ name: 'id', description: 'Payroll cycle UUID' })
  @ApiCreatedResponse({
    type: ExportArtifactResponseDto,
    description: 'Bakong KHQR JSON batch export artifact',
  })
  @ApiResponse({ status: 400, type: ProblemDetailsDto })
  @ApiResponse({ status: 403, type: ProblemDetailsDto })
  @ApiResponse({ status: 404, type: ProblemDetailsDto })
  exportBakongKhqr(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param('id', new StrictUuidPipe('id')) cycleId: string,
    @Body() dto: ExportBakongKhqrDto,
  ) {
    return this.payrollService.exportBakongKhqr(
      this.requireTenant(tenantId),
      cycleId,
      dto.periodMonth ?? '',
      this.requireUser(user).userId,
    );
  }
}
