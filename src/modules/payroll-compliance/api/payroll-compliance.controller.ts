import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  StreamableFile,
  UnauthorizedException,
} from '@nestjs/common';
import {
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
import { PayrollComplianceService } from '../services/payroll-compliance.service';
import {
  ApprovePayrollCycleDto,
  ApprovePayrollCycleResponseDto,
  CalculatePayrollCycleDto,
  CalculatePayrollCycleResponseDto,
  CreatePayGroupDto,
  CreatePayrollComponentDto,
  CreatePayrollCycleDto,
  ExportArtifactResponseDto,
  ExportBankFileDto,
  ExportGlJournalDto,
  ExportStatutoryDto,
  FormulaValidationResponseDto,
  PayGroupResponseDto,
  PayrollComponentResponseDto,
  PayrollCycleResponseDto,
  PayrollProblemDetailsDto,
  PayslipDetailResponseDto,
  PayslipExplainResponseDto,
  StatutoryParametersResponseDto,
  StatutoryPreviewDto,
  StatutoryPreviewResponseDto,
  ValidateFormulaAstDto,
} from './dto/payroll-compliance.dto';

@ApiTags('payroll-compliance')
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
  @ApiOkResponse({ type: StatutoryParametersResponseDto, description: 'Active statutory ruleset parameters (KH-MLVT-GDT-2026.1)' })
  @ApiResponse({ status: 401, type: PayrollProblemDetailsDto })
  @ApiResponse({ status: 403, type: PayrollProblemDetailsDto })
  getStatutoryParameters(): Record<string, unknown> {
    return this.payrollService.getStatutoryParameters();
  }

  @Get('pay-groups')
  @RequirePermission('payroll:cycles:read', 'TENANT')
  @ApiOperation({ summary: 'List tenant pay groups' })
  @ApiOkResponse({ type: [PayGroupResponseDto], description: 'List of configured pay groups' })
  @ApiResponse({ status: 401, type: PayrollProblemDetailsDto })
  @ApiResponse({ status: 403, type: PayrollProblemDetailsDto })
  listPayGroups(@CurrentTenant() tenantId: string | null) {
    return this.payrollService.listPayGroups(this.requireTenant(tenantId));
  }

  @Post('pay-groups')
  @RequirePermission('payroll:cycles:calculate', 'TENANT')
  @ApiOperation({ summary: 'Create a pay group for the current tenant' })
  @ApiCreatedResponse({ type: PayGroupResponseDto, description: 'Created pay group' })
  @ApiResponse({ status: 401, type: PayrollProblemDetailsDto })
  @ApiResponse({ status: 403, type: PayrollProblemDetailsDto })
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
  @ApiOkResponse({ type: [PayrollComponentResponseDto], description: 'List of dynamic payroll components' })
  @ApiResponse({ status: 401, type: PayrollProblemDetailsDto })
  @ApiResponse({ status: 403, type: PayrollProblemDetailsDto })
  listComponents(@CurrentTenant() tenantId: string | null) {
    return this.payrollService.listComponents(this.requireTenant(tenantId));
  }

  @Post('components')
  @RequirePermission('payroll:cycles:calculate', 'TENANT')
  @ApiOperation({ summary: 'Create a dynamic payroll component definition' })
  @ApiCreatedResponse({ type: PayrollComponentResponseDto, description: 'Created payroll component' })
  @ApiResponse({ status: 403, type: PayrollProblemDetailsDto })
  @ApiResponse({ status: 422, type: PayrollProblemDetailsDto, description: 'Invalid formula AST' })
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
  @ApiOperation({ summary: 'Validate a pure decimal.js AST formula DAG (depth<=8, nodes<=64, zero eval)' })
  @ApiOkResponse({ type: FormulaValidationResponseDto, description: 'Validation verdict with depth, node count, and variables' })
  @ApiResponse({ status: 403, type: PayrollProblemDetailsDto })
  validateFormula(@Body() dto: ValidateFormulaAstDto) {
    return this.payrollService.validateFormula(dto.ast);
  }

  @Get('cycles')
  @RequirePermission('payroll:cycles:read', 'TENANT')
  @ApiOperation({ summary: 'List payroll cycles for the current tenant' })
  @ApiOkResponse({ type: [PayrollCycleResponseDto], description: 'Payroll cycles ordered by periodMonth descending' })
  @ApiResponse({ status: 401, type: PayrollProblemDetailsDto })
  @ApiResponse({ status: 403, type: PayrollProblemDetailsDto })
  listCycles(@CurrentTenant() tenantId: string | null) {
    return this.payrollService.listCycles(this.requireTenant(tenantId));
  }

  @Post('cycles')
  @RequirePermission('payroll:cycles:calculate', 'TENANT')
  @ApiOperation({ summary: 'Create a new DRAFT payroll cycle for the current tenant' })
  @ApiCreatedResponse({ type: PayrollCycleResponseDto, description: 'Created DRAFT payroll cycle' })
  @ApiResponse({ status: 403, type: PayrollProblemDetailsDto })
  @ApiResponse({ status: 409, type: PayrollProblemDetailsDto, description: 'Duplicate periodMonth + cycleCode' })
  @ApiResponse({ status: 422, type: PayrollProblemDetailsDto, description: 'Missing FX rate or published snapshot' })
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
  @ApiResponse({ status: 403, type: PayrollProblemDetailsDto })
  @ApiResponse({ status: 404, type: PayrollProblemDetailsDto, description: 'Payroll cycle not found' })
  getCycleById(
    @CurrentTenant() tenantId: string | null,
    @Param('id') cycleId: string,
  ) {
    return this.payrollService.getCycleById(this.requireTenant(tenantId), cycleId);
  }

  @Post('preview')
  @RequirePermission('payroll:cycles:calculate', 'TENANT')
  @ApiOperation({ summary: 'Preview NSSF, GDT ToS/FBT, Prakas 443, and FDC 5% calculation' })
  @ApiCreatedResponse({ type: StatutoryPreviewResponseDto, description: 'Statutory payroll preview explanation' })
  @ApiResponse({ status: 403, type: PayrollProblemDetailsDto })
  previewCalculation(@Body() dto: StatutoryPreviewDto) {
    return this.payrollService.previewCalculation(dto);
  }

  @Post('cycles/calculate')
  @RequirePermission('payroll:cycles:calculate', 'TENANT')
  @ApiOperation({ summary: 'Execute Two-Phase Draft payroll calculation persisting Payslip, PayslipLineItem, and RuleExecutionTrace' })
  @ApiCreatedResponse({ type: CalculatePayrollCycleResponseDto, description: 'Payroll calculation completed' })
  @ApiResponse({ status: 403, type: PayrollProblemDetailsDto })
  @ApiResponse({ status: 409, type: PayrollProblemDetailsDto, description: 'Cycle is not in DRAFT or CALCULATED status' })
  @ApiResponse({ status: 422, type: PayrollProblemDetailsDto, description: 'Missing or non-positive NBC USD/KHR FX rate' })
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

  @Post('cycles/:id/approve')
  @RequirePermission('payroll:cycles:approve', 'TENANT')
  @ApiOperation({ summary: 'Approve and LOCK payroll cycle enforcing Four-Eyes SoD, WORM audit, and PDF queue dispatch' })
  @ApiParam({ name: 'id', description: 'Payroll cycle UUID' })
  @ApiCreatedResponse({ type: ApprovePayrollCycleResponseDto, description: 'Cycle approved and locked' })
  @ApiResponse({ status: 403, type: PayrollProblemDetailsDto, description: 'Four-Eyes Segregation of Duties violation' })
  @ApiResponse({ status: 404, type: PayrollProblemDetailsDto, description: 'Payroll cycle not found' })
  @ApiResponse({ status: 409, type: PayrollProblemDetailsDto, description: 'Invalid lifecycle transition to LOCKED' })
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
      dto.blockingErrors ?? [],
    );
  }

  @Get('cycles/:id/payslips')
  @RequirePermission('payroll:payslips:read', 'TENANT', 'Sensitive')
  @ApiOperation({ summary: 'List all payslips for a payroll cycle' })
  @ApiParam({ name: 'id', description: 'Payroll cycle UUID' })
  @ApiOkResponse({ type: [PayslipDetailResponseDto], description: 'Payslips belonging to the specified cycle' })
  @ApiResponse({ status: 403, type: PayrollProblemDetailsDto })
  listCyclePayslips(
    @CurrentTenant() tenantId: string | null,
    @Param('id') cycleId: string,
  ) {
    return this.payrollService.listCyclePayslips(this.requireTenant(tenantId), cycleId);
  }

  @Get('payslips/me')
  @RequirePermission('payroll:payslips:read', 'SELF', 'Sensitive')
  @ApiOperation({ summary: 'List payslips belonging to the authenticated employee' })
  @ApiOkResponse({ type: [PayslipDetailResponseDto], description: 'Authenticated employee payslips' })
  @ApiResponse({ status: 403, type: PayrollProblemDetailsDto })
  listMyPayslips(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
  ) {
    return this.payrollService.listMyPayslips(
      this.requireTenant(tenantId),
      this.requireUser(user).userId,
    );
  }

  @Get('payslips/:id/pdf')
  @RequirePermission('payroll:payslips:read', 'SELF', 'Sensitive')
  @ApiOperation({ summary: 'Render and stream Khmer-ready Typst payslip PDF (SELF ownership enforced)' })
  @ApiParam({ name: 'id', description: 'Composite payslip id "<cycleId>:<payslipSeq>"' })
  @ApiProduces('application/pdf')
  @ApiOkResponse({ schema: { type: 'string', format: 'binary' }, description: 'application/pdf binary stream' })
  @ApiResponse({ status: 403, type: PayrollProblemDetailsDto, description: 'SELF ownership violation' })
  @ApiResponse({ status: 404, type: PayrollProblemDetailsDto, description: 'Payslip not found' })
  async getPayslipPdf(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param('id') payslipId: string,
  ): Promise<StreamableFile> {
    const actor = this.requireUser(user);
    const rendered = await this.payrollService.renderPayslipPdf(
      this.requireTenant(tenantId),
      payslipId,
      { userId: actor.userId, roleKeys: actor.roleKeys },
    );
    return new StreamableFile(rendered.buffer, {
      type: rendered.contentType,
      disposition: `inline; filename="${rendered.filename}"`,
      length: rendered.byteLength,
    });
  }

  @Get('payslips/:id/explain')
  @RequirePermission('payroll:payslips:read', 'SELF', 'Sensitive')
  @ApiOperation({ summary: 'Get RuleExecutionTrace explanation and dynamic line items for a payslip (SELF ownership enforced)' })
  @ApiParam({ name: 'id', description: 'Composite payslip id "<cycleId>:<payslipSeq>"' })
  @ApiOkResponse({ type: PayslipExplainResponseDto, description: 'Explainability trace and line items' })
  @ApiResponse({ status: 403, type: PayrollProblemDetailsDto, description: 'SELF ownership violation' })
  @ApiResponse({ status: 404, type: PayrollProblemDetailsDto, description: 'Payslip not found' })
  getPayslipExplain(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param('id') payslipId: string,
  ) {
    const actor = this.requireUser(user);
    return this.payrollService.getPayslipExplain(
      this.requireTenant(tenantId),
      payslipId,
      { userId: actor.userId, roleKeys: actor.roleKeys },
    );
  }

  @Post('cycles/:id/exports/bank-csv')
  @RequirePermission('payroll:exports:read', 'TENANT', 'Sensitive')
  @ApiOperation({ summary: 'Generate bank transfer CSV artifact (ABA/ACLEDA/etc.) with SHA-256 checksum' })
  @ApiParam({ name: 'id', description: 'Payroll cycle UUID' })
  @ApiCreatedResponse({ type: ExportArtifactResponseDto, description: 'Bank CSV export artifact' })
  @ApiResponse({ status: 403, type: PayrollProblemDetailsDto })
  @ApiResponse({ status: 404, type: PayrollProblemDetailsDto })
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
  @ApiOperation({ summary: 'Generate balanced GL accounting journal export batch' })
  @ApiParam({ name: 'id', description: 'Payroll cycle UUID' })
  @ApiCreatedResponse({ type: ExportArtifactResponseDto, description: 'GL journal JSON export artifact' })
  @ApiResponse({ status: 403, type: PayrollProblemDetailsDto })
  @ApiResponse({ status: 404, type: PayrollProblemDetailsDto })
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
  @ApiOperation({ summary: 'Generate NSSF monthly portal CSV export artifact with SHA-256 checksum' })
  @ApiParam({ name: 'id', description: 'Payroll cycle UUID' })
  @ApiCreatedResponse({ type: ExportArtifactResponseDto, description: 'NSSF portal CSV export artifact' })
  @ApiResponse({ status: 403, type: PayrollProblemDetailsDto })
  @ApiResponse({ status: 404, type: PayrollProblemDetailsDto })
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
  @ApiOperation({ summary: 'Generate GDT e-Tax monthly ToS/FBT CSV export artifact with SHA-256 checksum' })
  @ApiParam({ name: 'id', description: 'Payroll cycle UUID' })
  @ApiCreatedResponse({ type: ExportArtifactResponseDto, description: 'GDT e-Tax CSV export artifact' })
  @ApiResponse({ status: 403, type: PayrollProblemDetailsDto })
  @ApiResponse({ status: 404, type: PayrollProblemDetailsDto })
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
  @ApiOperation({ summary: 'Generate Bakong KHQR EMVCo batch payload export with CRC-16 and SHA-256 checksum' })
  @ApiParam({ name: 'id', description: 'Payroll cycle UUID' })
  @ApiCreatedResponse({ type: ExportArtifactResponseDto, description: 'Bakong KHQR JSON batch export artifact' })
  @ApiResponse({ status: 403, type: PayrollProblemDetailsDto })
  @ApiResponse({ status: 404, type: PayrollProblemDetailsDto })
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
