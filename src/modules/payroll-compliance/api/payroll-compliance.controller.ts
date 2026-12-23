import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  StreamableFile,
  UnauthorizedException,
} from '@nestjs/common';
import { ApiOperation, ApiParam, ApiResponse, ApiTags } from '@nestjs/swagger';
import {
  CurrentTenant,
  CurrentUser,
  type AuthenticatedUser,
} from '../../../common/decorators';
import { PayrollComplianceService } from '../services/payroll-compliance.service';
import {
  ApprovePayrollCycleDto,
  CalculatePayrollCycleDto,
  CreatePayGroupDto,
  CreatePayrollComponentDto,
  ExportBankFileDto,
  ExportGlJournalDto,
  StatutoryPreviewDto,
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
  @ApiOperation({ summary: 'Get active Cambodian statutory payroll constants (decimal.js)' })
  @ApiResponse({ status: 200, description: 'Active statutory ruleset parameters (KH-MLVT-GDT-2026.1)' })
  getStatutoryParameters(): Record<string, unknown> {
    return this.payrollService.getStatutoryParameters();
  }

  @Get('pay-groups')
  @ApiOperation({ summary: 'List tenant pay groups' })
  @ApiResponse({ status: 200, description: 'List of configured pay groups' })
  listPayGroups(@CurrentTenant() tenantId: string | null) {
    return this.payrollService.listPayGroups(this.requireTenant(tenantId));
  }

  @Post('pay-groups')
  @ApiOperation({ summary: 'Create a pay group for the current tenant' })
  @ApiResponse({ status: 201, description: 'Created pay group' })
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
  @ApiOperation({ summary: 'List tenant payroll component definitions' })
  @ApiResponse({ status: 200, description: 'List of dynamic payroll components' })
  listComponents(@CurrentTenant() tenantId: string | null) {
    return this.payrollService.listComponents(this.requireTenant(tenantId));
  }

  @Post('components')
  @ApiOperation({ summary: 'Create a dynamic payroll component definition' })
  @ApiResponse({ status: 201, description: 'Created payroll component' })
  @ApiResponse({ status: 422, description: 'Invalid formula AST' })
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
  @ApiOperation({ summary: 'Validate a pure decimal.js AST formula DAG (depth<=8, nodes<=64, zero eval)' })
  @ApiResponse({ status: 200, description: 'Validation verdict with depth, node count, and variables' })
  validateFormula(@Body() dto: ValidateFormulaAstDto) {
    return this.payrollService.validateFormula(dto.ast);
  }

  @Get('cycles')
  @ApiOperation({ summary: 'List payroll cycles for the current tenant' })
  @ApiResponse({ status: 200, description: 'Payroll cycles ordered by periodMonth descending' })
  listCycles(@CurrentTenant() tenantId: string | null) {
    return this.payrollService.listCycles(this.requireTenant(tenantId));
  }

  @Get('cycles/:id')
  @ApiOperation({ summary: 'Get a single payroll cycle by ID' })
  @ApiParam({ name: 'id', description: 'Payroll cycle UUID' })
  @ApiResponse({ status: 200, description: 'Payroll cycle summary' })
  @ApiResponse({ status: 404, description: 'Payroll cycle not found' })
  getCycleById(
    @CurrentTenant() tenantId: string | null,
    @Param('id') cycleId: string,
  ) {
    return this.payrollService.getCycleById(this.requireTenant(tenantId), cycleId);
  }

  @Post('preview')
  @ApiOperation({ summary: 'Preview NSSF, GDT ToS/FBT, Prakas 443, and FDC 5% calculation' })
  @ApiResponse({ status: 201, description: 'Statutory payroll preview explanation' })
  previewCalculation(@Body() dto: StatutoryPreviewDto) {
    return this.payrollService.previewCalculation(dto);
  }

  @Post('cycles/calculate')
  @ApiOperation({ summary: 'Execute Two-Phase Draft payroll calculation persisting Payslip, PayslipLineItem, and RuleExecutionTrace' })
  @ApiResponse({ status: 201, description: 'Payroll calculation completed' })
  @ApiResponse({ status: 422, description: 'Missing or non-positive NBC USD/KHR FX rate' })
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
  @ApiOperation({ summary: 'Approve and LOCK payroll cycle enforcing Four-Eyes SoD, WORM audit, and PDF queue dispatch' })
  @ApiParam({ name: 'id', description: 'Payroll cycle UUID' })
  @ApiResponse({ status: 201, description: 'Cycle approved and locked' })
  @ApiResponse({ status: 403, description: 'Four-Eyes Segregation of Duties violation' })
  @ApiResponse({ status: 404, description: 'Payroll cycle not found' })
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
  @ApiOperation({ summary: 'List all payslips for a payroll cycle' })
  @ApiParam({ name: 'id', description: 'Payroll cycle UUID' })
  @ApiResponse({ status: 200, description: 'Payslips belonging to the specified cycle' })
  listCyclePayslips(
    @CurrentTenant() tenantId: string | null,
    @Param('id') cycleId: string,
  ) {
    return this.payrollService.listCyclePayslips(this.requireTenant(tenantId), cycleId);
  }

  @Get('payslips/me')
  @ApiOperation({ summary: 'List payslips belonging to the authenticated employee' })
  @ApiResponse({ status: 200, description: 'Authenticated employee payslips' })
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
  @ApiOperation({ summary: 'Render and stream Khmer-ready Typst payslip PDF' })
  @ApiParam({ name: 'id', description: 'Composite payslip id "<cycleId>:<payslipSeq>"' })
  @ApiResponse({ status: 200, description: 'application/pdf binary stream' })
  @ApiResponse({ status: 404, description: 'Payslip not found' })
  async getPayslipPdf(
    @CurrentTenant() tenantId: string | null,
    @Param('id') payslipId: string,
  ): Promise<StreamableFile> {
    const rendered = await this.payrollService.renderPayslipPdf(
      this.requireTenant(tenantId),
      payslipId,
    );
    return new StreamableFile(rendered.buffer, {
      type: rendered.contentType,
      disposition: `inline; filename="${rendered.filename}"`,
      length: rendered.byteLength,
    });
  }

  @Get('payslips/:id/explain')
  @ApiOperation({ summary: 'Get RuleExecutionTrace explanation and dynamic line items for a payslip' })
  @ApiParam({ name: 'id', description: 'Composite payslip id "<cycleId>:<payslipSeq>"' })
  @ApiResponse({ status: 200, description: 'Explainability trace and line items' })
  @ApiResponse({ status: 404, description: 'Payslip not found' })
  getPayslipExplain(
    @CurrentTenant() tenantId: string | null,
    @Param('id') payslipId: string,
  ) {
    return this.payrollService.getPayslipExplain(this.requireTenant(tenantId), payslipId);
  }

  @Post('cycles/:id/exports/bank-csv')
  @ApiOperation({ summary: 'Generate bank transfer CSV artifact (ABA/ACLEDA/etc.) with SHA-256 checksum' })
  @ApiParam({ name: 'id', description: 'Payroll cycle UUID' })
  @ApiResponse({ status: 201, description: 'Bank CSV export artifact' })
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
  @ApiOperation({ summary: 'Generate balanced GL accounting journal export batch' })
  @ApiParam({ name: 'id', description: 'Payroll cycle UUID' })
  @ApiResponse({ status: 201, description: 'GL journal JSON export artifact' })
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
}
