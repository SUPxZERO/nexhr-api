import { Module } from '@nestjs/common';
import { PayrollComplianceController } from './api/payroll-compliance.controller';
import { PAYROLL_REPOSITORY } from './data-access/interfaces/payroll.repository.interface';
import { PrismaPayrollRepository } from './data-access/prisma/prisma-payroll.repository';
import { PayrollComplianceService } from './services/payroll-compliance.service';
import { CambodianStatutoryEnginesService } from './services/sub-modules/cambodian-statutory-engines.service';
import { PayrollApprovalAdapterService } from './services/sub-modules/payroll-approval-adapter.service';
import { PayrollCycleTwoPhaseCommitService } from './services/sub-modules/payroll-cycle-two-phase-commit.service';
import { PayslipPdfDeliveryService } from './services/sub-modules/payslip-pdf-delivery.service';
import { StatutoryBankKhqrExportsService } from './services/sub-modules/statutory-bank-khqr-exports.service';
import { StatutoryInheritanceFormulaService } from './services/sub-modules/statutory-inheritance-formula.service';

@Module({
  controllers: [PayrollComplianceController],
  providers: [
    {
      provide: PAYROLL_REPOSITORY,
      useClass: PrismaPayrollRepository,
    },
    PayrollComplianceService,
    StatutoryInheritanceFormulaService,
    CambodianStatutoryEnginesService,
    PayrollCycleTwoPhaseCommitService,
    PayslipPdfDeliveryService,
    StatutoryBankKhqrExportsService,
    PayrollApprovalAdapterService,
  ],
  exports: [
    PayrollComplianceService,
    PayrollApprovalAdapterService,
    PAYROLL_REPOSITORY,
  ],
})
export class PayrollComplianceModule {}
