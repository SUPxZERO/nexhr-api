import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import { inflateRawSync } from 'node:zlib';
import Decimal from 'decimal.js';
import { describe, expect, it, vi } from 'vitest';
import {
  XLSX_MIME_TYPE,
  inspectZipSafety,
  parseSpreadsheetUpload,
} from '../../../../common/utils/excel-workbook.util';
import type { R2StorageService } from '../../../../core/storage/r2-storage.service';
import type { PayslipDetailRecord } from '../../data-access/interfaces/payroll.repository.interface';
import {
  NSSF_HEALTH_EMPLOYER_CAP_KHR,
  STATUTORY_NIGHT_END_HOUR,
  STATUTORY_NIGHT_START_HOUR,
  STATUTORY_NIGHT_WINDOW_LABEL,
  clampDecimal,
  parseStrictIsoCalendarDate,
  parseStrictPeriodMonth,
  roundToNearest100Khr,
} from '../constants/cambodian-statutory.constants';
import { CambodianStatutoryEnginesService } from './cambodian-statutory-engines.service';
import {
  PayrollCycleTwoPhaseCommitService,
  type PayrollLifecycleStatus,
} from './payroll-cycle-two-phase-commit.service';
import {
  DEFAULT_MAX_BULK_ZIP_BYTES,
  MAX_BULK_ZIP_ENTRIES,
  PayslipPdfDeliveryService,
} from './payslip-pdf-delivery.service';
import {
  StatutoryBankKhqrExportsService,
  type CycleCsvExportRow,
  type ExportLineItem,
} from './statutory-bank-khqr-exports.service';
import {
  StatutoryInheritanceFormulaService,
  type FormulaNode,
} from './statutory-inheritance-formula.service';

interface ParsedZipEntry {
  filename: string;
  flags: number;
  method: number;
  crc32: number;
  compressedSize: number;
  uncompressedSize: number;
  data: Buffer;
}

/**
 * Independent PKWARE ZIP binary parser used to verify Local File Headers,
 * Central Directory entries, EOCD record, UTF-8 bit flag, DEFLATE/STORE
 * decompression, and IEEE 802.3 CRC-32 integrity.
 */
function parseAndVerifyZipArchive(
  zip: Buffer,
  crc32Fn: (buf: Buffer) => number,
): ParsedZipEntry[] {
  expect(zip.byteLength).toBeGreaterThanOrEqual(22);

  // Locate EOCD signature (PK\x05\x06) at end of archive (comment length = 0)
  const eocdOffset = zip.byteLength - 22;
  expect(zip.readUInt32LE(eocdOffset)).toBe(0x06054b50);
  const diskEntries = zip.readUInt16LE(eocdOffset + 8);
  const totalEntries = zip.readUInt16LE(eocdOffset + 10);
  const centralDirSize = zip.readUInt32LE(eocdOffset + 12);
  const centralDirOffset = zip.readUInt32LE(eocdOffset + 16);
  const commentLen = zip.readUInt16LE(eocdOffset + 20);

  expect(diskEntries).toBe(totalEntries);
  expect(commentLen).toBe(0);
  expect(centralDirOffset + centralDirSize).toBe(eocdOffset);

  const entries: ParsedZipEntry[] = [];
  let cdCursor = centralDirOffset;

  for (let i = 0; i < totalEntries; i += 1) {
    // Verify Central Directory File Header (PK\x01\x02)
    expect(zip.readUInt32LE(cdCursor)).toBe(0x02014b50);
    const cdFlags = zip.readUInt16LE(cdCursor + 8);
    const cdMethod = zip.readUInt16LE(cdCursor + 10);
    const cdCrc = zip.readUInt32LE(cdCursor + 16);
    const cdCompressedSize = zip.readUInt32LE(cdCursor + 20);
    const cdUncompressedSize = zip.readUInt32LE(cdCursor + 24);
    const cdNameLen = zip.readUInt16LE(cdCursor + 28);
    const cdExtraLen = zip.readUInt16LE(cdCursor + 30);
    const cdCommentLen = zip.readUInt16LE(cdCursor + 32);
    const localHeaderOffset = zip.readUInt32LE(cdCursor + 42);
    const cdFilename = zip.subarray(cdCursor + 46, cdCursor + 46 + cdNameLen).toString('utf8');

    // Verify matching Local File Header (PK\x03\x04)
    expect(zip.readUInt32LE(localHeaderOffset)).toBe(0x04034b50);
    const lhFlags = zip.readUInt16LE(localHeaderOffset + 6);
    const lhMethod = zip.readUInt16LE(localHeaderOffset + 8);
    const lhCrc = zip.readUInt32LE(localHeaderOffset + 14);
    const lhCompressedSize = zip.readUInt32LE(localHeaderOffset + 18);
    const lhUncompressedSize = zip.readUInt32LE(localHeaderOffset + 22);
    const lhNameLen = zip.readUInt16LE(localHeaderOffset + 26);
    const lhExtraLen = zip.readUInt16LE(localHeaderOffset + 28);
    const lhFilename = zip
      .subarray(localHeaderOffset + 30, localHeaderOffset + 30 + lhNameLen)
      .toString('utf8');

    expect(lhFlags).toBe(0x0800);
    expect(cdFlags).toBe(0x0800);
    expect(lhMethod).toBe(cdMethod);
    expect(lhCrc).toBe(cdCrc);
    expect(lhCompressedSize).toBe(cdCompressedSize);
    expect(lhUncompressedSize).toBe(cdUncompressedSize);
    expect(lhFilename).toBe(cdFilename);

    const payloadStart = localHeaderOffset + 30 + lhNameLen + lhExtraLen;
    const compressedSlice = zip.subarray(payloadStart, payloadStart + lhCompressedSize);
    const rawData =
      lhMethod === 8
        ? inflateRawSync(compressedSlice)
        : lhMethod === 0
          ? Buffer.from(compressedSlice)
          : (() => {
              throw new Error(`Unexpected ZIP compression method: ${lhMethod}`);
            })();

    expect(rawData.byteLength).toBe(lhUncompressedSize);
    expect(crc32Fn(rawData)).toBe(lhCrc);

    entries.push({
      filename: cdFilename,
      flags: cdFlags,
      method: cdMethod,
      crc32: cdCrc,
      compressedSize: cdCompressedSize,
      uncompressedSize: cdUncompressedSize,
      data: rawData,
    });

    cdCursor += 46 + cdNameLen + cdExtraLen + cdCommentLen;
  }

  expect(cdCursor).toBe(eocdOffset);
  return entries;
}

