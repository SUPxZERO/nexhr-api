import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  Req,
  StreamableFile,
  UnauthorizedException,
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
} from '../../../common/decorators';
import type { RbacContext } from '../../../common/guards/rbac.guard';
import { PayrollComplianceService } from '../services/payroll-compliance.service';
import {
  ApprovePayrollCycleDto,
  ApprovePayrollCycleResponseDto,
  CalculateFinalSettlementDto,
  CalculatePayrollCycleDto,
  CalculatePayrollCycleResponseDto,
  CreatePayGroupDto,
  CreatePayrollComponentDto,
  CreatePayrollCycleDto,
  ExportArtifactResponseDto,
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
  PayslipDetailResponseDto,
  PayslipExplainResponseDto,
  PayslipListEnvelopeDto,
  PayslipListQueryDto,
  ProblemDetailsDto,
  StatutoryParametersResponseDto,
  StatutoryPreviewDto,
  StatutoryPreviewResponseDto,
  ValidateFormulaAstDto,
} from './dto/payroll-compliance.dto';

interface RequestWithRbacContext {
  rbacContext?: RbacContext;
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
  @RequirePermission('payroll:cycles:calculate', 'TENANT')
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
  @RequirePermission('payroll:cycles:calculate', 'TENANT')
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
  @RequirePermission('payroll:cycles:calculate', 'TENANT')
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
  @ApiResponse({ status: 401, type: ProblemDetailsDto })
  @ApiResponse({ status: 403, type: ProblemDetailsDto })
  listCycles(
    @CurrentTenant() tenantId: string | null,
    @Query() query?: PayrollCycleListQueryDto,
  ) {
    return this.payrollService.listCycles(this.requireTenant(tenantId), query);
  }

  @Post('cycles')
  @RequirePermission('payroll:cycles:calculate', 'TENANT')
  @ApiOperation({ summary: 'Create a new DRAFT payroll cycle for the current tenant' })
  @ApiCreatedResponse({
    type: PayrollCycleResponseDto,
    description: 'Created DRAFT payroll cycle',
  })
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
  @ApiResponse({ status: 403, type: ProblemDetailsDto })
  @ApiResponse({
    status: 404,
    type: ProblemDetailsDto,
    description: 'Payroll cycle not found',
  })
  getCycleById(
    @CurrentTenant() tenantId: string | null,
    @Param('id') cycleId: string,
  ) {
    return this.payrollService.getCycleById(this.requireTenant(tenantId), cycleId);
  }

