import { Global, Module } from '@nestjs/common';
import { TypstPayslipService } from './typst-payslip.service';
import { TypstTemplateCompilerService } from './typst-template-compiler.service';

@Global()
@Module({
  providers: [TypstPayslipService, TypstTemplateCompilerService],
  exports: [TypstPayslipService, TypstTemplateCompilerService],
})
export class TypstCoreModule {}
