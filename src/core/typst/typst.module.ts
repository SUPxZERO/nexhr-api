import { Global, Module } from '@nestjs/common';
import { TypstPayslipService } from './typst-payslip.service';

@Global()
@Module({
  providers: [TypstPayslipService],
  exports: [TypstPayslipService],
})
export class TypstModule {}
