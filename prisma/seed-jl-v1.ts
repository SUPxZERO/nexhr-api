/**
 * NEXHR Idempotent JL-SEED-V1 Comprehensive Database Seed
 * Executed via `prisma/seed.ts` over DIRECT_URL.
 *
 * Security & Hygiene Notes:
 * - DEV-ONLY seed passwords read from `SEED_DEFAULT_PASSWORD` env var (fallback `'NexhrDev!2027'`).
 * - Passwords hashed with Argon2id (`argon2` package).
 * - Sensitive fields (`nationalIdEnc`, `bankAccountEnc`, `baseSalaryEnc`, `candidatePiiEnc`)
 *   are encrypted with AES-256-GCM matching `FieldEncryptionService` (`v1:<iv>:<tag>:<ciphertext>`),
 *   keyed from `PII_ENCRYPTION_KEY`. Optional `telegramBotConfig.botTokenEnc` uses `TELEGRAM_BOT_SECRET_KEY`.
 * - Contains ZERO real PII — all identities, national IDs, and bank accounts are synthetic fixtures.
 */
import { createCipheriv, createHash, randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import argon2 from 'argon2';
import {
  BiometricProtocol,
  ContractType,
  DeviceDisplayNameMode,
  DeviceStatus,
  DeviceSyncMode,
  DivisorMode,
  EnrollRangeScope,
  EnrollRecyclePolicy,
  GrantEffect,
  JobStatus,
  MetricAggregation,
  MetricSource,
  PayBasis,
  PayrollCycleType,
  PrismaClient,
  PunchSource,
  RankTier,
  RuleModuleKey,
  ScopeTier,
} from '@prisma/client';

const ENVELOPE_PREFIX = 'v1:';
const KEY_LENGTH_BYTES = 32;
const IV_LENGTH_BYTES = 12;
const AUTH_TAG_LENGTH_BYTES = 16;

function loadDotEnvIfNeeded(): void {
  const envPath = resolve(__dirname, '../.env');
  if (!existsSync(envPath)) return;
  const content = readFileSync(envPath, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIdx = line.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = line.slice(0, eqIdx).trim();
    const val = line.slice(eqIdx + 1).trim().replace(/^['"]|['"]$/g, '');
    if (!(key in process.env)) {
      process.env[key] = val;
    }
  }
}

function parseKey(envVarName: string, raw?: string): Buffer {
  const value = raw?.trim();
  if (!value) {
    throw new Error(`${envVarName} is required for JL-SEED-V1 field encryption (32-byte hex or base64).`);
  }
  if (/^[0-9a-fA-F]{64}$/.test(value)) {
    return Buffer.from(value, 'hex');
  }
  const decoded = Buffer.from(value, 'base64');
  if (decoded.length === KEY_LENGTH_BYTES) {
    return decoded;
  }
  throw new Error(`${envVarName} must decode to exactly ${KEY_LENGTH_BYTES} bytes (got ${decoded.length}).`);
}

function encryptAesGcm(plaintext: string, key: Buffer): string {
  const iv = randomBytes(IV_LENGTH_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key, iv, {
    authTagLength: AUTH_TAG_LENGTH_BYTES,
  });
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `${ENVELOPE_PREFIX}${iv.toString('base64')}:${authTag.toString('base64')}:${ciphertext.toString('base64')}`;
}

function sha256Hex(input: string): string {
  return createHash('sha256').update(input).digest('hex');
}

interface StaffSeedRow {
  code: string;
  fullNameEn: string;
  fullNameKh: string;
  branchName: string;
  department: string;
  contractType: 'UDC' | 'FDC';
  hireDate: string;
  tenureMonths: number;
  priorCumulativeFdcMonths: number;
  currentFdcMonths: number;
  prior6mAvgWageKhr: number;
  semesterWorkedDays: number;
  priorFdcGrossWagesKhr: number;
  isFdcExpiryMonth: boolean;
  salaryCurrency: 'USD' | 'KHR';
  baseSalaryNative: number;
  eligibleDependents: number;
  isResident: boolean;
  fdcCapFlag: 'N/A_UDC' | 'NONE' | 'WARN_90D_CAP' | 'TACIT_UDC_CONVERSION_PENDING';
}

// Synthetic 30-employee roster matching `JL_Enterprise_Payroll_Parity_Seed_V1.xlsx` (Staff_Inputs)
const JL_EMPLOYEES_30: StaffSeedRow[] = [
  { code: 'JL-001', fullNameEn: 'Sok Dara', fullNameKh: 'សុខ ដារ៉ា', branchName: 'JL Enterprise PP', department: 'Admin & Finance', contractType: 'UDC', hireDate: '2022-03-01', tenureMonths: 57, priorCumulativeFdcMonths: 0, currentFdcMonths: 0, prior6mAvgWageKhr: 3200000, semesterWorkedDays: 156, priorFdcGrossWagesKhr: 0, isFdcExpiryMonth: false, salaryCurrency: 'USD', baseSalaryNative: 800, eligibleDependents: 2, isResident: true, fdcCapFlag: 'N/A_UDC' },
  { code: 'JL-002', fullNameEn: 'Chan Sophea', fullNameKh: 'ចន្ទ សុភា', branchName: 'JL Enterprise PP', department: 'Admin & Finance', contractType: 'UDC', hireDate: '2023-01-15', tenureMonths: 47, priorCumulativeFdcMonths: 0, currentFdcMonths: 0, prior6mAvgWageKhr: 2025000, semesterWorkedDays: 156, priorFdcGrossWagesKhr: 0, isFdcExpiryMonth: false, salaryCurrency: 'USD', baseSalaryNative: 500, eligibleDependents: 1, isResident: true, fdcCapFlag: 'N/A_UDC' },
  { code: 'JL-003', fullNameEn: 'Kem Vanna', fullNameKh: 'កែម វណ្ណា', branchName: 'JL Enterprise PP', department: 'Engineering & IT', contractType: 'UDC', hireDate: '2021-06-01', tenureMonths: 66, priorCumulativeFdcMonths: 0, currentFdcMonths: 0, prior6mAvgWageKhr: 10125000, semesterWorkedDays: 156, priorFdcGrossWagesKhr: 0, isFdcExpiryMonth: false, salaryCurrency: 'USD', baseSalaryNative: 2500, eligibleDependents: 3, isResident: true, fdcCapFlag: 'N/A_UDC' },
  { code: 'JL-004', fullNameEn: 'Lyheng Piseth', fullNameKh: 'លីហេង ពិសិដ្ឋ', branchName: 'JL Enterprise PP', department: 'Engineering & IT', contractType: 'UDC', hireDate: '2020-02-10', tenureMonths: 82, priorCumulativeFdcMonths: 0, currentFdcMonths: 0, prior6mAvgWageKhr: 14580000, semesterWorkedDays: 156, priorFdcGrossWagesKhr: 0, isFdcExpiryMonth: false, salaryCurrency: 'USD', baseSalaryNative: 3600, eligibleDependents: 2, isResident: true, fdcCapFlag: 'N/A_UDC' },
  { code: 'JL-005', fullNameEn: 'Nhem Sreynich', fullNameKh: 'ញ៉ែម ស្រីនិច', branchName: 'JL Enterprise PP', department: 'Workshop Operations', contractType: 'UDC', hireDate: '2024-04-01', tenureMonths: 32, priorCumulativeFdcMonths: 0, currentFdcMonths: 0, prior6mAvgWageKhr: 1450000, semesterWorkedDays: 156, priorFdcGrossWagesKhr: 0, isFdcExpiryMonth: false, salaryCurrency: 'KHR', baseSalaryNative: 1450000, eligibleDependents: 1, isResident: true, fdcCapFlag: 'N/A_UDC' },
  { code: 'JL-006', fullNameEn: 'Pich Virak', fullNameKh: 'ពេជ្រ វិរៈ', branchName: 'JL Enterprise PP', department: 'Workshop Operations', contractType: 'UDC', hireDate: '2024-09-01', tenureMonths: 27, priorCumulativeFdcMonths: 0, currentFdcMonths: 0, prior6mAvgWageKhr: 1800000, semesterWorkedDays: 156, priorFdcGrossWagesKhr: 0, isFdcExpiryMonth: false, salaryCurrency: 'KHR', baseSalaryNative: 1800000, eligibleDependents: 0, isResident: true, fdcCapFlag: 'N/A_UDC' },
  { code: 'JL-007', fullNameEn: 'Keo Bopha', fullNameKh: 'កែវ បុប្ផា', branchName: 'JL Enterprise PP', department: 'Security', contractType: 'UDC', hireDate: '2023-07-01', tenureMonths: 41, priorCumulativeFdcMonths: 0, currentFdcMonths: 0, prior6mAvgWageKhr: 1150000, semesterWorkedDays: 156, priorFdcGrossWagesKhr: 0, isFdcExpiryMonth: false, salaryCurrency: 'KHR', baseSalaryNative: 1150000, eligibleDependents: 2, isResident: true, fdcCapFlag: 'N/A_UDC' },
  { code: 'JL-008', fullNameEn: 'Heng Kosal', fullNameKh: 'ហេង កុសល', branchName: 'JL Enterprise PP', department: 'Workshop Operations', contractType: 'FDC', hireDate: '2025-01-01', tenureMonths: 23, priorCumulativeFdcMonths: 18, currentFdcMonths: 5, prior6mAvgWageKhr: 0, semesterWorkedDays: 0, priorFdcGrossWagesKhr: 24300000, isFdcExpiryMonth: false, salaryCurrency: 'USD', baseSalaryNative: 300, eligibleDependents: 1, isResident: true, fdcCapFlag: 'WARN_90D_CAP' },
  { code: 'JL-009', fullNameEn: 'Sorn Makara', fullNameKh: 'សន មករា', branchName: 'JL Enterprise PP', department: 'Workshop Operations', contractType: 'FDC', hireDate: '2024-12-01', tenureMonths: 24, priorCumulativeFdcMonths: 18, currentFdcMonths: 6, prior6mAvgWageKhr: 0, semesterWorkedDays: 0, priorFdcGrossWagesKhr: 28500000, isFdcExpiryMonth: true, salaryCurrency: 'KHR', baseSalaryNative: 1300000, eligibleDependents: 0, isResident: true, fdcCapFlag: 'TACIT_UDC_CONVERSION_PENDING' },
  { code: 'JL-010', fullNameEn: 'Tep Rithy', fullNameKh: 'ទេព រិទ្ធី', branchName: 'JL Enterprise PP', department: 'Sales & Logistics', contractType: 'UDC', hireDate: '2026-08-01', tenureMonths: 4, priorCumulativeFdcMonths: 0, currentFdcMonths: 0, prior6mAvgWageKhr: 1620000, semesterWorkedDays: 104, priorFdcGrossWagesKhr: 0, isFdcExpiryMonth: false, salaryCurrency: 'USD', baseSalaryNative: 400, eligibleDependents: 0, isResident: true, fdcCapFlag: 'N/A_UDC' },
  { code: 'JL-011', fullNameEn: 'Mouk Rathana', fullNameKh: 'ម៉ុក រតនា', branchName: 'JL Enterprise PP', department: 'Workshop Operations', contractType: 'UDC', hireDate: '2026-03-15', tenureMonths: 9, priorCumulativeFdcMonths: 0, currentFdcMonths: 0, prior6mAvgWageKhr: 1400000, semesterWorkedDays: 110, priorFdcGrossWagesKhr: 0, isFdcExpiryMonth: false, salaryCurrency: 'KHR', baseSalaryNative: 1400000, eligibleDependents: 1, isResident: true, fdcCapFlag: 'N/A_UDC' },
  { code: 'JL-012', fullNameEn: 'Ouk Sopheak', fullNameKh: 'អ៊ុក សុភ័ក្ត្រ', branchName: 'JL Enterprise PP', department: 'Sales & Logistics', contractType: 'FDC', hireDate: '2026-01-01', tenureMonths: 11, priorCumulativeFdcMonths: 6, currentFdcMonths: 5, prior6mAvgWageKhr: 0, semesterWorkedDays: 0, priorFdcGrossWagesKhr: 15400000, isFdcExpiryMonth: true, salaryCurrency: 'KHR', baseSalaryNative: 1400000, eligibleDependents: 2, isResident: true, fdcCapFlag: 'NONE' },
  { code: 'JL-013', fullNameEn: 'Vong Channthy', fullNameKh: 'វង្ស ចាន់ធី', branchName: 'JL Enterprise PP', department: 'Security', contractType: 'UDC', hireDate: '2022-11-01', tenureMonths: 49, priorCumulativeFdcMonths: 0, currentFdcMonths: 0, prior6mAvgWageKhr: 1050000, semesterWorkedDays: 156, priorFdcGrossWagesKhr: 0, isFdcExpiryMonth: false, salaryCurrency: 'KHR', baseSalaryNative: 1050000, eligibleDependents: 0, isResident: true, fdcCapFlag: 'N/A_UDC' },
  { code: 'JL-014', fullNameEn: 'Touch Sovann', fullNameKh: 'ទូច សុវណ្ណ', branchName: 'JL Enterprise PP', department: 'Admin & Finance', contractType: 'UDC', hireDate: '2023-05-01', tenureMonths: 43, priorCumulativeFdcMonths: 0, currentFdcMonths: 0, prior6mAvgWageKhr: 4860000, semesterWorkedDays: 156, priorFdcGrossWagesKhr: 0, isFdcExpiryMonth: false, salaryCurrency: 'USD', baseSalaryNative: 1200, eligibleDependents: 4, isResident: true, fdcCapFlag: 'N/A_UDC' },
  { code: 'JL-015', fullNameEn: 'Khorn Seyha', fullNameKh: 'ខន សីហា', branchName: 'Theasreyneth Prek Pnov', department: 'Workshop Operations', contractType: 'UDC', hireDate: '2022-08-01', tenureMonths: 52, priorCumulativeFdcMonths: 0, currentFdcMonths: 0, prior6mAvgWageKhr: 2835000, semesterWorkedDays: 156, priorFdcGrossWagesKhr: 0, isFdcExpiryMonth: false, salaryCurrency: 'USD', baseSalaryNative: 700, eligibleDependents: 3, isResident: true, fdcCapFlag: 'N/A_UDC' },
  { code: 'JL-016', fullNameEn: 'Chea Kimheng', fullNameKh: 'ជា គឹមហេង', branchName: 'Theasreyneth Prek Pnov', department: 'Workshop Operations', contractType: 'UDC', hireDate: '2023-04-01', tenureMonths: 44, priorCumulativeFdcMonths: 0, currentFdcMonths: 0, prior6mAvgWageKhr: 1250000, semesterWorkedDays: 156, priorFdcGrossWagesKhr: 0, isFdcExpiryMonth: false, salaryCurrency: 'KHR', baseSalaryNative: 1250000, eligibleDependents: 1, isResident: true, fdcCapFlag: 'N/A_UDC' },
  { code: 'JL-017', fullNameEn: 'Meas Sreyneang', fullNameKh: 'មាស ស្រីនាង', branchName: 'Theasreyneth Prek Pnov', department: 'Admin & Finance', contractType: 'UDC', hireDate: '2024-01-01', tenureMonths: 35, priorCumulativeFdcMonths: 0, currentFdcMonths: 0, prior6mAvgWageKhr: 1950000, semesterWorkedDays: 156, priorFdcGrossWagesKhr: 0, isFdcExpiryMonth: false, salaryCurrency: 'KHR', baseSalaryNative: 1950000, eligibleDependents: 0, isResident: true, fdcCapFlag: 'N/A_UDC' },
  { code: 'JL-018', fullNameEn: 'Prak Bunthoeun', fullNameKh: 'ប្រាក់ ប៊ុនធឿន', branchName: 'Theasreyneth Prek Pnov', department: 'Sales & Logistics', contractType: 'FDC', hireDate: '2025-07-01', tenureMonths: 17, priorCumulativeFdcMonths: 11, currentFdcMonths: 6, prior6mAvgWageKhr: 0, semesterWorkedDays: 0, priorFdcGrossWagesKhr: 16500000, isFdcExpiryMonth: false, salaryCurrency: 'USD', baseSalaryNative: 260, eligibleDependents: 1, isResident: true, fdcCapFlag: 'NONE' },
  { code: 'JL-019', fullNameEn: 'Yim Samnang', fullNameKh: 'យឹម សំណាង', branchName: 'Theasreyneth Prek Pnov', department: 'Workshop Operations', contractType: 'FDC', hireDate: '2024-11-01', tenureMonths: 25, priorCumulativeFdcMonths: 20, currentFdcMonths: 5, prior6mAvgWageKhr: 0, semesterWorkedDays: 0, priorFdcGrossWagesKhr: 22000000, isFdcExpiryMonth: true, salaryCurrency: 'KHR', baseSalaryNative: 980000, eligibleDependents: 0, isResident: true, fdcCapFlag: 'TACIT_UDC_CONVERSION_PENDING' },
  { code: 'JL-020', fullNameEn: 'Sao Phalla', fullNameKh: 'សៅ ផល្លា', branchName: 'Theasreyneth Prek Pnov', department: 'Security', contractType: 'UDC', hireDate: '2023-09-01', tenureMonths: 39, priorCumulativeFdcMonths: 0, currentFdcMonths: 0, prior6mAvgWageKhr: 920000, semesterWorkedDays: 156, priorFdcGrossWagesKhr: 0, isFdcExpiryMonth: false, salaryCurrency: 'KHR', baseSalaryNative: 920000, eligibleDependents: 1, isResident: true, fdcCapFlag: 'N/A_UDC' },
  { code: 'JL-021', fullNameEn: 'Lim Sokun', fullNameKh: 'លឹម សុគន្ធ', branchName: 'Theasreyneth Prek Pnov', department: 'Workshop Operations', contractType: 'UDC', hireDate: '2025-02-01', tenureMonths: 22, priorCumulativeFdcMonths: 0, currentFdcMonths: 0, prior6mAvgWageKhr: 180000, semesterWorkedDays: 156, priorFdcGrossWagesKhr: 0, isFdcExpiryMonth: false, salaryCurrency: 'KHR', baseSalaryNative: 180000, eligibleDependents: 0, isResident: true, fdcCapFlag: 'N/A_UDC' },
  { code: 'JL-022', fullNameEn: 'Nourn Chanthou', fullNameKh: 'នួន ចន្ធូ', branchName: 'Theasreyneth Prek Pnov', department: 'Sales & Logistics', contractType: 'UDC', hireDate: '2021-10-01', tenureMonths: 62, priorCumulativeFdcMonths: 0, currentFdcMonths: 0, prior6mAvgWageKhr: 8910000, semesterWorkedDays: 156, priorFdcGrossWagesKhr: 0, isFdcExpiryMonth: false, salaryCurrency: 'USD', baseSalaryNative: 2200, eligibleDependents: 2, isResident: true, fdcCapFlag: 'N/A_UDC' },
  { code: 'JL-023', fullNameEn: 'Chhim Bora', fullNameKh: 'ឈឹម បូរ៉ា', branchName: 'Theasreyneth Neak Loeung', department: 'Workshop Operations', contractType: 'UDC', hireDate: '2022-05-01', tenureMonths: 55, priorCumulativeFdcMonths: 0, currentFdcMonths: 0, prior6mAvgWageKhr: 3442500, semesterWorkedDays: 156, priorFdcGrossWagesKhr: 0, isFdcExpiryMonth: false, salaryCurrency: 'USD', baseSalaryNative: 850, eligibleDependents: 2, isResident: true, fdcCapFlag: 'N/A_UDC' },
  { code: 'JL-024', fullNameEn: 'Seng Leakhena', fullNameKh: 'សេង លក្ខិណា', branchName: 'Theasreyneth Neak Loeung', department: 'Admin & Finance', contractType: 'UDC', hireDate: '2024-06-01', tenureMonths: 30, priorCumulativeFdcMonths: 0, currentFdcMonths: 0, prior6mAvgWageKhr: 1750000, semesterWorkedDays: 156, priorFdcGrossWagesKhr: 0, isFdcExpiryMonth: false, salaryCurrency: 'KHR', baseSalaryNative: 1750000, eligibleDependents: 1, isResident: true, fdcCapFlag: 'N/A_UDC' },
  { code: 'JL-025', fullNameEn: 'Thong Daro', fullNameKh: 'ថុង ដារ៉ូ', branchName: 'Theasreyneth Neak Loeung', department: 'Engineering & IT', contractType: 'UDC', hireDate: '2023-03-01', tenureMonths: 45, priorCumulativeFdcMonths: 0, currentFdcMonths: 0, prior6mAvgWageKhr: 13200000, semesterWorkedDays: 156, priorFdcGrossWagesKhr: 0, isFdcExpiryMonth: false, salaryCurrency: 'KHR', baseSalaryNative: 13200000, eligibleDependents: 1, isResident: true, fdcCapFlag: 'N/A_UDC' },
  { code: 'JL-026', fullNameEn: 'Roeun Pheakdey', fullNameKh: 'រឿន ភក្តី', branchName: 'Theasreyneth Neak Loeung', department: 'Workshop Operations', contractType: 'FDC', hireDate: '2025-03-01', tenureMonths: 21, priorCumulativeFdcMonths: 16, currentFdcMonths: 5, prior6mAvgWageKhr: 0, semesterWorkedDays: 0, priorFdcGrossWagesKhr: 19800000, isFdcExpiryMonth: false, salaryCurrency: 'USD', baseSalaryNative: 280, eligibleDependents: 0, isResident: true, fdcCapFlag: 'WARN_90D_CAP' },
  { code: 'JL-027', fullNameEn: 'Suon Kanha', fullNameKh: 'សួន កញ្ញា', branchName: 'Theasreyneth Neak Loeung', department: 'Sales & Logistics', contractType: 'FDC', hireDate: '2026-07-01', tenureMonths: 5, priorCumulativeFdcMonths: 2, currentFdcMonths: 3, prior6mAvgWageKhr: 0, semesterWorkedDays: 0, priorFdcGrossWagesKhr: 4800000, isFdcExpiryMonth: false, salaryCurrency: 'KHR', baseSalaryNative: 1200000, eligibleDependents: 1, isResident: true, fdcCapFlag: 'NONE' },
  { code: 'JL-028', fullNameEn: 'Duong Meng', fullNameKh: 'ឌួង ម៉េង', branchName: 'Theasreyneth Neak Loeung', department: 'Security', contractType: 'UDC', hireDate: '2024-02-01', tenureMonths: 34, priorCumulativeFdcMonths: 0, currentFdcMonths: 0, prior6mAvgWageKhr: 990000, semesterWorkedDays: 156, priorFdcGrossWagesKhr: 0, isFdcExpiryMonth: false, salaryCurrency: 'KHR', baseSalaryNative: 990000, eligibleDependents: 3, isResident: true, fdcCapFlag: 'N/A_UDC' },
  { code: 'JL-029', fullNameEn: 'Khlot Sothea', fullNameKh: 'ខ្លូត សុធា', branchName: 'Theasreyneth Neak Loeung', department: 'Workshop Operations', contractType: 'FDC', hireDate: '2025-09-01', tenureMonths: 15, priorCumulativeFdcMonths: 9, currentFdcMonths: 6, prior6mAvgWageKhr: 0, semesterWorkedDays: 0, priorFdcGrossWagesKhr: 12000000, isFdcExpiryMonth: false, salaryCurrency: 'KHR', baseSalaryNative: 1100000, eligibleDependents: 0, isResident: true, fdcCapFlag: 'NONE' },
  { code: 'JL-030', fullNameEn: 'Phan Visal', fullNameKh: 'ផាន់ វិសាល', branchName: 'Theasreyneth Neak Loeung', department: 'Sales & Logistics', contractType: 'UDC', hireDate: '2021-01-01', tenureMonths: 71, priorCumulativeFdcMonths: 0, currentFdcMonths: 0, prior6mAvgWageKhr: 7500000, semesterWorkedDays: 156, priorFdcGrossWagesKhr: 0, isFdcExpiryMonth: false, salaryCurrency: 'KHR', baseSalaryNative: 7500000, eligibleDependents: 2, isResident: true, fdcCapFlag: 'N/A_UDC' },
];

const PROD_STATUTORY_PAYLOAD = {
  jurisdiction: 'KH-MLVT-GDT-2026',
  snapshot_tag: 'KH-MLVT-GDT-2026.1',
  night_window: '22:00-05:00',
  working_days_per_month: 26,
  working_hours_per_month: 208,
  overtime_multipliers: {
    day_ot: 1.5,
    night_shift_22_05_diff: 0.3,
    night_ot_22_05: 2.0,
    holiday_normal_extra: 1.0,
    holiday_ot: 2.0,
    rest_day_ot: 2.0,
  },
  sick_leave_tiers: {
    mode: '3_TIER_MLVT',
    tier1_days_max: 30,
    tier1_pay_ratio: 1.0,
    tier2_days_max: 90,
    tier2_pay_ratio: 0.6,
    tier2_deduction_ratio: 0.4,
    tier3_pay_ratio: 0.0,
    tier3_deduction_ratio: 1.0,
  },
  nssf: {
    risk_health_min_khr: 200000,
    risk_health_floor_khr: 200000,
    pension_min_khr: 400000, // Sub-Decree 32 production default
    pension_floor_khr: 400000,
    wage_ceiling_khr: 1200000,
    occupational_risk_employer: 0.008,
    health_employer: 0.026,
    pension_employer: 0.02,
    pension_employee: 0.02,
  },
  gdt_tos: {
    dependent_relief_khr: 150000,
    non_resident_flat_rate: 0.2,
    fringe_benefits_tax_rate: 0.2,
    brackets_khr: [
      { min_inclusive: 0, max_inclusive: 1500000, rate: 0.0, deduction_khr: 0 },
      { min_inclusive: 1500001, max_inclusive: 2000000, rate: 0.05, deduction_khr: 75000 },
      { min_inclusive: 2000001, max_inclusive: 8500000, rate: 0.1, deduction_khr: 175000 },
      { min_inclusive: 8500001, max_inclusive: 12500000, rate: 0.15, deduction_khr: 600000 },
      { min_inclusive: 12500001, max_inclusive: null, rate: 0.2, deduction_khr: 1225000 },
    ],
  },
  prakas_443: {
    semester_days_base: 156,
    min_tenure_months: 6,
    mid_semester_min_days: 78,
    full_semester_indemnity_days: 7.5,
    mid_semester_indemnity_days: 3.75,
    annual_tax_exempt_cap_khr: 4000000,
  },
  fdc: {
    severance_rate: 0.05,
    max_cumulative_months: 24,
    warning_months: 21,
  },
  net_khr_rounding_step: 100,
  fx_policy: {
    mode: 'MANUAL_WITH_NBC_PREFILL',
    require_explicit_rate: true,
    allow_hardcoded_fallback: false,
  },
};

const PARITY_STATUTORY_PAYLOAD = {
  ...PROD_STATUTORY_PAYLOAD,
  snapshot_tag: 'JL-SEED-V1-PARITY',
  nssf: {
    ...PROD_STATUTORY_PAYLOAD.nssf,
    pension_min_khr: 200000, // Frozen JL-SEED-V1 parity baseline (exact 0 KHR diff on 118,390,525 KHR)
    pension_floor_khr: 200000,
  },
  parity_baseline_total_net_khr: 118390525,
};

const SEED_TENANTS = [
  {
    domainSlug: 'jl-enterprise',
    companyName: 'JL Enterprise',
    khmerName: 'សិប្បកម្ម ជេអិល',
    taxId: 'KH-MOCK-JL-001',
    defaultCurrency: 'USD',
  },
  {
    domainSlug: 'thea-sreyneath',
    companyName: 'Thea Sreyneath',
    khmerName: 'ធា ស្រីនាថ',
    taxId: 'KH-MOCK-TS-002',
    defaultCurrency: 'USD',
  },
  {
    domainSlug: 'kd-enterprise',
    companyName: 'KD',
    khmerName: 'ខេឌី',
    taxId: 'KH-MOCK-KD-003',
    defaultCurrency: 'USD',
  },
] as const;

const ROLE_DEFS: Array<{
  roleName: string;
  grants: Array<{ effect: GrantEffect; permissionTarget: string; scopeTier: ScopeTier }>;
}> = [
  {
    roleName: 'OWNER',
    grants: [
      { effect: GrantEffect.ALLOW, permissionTarget: '*:*', scopeTier: ScopeTier.TENANT },
      { effect: GrantEffect.ALLOW, permissionTarget: 'employees:read:salary', scopeTier: ScopeTier.TENANT },
      { effect: GrantEffect.ALLOW, permissionTarget: 'employees:edit:salary', scopeTier: ScopeTier.TENANT },
      { effect: GrantEffect.ALLOW, permissionTarget: 'employees:read:national_id', scopeTier: ScopeTier.TENANT },
      { effect: GrantEffect.ALLOW, permissionTarget: 'employees:read:bank_account', scopeTier: ScopeTier.TENANT },
      { effect: GrantEffect.ALLOW, permissionTarget: 'payroll:approve', scopeTier: ScopeTier.TENANT },
    ],
  },
  {
    roleName: 'HR_ADMIN',
    grants: [
      { effect: GrantEffect.ALLOW, permissionTarget: 'employees:list', scopeTier: ScopeTier.TENANT },
      { effect: GrantEffect.ALLOW, permissionTarget: 'employees:read', scopeTier: ScopeTier.TENANT },
      { effect: GrantEffect.ALLOW, permissionTarget: 'employees:edit', scopeTier: ScopeTier.TENANT },
      { effect: GrantEffect.ALLOW, permissionTarget: 'employees:create', scopeTier: ScopeTier.TENANT },
      { effect: GrantEffect.ALLOW, permissionTarget: 'leave_requests:approve', scopeTier: ScopeTier.TENANT },
      { effect: GrantEffect.ALLOW, permissionTarget: 'attendance:read', scopeTier: ScopeTier.TENANT },
      { effect: GrantEffect.ALLOW, permissionTarget: 'attendance:edit:check_out', scopeTier: ScopeTier.TENANT },
      { effect: GrantEffect.ALLOW, permissionTarget: 'recruitment:read', scopeTier: ScopeTier.TENANT },
      { effect: GrantEffect.ALLOW, permissionTarget: 'recruitment:edit', scopeTier: ScopeTier.TENANT },
      { effect: GrantEffect.DENY, permissionTarget: 'employees:edit:salary', scopeTier: ScopeTier.TENANT },
    ],
  },
  {
    roleName: 'BRANCH_MANAGER',
    grants: [
      { effect: GrantEffect.ALLOW, permissionTarget: 'employees:list', scopeTier: ScopeTier.BRANCH },
      { effect: GrantEffect.ALLOW, permissionTarget: 'employees:read', scopeTier: ScopeTier.BRANCH },
      { effect: GrantEffect.ALLOW, permissionTarget: 'attendance:read', scopeTier: ScopeTier.BRANCH },
      { effect: GrantEffect.ALLOW, permissionTarget: 'attendance:edit:check_out', scopeTier: ScopeTier.BRANCH },
      { effect: GrantEffect.ALLOW, permissionTarget: 'leave_requests:approve', scopeTier: ScopeTier.BRANCH },
      { effect: GrantEffect.DENY, permissionTarget: 'employees:read:salary', scopeTier: ScopeTier.TENANT },
    ],
  },
  {
    roleName: 'EMPLOYEE',
    grants: [
      { effect: GrantEffect.ALLOW, permissionTarget: 'employees:read', scopeTier: ScopeTier.SELF },
      { effect: GrantEffect.ALLOW, permissionTarget: 'attendance:create', scopeTier: ScopeTier.SELF },
      { effect: GrantEffect.ALLOW, permissionTarget: 'attendance:read', scopeTier: ScopeTier.SELF },
      { effect: GrantEffect.ALLOW, permissionTarget: 'leave_requests:create', scopeTier: ScopeTier.SELF },
      { effect: GrantEffect.ALLOW, permissionTarget: 'leave_requests:edit', scopeTier: ScopeTier.SELF },
      { effect: GrantEffect.DENY, permissionTarget: 'payroll:approve', scopeTier: ScopeTier.TENANT },
    ],
  },
];

const LEAVE_TYPES_CATALOG = [
  { code: 'AL', nameEn: 'Annual Leave', nameKh: 'ច្បាប់ឈប់សម្រាកប្រចាំឆ្នាំ', isPaid: true, annualQuotaDays: 18, requiresDoc: false, isStatutory: true },
  { code: 'HL', nameEn: 'Compensatory Leave', nameKh: 'ច្បាប់សងថ្ងៃធ្វើការ', isPaid: true, annualQuotaDays: 12, requiresDoc: false, isStatutory: false },
  { code: 'ML', nameEn: 'Maternity Leave', nameKh: 'ច្បាប់សម្រាលកូន', isPaid: true, annualQuotaDays: 90, requiresDoc: true, isStatutory: true },
  { code: 'PL', nameEn: 'Paternity Leave', nameKh: 'ច្បាប់បិតុភាព', isPaid: true, annualQuotaDays: 7, requiresDoc: true, isStatutory: false },
  { code: 'SL', nameEn: 'Sick Leave', nameKh: 'ច្បាប់ឈប់សម្រាកឈឺ', isPaid: true, annualQuotaDays: 180, requiresDoc: true, isStatutory: true },
  { code: 'SP', nameEn: 'Special Leave', nameKh: 'ច្បាប់ពិសេស', isPaid: true, annualQuotaDays: 7, requiresDoc: false, isStatutory: true },
  { code: 'TL', nameEn: 'Travel / Business Leave', nameKh: 'ច្បាប់បេសកកម្ម', isPaid: true, annualQuotaDays: 30, requiresDoc: false, isStatutory: false },
  { code: 'UL', nameEn: 'Unpaid Leave', nameKh: 'ច្បាប់ឈប់សម្រាកឥតប្រាក់ឈ្នួល', isPaid: false, annualQuotaDays: 365, requiresDoc: false, isStatutory: false },
];

const BRANCH_DEFS = [
  {
    code: 'JL-PP-HQ',
    name: 'JL Enterprise PP',
    isPilot: true,
    lat: 11.5564,
    lng: 104.9282,
    radiusMeters: 150,
    deviceIps: ['10.10.1.10'],
    rangeLabel: 'PP HQ Range (10001-19999)',
    minId: 10001,
    maxId: 19999,
  },
  {
    code: 'TS-PP-PN',
    name: 'Theasreyneth Prek Pnov',
    isPilot: false,
    lat: 11.6531,
    lng: 104.8634,
    radiusMeters: 200,
    deviceIps: ['10.10.2.10'],
    rangeLabel: 'Prek Pnov Range (20001-29999)',
    minId: 20001,
    maxId: 29999,
  },
  {
    code: 'TS-PV-NL',
    name: 'Theasreyneth Neak Loeung',
    isPilot: false,
    lat: 11.2597,
    lng: 105.2806,
    radiusMeters: 200,
    deviceIps: ['10.10.3.10'],
    rangeLabel: 'Neak Loeung Range (30001-39999)',
    minId: 30001,
    maxId: 39999,
  },
] as const;

const SYSTEM_METRICS = [
  { metricKey: 'present_days', labelEn: 'Present Days', labelKh: 'ថ្ងៃវត្តមាន', unitLabel: 'day', aggregation: MetricAggregation.SUM, source: MetricSource.ATTENDANCE_ENGINE, isSystem: true },
  { metricKey: 'worked_hours', labelEn: 'Worked Hours', labelKh: 'ម៉ោងធ្វើការ', unitLabel: 'hr', aggregation: MetricAggregation.SUM, source: MetricSource.ATTENDANCE_ENGINE, isSystem: true },
  { metricKey: 'day_ot_hours', labelEn: 'Day OT Hours', labelKh: 'ម៉ោងថែមពេលថ្ងៃ', unitLabel: 'hr', aggregation: MetricAggregation.SUM, source: MetricSource.ATTENDANCE_ENGINE, isSystem: true },
  { metricKey: 'night_22_05_hours', labelEn: 'Night 22:00-05:00 Hours', labelKh: 'ម៉ោងយប់ 22:00-05:00', unitLabel: 'hr', aggregation: MetricAggregation.SUM, source: MetricSource.ATTENDANCE_ENGINE, isSystem: true },
  { metricKey: 'night_ot_22_05_hours', labelEn: 'Night OT Hours', labelKh: 'ម៉ោងថែមពេលយប់', unitLabel: 'hr', aggregation: MetricAggregation.SUM, source: MetricSource.ATTENDANCE_ENGINE, isSystem: true },
  { metricKey: 'holiday_normal_hours', labelEn: 'Holiday Normal Hours', labelKh: 'ម៉ោងបុណ្យធម្មតា', unitLabel: 'hr', aggregation: MetricAggregation.SUM, source: MetricSource.ATTENDANCE_ENGINE, isSystem: true },
  { metricKey: 'holiday_ot_hours', labelEn: 'Holiday OT Hours', labelKh: 'ម៉ោងថែមថ្ងៃបុណ្យ', unitLabel: 'hr', aggregation: MetricAggregation.SUM, source: MetricSource.ATTENDANCE_ENGINE, isSystem: true },
  { metricKey: 'rest_day_hours', labelEn: 'Rest Day Hours', labelKh: 'ម៉ោងថ្ងៃសម្រាក', unitLabel: 'hr', aggregation: MetricAggregation.SUM, source: MetricSource.ATTENDANCE_ENGINE, isSystem: true },
];

const APPROVAL_POLICIES = [
  { actionKey: 'leave.request', requireApproval: true, allowTelegramTap: true, requireStepUpMfa: false },
  { actionKey: 'ot.request', requireApproval: true, allowTelegramTap: true, requireStepUpMfa: false },
  { actionKey: 'shift.swap', requireApproval: true, allowTelegramTap: true, requireStepUpMfa: false },
  { actionKey: 'attendance.adjust', requireApproval: true, allowTelegramTap: true, requireStepUpMfa: false },
  { actionKey: 'rule.publish', requireApproval: true, allowTelegramTap: false, requireStepUpMfa: true },
  { actionKey: 'payroll.lock', requireApproval: true, allowTelegramTap: false, requireStepUpMfa: true },
  { actionKey: 'payroll.component.publish', requireApproval: true, allowTelegramTap: false, requireStepUpMfa: true },
  { actionKey: 'rbac.tenant_grant', requireApproval: true, allowTelegramTap: false, requireStepUpMfa: true },
];

const CUSTOM_FIELD_DEFS = [
  { entityType: 'employees', fieldKey: 'fdc_24m_cap_flag', labelEn: 'FDC 24-Month Cap Flag', labelKh: 'សញ្ញាព្រមានកុងត្រា FDC ២៤ខែ', dataType: 'STRING', sensitivity: 'Personal' },
  { entityType: 'employees', fieldKey: 'legacy_branch_code', labelEn: 'Legacy Branch Code', labelKh: 'កូដសាខាចាស់', dataType: 'STRING', sensitivity: 'Basic' },
];

const TIER_MAP: Record<string, RankTier> = {
  A: RankTier.A,
  B: RankTier.B,
  C: RankTier.C,
  D: RankTier.D,
};

function loadDatasetJson<T>(datasetDir: string, filename: string): T {
  const fullPath = resolve(datasetDir, filename);
  return JSON.parse(readFileSync(fullPath, 'utf8')) as T;
}

export async function seedJlV1(prisma: PrismaClient): Promise<void> {
  loadDotEnvIfNeeded();

  const piiKey = parseKey('PII_ENCRYPTION_KEY', process.env.PII_ENCRYPTION_KEY);
  const telegramKey = parseKey('TELEGRAM_BOT_SECRET_KEY', process.env.TELEGRAM_BOT_SECRET_KEY);

  // DEV-ONLY password — override with SEED_DEFAULT_PASSWORD in local/CI environments.
  const devPassword = process.env.SEED_DEFAULT_PASSWORD || 'NexhrDev!2027';
  const passwordHash = await argon2.hash(devPassword, { type: argon2.argon2id });

  const datasetDir =
    process.env.JL_SEED_V1_DIR ||
    resolve(__dirname, '../../doc/thesis/datasets/jl_seed_v1');

  const manifest = loadDatasetJson<{
    working_schedules: Array<{
      schedule_id: string;
      name: string;
      days_covered: string[];
      shift_codes: string[];
      periods: Array<{ label: string; start: string; end: string; hours: number }>;
      daily_hours: number;
      weekly_hours: number;
      crosses_midnight: boolean;
      branch?: string;
    }>;
  }>(datasetDir, 'FROZEN_MANIFEST.json');

  const attendanceFixtures = loadDatasetJson<{
    cases: Array<{
      case_id: string;
      category: string;
      description: string;
      input: Record<string, unknown>;
      expected: Record<string, unknown>;
    }>;
  }>(datasetDir, 'attendance_leave_fixtures.json');

  const cvBenchmark = loadDatasetJson<{
    requisitions: Array<{
      job_id: string;
      title_en: string;
      title_km: string;
      department: string;
      branch: string;
      must_have_skills: string[];
      preferred_skills: string[];
      min_years_experience: number;
      rubric_weights: Record<string, number>;
      tier_cutoffs: Record<string, number>;
    }>;
    candidates: Array<{
      candidate_id: string;
      job_id: string;
      anonymized_code: string;
      format: string;
      language_mix: string;
      years_experience: number;
      education_level: string;
      expected_matched_skills: string[];
      sections: Record<string, string>;
      knockout_checks: Record<string, unknown>;
      hr_ground_truth: {
        relevance_score: number;
        tier: string;
        rank_within_job: number;
        hr_notes: string;
      };
    }>;
  }>(datasetDir, 'cv_benchmark_30_en_km.json');

  const rbacFixtures = loadDatasetJson<{
    cases: Array<{ case_id: string; description: string }>;
  }>(datasetDir, 'rbac_permission_fixtures.json');

  const prodHash = sha256Hex(JSON.stringify(PROD_STATUTORY_PAYLOAD));
  const parityHash = sha256Hex(JSON.stringify(PARITY_STATUTORY_PAYLOAD));

  // ---------------------------------------------------------------------------
  // 1. Seed 3 Tenants (Global table, no RLS)
  // ---------------------------------------------------------------------------
  const tenantsBySlug = new Map<string, { tenantId: string; companyName: string }>();
  for (const t of SEED_TENANTS) {
    const tenant = await prisma.tenant.upsert({
      where: { domainSlug: t.domainSlug },
      update: { companyName: t.companyName, khmerName: t.khmerName, taxId: t.taxId },
      create: {
        domainSlug: t.domainSlug,
        companyName: t.companyName,
        khmerName: t.khmerName,
        taxId: t.taxId,
        defaultCurrency: t.defaultCurrency,
        status: 'ACTIVE',
      },
    });
    tenantsBySlug.set(t.domainSlug, { tenantId: tenant.tenantId, companyName: tenant.companyName });
  }

  const jlTenant = tenantsBySlug.get('jl-enterprise')!;
  const tsTenant = tenantsBySlug.get('thea-sreyneath')!;
  const kdTenant = tenantsBySlug.get('kd-enterprise')!;

  // ---------------------------------------------------------------------------
  // 2. Seed 5 Demo UserAccounts (Global table, no RLS; Argon2id dev hashes)
  // ---------------------------------------------------------------------------
  const demoEmails = [
    'owner@jl-enterprise.kh',
    'hr@jl-enterprise.kh',
    'manager@jl-enterprise.kh',
    'employee@jl-enterprise.kh',
    'admin@kd-enterprise.kh',
  ] as const;

  const userIds = new Map<string, string>();
  for (const email of demoEmails) {
    const user = await prisma.userAccount.upsert({
      where: { email },
      update: { status: 'ACTIVE' },
      create: {
        email,
        passwordHash,
        tokenVersion: 1,
        mfaEnabled: false,
        status: 'ACTIVE',
      },
    });
    userIds.set(email, user.userId);
  }

  // ---------------------------------------------------------------------------
  // 3. Seed Roles, RoleGrants, LeaveTypes, PayGroup, Metrics, Snapshots per Tenant
  // ---------------------------------------------------------------------------
  const roleMapByTenant = new Map<string, Map<string, string>>();
  const prodSnapshotByTenant = new Map<string, string>();
  const paritySnapshotByTenant = new Map<string, string>();

  for (const { tenantId, companyName } of tenantsBySlug.values()) {
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_tenant_id', ${tenantId}, true)`;

      // Production default snapshot (KH-MLVT-GDT-2026.1, PUBLISHED, Sub-Decree 32 400k KHR floor)
      // Must check findUnique before create because frozen snapshot trigger blocks UPDATE.
      let prodSnap = await tx.knowledgeRuleSnapshot.findUnique({
        where: {
          tenantId_moduleKey_versionTag: {
            tenantId,
            moduleKey: RuleModuleKey.PAYROLL,
            versionTag: 'KH-MLVT-GDT-2026.1',
          },
        },
      });
      if (!prodSnap) {
        prodSnap = await tx.knowledgeRuleSnapshot.create({
          data: {
            tenantId,
            moduleKey: RuleModuleKey.PAYROLL,
            versionTag: 'KH-MLVT-GDT-2026.1',
            rulePayload: PROD_STATUTORY_PAYLOAD,
            validFrom: new Date('2026-01-01T00:00:00.000Z'),
            validTo: null,
            frozenHash: prodHash,
            status: 'PUBLISHED',
            publishedAt: new Date('2026-01-01T00:00:00.000Z'),
          },
        });
      }
      prodSnapshotByTenant.set(tenantId, prodSnap.snapshotId);

      // Frozen JL-SEED-V1 parity snapshot (JL-SEED-V1-PARITY, SUPERSEDED, non-overlapping range, 200k KHR floor)
      let paritySnap = await tx.knowledgeRuleSnapshot.findUnique({
        where: {
          tenantId_moduleKey_versionTag: {
            tenantId,
            moduleKey: RuleModuleKey.PAYROLL,
            versionTag: 'JL-SEED-V1-PARITY',
          },
        },
      });
      if (!paritySnap) {
        paritySnap = await tx.knowledgeRuleSnapshot.create({
          data: {
            tenantId,
            moduleKey: RuleModuleKey.PAYROLL,
            versionTag: 'JL-SEED-V1-PARITY',
            rulePayload: PARITY_STATUTORY_PAYLOAD,
            validFrom: new Date('2025-12-01T00:00:00.000Z'),
            validTo: new Date('2026-01-01T00:00:00.000Z'),
            frozenHash: parityHash,
            status: 'SUPERSEDED',
            publishedAt: new Date('2025-12-01T00:00:00.000Z'),
            supersedesId: null,
          },
        });
      }
      paritySnapshotByTenant.set(tenantId, paritySnap.snapshotId);

      // Recruitment rule snapshot (for JobRequisition FK)
      let recruitSnap = await tx.knowledgeRuleSnapshot.findUnique({
        where: {
          tenantId_moduleKey_versionTag: {
            tenantId,
            moduleKey: RuleModuleKey.RECRUITMENT,
            versionTag: 'JL-SEED-V1-RUBRIC',
          },
        },
      });
      if (!recruitSnap) {
        const rubricPayload = { w_det: 0.45, w_bm25: 0.3, w_sem: 0.25, tier_cutoffs: { A: 85, B: 70, C: 50 } };
        await tx.knowledgeRuleSnapshot.create({
          data: {
            tenantId,
            moduleKey: RuleModuleKey.RECRUITMENT,
            versionTag: 'JL-SEED-V1-RUBRIC',
            rulePayload: rubricPayload,
            validFrom: new Date('2026-01-01T00:00:00.000Z'),
            frozenHash: sha256Hex(JSON.stringify(rubricPayload)),
            status: 'PUBLISHED',
            publishedAt: new Date('2026-01-01T00:00:00.000Z'),
          },
        });
      }

      // Roles & granular RoleGrants
      const rMap = new Map<string, string>();
      for (const rd of ROLE_DEFS) {
        const role = await tx.role.upsert({
          where: { tenantId_roleName: { tenantId, roleName: rd.roleName } },
          update: {
            permissionStrings: rd.grants
              .filter((g) => g.effect === GrantEffect.ALLOW)
              .map((g) => g.permissionTarget),
          },
          create: {
            tenantId,
            roleName: rd.roleName,
            permissionStrings: rd.grants
              .filter((g) => g.effect === GrantEffect.ALLOW)
              .map((g) => g.permissionTarget),
            isSystemDefault: true,
          },
        });
        rMap.set(rd.roleName, role.roleId);

        const existingGrants = await tx.roleGrant.findMany({
          where: { tenantId, roleId: role.roleId },
          select: { effect: true, permissionTarget: true, scopeTier: true },
        });
        const existingKeys = new Set(
          existingGrants.map((g) => `${g.effect}|${g.permissionTarget}|${g.scopeTier}`),
        );
        const missingGrants = rd.grants.filter(
          (g) => !existingKeys.has(`${g.effect}|${g.permissionTarget}|${g.scopeTier}`),
        );
        if (missingGrants.length > 0) {
          await tx.roleGrant.createMany({
            data: missingGrants.map((g) => ({
              tenantId,
              roleId: role.roleId,
              effect: g.effect,
              permissionTarget: g.permissionTarget,
              scopeTier: g.scopeTier,
            })),
          });
        }
      }
      roleMapByTenant.set(tenantId, rMap);

      // Leave types (strictly separated from ShiftSchedule codes)
      for (const lt of LEAVE_TYPES_CATALOG) {
        await tx.leaveType.upsert({
          where: { tenantId_code: { tenantId, code: lt.code } },
          update: {},
          create: { tenantId, ...lt },
        });
      }

      // PayGroup (FIXED_26)
      await tx.payGroup.upsert({
        where: { tenantId_code: { tenantId, code: 'FIXED_26' } },
        update: {},
        create: {
          tenantId,
          code: 'FIXED_26',
          nameEn: 'Standard Monthly (26-Day Divisor)',
          nameKh: 'ប្រាក់ខែប្រចាំខែស្តង់ដារ (២៦ ថ្ងៃ)',
          cycleType: PayrollCycleType.MONTHLY,
          divisorMode: DivisorMode.FIXED_26,
          defaultCurrency: 'USD',
          mtdTaxTrueUp: true,
          minNetPayKhr: 0,
        },
      });

      // Countable metrics
      for (const m of SYSTEM_METRICS) {
        await tx.countableMetricDefinition.upsert({
          where: { tenantId_metricKey: { tenantId, metricKey: m.metricKey } },
          update: {},
          create: { tenantId, ...m },
        });
      }

      // Approval policies (idempotent check by actionKey)
      const existingPolicies = await tx.approvalPolicy.findMany({
        where: { tenantId },
        select: { actionKey: true },
      });
      const existingPolicyKeys = new Set(existingPolicies.map((p) => p.actionKey));
      for (const pol of APPROVAL_POLICIES) {
        if (!existingPolicyKeys.has(pol.actionKey)) {
          await tx.approvalPolicy.create({
            data: { tenantId, ...pol, priority: 100 },
          });
        }
      }

      // Custom field definitions
      for (const cf of CUSTOM_FIELD_DEFS) {
        await tx.customFieldDefinition.upsert({
          where: {
            tenantId_entityType_fieldKey: {
              tenantId,
              entityType: cf.entityType,
              fieldKey: cf.fieldKey,
            },
          },
          update: {},
          create: { tenantId, ...cf },
        });
      }

      // Seed TelegramBotConfig with encrypted mock token for jl-enterprise (keyed by TELEGRAM_BOT_SECRET_KEY)
      if (tenantId === jlTenant.tenantId) {
        await tx.telegramBotConfig.upsert({
          where: { tenantId },
          update: {},
          create: {
            tenantId,
            botTokenEnc: encryptAesGcm('0000000000:MOCK_DEV_ONLY_TELEGRAM_BOT_TOKEN', telegramKey),
            botUsername: 'nexhr_jl_dev_bot',
            hrGroupChatId: '-1000000000000',
            isEnabled: false,
          },
        });
      }
    });
    console.log(`[seed-jl-v1] Base config seeded for tenant: ${companyName} (${tenantId})`);
  }

  // ---------------------------------------------------------------------------
  // 4. Seed TenantMemberships & UserRoles
  // ---------------------------------------------------------------------------
  const membershipSpecs: Array<{
    tenantId: string;
    email: string;
    roleName: string;
    isDefault: boolean;
  }> = [
    { tenantId: jlTenant.tenantId, email: 'owner@jl-enterprise.kh', roleName: 'OWNER', isDefault: true },
    { tenantId: tsTenant.tenantId, email: 'owner@jl-enterprise.kh', roleName: 'OWNER', isDefault: false },
    { tenantId: jlTenant.tenantId, email: 'hr@jl-enterprise.kh', roleName: 'HR_ADMIN', isDefault: true },
    { tenantId: jlTenant.tenantId, email: 'manager@jl-enterprise.kh', roleName: 'BRANCH_MANAGER', isDefault: true },
    { tenantId: jlTenant.tenantId, email: 'employee@jl-enterprise.kh', roleName: 'EMPLOYEE', isDefault: true },
    { tenantId: kdTenant.tenantId, email: 'admin@kd-enterprise.kh', roleName: 'OWNER', isDefault: true },
  ];

  for (const spec of membershipSpecs) {
    const userId = userIds.get(spec.email)!;
    const roleId = roleMapByTenant.get(spec.tenantId)!.get(spec.roleName)!;
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_tenant_id', ${spec.tenantId}, true)`;
      const membership = await tx.tenantMembership.upsert({
        where: { tenantId_userId: { tenantId: spec.tenantId, userId } },
        update: { isDefault: spec.isDefault, status: 'ACTIVE' },
        create: {
          tenantId: spec.tenantId,
          userId,
          isDefault: spec.isDefault,
          status: 'ACTIVE',
        },
      });
      await tx.userRole.upsert({
        where: {
          tenantId_membershipId_roleId: {
            tenantId: spec.tenantId,
            membershipId: membership.membershipId,
            roleId,
          },
        },
        update: {},
        create: {
          tenantId: spec.tenantId,
          membershipId: membership.membershipId,
          roleId,
        },
      });
    });
  }

  // ---------------------------------------------------------------------------
  // 5. Seed JL Enterprise: 3 Branches (PostGIS), Depts, Schedules, Devices,
  //    30 Employees + Contracts, LeaveBalances, 60 Att/Leave Fixtures,
  //    3 JobRequisitions + 30 Bilingual CVs, WORM Audit Log
  // ---------------------------------------------------------------------------
  await prisma.$transaction(async (tx) => {
    const tenantId = jlTenant.tenantId;
    await tx.$executeRaw`SELECT set_config('app.current_tenant_id', ${tenantId}, true)`;

    const payGroup = await tx.payGroup.findUniqueOrThrow({
      where: { tenantId_code: { tenantId, code: 'FIXED_26' } },
    });

    // Branches with PostGIS center_point + disjoint DeviceNumberRange
    const branchIdByName = new Map<string, string>();
    const branchIdByCode = new Map<string, string>();
    for (const b of BRANCH_DEFS) {
      let branch = await tx.branch.findFirst({
        where: { tenantId, branchName: b.name },
      });
      if (!branch) {
        branch = await tx.branch.create({
          data: {
            tenantId,
            branchName: b.name,
            isPilot: b.isPilot,
            radiusMeters: b.radiusMeters,
            deviceIps: [...b.deviceIps],
          },
        });
      }
      await tx.$executeRaw`
        UPDATE branches
           SET center_point = ST_SetSRID(ST_MakePoint(${b.lng}, ${b.lat}), 4326)::geography
         WHERE branch_id = ${branch.branchId}::uuid
           AND center_point IS NULL
      `;
      branchIdByName.set(b.name, branch.branchId);
      branchIdByCode.set(b.code, branch.branchId);

      // Disjoint DeviceNumberRange per branch
      const existingRange = await tx.deviceNumberRange.findFirst({
        where: { tenantId, scope: EnrollRangeScope.BRANCH, branchId: branch.branchId },
      });
      if (!existingRange) {
        await tx.deviceNumberRange.create({
          data: {
            tenantId,
            scope: EnrollRangeScope.BRANCH,
            branchId: branch.branchId,
            label: b.rangeLabel,
            minId: b.minId,
            maxId: b.maxId,
            nextCandidate: b.minId,
            recyclePolicy: EnrollRecyclePolicy.NEVER,
            status: 'ACTIVE',
          },
        });
      }
    }

    // Departments
    const deptNames = [...new Set(JL_EMPLOYEES_30.map((e) => e.department))];
    const deptIdByName = new Map<string, string>();
    for (const deptName of deptNames) {
      let dept = await tx.department.findFirst({ where: { tenantId, deptName } });
      if (!dept) {
        dept = await tx.department.create({
          data: {
            tenantId,
            branchId: branchIdByCode.get('JL-PP-HQ')!,
            deptName,
            costCenterCode: `CC-${deptName.toUpperCase().replace(/[^A-Z0-9]+/g, '-').slice(0, 12)}`,
          },
        });
      }
      deptIdByName.set(deptName, dept.departmentId);
    }

    // Biometric devices: 2x TM-AI06F + 1x TM20
    const deviceSpecs = [
      {
        serialNumber: 'SN-JL-HQ-01',
        hwFingerprint: 'FP-JL-HQ-01',
        modelName: 'TM-AI06F',
        protocol: BiometricProtocol.TIMMY_AIFACE_WS,
        branchCode: 'JL-PP-HQ',
      },
      {
        serialNumber: 'SN-JL-PN-02',
        hwFingerprint: 'FP-JL-PN-02',
        modelName: 'TM-AI06F',
        protocol: BiometricProtocol.TIMMY_AIFACE_WS,
        branchCode: 'TS-PP-PN',
      },
      {
        serialNumber: 'SN-JL-NL-03',
        hwFingerprint: 'FP-JL-NL-03',
        modelName: 'TM20',
        protocol: BiometricProtocol.TIMMY_AIFACE_HTTP,
        branchCode: 'TS-PV-NL',
      },
    ] as const;

    const deviceIdBySn = new Map<string, string>();
    for (const ds of deviceSpecs) {
      const dev = await tx.biometricDevice.upsert({
        where: { serialNumber: ds.serialNumber },
        update: { hwFingerprint: ds.hwFingerprint, deviceStatus: DeviceStatus.ACTIVE },
        create: {
          tenantId,
          branchId: branchIdByCode.get(ds.branchCode)!,
          serialNumber: ds.serialNumber,
          hwFingerprint: ds.hwFingerprint,
          modelName: ds.modelName,
          protocol: ds.protocol,
          deviceStatus: DeviceStatus.ACTIVE,
          syncMode: DeviceSyncMode.MANUAL_ON_DEMAND,
          displayNameMode: DeviceDisplayNameMode.EN_ONLY,
          isActive: true,
        },
      });
      deviceIdBySn.set(ds.serialNumber, dev.deviceId);
    }

    // Working-time ShiftSchedules from FROZEN_MANIFEST.json
    const shiftIdByName = new Map<string, string>();
    for (const ws of manifest.working_schedules) {
      let shift = await tx.shiftSchedule.findFirst({ where: { tenantId, shiftName: ws.name } });
      if (!shift) {
        const firstPeriod = ws.periods[0];
        const lastPeriod = ws.periods[ws.periods.length - 1];
        shift = await tx.shiftSchedule.create({
          data: {
            tenantId,
            branchId: ws.branch ? (branchIdByName.get(ws.branch) ?? null) : null,
            shiftName: ws.name,
            startTime: firstPeriod?.start ?? null,
            endTime: lastPeriod?.end ?? null,
            segmentsJson: ws.periods,
            durationMinutes: Math.round(ws.daily_hours * 60),
            crossesMidnight: ws.crosses_midnight,
            breakMinutes: ws.periods.length > 1 ? 60 : 0,
            graceMinutes: 15,
            roundingMinutes: 5,
            weeklyPatternJson: { schedule_id: ws.schedule_id, days: ws.days_covered, shift_codes: ws.shift_codes },
          },
        });
      }
      shiftIdByName.set(ws.schedule_id, shift.shiftId);
    }

    // 30 JL Employees + Bi-Temporal EmploymentContracts + LeaveBalances
    const employeeUserId = userIds.get('employee@jl-enterprise.kh')!;
    const alType = await tx.leaveType.findUniqueOrThrow({ where: { tenantId_code: { tenantId, code: 'AL' } } });
    const slType = await tx.leaveType.findUniqueOrThrow({ where: { tenantId_code: { tenantId, code: 'SL' } } });
    const employeeIdByCode = new Map<string, string>();

    for (let i = 0; i < JL_EMPLOYEES_30.length; i++) {
      const row = JL_EMPLOYEES_30[i];
      const branchId = branchIdByName.get(row.branchName)!;
      const departmentId = deptIdByName.get(row.department)!;
      const isLinkedDemoEmployee = row.code === 'JL-001';
      const devicePin = String(10001 + i);

      let emp = await tx.employee.findUnique({
        where: { tenantId_employeeCode: { tenantId, employeeCode: row.code } },
      });
      if (!emp) {
        emp = await tx.employee.create({
          data: {
            tenantId,
            branchId,
            departmentId,
            userId: isLinkedDemoEmployee ? employeeUserId : null,
            employeeCode: row.code,
            fullNameEn: row.fullNameEn,
            fullNameKh: row.fullNameKh,
            nationalIdEnc: encryptAesGcm(`KH-SYNTH-${row.code}`, piiKey),
            nssfId: `NSSF-SYNTH-${row.code}`,
            bankCode: 'ABA',
            bankAccountEnc: encryptAesGcm(`000${String(i + 1).padStart(6, '0')}`, piiKey),
            dependentsCount: row.eligibleDependents,
            residencyStatus: row.isResident ? 'RESIDENT' : 'NON_RESIDENT',
            enableSalaryTax: true,
            enableSeniority: row.contractType === 'UDC',
            payGroupId: payGroup.payGroupId,
            devicePin,
            hireDate: new Date(`${row.hireDate}T00:00:00.000Z`),
            status: 'ACTIVE',
            opening6mWageHistory: { avg_wage_khr: row.prior6mAvgWageKhr },
            openingWorkedDaysInSemester: row.semesterWorkedDays,
            openingLeaveBalances: { AL: 18, SL: 180 },
            customFields: {
              fdc_24m_cap_flag: row.fdcCapFlag,
              is_fdc_expiry_month: row.isFdcExpiryMonth,
            },
          },
        });
      }
      employeeIdByCode.set(row.code, emp.employeeId);

      // Bi-temporal contract (one active contract per seeded employee)
      const existingContract = await tx.employmentContract.findFirst({
        where: { tenantId, employeeId: emp.employeeId, status: 'RUNNING' },
      });
      if (!existingContract) {
        const cumulativeFdc = row.priorCumulativeFdcMonths + row.currentFdcMonths;
        await tx.employmentContract.create({
          data: {
            tenantId,
            employeeId: emp.employeeId,
            contractType: row.contractType === 'UDC' ? ContractType.UDC : ContractType.FDC,
            payBasis: PayBasis.MONTHLY_FIXED,
            baseSalaryEnc: encryptAesGcm(String(row.baseSalaryNative), piiKey),
            salaryCurrency: row.salaryCurrency,
            validFrom: new Date(`${row.hireDate}T00:00:00.000Z`),
            validTo: row.contractType === 'FDC' ? new Date('2026-12-31T00:00:00.000Z') : null,
            cumulativeFdcMonths: cumulativeFdc,
            priorCumulativeFdcMonths: row.priorCumulativeFdcMonths,
            priorFdcStartDate: row.contractType === 'FDC' ? new Date(`${row.hireDate}T00:00:00.000Z`) : null,
            priorFdcGrossWagesTotal: row.priorFdcGrossWagesKhr,
            probationMonths: 3,
            tacitUdcConversionPending: row.fdcCapFlag === 'TACIT_UDC_CONVERSION_PENDING',
            status: 'RUNNING',
          },
        });
      }

      // Opening Leave Balances (2026)
      await tx.leaveBalance.upsert({
        where: {
          tenantId_employeeId_leaveTypeId_year: {
            tenantId,
            employeeId: emp.employeeId,
            leaveTypeId: alType.leaveTypeId,
            year: 2026,
          },
        },
        update: {},
        create: {
          tenantId,
          employeeId: emp.employeeId,
          leaveTypeId: alType.leaveTypeId,
          year: 2026,
          openingDays: 18,
          accruedDays: 0,
          usedDays: 0,
          carriedDays: 0,
        },
      });
      await tx.leaveBalance.upsert({
        where: {
          tenantId_employeeId_leaveTypeId_year: {
            tenantId,
            employeeId: emp.employeeId,
            leaveTypeId: slType.leaveTypeId,
            year: 2026,
          },
        },
        update: {},
        create: {
          tenantId,
          employeeId: emp.employeeId,
          leaveTypeId: slType.leaveTypeId,
          year: 2026,
          openingDays: 180,
          accruedDays: 0,
          usedDays: 0,
          carriedDays: 0,
        },
      });
    }

    // 60 Attendance & Leave Fixtures -> RuleExecutionTrace (exact 60/60 coverage, composite PK idempotency)
    const paritySnapId = paritySnapshotByTenant.get(tenantId)!;
    const hqBranchId = branchIdByCode.get('JL-PP-HQ')!;
    const hqDeviceId = deviceIdBySn.get('SN-JL-HQ-01')!;
    const jl001Id = employeeIdByCode.get('JL-001')!;
    const defaultShiftId = shiftIdByName.get('SCH-MON-FRI') ?? null;

    for (let idx = 0; idx < attendanceFixtures.cases.length; idx++) {
      const fx = attendanceFixtures.cases[idx];
      const traceSeq = idx + 1;
      await tx.ruleExecutionTrace.upsert({
        where: { snapshotId_traceSeq: { snapshotId: paritySnapId, traceSeq } },
        update: {},
        create: {
          snapshotId: paritySnapId,
          traceSeq,
          tenantId,
          moduleKey: RuleModuleKey.ATTENDANCE_LEAVE,
          targetRecordId: jl001Id,
          factsSummary: { case_id: fx.case_id, category: fx.category, input: fx.input } as object,
          filterVerdict: fx.category,
          rankPosition: traceSeq,
          explainJson: { description: fx.description, expected: fx.expected } as object,
        },
      });

      // Also persist representative real AttendancePunch rows for fixtures carrying `punch_in`
      const punchInStr = typeof fx.input?.punch_in === 'string' ? fx.input.punch_in : null;
      if (punchInStr) {
        const punchedAt = new Date(punchInStr);
        if (!Number.isNaN(punchedAt.getTime())) {
          await tx.attendancePunch.upsert({
            where: { tenantId_idempotencyKey: { tenantId, idempotencyKey: `JL-SEED-${fx.case_id}-IN` } },
            update: {},
            create: {
              tenantId,
              employeeId: jl001Id,
              shiftId: defaultShiftId,
              branchId: hqBranchId,
              deviceId: hqDeviceId,
              punchedAt,
              source: PunchSource.DEVICE_WS,
              geofenceValid: true,
              idempotencyKey: `JL-SEED-${fx.case_id}-IN`,
            },
          });
        }
      }
    }

    // 3 JobRequisitions + 30 Bilingual CandidateApplications (encrypted PII)
    const recruitSnap = await tx.knowledgeRuleSnapshot.findUniqueOrThrow({
      where: {
        tenantId_moduleKey_versionTag: {
          tenantId,
          moduleKey: RuleModuleKey.RECRUITMENT,
          versionTag: 'JL-SEED-V1-RUBRIC',
        },
      },
    });
    const jobIdByCode = new Map<string, string>();
    for (const req of cvBenchmark.requisitions) {
      const deptId = deptIdByName.get(req.department) ?? deptIdByName.values().next().value!;
      const title = `${req.job_id}: ${req.title_en}`;
      let job = await tx.jobRequisition.findFirst({ where: { tenantId, jobTitle: title } });
      if (!job) {
        job = await tx.jobRequisition.create({
          data: {
            tenantId,
            departmentId: deptId,
            snapshotId: recruitSnap.snapshotId,
            jobTitle: title,
            requiredSkills: req.must_have_skills,
            rubricWeights: {
              job_code: req.job_id,
              title_km: req.title_km,
              preferred_skills: req.preferred_skills,
              min_years_experience: req.min_years_experience,
              weights: req.rubric_weights,
              tier_cutoffs: req.tier_cutoffs,
            },
            headcount: 1,
            status: JobStatus.OPEN,
          },
        });
      }
      jobIdByCode.set(req.job_id, job.jobId);
    }

    for (const cand of cvBenchmark.candidates) {
      const cvKey = `jl-seed-v1/cvs/${cand.candidate_id}.${cand.format}`;
      const existingCand = await tx.candidateApplication.findFirst({
        where: { tenantId, cvObjectKey: cvKey },
      });
      if (!existingCand) {
        const gt = cand.hr_ground_truth;
        await tx.candidateApplication.create({
          data: {
            tenantId,
            jobId: jobIdByCode.get(cand.job_id)!,
            candidatePiiEnc: encryptAesGcm(
              JSON.stringify({
                candidate_id: cand.candidate_id,
                anonymized_code: cand.anonymized_code,
                language_mix: cand.language_mix,
                education_level: cand.education_level,
                years_experience: cand.years_experience,
                sections: cand.sections,
              }),
              piiKey,
            ),
            sourceChannel: 'JL_SEED_V1_BENCHMARK',
            cvObjectKey: cvKey,
            compositeScore: gt.relevance_score,
            rankTier: TIER_MAP[gt.tier] ?? RankTier.D,
            stage: gt.tier === 'A' ? 'SHORTLISTED' : 'SCREENED',
          },
        });
      }
    }

    // Initial WORM Audit Log (check before insert — immutable trigger blocks UPDATE/DELETE!)
    const existingAudit = await tx.wormAuditLog.findFirst({
      where: { tenantId, action: 'SEED_JL_V1_INITIALIZED' },
    });
    if (!existingAudit) {
      await tx.wormAuditLog.create({
        data: {
          tenantId,
          actorUserId: userIds.get('owner@jl-enterprise.kh')!,
          actorKind: 'SYSTEM',
          snapshotId: paritySnapId,
          action: 'SEED_JL_V1_INITIALIZED',
          entityType: 'KnowledgeRuleSnapshot',
          entityId: paritySnapId,
          isStatutoryOverride: false,
          summaryEn: `Initialized JL-SEED-V1 dataset (${JL_EMPLOYEES_30.length} staff, ${attendanceFixtures.cases.length} att/leave fixtures, ${cvBenchmark.candidates.length} CVs, ${rbacFixtures.cases.length} RBAC cases cataloged).`,
          summaryKh: 'បានបញ្ចូលទិន្នន័យសាកល្បង JL-SEED-V1 ដោយជោគជ័យ។',
          beforeAfterJson: {
            employees: JL_EMPLOYEES_30.length,
            attendance_leave_fixtures: attendanceFixtures.cases.length,
            cv_candidates: cvBenchmark.candidates.length,
            rbac_fixture_count: rbacFixtures.cases.length,
            parity_total_net_khr: 118390525,
          },
        },
      });
    }
  });

  // ---------------------------------------------------------------------------
  // 6. Seed KD Enterprise: 1 sample branch, dept, employee (KD-001) & WORM audit
  //    for strict cross-tenant RLS isolation testing
  // ---------------------------------------------------------------------------
  await prisma.$transaction(async (tx) => {
    const tenantId = kdTenant.tenantId;
    await tx.$executeRaw`SELECT set_config('app.current_tenant_id', ${tenantId}, true)`;

    let kdBranch = await tx.branch.findFirst({ where: { tenantId, branchName: 'KD HQ' } });
    if (!kdBranch) {
      kdBranch = await tx.branch.create({
        data: {
          tenantId,
          branchName: 'KD HQ',
          isPilot: false,
          radiusMeters: 200,
        },
      });
    }

    let kdDept = await tx.department.findFirst({ where: { tenantId, deptName: 'KD Operations' } });
    if (!kdDept) {
      kdDept = await tx.department.create({
        data: {
          tenantId,
          branchId: kdBranch.branchId,
          deptName: 'KD Operations',
          costCenterCode: 'CC-KD-OPS',
        },
      });
    }

    let kdEmp = await tx.employee.findUnique({
      where: { tenantId_employeeCode: { tenantId, employeeCode: 'KD-001' } },
    });
    if (!kdEmp) {
      kdEmp = await tx.employee.create({
        data: {
          tenantId,
          branchId: kdBranch.branchId,
          departmentId: kdDept.departmentId,
          employeeCode: 'KD-001',
          fullNameEn: 'KD Test Employee',
          fullNameKh: 'បុគ្គលិកសាកល្បង ខេឌី',
          nationalIdEnc: encryptAesGcm('KH-SYNTH-KD-001', piiKey),
          bankCode: 'ABA',
          bankAccountEnc: encryptAesGcm('009999001', piiKey),
          dependentsCount: 0,
          residencyStatus: 'RESIDENT',
          hireDate: new Date('2026-01-01T00:00:00.000Z'),
          status: 'ACTIVE',
        },
      });
    }

    const existingKdContract = await tx.employmentContract.findFirst({
      where: { tenantId, employeeId: kdEmp.employeeId, status: 'RUNNING' },
    });
    if (!existingKdContract) {
      await tx.employmentContract.create({
        data: {
          tenantId,
          employeeId: kdEmp.employeeId,
          contractType: ContractType.UDC,
          payBasis: PayBasis.MONTHLY_FIXED,
          baseSalaryEnc: encryptAesGcm('450', piiKey),
          salaryCurrency: 'USD',
          validFrom: new Date('2026-01-01T00:00:00.000Z'),
          status: 'RUNNING',
        },
      });
    }

    const existingKdAudit = await tx.wormAuditLog.findFirst({
      where: { tenantId, action: 'SEED_KD_INITIALIZED' },
    });
    if (!existingKdAudit) {
      await tx.wormAuditLog.create({
        data: {
          tenantId,
          actorUserId: userIds.get('admin@kd-enterprise.kh')!,
          actorKind: 'SYSTEM',
          snapshotId: prodSnapshotByTenant.get(tenantId)!,
          action: 'SEED_KD_INITIALIZED',
          entityType: 'Employee',
          entityId: kdEmp.employeeId,
          isStatutoryOverride: false,
          summaryEn: 'Initialized KD Enterprise RLS isolation fixture employee KD-001.',
          summaryKh: 'បានបង្កើតទិន្នន័យសាកល្បង KD-001 សម្រាប់ការបែងចែកទិន្នន័យ។',
          beforeAfterJson: { employee_code: 'KD-001' },
        },
      });
    }
  });
}