  @Post('preview')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('payroll:cycles:calculate', 'TENANT')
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
  @RequirePermission('payroll:cycles:calculate', 'TENANT')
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
  @RequirePermission('payroll:cycles:calculate', 'TENANT', 'Sensitive')
  @ApiOperation({
    summary: 'Compute & persist Cambodian PAY-18/19 employee final settlement (pro-rata wages + Art. 73 FDC 5% / Prakas 443 UDC exit + unused AL encashment - unpaid StaffAdvance)',
  })
  @ApiParam({ name: 'id', description: 'Payroll cycle UUID' })
  @ApiCreatedResponse({
    type: FinalSettlementResponseDto,
    description: 'Consolidated employee final settlement breakdown',
  })
  @ApiResponse({ status: 403, type: ProblemDetailsDto })
  @ApiResponse({ status: 404, type: ProblemDetailsDto })
  @ApiResponse({ status: 409, type: ProblemDetailsDto })
  @ApiResponse({ status: 422, type: ProblemDetailsDto })
  calculateFinalSettlement(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param('id') cycleId: string,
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
  @RequirePermission('payroll:cycles:approve', 'TENANT')
  @ApiOperation({
    summary: 'Approve and LOCK payroll cycle enforcing server-side reconciliation, Four-Eyes SoD, WORM audit, and PDF queue dispatch',
  })
  @ApiParam({ name: 'id', description: 'Payroll cycle UUID' })
  @ApiCreatedResponse({
    type: ApprovePayrollCycleResponseDto,
    description: 'Cycle approved and locked',
  })
  @ApiResponse({
    status: 400,
    type: ProblemDetailsDto,
    description: 'Server-side reconciliation blocking errors detected',
  })
  @ApiResponse({
    status: 403,
    type: ProblemDetailsDto,
    description: 'Four-Eyes Segregation of Duties violation',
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
    @Param('id') cycleId: string,
    @Body() dto: ApprovePayrollCycleDto,
  ) {
    return this.payrollService.approveCycle(
      this.requireTenant(tenantId),
      cycleId,
      this.requireUser(user).userId,
      dto?.blockingErrors ?? [],
    );
  }

  @Post('cycles/:id/mark-paid')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('payroll:cycles:approve', 'TENANT')
  @ApiOperation({
    summary: 'Transition a LOCKED payroll cycle to PAID after disbursement confirmation',
  })
  @ApiParam({ name: 'id', description: 'Payroll cycle UUID' })
  @ApiOkResponse({
    type: MarkPayrollCyclePaidResponseDto,
    description: 'Cycle marked PAID and WORM-audited',
  })
  @ApiResponse({ status: 403, type: ProblemDetailsDto })
  @ApiResponse({ status: 404, type: ProblemDetailsDto })
  @ApiResponse({
    status: 409,
    type: ProblemDetailsDto,
    description: 'Cycle must be LOCKED before transitioning to PAID',
  })
  markCyclePaid(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param('id') cycleId: string,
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
  @RequirePermission('payroll:payslips:read', 'TENANT', 'Sensitive')
  @ApiOperation({ summary: 'List paginated payslips for a payroll cycle with bilingual search and facets' })
  @ApiParam({ name: 'id', description: 'Payroll cycle UUID' })
  @ApiOkResponse({
    type: PayslipListEnvelopeDto,
    description: 'Paginated ListEnvelope of payslips belonging to the specified cycle',
  })
  @ApiResponse({ status: 403, type: ProblemDetailsDto })
  listCyclePayslips(
    @CurrentTenant() tenantId: string | null,
    @Param('id') cycleId: string,
    @Query() query?: PayslipListQueryDto,
  ) {
    return this.payrollService.listCyclePayslips(
      this.requireTenant(tenantId),
      cycleId,
      query,
    );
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
  @ApiOperation({
    summary: 'Stream frozen R2 payslip PDF or render exact-KHR Khmer Typst payslip PDF (SELF or custom TENANT scope enforced)',
  })
  @ApiParam({ name: 'id', description: 'Composite payslip id "<cycleId>:<payslipSeq>"' })
  @ApiProduces('application/pdf')
  @ApiOkResponse({
    schema: { type: 'string', format: 'binary' },
    description: 'application/pdf binary stream',
  })
  @ApiResponse({
    status: 403,
    type: ProblemDetailsDto,
    description: 'SELF ownership violation',
  })
  @ApiResponse({
    status: 404,
    type: ProblemDetailsDto,
    description: 'Payslip not found',
  })
  async getPayslipPdf(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param('id') payslipId: string,
    @Req() req?: RequestWithRbacContext,
  ): Promise<StreamableFile> {
    const actor = this.requireUser(user);
    const rendered = await this.payrollService.renderPayslipPdf(
      this.requireTenant(tenantId),
      payslipId,
      {
        userId: actor.userId,
        roleKeys: actor.roleKeys,
        hasTenantScope: req?.rbacContext?.effectiveScope === 'TENANT',
      },
    );
    return new StreamableFile(rendered.buffer, {
      type: rendered.contentType,
      disposition: `inline; filename="${rendered.filename}"`,
      length: rendered.byteLength,
    });
  }

  @Get('payslips/:id/explain')
  @RequirePermission('payroll:payslips:read', 'SELF', 'Sensitive')
  @ApiOperation({
    summary: 'Get RuleExecutionTrace explanation and dynamic line items for a payslip (SELF or custom TENANT scope enforced)',
  })
  @ApiParam({ name: 'id', description: 'Composite payslip id "<cycleId>:<payslipSeq>"' })
  @ApiOkResponse({
    type: PayslipExplainResponseDto,
    description: 'Explainability trace and line items',
  })
  @ApiResponse({
    status: 403,
    type: ProblemDetailsDto,
    description: 'SELF ownership violation',
  })
  @ApiResponse({
    status: 404,
    type: ProblemDetailsDto,
    description: 'Payslip not found',
  })
  getPayslipExplain(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param('id') payslipId: string,
    @Req() req?: RequestWithRbacContext,
  ) {
    const actor = this.requireUser(user);
    return this.payrollService.getPayslipExplain(
      this.requireTenant(tenantId),
      payslipId,
      {
        userId: actor.userId,
        roleKeys: actor.roleKeys,
        hasTenantScope: req?.rbacContext?.effectiveScope === 'TENANT',
      },
    );
  }

  @Post('cycles/:id/exports/bank-csv')
  @RequirePermission('payroll:exports:read', 'TENANT', 'Sensitive')
  @ApiOperation({
    summary: 'Generate decrypted bank transfer CSV artifact (ABA/ACLEDA/etc.) with SHA-256 checksum & WORM audit',
  })
  @ApiParam({ name: 'id', description: 'Payroll cycle UUID' })
  @ApiCreatedResponse({
    type: ExportArtifactResponseDto,
    description: 'Bank CSV export artifact',
  })
  @ApiResponse({ status: 403, type: ProblemDetailsDto })
  @ApiResponse({ status: 404, type: ProblemDetailsDto })
  @ApiResponse({ status: 422, type: ProblemDetailsDto })
  exportBankFile(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param('id') cycleId: string,
    @Body() dto: ExportBankFileDto,
  ) {
    return this.payrollService.exportBankFile(
      this.requireTenant(tenantId),
      cycleId,
      dto.periodMonth ?? '',
      dto.bankCode,
      this.requireUser(user).userId,
    );
  }

  @Post('cycles/:id/exports/gl-journal')
  @RequirePermission('payroll:exports:read', 'TENANT', 'Sensitive')
  @ApiOperation({
    summary: 'Generate & persist balanced GL accounting journal export batch in gl_export_batches',
  })
  @ApiParam({ name: 'id', description: 'Payroll cycle UUID' })
  @ApiCreatedResponse({
    type: ExportArtifactResponseDto,
    description: 'GL journal JSON export artifact',
  })
  @ApiResponse({ status: 403, type: ProblemDetailsDto })
  @ApiResponse({ status: 404, type: ProblemDetailsDto })
  exportGlJournal(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param('id') cycleId: string,
    @Body() dto: ExportGlJournalDto,
  ) {
    return this.payrollService.exportGlJournal(
      this.requireTenant(tenantId),
      cycleId,
      dto.periodMonth ?? '',
      this.requireUser(user).userId,
    );
  }

  @Post('cycles/:id/exports/nssf-portal')
  @RequirePermission('payroll:exports:read', 'TENANT', 'Sensitive')
  @ApiOperation({
    summary: 'Generate NSSF monthly portal CSV export artifact with SHA-256 checksum',
  })
  @ApiParam({ name: 'id', description: 'Payroll cycle UUID' })
  @ApiCreatedResponse({
    type: ExportArtifactResponseDto,
    description: 'NSSF portal CSV export artifact',
  })
  @ApiResponse({ status: 403, type: ProblemDetailsDto })
  @ApiResponse({ status: 404, type: ProblemDetailsDto })
  exportNssfPortal(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param('id') cycleId: string,
    @Body() dto: ExportStatutoryDto,
  ) {
    return this.payrollService.exportNssfPortal(
      this.requireTenant(tenantId),
      cycleId,
      dto.periodMonth ?? '',
      this.requireUser(user).userId,
    );
  }

  @Post('cycles/:id/exports/gdt-etax')
  @RequirePermission('payroll:exports:read', 'TENANT', 'Sensitive')
  @ApiOperation({
    summary: 'Generate GDT e-Tax monthly ToS/FBT CSV export artifact with SHA-256 checksum',
  })
  @ApiParam({ name: 'id', description: 'Payroll cycle UUID' })
  @ApiCreatedResponse({
    type: ExportArtifactResponseDto,
    description: 'GDT e-Tax CSV export artifact',
  })
  @ApiResponse({ status: 403, type: ProblemDetailsDto })
  @ApiResponse({ status: 404, type: ProblemDetailsDto })
  exportGdtEtax(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param('id') cycleId: string,
    @Body() dto: ExportStatutoryDto,
  ) {
    return this.payrollService.exportGdtEtax(
      this.requireTenant(tenantId),
      cycleId,
      dto.periodMonth ?? '',
      this.requireUser(user).userId,
    );
  }

  @Post('cycles/:id/exports/bakong-khqr')
  @RequirePermission('payroll:exports:read', 'TENANT', 'Sensitive')
  @ApiOperation({
    summary: 'Generate EMVCo-compliant Bakong KHQR batch payload export with UTF-8 CRC-16/CCITT-FALSE and SHA-256 checksum',
  })
  @ApiParam({ name: 'id', description: 'Payroll cycle UUID' })
  @ApiCreatedResponse({
    type: ExportArtifactResponseDto,
    description: 'Bakong KHQR JSON batch export artifact',
  })
  @ApiResponse({ status: 403, type: ProblemDetailsDto })
  @ApiResponse({ status: 404, type: ProblemDetailsDto })
  exportBakongKhqr(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param('id') cycleId: string,
    @Body() dto: ExportStatutoryDto,
  ) {
    return this.payrollService.exportBakongKhqr(
      this.requireTenant(tenantId),
      cycleId,
      dto.periodMonth ?? '',
      this.requireUser(user).userId,
    );
  }
}
