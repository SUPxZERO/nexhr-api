import { Body, Controller, Get, Post } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { PayrollComplianceService } from '../services/payroll-compliance.service';
import {
  ApprovePayrollCycleDto,
  CalculatePayrollCycleDto,
  ExportBankFileDto,
  ExportGlJournalDto,
  StatutoryPreviewDto,
} from './dto/payroll-compliance.dto';

@ApiTags('payroll-compliance')
@Controller('payroll')
export class PayrollComplianceController {
  constructor(private readonly payrollService: PayrollComplianceService) {}

  @Get('statutory-parameters')
  @ApiOperation({ summary: 'Get active Cambodian statutory payroll constants (decimal.js)' })
  getStatutoryParameters(): Record<string, unknown> {
    return this.payrollService.getStatutoryParameters();
  }

  @Post('preview')
  @ApiOperation({ summary: 'Preview NSSF, GDT ToS/FBT, Prakas 443, and FDC 5% calculation' })
  previewCalculation(@Body() dto: StatutoryPreviewDto) {
    return this.payrollService.previewCalculation(dto);
  }

  @Post('cycles/calculate')
  @ApiOperation({ summary: 'Execute payroll cycle calculation against frozen statutory snapshot' })
  async calculateCycle(@Body() dto: CalculatePayrollCycleDto) {
    return this.payrollService.calculateCycle(dto);
  }

  @Post('cycles/approve')
  @ApiOperation({ summary: 'Approve reconciled payroll cycle enforcing Four-Eyes SoD' })
  approveCycle(@Body() dto: ApprovePayrollCycleDto) {
    return this.payrollService.approveCycle(
      dto.preparerId,
      dto.approverId,
      dto.blockingErrors ?? [],
    );
  }

  @Post('exports/bank-csv')
  @ApiOperation({ summary: 'Generate bank transfer CSV artifact with SHA-256 checksum' })
  async exportBankFile(@Body() dto: ExportBankFileDto) {
    return this.payrollService.exportBankFile(
      dto.tenantId,
      dto.cycleId,
      dto.periodMonth,
      dto.bankCode,
      dto.actorUserId,
    );
  }

  @Post('exports/gl-journal')
  @ApiOperation({ summary: 'Generate GL accounting journal summary export batch' })
  async exportGlJournal(@Body() dto: ExportGlJournalDto) {
    return this.payrollService.exportGlJournal(
      dto.tenantId,
      dto.cycleId,
      dto.periodMonth,
      dto.actorUserId,
    );
  }
}