describe('Wave 5 Payroll Statutory Hardening Suite', () => {
  const inheritance = new StatutoryInheritanceFormulaService();
  const engine = new CambodianStatutoryEnginesService();
  const commitService = new PayrollCycleTwoPhaseCommitService();
  const exportsService = new StatutoryBankKhqrExportsService();
  const deliveryService = new PayslipPdfDeliveryService();

  describe('1. Statutory Constants, Decimal Precision & Strict Calendar Dates', () => {
    it('enforces statutory night window strictly 22:00-05:00 and exact Banker rounding without float drift', () => {
      expect(STATUTORY_NIGHT_START_HOUR).toBe(22);
      expect(STATUTORY_NIGHT_END_HOUR).toBe(5);
      expect(STATUTORY_NIGHT_WINDOW_LABEL).toBe('22:00-05:00');
      expect(NSSF_HEALTH_EMPLOYER_CAP_KHR.toFixed(0)).toBe('31200');

      // Banker's rounding (ROUND_HALF_EVEN) on exact 50 KHR midpoint ties
      expect(roundToNearest100Khr(new Decimal('150')).toFixed(0)).toBe('200');
      expect(roundToNearest100Khr(new Decimal('250')).toFixed(0)).toBe('200');
      expect(roundToNearest100Khr(new Decimal('350')).toFixed(0)).toBe('400');
      expect(roundToNearest100Khr(new Decimal('450')).toFixed(0)).toBe('400');

      // Rejects zero, negative, NaN, Infinity quantum (no silent fallback!)
      expect(() => roundToNearest100Khr(new Decimal('1000'), new Decimal('0'))).toThrow(RangeError);
      expect(() => roundToNearest100Khr(new Decimal('1000'), new Decimal('-100'))).toThrow(RangeError);
      expect(() => roundToNearest100Khr(new Decimal('NaN'))).toThrow(RangeError);
      expect(() => roundToNearest100Khr(new Decimal('Infinity'))).toThrow(RangeError);
      expect(() => clampDecimal(null as unknown as Decimal, new Decimal('0'), new Decimal('10'))).toThrow(
        RangeError,
      );
    });

    it('rejects out-of-range NSSF/GDT/Prakas443/FDC policy rates, inverted clamps, and invalid enums with 422', () => {
      const policy = inheritance.resolveEffectivePolicy(null, null, false);

      // Inverted clamp throws 422 UnprocessableEntityException (never 500 RangeError)
      expect(() =>
        engine.calculateNssf(new Decimal('1000000'), {
          ...policy,
          nssfRiskHealthMinKhr: new Decimal('1500000'),
          nssfRiskHealthMaxKhr: new Decimal('1200000'),
        }),
      ).toThrow(UnprocessableEntityException);

      // Rate > 100% rejected with 422
      expect(() =>
        engine.calculateNssf(new Decimal('1000000'), {
          ...policy,
          nssfHealthEmployerRate: new Decimal('1.5'),
        }),
      ).toThrow(UnprocessableEntityException);

      // Invalid residencyStatus rejected with 422
      expect(() =>
        engine.calculateGdtTosAndFbt(
          new Decimal('2000000'),
          new Decimal('24000'),
          0,
          'ALIEN' as 'RESIDENT',
          new Decimal('0'),
          true,
          policy,
        ),
      ).toThrow(UnprocessableEntityException);

      // Non-last unbounded GDT bracket rejected with 422
      expect(() =>
        engine.calculateGdtTosAndFbt(
          new Decimal('2000000'),
          new Decimal('0'),
          0,
          'RESIDENT',
          new Decimal('0'),
          true,
          {
            ...policy,
            gdtTosBrackets: [
              {
                minInclusiveKhr: new Decimal('0'),
                maxInclusiveKhr: null,
                rate: new Decimal('0'),
                deductionKhr: new Decimal('0'),
              },
              {
                minInclusiveKhr: new Decimal('1500001'),
                maxInclusiveKhr: null,
                rate: new Decimal('0.05'),
                deductionKhr: new Decimal('75000'),
              },
            ],
          },
        ),
      ).toThrow(UnprocessableEntityException);

      // Overlapping GDT brackets rejected with 422
      expect(() =>
        engine.calculateGdtTosAndFbt(
          new Decimal('2000000'),
          new Decimal('0'),
          0,
          'RESIDENT',
          new Decimal('0'),
          true,
          {
            ...policy,
            gdtTosBrackets: [
              {
                minInclusiveKhr: new Decimal('0'),
                maxInclusiveKhr: new Decimal('2000000'),
                rate: new Decimal('0'),
                deductionKhr: new Decimal('0'),
              },
              {
                minInclusiveKhr: new Decimal('1500000'),
                maxInclusiveKhr: null,
                rate: new Decimal('0.05'),
                deductionKhr: new Decimal('75000'),
              },
            ],
          },
        ),
      ).toThrow(UnprocessableEntityException);

      // Invalid contractType & rate > 1 on FDC severance rejected with 422
      expect(() =>
        engine.calculateFdcSeverance(
          'CONTRACTOR' as 'FDC',
          true,
          new Decimal('1000000'),
          new Decimal('1000000'),
          policy,
        ),
      ).toThrow(UnprocessableEntityException);
      expect(() =>
        engine.calculateFdcSeverance('FDC', true, new Decimal('1000000'), new Decimal('1000000'), {
          ...policy,
          fdcSeveranceRate: new Decimal('1.05'),
        }),
      ).toThrow(UnprocessableEntityException);

      // Zero rounding quantum on computeEmployeePayroll throws 422
      expect(() =>
        engine.computeEmployeePayroll(
          {
            employeeId: 'emp-1',
            contractType: 'UDC',
            residencyStatus: 'RESIDENT',
            dependentsCount: 0,
            enableSalaryTax: true,
            enableSeniority: false,
            baseSalaryKhr: new Decimal('1200000'),
            allowancesKhr: new Decimal('0'),
            overtimePayKhr: new Decimal('0'),
            bonusKhr: new Decimal('0'),
            fringeBenefitAmountKhr: new Decimal('0'),
            loanDeductionKhr: new Decimal('0'),
            advanceDeductionKhr: new Decimal('0'),
            workedDaysInSemester: 0,
            opening6mWageHistoryKhr: [],
            priorFdcGrossWagesTotalKhr: new Decimal('0'),
            currentFdcGrossWagesTotalKhr: new Decimal('0'),
            isSeniorityPayoutMonth: false,
            isFdcFinalSettlement: false,
            roundNetTo100Khr: true,
          },
          { ...policy, netRoundingQuantumKhr: new Decimal('0') },
        ),
      ).toThrow(UnprocessableEntityException);
    });

    it('strictly validates calendar dates (blocking Feb 29/31 overflow) and guards proration division-by-zero', () => {
      // Leap year vs non-leap year
      expect(parseStrictIsoCalendarDate('2024-02-29').day).toBe(29);
      expect(parseStrictIsoCalendarDate('2028-02-29').day).toBe(29);
      expect(() => parseStrictIsoCalendarDate('2026-02-29')).toThrow(RangeError);
      expect(() => parseStrictIsoCalendarDate('2026-02-31')).toThrow(RangeError);
      expect(() => parseStrictIsoCalendarDate('2026-04-31')).toThrow(RangeError);
      expect(() => parseStrictIsoCalendarDate('2026-13-01')).toThrow(RangeError);
      expect(() => parseStrictIsoCalendarDate('2026-00-10')).toThrow(RangeError);

      expect(parseStrictPeriodMonth('2024-02').calendarDays).toBe(29);
      expect(parseStrictPeriodMonth('2026-02').calendarDays).toBe(28);
      expect(() => parseStrictPeriodMonth('2026-13')).toThrow(RangeError);
      expect(() => parseStrictPeriodMonth('2026-00')).toThrow(RangeError);

      // Engine proration calendar validator
      const prorationCal = engine.validatePeriodAndProrationDates(
        '2026-12-01',
        '2026-12-31',
        '2026-12-01',
        '2026-12-15',
      );
      expect(prorationCal.calendarDaysInPeriod).toBe(31);
      expect(prorationCal.activeCalendarDays).toBe(15);
      expect(prorationCal.activeWorkingDays).toBe(13); // Dec 6 & Dec 13 are Sundays

      expect(() =>
        engine.validatePeriodAndProrationDates('2026-02-01', '2026-02-29'),
      ).toThrow(UnprocessableEntityException);
      expect(() =>
        engine.validatePeriodAndProrationDates('2026-12-31', '2026-12-01'),
      ).toThrow(UnprocessableEntityException);
      expect(() =>
        engine.validatePeriodAndProrationDates(
          '2026-12-01',
          '2026-12-31',
          '2026-12-20',
          '2026-12-10',
        ),
      ).toThrow(UnprocessableEntityException);

      // Decimal proration + div-by-zero / negative / NaN guards
      const proRata = engine.calculateProratedSalary(new Decimal('1300000'), 13, 26);
      expect(proRata.prorationFactor.toFixed(2)).toBe('0.50');
      expect(proRata.proratedSalaryKhr.toFixed(0)).toBe('650000');

      expect(() => engine.calculateProratedSalary(new Decimal('1300000'), 13, 0)).toThrow(
        UnprocessableEntityException,
      );
      expect(() => engine.calculateProratedSalary(new Decimal('1300000'), 13, -26)).toThrow(
        UnprocessableEntityException,
      );
      expect(() => engine.calculateProratedSalary(new Decimal('-1'), 13, 26)).toThrow(
        UnprocessableEntityException,
      );
      expect(() => engine.calculateProratedSalary(new Decimal('1300000'), Number.NaN, 26)).toThrow(
        UnprocessableEntityException,
      );
    });
  });

  describe('2. 2PC Lifecycle FSM & Case-Insensitive Four-Eyes SoD (PAY-01)', () => {
    it('enforces strict FSM transitions, rejects mutating APPROVED/LOCKED/PAID cycles, and resists prototype key lookups', () => {
      // Valid lifecycle paths
      expect(() => commitService.assertValidTransition('DRAFT', 'CALCULATED')).not.toThrow();
      expect(() => commitService.assertValidTransition('CALCULATED', 'RECONCILED')).not.toThrow();
      expect(() => commitService.assertValidTransition('CALCULATED', 'APPROVED')).not.toThrow();
      expect(() => commitService.assertValidTransition('RECONCILED', 'LOCKED')).not.toThrow();
      expect(() => commitService.assertValidTransition('APPROVED', 'LOCKED')).not.toThrow();
      expect(() => commitService.assertValidTransition('LOCKED', 'PAID')).not.toThrow();

      // Illegal skips & backward mutations from immutable states
      const forbiddenTransitions: Array<[PayrollLifecycleStatus, PayrollLifecycleStatus]> = [
        ['DRAFT', 'APPROVED'],
        ['DRAFT', 'LOCKED'],
        ['DRAFT', 'PAID'],
        ['CALCULATED', 'PAID'],
        ['APPROVED', 'DRAFT'],
        ['APPROVED', 'CALCULATED'],
        ['LOCKED', 'DRAFT'],
        ['LOCKED', 'CALCULATED'],
        ['LOCKED', 'LOCKED'],
        ['LOCKED', 'VOIDED'],
        ['PAID', 'DRAFT'],
        ['PAID', 'CALCULATED'],
        ['PAID', 'LOCKED'],
        ['PAID', 'VOIDED'],
        ['VOIDED', 'DRAFT'],
      ];
      for (const [from, to] of forbiddenTransitions) {
        expect(() => commitService.assertValidTransition(from, to), `${from}->${to}`).toThrow(
          ConflictException,
        );
      }

      // Prototype-key safety (must throw ConflictException, NEVER TypeError!)
      expect(() =>
        commitService.assertValidTransition('toString' as PayrollLifecycleStatus, 'PAID'),
      ).toThrow(ConflictException);
      expect(() =>
        commitService.assertValidTransition('__proto__' as PayrollLifecycleStatus, 'LOCKED'),
      ).toThrow(ConflictException);

      // Mutability guard for calculation
      expect(() => commitService.assertMutableForCalculation('DRAFT')).not.toThrow();
      expect(() => commitService.assertMutableForCalculation('CALCULATED')).not.toThrow();
      for (const immutable of ['RECONCILED', 'APPROVED', 'LOCKED', 'PAID', 'VOIDED'] as const) {
        expect(() => commitService.assertMutableForCalculation(immutable), immutable).toThrow(
          ConflictException,
        );
      }
    });

    it('enforces case-insensitive & whitespace-normalized Four-Eyes SoD on BOTH approve and markPaid (PAY-01)', () => {
      const preparerLower = 'a1b2c3d4-1111-4222-8333-444455556666';
      const preparerUpper = 'A1B2C3D4-1111-4222-8333-444455556666';
      const preparerPadded = `  ${preparerUpper}  `;
      const secondOfficer = 'f9e8d7c6-1111-4222-8333-444455556666';

      // APPROVE SoD violations (exact, mixed-case, whitespace-padded)
      for (const sameActor of [preparerLower, preparerUpper, preparerPadded]) {
        try {
          commitService.assertFourEyesSod(preparerLower, sameActor, 'APPROVE');
          expect.fail('Expected ForbiddenException for approve SoD violation');
        } catch (err) {
          expect(err).toBeInstanceOf(ForbiddenException);
          const body = (err as ForbiddenException).getResponse() as Record<string, unknown>;
          expect(body.code).toBe('PAYROLL_FOUR_EYES_SOD_VIOLATION');
          expect(body.action).toBe('APPROVE');
        }
      }

      // MARK_PAID SoD violations (PAY-01 fix!)
      for (const sameActor of [preparerLower, preparerUpper, preparerPadded]) {
        try {
          commitService.assertMarkPaidFourEyesSod(preparerLower, sameActor);
          expect.fail('Expected ForbiddenException for markPaid SoD violation');
        } catch (err) {
          expect(err).toBeInstanceOf(ForbiddenException);
          const body = (err as ForbiddenException).getResponse() as Record<string, unknown>;
          expect(body.code).toBe('PAYROLL_FOUR_EYES_SOD_VIOLATION');
          expect(body.action).toBe('MARK_PAID');
        }
      }

      // Whitespace-only actor IDs rejected with 400
      expect(() => commitService.assertFourEyesSod('   ', secondOfficer)).toThrow(
        BadRequestException,
      );
      expect(() => commitService.assertMarkPaidFourEyesSod(preparerLower, '   ')).toThrow(
        BadRequestException,
      );

      // Distinct second officer passes both checks
      expect(() => commitService.assertFourEyesSod(preparerLower, secondOfficer)).not.toThrow();
      expect(() =>
        commitService.assertMarkPaidFourEyesSod(preparerLower, secondOfficer),
      ).not.toThrow();
    });

    it('guards evaluateVariance against NaN/negative totals and zero previous total division', () => {
      expect(() =>
        commitService.evaluateVariance(new Decimal('NaN'), null),
      ).toThrow(UnprocessableEntityException);
      expect(() =>
        commitService.evaluateVariance(new Decimal('-100'), null),
      ).toThrow(UnprocessableEntityException);
      expect(() =>
        commitService.evaluateVariance(new Decimal('1000000'), {
          cycleId: 'prev-1',
          periodMonth: '2026-11',
          cycleCode: 'MAIN',
          totalDisbursement: 'not-a-number',
          payslipCount: 1,
          totalGdtTosTax: '0',
          totalSeniorityIndemnity: '0',
          totalFdcSeverance: '0',
        }),
      ).toThrow(UnprocessableEntityException);

      // Zero previous total does not divide by zero
      const zeroPrev = commitService.evaluateVariance(new Decimal('1000000'), {
        cycleId: 'prev-0',
        periodMonth: '2026-11',
        cycleCode: 'MAIN',
        totalDisbursement: '0',
        payslipCount: 0,
        totalGdtTosTax: '0',
        totalSeniorityIndemnity: '0',
        totalFdcSeverance: '0',
      });
      expect(zeroPrev.varianceRatio).toBe('0.0000');
      expect(zeroPrev.flaggedAnomaly).toBe(false);
    });
  });

  describe('3. Statutory Inheritance & Pure Decimal AST Security Hardening', () => {
    it('blocks prototype pollution keys in AST nodes, override payloads, and case-insensitive DAG codes', () => {
      // Raw JSON with own __proto__ key on AST node
      const pollutedAst = JSON.parse(
        '{"op":"CONST","value":"100","__proto__":{"isAdmin":true}}',
      ) as FormulaNode;
      expect(inheritance.validateFormulaAst(pollutedAst).valid).toBe(false);
      expect(() => inheritance.evaluateFormulaAst(pollutedAst, {})).toThrow(
        /forbidden prototype key/,
      );

      // Override payload with own __proto__ key
      const pollutedOverride = JSON.parse(
        '{"overrideReason":"test","__proto__":{"polluted":true}}',
      ) as Record<string, unknown>;
      expect(() =>
        inheritance.resolveEffectivePolicy('snap-p', 'CUSTOM', true, pollutedOverride),
      ).toThrow(UnprocessableEntityException);

      // Case-insensitive forbidden component codes in Kahn DAG (previously bypassed by .toUpperCase()!)
      expect(
        inheritance.validateAndSortComponentsDag([{ code: '__proto__', dependsOnCodes: [] }]).valid,
      ).toBe(false);
      expect(
        inheritance.validateAndSortComponentsDag([{ code: 'constructor', dependsOnCodes: [] }])
          .valid,
      ).toBe(false);
      expect(
        inheritance.validateAndSortComponentsDag([{ code: 'PROTOTYPE', dependsOnCodes: [] }]).valid,
      ).toBe(false);

      // Duplicate dependsOnCodes deduplicated cleanly without corrupting DAG sort
      const dedupDag = inheritance.validateAndSortComponentsDag([
        { code: 'BASE_ALLOW', dependsOnCodes: [] },
        { code: 'BONUS', dependsOnCodes: ['BASE_ALLOW', 'BASE_ALLOW'] },
      ]);
      expect(dedupDag.valid).toBe(true);
      expect(dedupDag.sorted.map((c) => c.code)).toEqual(['BASE_ALLOW', 'BONUS']);
    });

    it('blocks exponent bombs (OOM DoS) and cyclic JS object graphs in formula AST', () => {
      // Exponent bomb in CONST literal (> 1e18)
      expect(inheritance.validateFormulaAst({ op: 'CONST', value: '1e999999999' }).valid).toBe(
        false,
      );
      expect(inheritance.validateFormulaAst({ op: 'CONST', value: '1e19' }).valid).toBe(false);
      expect(() =>
        inheritance.evaluateFormulaAst({ op: 'CONST', value: '1e100000' }, {}),
      ).toThrow(/magnitude bounds/);

      // Multiplication / division overflow beyond 1e18
      expect(() =>
        inheritance.evaluateFormulaAst(
          {
            op: 'MUL',
            args: [
              { op: 'CONST', value: '1e12' },
              { op: 'CONST', value: '1e12' },
            ],
          },
          {},
        ),
      ).toThrow(/magnitude bounds/);

      expect(() =>
        inheritance.evaluateFormulaAst(
          {
            op: 'DIV',
            args: [
              { op: 'CONST', value: '1e15' },
              { op: 'CONST', value: '1e-10' },
            ],
          },
          {},
        ),
      ).toThrow(/magnitude bounds/);

      // Cyclic JS AST object reference
      const cyclic: FormulaNode = { op: 'ADD', args: [] };
      cyclic.args!.push(cyclic);
      expect(inheritance.validateFormulaAst(cyclic).valid).toBe(false);
      expect(() => inheritance.evaluateFormulaAst(cyclic, {})).toThrow(/cyclic object reference/);
    });
  });

  describe('4. Statutory Exports, CWE-1236 Leading-Whitespace Neutralization & Perspective 2 CSVs', () => {
    it('neutralizes leading-whitespace CWE-1236 payloads, prepends UTF-8 BOM, sanitizes filenames, and reconciles exact KHR totals across all statutory exports', () => {
      const whitespaceEvilItem: ExportLineItem = {
        employeeCode: ' =1+1',
        fullNameEn: '  +HYPERLINK("http://evil.example","click")',
        fullNameKh: '\n-SUM(A1:A9) សុខ ដារ៉ា',
        nssfId: ' \t@NSSF-001',
        bankCode: 'ABA',
        bankAccountMasked: '****1234',
        bankAccountNumber: '001234567',
        grossPayKhr: '2000000.4',
        nssfEmployeeKhr: '24000.4',
        nssfEmployerKhr: '64800.4',
        gdtTosTaxKhr: '100000.4',
        fbtEmployerTaxKhr: '50000.4',
        netPayRoundedKhr: '1800000',
      };

      // Bank CSV: UTF-8 BOM, leading-whitespace neutralized, sanitized path-traversal filename
      const bank = exportsService.buildBankCsvExport(
        '../../etc/passwd',
        '2026-12\r\nX-Evil: 1',
        'ABA',
        [whitespaceEvilItem],
      );
      expect(bank.content.startsWith('\uFEFF')).toBe(true);
      expect(bank.filename).not.toContain('..');
      expect(bank.filename).not.toContain('/');
      expect(bank.filename).not.toContain('\r');
      expect(bank.filename).not.toContain('\n');
      expect(bank.content).toContain("' =1+1");
      expect(bank.content).toContain("'  +HYPERLINK");

      // NSSF Portal CSV: exact 0 KHR reconciliation (24000 + 64800 = 88800, NOT 88801 from unrounded 24000.4 + 64800.4!)
      const nssf = exportsService.buildNssfPortalCsv('cycle-12345678', '2026-12', [
        whitespaceEvilItem,
      ]);
      expect(nssf.content.startsWith('\uFEFF')).toBe(true);
      expect(nssf.totalAmountKhr).toBe('88800');
      expect(nssf.content).toContain("' \t@NSSF-001");
      expect(nssf.content).toContain("'\n-SUM(A1:A9) សុខ ដារ៉ា");

      // GDT e-Tax CSV: exact 0 KHR reconciliation (100000 + 50000 = 150000, NOT 150001!)
      const gdt = exportsService.buildGdtEtaxCsv('cycle-12345678', '2026-12', [whitespaceEvilItem]);
      expect(gdt.content.startsWith('\uFEFF')).toBe(true);
      expect(gdt.totalAmountKhr).toBe('150000');
      expect(gdt.content).toContain("' =1+1");

      // Rejects negative / NaN amounts in exports with 422
      expect(() =>
        exportsService.buildBankCsvExport('cycle-1', '2026-12', 'ABA', [
          { ...whitespaceEvilItem, netPayRoundedKhr: '-5000' },
        ]),
      ).toThrow(UnprocessableEntityException);
      expect(() =>
        exportsService.buildNssfPortalCsv('cycle-1', '2026-12', [
          { ...whitespaceEvilItem, nssfEmployeeKhr: 'NaN' },
        ]),
      ).toThrow(UnprocessableEntityException);
      expect(() =>
        exportsService.buildBakongKhqrBatch('cycle-1', '2026-12', [
          { ...whitespaceEvilItem, netPayRoundedKhr: '-100' },
        ]),
      ).toThrow(UnprocessableEntityException);
    });

    it('builds Perspective 2 Cycles CSV with exact headers, UTF-8 BOM, CWE-1236 safety, and zero 4050 FX fallback', () => {
      const cycles: CycleCsvExportRow[] = [
        {
          cycleId: '11111111-1111-4111-8111-111111111111',
          periodLabel: '2026-12 (MAIN)',
          payGroupName: ' =HQ Staff ទីស្នាក់ការ',
          status: 'PAID',
          employeeCount: 30,
          totalGrossKhr: '121500000',
          totalNetKhr: '118390525',
          totalTaxKhr: '6250000',
          totalNssfKhr: '2664000',
          fxRate: '4050.00',
          createdAt: new Date('2026-12-01T00:00:00.000Z'),
          approvedAt: new Date('2026-12-25T08:00:00.000Z'),
          paidAt: new Date('2026-12-28T09:30:00.000Z'),
        },
      ];

      const artifact = exportsService.buildCyclesCsvExport(cycles);
      expect(artifact.filename).toBe('nexhr-payroll-cycles.csv');
      expect(artifact.mimeType).toBe('text/csv; charset=utf-8');
      expect(artifact.recordCount).toBe(1);
      expect(artifact.sha256Checksum).toHaveLength(64);
      expect(artifact.content.startsWith('\uFEFF')).toBe(true);

      const lines = artifact.content.slice(1).split('\r\n');
      expect(lines[0]).toBe(
        'cycleId,periodLabel,payGroupName,status,employeeCount,totalGrossUsd,totalNetUsd,totalTaxKhr,totalNssfKhr,fxRate,createdAt,approvedAt,paidAt',
      );
      expect(lines[1]).toContain("' =HQ Staff ទីស្នាក់ការ");
      // 121,500,000 / 4050 = 30000.00; 118,390,525 / 4050 = 29232.228395... -> 29232.23
      expect(lines[1]).toContain(',30,30000.00,29232.23,6250000,2664000,4050.00,');

      // Missing FX rate when KHR -> USD conversion is needed MUST fail closed 422 (zero 4050 fallback!)
      expect(() =>
        exportsService.buildCyclesCsvExport([
          {
            cycleId: '22222222-2222-4222-8222-222222222222',
            periodLabel: '2026-12',
            status: 'DRAFT',
            employeeCount: 1,
            totalNetKhr: '4050000',
            fxRate: null,
          },
        ]),
      ).toThrow(UnprocessableEntityException);
    });

    it('builds Perspective 2 Payslip Register CSV with exact decimal.js totals row, UTF-8 BOM, and CWE-1236 safety', () => {
      const cycle = {
        cycleId: '33333333-3333-4333-8333-333333333333',
        periodMonth: '2026-12',
        cycleCode: 'MAIN',
        nbcUsdKhrRate: '4050.00',
        cycleStatus: 'LOCKED',
      };

      const makeSlip = (
        seq: number,
        code: string,
        nameEn: string,
        nameKh: string,
        gross: string,
        tos: string,
        netExact: string,
        netRounded: string,
      ): PayslipDetailRecord => ({
        payslipId: `${cycle.cycleId}:${seq}`,
        cycleId: cycle.cycleId,
        payslipSeq: seq,
        tenantId: 'tenant-1',
        companyNameEn: 'JL Enterprise',
        companyNameKh: 'សិប្បកម្ម ជេអិល',
        employeeId: `emp-${seq}`,
        employeeUserId: `user-${seq}`,
        employeeCode: code,
        fullNameEn: nameEn,
        fullNameKh: nameKh,
        departmentName: 'Production',
        positionTitle: 'Operator',
        contractType: 'UDC',
        nssfId: `NSSF-00${seq}`,
        bankCode: 'ABA',
        bankAccountMasked: '****1234',
        periodMonth: '2026-12',
        nbcUsdKhrRate: '4050.00',
        currency: 'KHR',
        grossPayKhr: gross,
        nssfContributions: {
          riskEmployerKhr: '9600',
          healthEmployerKhr: '31200',
          healthEmployeeKhr: '0',
          pensionEmployeeKhr: '24000',
          pensionEmployerKhr: '24000',
        },
        gdtTosTax: tos,
        fbtEmployerTax: '10000',
        seniorityIndemnity: '150000',
        fdcSeverance: '0',
        loanDeduction: '50000',
        advanceDeduction: '25000',
        netPay: netExact,
        netPayRoundedKhr: netRounded,
        snapshotSetHash: 'a'.repeat(64),
        status: 'LOCKED',
        pdfObjectKey: null,
        isReversed: false,
        createdAt: new Date('2026-12-25T00:00:00Z'),
        lineItems: [],
      });

      const payslips = [
        makeSlip(1, 'JL-001', ' =Sok Dara', 'សុខ ដារ៉ា', '2000000', '25000', '2026000.00', '2026000'),
        makeSlip(2, 'JL-002', 'Chan Vanna', ' +ចាន់ វណ្ណា', '3000000', '125000', '2926000.00', '2926000'),
      ];

      const reg = exportsService.buildPayslipRegisterCsvExport(cycle, payslips);
      expect(reg.content.startsWith('\uFEFF')).toBe(true);
      expect(reg.filename).toBe('payslip-register-2026-12-MAIN-33333333.csv');
      expect(reg.recordCount).toBe(2);
      expect(reg.totals.grossPayKhr).toBe('5000000');
      expect(reg.totals.seniorityIndemnityKhr).toBe('300000');
      expect(reg.totals.nssfEmployeeKhr).toBe('48000');
      expect(reg.totals.nssfEmployerKhr).toBe('129600');
      expect(reg.totals.gdtTosTaxKhr).toBe('150000');
      expect(reg.totals.fbtEmployerTaxKhr).toBe('20000');
      expect(reg.totals.loanDeductionKhr).toBe('100000');
      expect(reg.totals.advanceDeductionKhr).toBe('50000');
      expect(reg.totals.netPayRoundedKhr).toBe('4952000');
      // 4,952,000 / 4050 = 1222.716049... -> 1222.72
      expect(reg.totals.netPayUsd).toBe('1222.72');

      const lines = reg.content.slice(1).split('\r\n');
      expect(lines).toHaveLength(4); // header + 2 rows + TOTAL row
      expect(lines[1]).toContain("' =Sok Dara");
      expect(lines[2]).toContain("' +ចាន់ វណ្ណា");
      expect(lines[3].startsWith('TOTAL,')).toBe(true);
      expect(lines[3]).toContain(',5000000,300000,0,48000,129600,150000,20000,100000,50000,4952000.00,4952000,1222.72');

      // Missing/zero FX rate rejected (ZERO 4050 fallback!)
      expect(() =>
        exportsService.buildPayslipRegisterCsvExport({ ...cycle, nbcUsdKhrRate: '0' }, payslips),
      ).toThrow(UnprocessableEntityException);
      expect(() =>
        exportsService.buildPayslipRegisterCsvExport({ ...cycle, nbcUsdKhrRate: '' }, payslips),
      ).toThrow(UnprocessableEntityException);
    });
  });

  describe('5. Bulk Payslip ZIP Archive Builder & Delivery Security', () => {
    it('computes standard IEEE 802.3 CRC-32 test vector (123456789 -> 0xCBF43926)', () => {
      expect(deliveryService.computeCrc32(Buffer.from('123456789', 'ascii'))).toBe(0xcbf43926);
    });

    it('builds spec-compliant DEFLATE/STORE ZIP archives with UTF-8 flag 0x0800, valid CRC-32, sanitized Zip Slip names, and case-insensitive dedup', () => {
      const pdf1 = Buffer.from(
        '%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n' + 'A'.repeat(2048) + '\n%%EOF\n',
        'utf8',
      );
      const pdf2 = Buffer.from('%PDF-1.4\n%tiny\n%%EOF\n', 'utf8');
      const pdf3 = Buffer.from(
        '%PDF-1.4\n%KHMER-SLIP ' + 'សុខ ដារ៉ា '.repeat(80) + '\n%%EOF\n',
        'utf8',
      );

      const zip = deliveryService.buildBulkPayslipZipBuffer(
        [
          { filename: '../../etc/passwd/Payslip-JL-001.pdf', pdfBuffer: pdf1 },
          { filename: '..\\..\\etc\\passwd\\payslip-jl-001.pdf', pdfBuffer: pdf2 },
          { filename: 'payslip-សុខ-ដារ៉ា-2026-12.pdf', pdfBuffer: pdf3 },
        ],
        { modifiedAt: new Date('2026-12-28T10:15:30.000Z') },
      );

      const parsed = parseAndVerifyZipArchive(zip, (b) => deliveryService.computeCrc32(b));
      expect(parsed).toHaveLength(3);

      // No Zip Slip path separators or traversal sequences survive
      for (const entry of parsed) {
        expect(entry.filename).not.toContain('/');
        expect(entry.filename).not.toContain('\\');
        expect(entry.filename).not.toContain('..');
        expect(entry.filename.endsWith('.pdf')).toBe(true);
        expect(entry.flags).toBe(0x0800);
      }

      // Case-insensitive deduplication produces distinct names
      expect(parsed[0].filename.toLowerCase()).not.toBe(parsed[1].filename.toLowerCase());
      expect(parsed[1].filename).toMatch(/-2\.pdf$/);

      // Khmer UTF-8 filename preserved cleanly
      expect(parsed[2].filename).toBe('payslip-សុខ-ដារ៉ា-2026-12.pdf');

      // Compressible PDF uses DEFLATE (method 8); bit-for-bit restoration verified
      expect(parsed[0].method).toBe(8);
      expect(parsed[0].compressedSize).toBeLessThan(parsed[0].uncompressedSize);
      expect(parsed[0].data.equals(pdf1)).toBe(true);
      expect(parsed[1].data.equals(pdf2)).toBe(true);
      expect(parsed[2].data.equals(pdf3)).toBe(true);

      // Explicit STORE mode produces method 0
      const storeZip = deliveryService.buildBulkPayslipZipBuffer(
        [{ filename: 'stored.pdf', pdfBuffer: pdf1 }],
        { compression: 'STORE' },
      );
      const storeParsed = parseAndVerifyZipArchive(storeZip, (b) => deliveryService.computeCrc32(b));
      expect(storeParsed[0].method).toBe(0);
      expect(storeParsed[0].data.equals(pdf1)).toBe(true);
    });

    it('enforces ZIP size bounds, entry count caps, non-empty PDF validation, and tenant prefix isolation', async () => {
      expect(DEFAULT_MAX_BULK_ZIP_BYTES).toBe(50 * 1024 * 1024);

      expect(() => deliveryService.buildBulkPayslipZipBuffer([])).toThrow(BadRequestException);
      expect(() =>
        deliveryService.buildBulkPayslipZipBuffer([
          { filename: 'empty.pdf', pdfBuffer: Buffer.alloc(0) },
        ]),
      ).toThrow(BadRequestException);

      // Size cap enforced
      expect(() =>
        deliveryService.buildBulkPayslipZipBuffer(
          [{ filename: 'large.pdf', pdfBuffer: Buffer.alloc(2048, 0x41) }],
          { maxTotalBytes: 1024 },
        ),
      ).toThrow(BadRequestException);

      // Entry count cap (> 500) enforced
      const tooMany = Array.from({ length: MAX_BULK_ZIP_ENTRIES + 1 }, (_, i) => ({
        filename: `p-${i}.pdf`,
        pdfBuffer: Buffer.from('%PDF-1.4\n%%EOF\n'),
      }));
      expect(() => deliveryService.buildBulkPayslipZipBuffer(tooMany)).toThrow(BadRequestException);

      // Render job path traversal rejected
      expect(() => deliveryService.buildRenderJob('../evil', 'cycle-1', 'emp-1', 1)).toThrow(
        BadRequestException,
      );
      expect(() => deliveryService.buildRenderJob('tenant-1', 'cycle-1', 'emp-1', 0)).toThrow(
        BadRequestException,
      );

      // Frozen PDF storage fetch enforces strict tenant prefix isolation
      const getObject = vi.fn().mockResolvedValue(Buffer.from('%PDF-1.4\n%%EOF\n'));
      const storageMock = { getObject } as unknown as R2StorageService;
      const scopedDelivery = new PayslipPdfDeliveryService(undefined, storageMock);

      expect(
        await scopedDelivery.tryFetchStoredPayslipPdf(
          'tenant-a',
          'tenants/tenant-b/payroll/c1/payslip-1.pdf',
        ),
      ).toBeNull();
      expect(
        await scopedDelivery.tryFetchStoredPayslipPdf(
          'tenant-a',
          'tenants/tenant-a/../tenant-b/payslip-1.pdf',
        ),
      ).toBeNull();
      expect(getObject).not.toHaveBeenCalled();

      const validPdf = await scopedDelivery.tryFetchStoredPayslipPdf(
        'tenant-a',
        'tenants/tenant-a/payroll/c1/payslip-1.pdf',
      );
      expect(validPdf?.toString('utf8')).toContain('%PDF-1.4');
      expect(getObject).toHaveBeenCalledOnce();
    });
  });

  describe('6. Wave 11 Executive Excel (.xlsx) Ledger & Statutory Export Hardening', () => {
    it('builds styled Cycles & Payslip Register .xlsx workbooks with exact decimal.js totals, Khmer/USD/KHR formatting, CWE-1236 safety, and zero 4050 FX fallback', async () => {
      const cycles: CycleCsvExportRow[] = [
        {
          cycleId: '11111111-1111-4111-8111-111111111111',
          periodLabel: '2026-11 (MAIN)',
          payGroupName: ' =HQ Staff ទីស្នាក់ការ',
          status: 'PAID',
          employeeCount: 10,
          totalGrossKhr: '40500000',
          totalNetKhr: '38475000',
          totalTaxKhr: '1500000',
          totalNssfKhr: '888000',
          fxRate: '4050.00',
          createdAt: new Date('2026-11-01T00:00:00.000Z'),
        },
        {
          cycleId: '22222222-2222-4222-8222-222222222222',
          periodLabel: '2026-12 (MAIN)',
          payGroupName: 'Workshop ផលិតកម្ម',
          status: 'LOCKED',
          employeeCount: 20,
          totalGrossKhr: '81000000',
          totalNetKhr: '79915525',
          totalTaxKhr: '4750000',
          totalNssfKhr: '1776000',
          fxRate: '4050.00',
          createdAt: new Date('2026-12-01T00:00:00.000Z'),
        },
      ];

      const cyclesXlsx = await exportsService.buildCyclesExcelExport(cycles, {
        periodLabel: 'FY 2026 Q4',
      });
      expect(cyclesXlsx.filename).toBe('nexhr-payroll-cycles.xlsx');
      expect(cyclesXlsx.mimeType).toBe(XLSX_MIME_TYPE);
      expect(cyclesXlsx.recordCount).toBe(2);
      expect(cyclesXlsx.buffer.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04]))).toBe(true);
      expect(createHash('sha256').update(cyclesXlsx.buffer).digest('hex')).toBe(
        cyclesXlsx.sha256Checksum,
      );
      expect(cyclesXlsx.totals).toEqual({
        employeeCount: 30,
        totalGrossUsd: '30000.00',
        totalGrossKhr: '121500000',
        totalNetUsd: '29232.23', // 9500.00 + 19732.23
        totalNetKhr: '118390525',
        totalTaxKhr: '6250000',
        totalNssfKhr: '2664000',
      });

      const parsedCycles = await parseSpreadsheetUpload(
        { buffer: cyclesXlsx.buffer, fileName: cyclesXlsx.filename },
        { maxRows: 100, headerRowNumber: 3 },
      );
      expect(parsedCycles.rows[0].values['Pay Group / ក្រុមបៀវត្ស']).toBe("' =HQ Staff ទីស្នាក់ការ");
      const cyclesTotal = parsedCycles.rows.find((r) => r.values['Cycle ID'] === 'TOTAL');
      expect(cyclesTotal?.values['Total Gross (USD)']).toBe('30000');
      expect(cyclesTotal?.values['Total Net (USD)']).toBe('29232.23');
      expect(cyclesTotal?.values['Total Tax (KHR)']).toBe('6250000');

      // Zero 4050 fallback on missing FX when KHR > 0
      await expect(
        exportsService.buildCyclesExcelExport([
          {
            cycleId: '33333333-3333-4333-8333-333333333333',
            periodLabel: '2026-12',
            status: 'DRAFT',
            employeeCount: 1,
            totalGrossKhr: '4050000',
            fxRate: null,
          },
        ]),
      ).rejects.toThrow(UnprocessableEntityException);

      // Payslip Register .xlsx reconciles 1:1 with DB & CSV totals and extracts BASIC_SALARY line item
      const cycle = {
        cycleId: '44444444-4444-4444-8444-444444444444',
        periodMonth: '2026-12',
        cycleCode: 'MAIN',
        nbcUsdKhrRate: '4050.00',
        cycleStatus: 'LOCKED',
      };
      const payslips: PayslipDetailRecord[] = [
        {
          payslipId: `${cycle.cycleId}:1`,
          cycleId: cycle.cycleId,
          payslipSeq: 1,
          tenantId: 'tenant-1',
          companyNameEn: 'JL Enterprise',
          companyNameKh: 'សិប្បកម្ម ជេអិល',
          employeeId: 'emp-1',
          employeeUserId: 'user-1',
          employeeCode: 'JL-001',
          fullNameEn: ' =Sok Dara',
          fullNameKh: 'សុខ ដារ៉ា',
          departmentName: 'Production',
          positionTitle: 'Operator',
          contractType: 'UDC',
          nssfId: 'NSSF-001',
          bankCode: 'ABA',
          bankAccountMasked: '****1234',
          periodMonth: '2026-12',
          nbcUsdKhrRate: '4050.00',
          currency: 'KHR',
          grossPayKhr: '2200000',
          nssfContributions: {
            riskEmployerKhr: '9600',
            healthEmployerKhr: '31200',
            pensionEmployeeKhr: '24000',
            pensionEmployerKhr: '24000',
          },
          gdtTosTax: '35000',
          fbtEmployerTax: '10000',
          seniorityIndemnity: '150000',
          fdcSeverance: '0',
          loanDeduction: '50000',
          advanceDeduction: '25000',
          netPay: '2216000.00',
          netPayRoundedKhr: '2216000',
          snapshotSetHash: 'a'.repeat(64),
          status: 'LOCKED',
          pdfObjectKey: null,
          isReversed: false,
          createdAt: new Date('2026-12-25T00:00:00Z'),
          lineItems: [
            {
              payslipSeq: 1,
              lineSeq: 1,
              componentCode: 'BASIC_SALARY',
              componentVer: 1,
              phase: 'EARNING',
              qty: '1',
              rate: '2000000',
              currency: 'KHR',
              amountNative: '2000000',
              amountKhr: '2000000',
              fxRate: '4050.00',
              explainText: 'Base salary',
            },
          ],
        },
        {
          payslipId: `${cycle.cycleId}:2`,
          cycleId: cycle.cycleId,
          payslipSeq: 2,
          tenantId: 'tenant-1',
          companyNameEn: 'JL Enterprise',
          companyNameKh: 'សិប្បកម្ម ជេអិល',
          employeeId: 'emp-2',
          employeeUserId: 'user-2',
          employeeCode: 'JL-002',
          fullNameEn: 'Chan Vanna',
          fullNameKh: ' +ចាន់ វណ្ណា',
          departmentName: 'Production',
          positionTitle: 'Technician',
          contractType: 'FDC',
          nssfId: 'NSSF-002',
          bankCode: 'ABA',
          bankAccountMasked: '****5678',
          periodMonth: '2026-12',
          nbcUsdKhrRate: '4050.00',
          currency: 'KHR',
          grossPayKhr: '2800000',
          nssfContributions: {
            riskEmployerKhr: '9600',
            healthEmployerKhr: '31200',
            pensionEmployeeKhr: '24000',
            pensionEmployerKhr: '24000',
          },
          gdtTosTax: '115000',
          fbtEmployerTax: '10000',
          seniorityIndemnity: '0',
          fdcSeverance: '140000',
          loanDeduction: '50000',
          advanceDeduction: '25000',
          netPay: '2726000.00',
          netPayRoundedKhr: '2726000',
          snapshotSetHash: 'a'.repeat(64),
          status: 'LOCKED',
          pdfObjectKey: null,
          isReversed: false,
          createdAt: new Date('2026-12-25T00:00:00Z'),
          lineItems: [],
        },
      ];

      const regCsv = exportsService.buildPayslipRegisterCsvExport(cycle, payslips);
      const regXlsx = await exportsService.buildPayslipRegisterExcelExport(cycle, payslips);
      expect(regXlsx.filename).toBe('payslip-register-2026-12-MAIN-44444444.xlsx');
      expect(regXlsx.mimeType).toBe(XLSX_MIME_TYPE);
      expect(regXlsx.buffer.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04]))).toBe(true);
      expect(regXlsx.totals.baseSalaryKhr).toBe('4800000'); // 2,000,000 BASIC_SALARY + 2,800,000 fallback
      expect(regXlsx.totals.grossPayKhr).toBe(regCsv.totals.grossPayKhr);
      expect(regXlsx.totals.nssfEmployeeKhr).toBe(regCsv.totals.nssfEmployeeKhr);
      expect(regXlsx.totals.gdtTosTaxKhr).toBe(regCsv.totals.gdtTosTaxKhr);
      expect(regXlsx.totals.netPayRoundedKhr).toBe(regCsv.totals.netPayRoundedKhr);
      expect(regXlsx.totals.netPayUsd).toBe(regCsv.totals.netPayUsd);

      const parsedReg = await parseSpreadsheetUpload(
        { buffer: regXlsx.buffer, fileName: regXlsx.filename },
        { maxRows: 100, headerRowNumber: 3 },
      );
      expect(parsedReg.rows[0].values['Full Name (EN)']).toBe("' =Sok Dara");
      expect(parsedReg.rows[0].values['Base Salary (KHR)']).toBe('2000000');
      expect(parsedReg.rows[1].values['Full Name (KH) / ឈ្មោះខ្មែរ']).toBe("' +ចាន់ វណ្ណា");
      const regTotal = parsedReg.rows.find((r) => r.values['Seq'] === 'TOTAL');
      expect(regTotal?.values['Base Salary (KHR)']).toBe('4800000');
      expect(regTotal?.values['Gross Pay (KHR)']).toBe('5000000');
      expect(regTotal?.values['GDT ToS Tax (KHR)']).toBe('150000');
      expect(regTotal?.values['Net Pay Rounded (KHR)']).toBe('4942000');
      expect(regTotal?.values['Net Pay (USD)']).toBe('1220.25');

      // Zero 4050 fallback on payslip register Excel
      await expect(
        exportsService.buildPayslipRegisterExcelExport({ ...cycle, nbcUsdKhrRate: '0' }, payslips),
      ).rejects.toThrow(UnprocessableEntityException);
    });

    it('generates base64 .xlsx statutory workbooks (bank, GL, NSSF, GDT) with raw-bytes SHA-256, leading-zero account preservation, balanced GL totals, and CWE-1236 safety', async () => {
      const items: ExportLineItem[] = [
        {
          employeeCode: ' =JL-001',
          fullNameEn: ' +Sok Dara',
          fullNameKh: 'សុខ ដារ៉ា',
          nssfId: ' \t@NSSF-001',
          bankCode: 'ABA',
          bankAccountMasked: '****1234',
          bankAccountNumber: '001234567',
          grossPayKhr: '2000000',
          nssfEmployeeKhr: '24000',
          nssfEmployerKhr: '64800',
          gdtTosTaxKhr: '100000',
          fbtEmployerTaxKhr: '50000',
          netPayRoundedKhr: '1876000',
        },
      ];

      const bankXlsx = await exportsService.buildBankExcelExport(
        'cycle-12345678',
        '2026-12',
        'ABA',
        items,
        '4050.00',
      );
      const glBuilt = await exportsService.buildGlJournalExcel(
        'cycle-12345678',
        '2026-12',
        items,
        [],
        '4050.00',
      );
      const glCsvBuilt = exportsService.buildGlJournalCsv('cycle-12345678', '2026-12', items);
      const nssfXlsx = await exportsService.buildNssfPortalExcel(
        'cycle-12345678',
        '2026-12',
        items,
        '4050.00',
      );
      const gdtXlsx = await exportsService.buildGdtEtaxExcel(
        'cycle-12345678',
        '2026-12',
        items,
        '4050.00',
      );

      // Verify GL CSV option
      expect(glCsvBuilt.artifact.filename.endsWith('.csv')).toBe(true);
      expect(glCsvBuilt.artifact.content.startsWith('\uFEFF')).toBe(true);
      expect(glCsvBuilt.journalPayload.totalDebitKhr).toBe(
        glCsvBuilt.journalPayload.totalCreditKhr,
      );

      for (const art of [bankXlsx, glBuilt.artifact, nssfXlsx, gdtXlsx]) {
        expect(art.filename.endsWith('.xlsx')).toBe(true);
        expect(art.mimeType).toBe(XLSX_MIME_TYPE);
        expect(art.contentEncoding).toBe('base64');
        const raw = Buffer.from(art.content, 'base64');
        expect(raw.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04]))).toBe(true);
        expect(createHash('sha256').update(raw).digest('hex')).toBe(art.sha256Checksum);
        expect(inspectZipSafety(raw).entryCount).toBeGreaterThan(3);
      }

      // Bank Excel: leading zeros preserved on account number + CWE-1236 + exact total
      const bankParsed = await parseSpreadsheetUpload(
        { buffer: Buffer.from(bankXlsx.content, 'base64'), fileName: bankXlsx.filename },
        { maxRows: 50, headerRowNumber: 3 },
      );
      expect(bankParsed.rows[0].values['Employee Code / លេខកូដ']).toBe("' =JL-001");
      expect(bankParsed.rows[0].values['Account Number / លេខគណនី']).toBe('001234567');
      const bankTotal = bankParsed.rows.find((r) => r.values['Employee Code / លេខកូដ'] === 'TOTAL');
      expect(bankTotal?.values['Disbursement (KHR)']).toBe('1876000');

      // GL Excel: Total Debit === Total Credit in Totals Footer Row
      const glParsed = await parseSpreadsheetUpload(
        { buffer: Buffer.from(glBuilt.artifact.content, 'base64'), fileName: glBuilt.artifact.filename },
        { maxRows: 50, headerRowNumber: 3 },
      );
      const glTotal = glParsed.rows.find((r) => r.values['Side / ផ្នែក'] === 'DR = CR');
      expect(glTotal?.values['Debit (KHR)']).toBe(glBuilt.journalPayload.totalDebitKhr);
      expect(glTotal?.values['Credit (KHR)']).toBe(glBuilt.journalPayload.totalCreditKhr);

      // NSSF & GDT Excel totals match totalAmountKhr & neutralize CWE-1236
      const nssfParsed = await parseSpreadsheetUpload(
        { buffer: Buffer.from(nssfXlsx.content, 'base64'), fileName: nssfXlsx.filename },
        { maxRows: 50, headerRowNumber: 3 },
      );
      expect(nssfParsed.rows[0].values['NSSF ID / លេខ ប.ស.ស']).toBe("' \t@NSSF-001");
      const nssfTotal = nssfParsed.rows.find((r) => r.values['NSSF ID / លេខ ប.ស.ស'] === 'TOTAL');
      expect(nssfTotal?.values['Total NSSF (KHR)']).toBe('88800');

      const gdtParsed = await parseSpreadsheetUpload(
        { buffer: Buffer.from(gdtXlsx.content, 'base64'), fileName: gdtXlsx.filename },
        { maxRows: 50, headerRowNumber: 3 },
      );
      const gdtTotal = gdtParsed.rows.find((r) => r.values['Employee Code / លេខកូដ'] === 'TOTAL');
      expect(gdtTotal?.values['Total Tax Payable (KHR)']).toBe('150000');
    });
  });
});
