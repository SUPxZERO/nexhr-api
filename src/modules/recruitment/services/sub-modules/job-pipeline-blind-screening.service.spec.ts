import { describe, expect, it } from 'vitest';
import { JobPipelineBlindScreeningService } from './job-pipeline-blind-screening.service';

describe('JobPipelineBlindScreeningService — Hardened BR-22 Blind Screening', () => {
  const service = new JobPipelineBlindScreeningService();

  it('heuristically redacts English and Khmer top-header names even when candidateName is omitted and always returns all 9 counts', () => {
    const enCv = [
      'Sokha Chan',
      'Senior HR & Payroll Officer',
      'Summary: Experienced with Cambodia Labor Law and NSSF.',
      'Reference signature: Sokha Chan',
    ].join('\n');

    const enRes = service.scrubCandidatePii(enCv);
    expect(enRes.policyTag).toBe('BR-22');
    expect(enRes.scrubbedText).not.toContain('Sokha Chan');
    expect(enRes.scrubbedText).toContain('Senior HR & Payroll Officer');
    expect(enRes.scrubbedText).toContain('Cambodia Labor Law');
    expect(enRes.redactedCounts.names).toBeGreaterThanOrEqual(2);
    // All 9 core redaction counts MUST be explicitly present as numbers
    expect(enRes.redactedCounts).toMatchObject({
      emails: 0,
      phones: 0,
      nationalIds: 0,
      honorifics: 0,
      ageHints: 0,
      genders: 0,
      addresses: 0,
      photos: 0,
    });
    expect(typeof enRes.redactedCounts.names).toBe('number');

    const kmCv = [
      'ចាន់ ដារ៉ា',
      'មន្ត្រីធនធានមនុស្ស',
      'បទពិសោធន៍៖ ច្បាប់ការងារកម្ពុជា និង ប.ស.ស',
    ].join('\n');

    const kmRes = service.scrubCandidatePii(kmCv);
    expect(kmRes.scrubbedText).not.toContain('ចាន់ ដារ៉ា');
    expect(kmRes.scrubbedText).toContain('មន្ត្រីធនធានមនុស្ស');
    expect(kmRes.redactedCounts.names).toBeGreaterThanOrEqual(1);
  });

  it('redacts LinkedIn, GitHub, Telegram URLs & @handles while preserving scoped npm packages like @nestjs/common', () => {
    const raw = [
      'LinkedIn: https://www.linkedin.com/in/sokha-chan-hr/',
      'GitHub: github.com/sokhachan',
      'Telegram: https://t.me/sokha_hr or @sokha_payroll',
      'Stack: Built NestJS APIs using @nestjs/common and @prisma/client.',
    ].join('\n');

    const res = service.scrubCandidatePii(raw);
    expect(res.scrubbedText).not.toContain('linkedin.com/in/sokha-chan-hr');
    expect(res.scrubbedText).not.toContain('github.com/sokhachan');
    expect(res.scrubbedText).not.toContain('t.me/sokha_hr');
    expect(res.scrubbedText).not.toContain('@sokha_payroll');
    expect(res.scrubbedText).toContain('@nestjs/common');
    expect(res.scrubbedText).toContain('@prisma/client');
    expect(res.redactedCounts.socialHandles).toBeGreaterThanOrEqual(4);
  });

  it('redacts unlabeled Cambodian EN & KM Sangkat/Khan/Phnom Penh addresses without erasing company city mentions', () => {
    const raw = [
      '#12A, St. 271, Sangkat Boeung Tumpun, Khan Mean Chey, Phnom Penh',
      'សង្កាត់បឹងកេងកង១ ខណ្ឌបឹងកេងកង រាជធានីភ្នំពេញ',
      'Experience: Worked at JL Enterprise in Phnom Penh managing shift schedules.',
    ].join('\n');

    const res = service.scrubCandidatePii(raw);
    expect(res.scrubbedText).not.toContain('Sangkat Boeung Tumpun');
    expect(res.scrubbedText).not.toContain('Khan Mean Chey');
    expect(res.scrubbedText).not.toContain('សង្កាត់បឹងកេងកង១');
    // Work-experience mention of Phnom Penh (no Sangkat/Khan/Street) stays intact
    expect(res.scrubbedText).toContain('Worked at JL Enterprise in Phnom Penh');
    expect(res.redactedCounts.addresses).toBeGreaterThanOrEqual(2);
  });

  it('tightens PHONE_PATTERN to match Cambodian +855/0xx/Khmer phones without mangling dates, years, or serial IDs', () => {
    const raw = [
      'Mobile: +855 12 345 678 / 098-765-4321 / 012345678 / ០១២ ៣៤៥ ៦៧៨',
      'Period: 2020-2024, ISO 9001:2015, Cert: CERT-20240101, Ref: 123456789, Payroll: 4000000 KHR',
    ].join('\n');

    const res = service.scrubCandidatePii(raw);
    expect(res.scrubbedText).not.toContain('+855 12 345 678');
    expect(res.scrubbedText).not.toContain('098-765-4321');
    expect(res.scrubbedText).not.toContain('012345678');
    expect(res.scrubbedText).not.toContain('០១២ ៣៤៥ ៦៧៨');
    expect(res.redactedCounts.phones).toBe(4);

    // Non-phone numbers MUST NOT be mangled
    expect(res.scrubbedText).toContain('2020-2024');
    expect(res.scrubbedText).toContain('ISO 9001:2015');
    expect(res.scrubbedText).toContain('CERT-20240101');
    expect(res.scrubbedText).toContain('123456789');
    expect(res.scrubbedText).toContain('4000000 KHR');
  });
});
