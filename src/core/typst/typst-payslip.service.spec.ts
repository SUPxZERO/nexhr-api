import { describe, expect, it } from 'vitest';
import {
  TypstPayslipService,
  type PayslipRenderInput,
} from './typst-payslip.service';

const samplePayslip: PayslipRenderInput = {
  companyNameKh: 'សិប្បកម្ម ជេអិល',
  companyNameEn: 'JL Enterprise',
  employeeNameKh: 'សុខ ចាន់ថា',
  employeeNameEn: 'Sok Chantha',
  employeeCode: 'EMP-0042',
  department: 'Production',
  position: 'Line Supervisor',
  contractType: 'UDC',
  payPeriod: '2026-12',
  payDate: '2026-12-30',
  payslipSeq: 42,
  nbcFxRate: 4050,
  baseSalaryUsd: 400,
  dayOtHours: 8,
  dayOtPayUsd: 24,
  nightOtHours: 4,
  nightOtPayUsd: 16,
  allowancesUsd: 35,
  grossPayUsd: 475,
  grossPayKhr: 1923750,
  nssfHealthCareUsd: 10.4,
  nssfEmploymentInjuryUsd: 3.2,
  nssfPensionEmployeeUsd: 8,
  gdtTosUsd: 12.5,
  gdtTosKhr: 50625,
  prakas443FdcUsd: 0,
  totalDeductionsUsd: 20.5,
  totalDeductionsKhr: 83025,
  netPayUsd: 454.5,
  netPayKhr: 1840725,
};

describe('TypstPayslipService', () => {
  it('renders a valid PDF buffer with renderer flag', async () => {
    const service = new TypstPayslipService();
    const result = await service.renderPayslip(samplePayslip);

    expect(['typst', 'fallback-dev-pdf']).toContain(result.renderer);
    expect(result.contentType).toBe('application/pdf');
    expect(result.byteLength).toBe(result.buffer.byteLength);
    expect(result.byteLength).toBeGreaterThan(100);

    const text = result.buffer.toString('utf8');
    expect(text.startsWith('%PDF-')).toBe(true);
    expect(text.trimEnd().endsWith('%%EOF')).toBe(true);

    if (result.renderer === 'fallback-dev-pdf') {
      expect(text).toContain('fallback-dev-pdf');
      expect(text).toContain('22:00-05:00');
      expect(text).toContain('NET PAY: $454.50');
    }
  });
});
