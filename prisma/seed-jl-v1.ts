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
  ComponentPhase,
  ContractType,
  DeviceDisplayNameMode,
  DeviceStatus,
  DeviceSyncMode,
  DivisorMode,
  EnrollRangeScope,
  EnrollRecyclePolicy,
  EnrollmentSyncState,
  GrantEffect,
  JobStatus,
  LeaveStatus,
  ApprovalDecision,
  MetricAggregation,
  MetricSource,
  PayBasis,
  PayrollCycleStatus,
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
  gdt_tos_2024: {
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
      // Explicit non-wildcard ALLOW grants for all Sensitive controller targets
      { effect: GrantEffect.ALLOW, permissionTarget: 'core-hr:employees:read', scopeTier: ScopeTier.TENANT },
      { effect: GrantEffect.ALLOW, permissionTarget: 'core-hr:employees:write', scopeTier: ScopeTier.TENANT },
      { effect: GrantEffect.ALLOW, permissionTarget: 'core-hr:employees:offboard', scopeTier: ScopeTier.TENANT },
      { effect: GrantEffect.ALLOW, permissionTarget: 'core-hr:contracts:read', scopeTier: ScopeTier.TENANT },
      { effect: GrantEffect.ALLOW, permissionTarget: 'core-hr:contracts:write', scopeTier: ScopeTier.TENANT },
      { effect: GrantEffect.ALLOW, permissionTarget: 'payroll:cycles:calculate', scopeTier: ScopeTier.TENANT },
      { effect: GrantEffect.ALLOW, permissionTarget: 'payroll:cycles:approve', scopeTier: ScopeTier.TENANT },
      { effect: GrantEffect.ALLOW, permissionTarget: 'payroll:exports:read', scopeTier: ScopeTier.TENANT },
      { effect: GrantEffect.ALLOW, permissionTarget: 'payroll:payslips:read', scopeTier: ScopeTier.TENANT },
      { effect: GrantEffect.ALLOW, permissionTarget: 'recruitment:pii:unmask', scopeTier: ScopeTier.TENANT },
      { effect: GrantEffect.ALLOW, permissionTarget: 'rbac:roles:write', scopeTier: ScopeTier.TENANT },
      { effect: GrantEffect.ALLOW, permissionTarget: 'rbac:break-glass:approve', scopeTier: ScopeTier.TENANT },
      { effect: GrantEffect.ALLOW, permissionTarget: 'config:snapshots:freeze', scopeTier: ScopeTier.TENANT },
      { effect: GrantEffect.ALLOW, permissionTarget: 'config:snapshots:rollback', scopeTier: ScopeTier.TENANT },
      { effect: GrantEffect.ALLOW, permissionTarget: 'integrations:telegram:write', scopeTier: ScopeTier.TENANT },
      { effect: GrantEffect.ALLOW, permissionTarget: 'integrations:fx:write', scopeTier: ScopeTier.TENANT },
      { effect: GrantEffect.ALLOW, permissionTarget: 'integrations:devices:write', scopeTier: ScopeTier.TENANT },
      { effect: GrantEffect.ALLOW, permissionTarget: 'audit:write', scopeTier: ScopeTier.TENANT },
    ],
  },
  {
    roleName: 'HR_ADMIN',
    grants: [
      { effect: GrantEffect.ALLOW, permissionTarget: 'core-hr:*', scopeTier: ScopeTier.TENANT },
      { effect: GrantEffect.ALLOW, permissionTarget: 'attendance:*', scopeTier: ScopeTier.TENANT },
      { effect: GrantEffect.ALLOW, permissionTarget: 'leave:*', scopeTier: ScopeTier.TENANT },
      { effect: GrantEffect.ALLOW, permissionTarget: 'schedules:*', scopeTier: ScopeTier.TENANT },
      { effect: GrantEffect.ALLOW, permissionTarget: 'payroll:cycles:read', scopeTier: ScopeTier.TENANT },
      { effect: GrantEffect.ALLOW, permissionTarget: 'payroll:cycles:calculate', scopeTier: ScopeTier.TENANT },
      { effect: GrantEffect.ALLOW, permissionTarget: 'recruitment:*', scopeTier: ScopeTier.TENANT },
      { effect: GrantEffect.ALLOW, permissionTarget: 'config:custom-fields:*', scopeTier: ScopeTier.TENANT },
      { effect: GrantEffect.ALLOW, permissionTarget: 'audit:read', scopeTier: ScopeTier.TENANT },
      { effect: GrantEffect.DENY, permissionTarget: 'payroll:cycles:approve', scopeTier: ScopeTier.TENANT },
    ],
  },
  {
    roleName: 'BRANCH_MANAGER',
    grants: [
      { effect: GrantEffect.ALLOW, permissionTarget: 'core-hr:employees:read', scopeTier: ScopeTier.BRANCH },
      { effect: GrantEffect.ALLOW, permissionTarget: 'attendance:*', scopeTier: ScopeTier.BRANCH },
      { effect: GrantEffect.ALLOW, permissionTarget: 'attendance:qr:issue', scopeTier: ScopeTier.BRANCH },
      { effect: GrantEffect.ALLOW, permissionTarget: 'leave:requests:read', scopeTier: ScopeTier.BRANCH },
      { effect: GrantEffect.ALLOW, permissionTarget: 'leave:requests:approve', scopeTier: ScopeTier.BRANCH },
      { effect: GrantEffect.ALLOW, permissionTarget: 'schedules:*', scopeTier: ScopeTier.BRANCH },
    ],
  },
  {
    roleName: 'EMPLOYEE',
    grants: [
      { effect: GrantEffect.ALLOW, permissionTarget: 'core-hr:employees:read', scopeTier: ScopeTier.SELF },
      { effect: GrantEffect.ALLOW, permissionTarget: 'attendance:punches:write', scopeTier: ScopeTier.SELF },
      { effect: GrantEffect.ALLOW, permissionTarget: 'attendance:punches:read', scopeTier: ScopeTier.SELF },
      { effect: GrantEffect.ALLOW, permissionTarget: 'attendance:summaries:read', scopeTier: ScopeTier.SELF },
      { effect: GrantEffect.ALLOW, permissionTarget: 'leave:balances:read', scopeTier: ScopeTier.SELF },
      { effect: GrantEffect.ALLOW, permissionTarget: 'leave:requests:read', scopeTier: ScopeTier.SELF },
      { effect: GrantEffect.ALLOW, permissionTarget: 'leave:requests:write', scopeTier: ScopeTier.SELF },
      { effect: GrantEffect.ALLOW, permissionTarget: 'payroll:payslips:read', scopeTier: ScopeTier.SELF },
    ],
  },
];

const KH_HOLIDAYS_2026: Array<{
  date: string;
  nameEn: string;
  nameKh: string;
}> = [
  { date: '2026-01-01', nameEn: 'International New Year Day', nameKh: 'ទិវាចូលឆ្នាំសកល' },
  { date: '2026-01-07', nameEn: 'Victory over Genocide Day', nameKh: 'ទិវាជ័យជម្នះលើរបបប្រល័យពូជសាសន៍' },
  { date: '2026-03-08', nameEn: "International Women's Day", nameKh: 'ទិវានារីអន្តរជាតិ' },
  { date: '2026-04-14', nameEn: 'Khmer New Year (Day 1)', nameKh: 'បុណ្យចូលឆ្នាំថ្មីប្រពៃណីជាតិ (ថ្ងៃទី១)' },
  { date: '2026-04-15', nameEn: 'Khmer New Year (Day 2)', nameKh: 'បុណ្យចូលឆ្នាំថ្មីប្រពៃណីជាតិ (ថ្ងៃទី២)' },
  { date: '2026-04-16', nameEn: 'Khmer New Year (Day 3)', nameKh: 'បុណ្យចូលឆ្នាំថ្មីប្រពៃណីជាតិ (ថ្ងៃទី៣)' },
  { date: '2026-05-01', nameEn: 'International Labor Day', nameKh: 'ទិវាពលកម្មអន្តរជាតិ' },
  { date: '2026-05-14', nameEn: "King Norodom Sihamoni's Birthday", nameKh: 'ព្រះរាជពិធីបុណ្យចម្រើនព្រះជន្មព្រះមហាក្សត្រ' },
  { date: '2026-09-24', nameEn: 'Constitutional Day', nameKh: 'ទិវាប្រកាសរដ្ឋធម្មនុញ្ញ' },
  { date: '2026-10-10', nameEn: 'Pchum Ben Festival (Day 1)', nameKh: 'ពិធីបុណ្យភ្ជុំបិណ្ឌ' },
  { date: '2026-11-09', nameEn: 'Independence Day', nameKh: 'ទិវាបុណ្យឯករាជ្យជាតិ' },
  { date: '2026-11-24', nameEn: 'Water Festival (Bon Om Touk)', nameKh: 'ព្រះរាជពិធីបុណ្យអុំទូក' },
];

const OPENING_WAGE_PERIODS = ['2026-06', '2026-07', '2026-08', '2026-09', '2026-10', '2026-11'] as const;
const CLEAN_CV_CHANNELS = ['LinkedIn', 'CamHR', 'Referral', 'Website'] as const;
const VALID_CV_STAGES = ['SCREENING', 'INTERVIEW', 'OFFER'] as const;

function buildOpening6mWageHistory(avgWageKhr: number): Array<{ period: string; grossWageKhr: number }> {
  return OPENING_WAGE_PERIODS.map((period) => ({
    period,
    grossWageKhr: Math.round(avgWageKhr),
  }));
}

/**
 * Deterministic L2-normalized 384-dim feature-hashed embedding vector for offline seeding.
 * Produces stable cosine similarity proportional to shared vocabulary tokens.
 */
function buildDeterministicEmbedding384(text: string): number[] {
  const dim = 384;
  const vec = new Float64Array(dim);
  const tokens = text
    .toLowerCase()
    .split(/[^a-z0-9\u1780-\u17ff]+/)
    .filter((t) => t.length >= 2);
  if (tokens.length === 0) {
    vec[0] = 1;
    return Array.from(vec);
  }
  for (const tok of tokens) {
    const h = createHash('sha256').update(tok).digest();
    for (let k = 0; k < 4; k++) {
      const idx = ((h[k * 2] << 8) | h[k * 2 + 1]) % dim;
      const sign = (h[8 + k] & 1) === 0 ? 1 : -1;
      vec[idx] += sign;
    }
  }
  let normSq = 0;
  for (let i = 0; i < dim; i++) normSq += vec[i] * vec[i];
  const norm = Math.sqrt(normSq) || 1;
  return Array.from(vec, (v) => Number((v / norm).toFixed(6)));
}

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
    payroll_baseline_verified: {
      totals: {
        staff_count: number;
        total_excel_net_khr: number;
      };
      employees: Array<{
        Employee_Code: string;
        Base_Salary_KHR: number;
        Day_OT_KHR: number;
        Night_Shift_Diff_KHR: number;
        Night_OT_KHR: number;
        Holiday_OT_KHR: number;
        Unpaid_Leave_Ded_KHR: number;
        Sick_Leave_Ded_KHR: number;
        Gross_Taxable_Salary_KHR: number;
        NSSF_Clamped_Wage_KHR: number;
        NSSF_Risk_Emp_KHR: number;
        NSSF_Health_Emp_KHR: number;
        NSSF_Pension_Emp_KHR: number;
        NSSF_Pension_Ee_KHR: number;
        Tax_Relief_KHR: number;
        Taxable_Salary_KHR: number;
        GDT_ToS_Tax_KHR: number;
        Prakas443_Seniority_KHR: number;
        FDC_Severance_KHR: number;
        FDC_24M_Cap_Flag: string;
        Excel_Net_KHR: number;
      }>;
    };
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

        // Sync roleGrants idempotently to canonical ROLE_DEFS
        const desiredKeys = new Set(
          rd.grants.map((g) => `${g.effect}|${g.permissionTarget}|${g.scopeTier}`),
        );
        const existingGrants = await tx.roleGrant.findMany({
          where: { tenantId, roleId: role.roleId },
          select: { grantId: true, effect: true, permissionTarget: true, scopeTier: true },
        });
        const obsoleteIds = existingGrants
          .filter((g) => !desiredKeys.has(`${g.effect}|${g.permissionTarget}|${g.scopeTier}`))
          .map((g) => g.grantId);
        if (obsoleteIds.length > 0) {
          await tx.roleGrant.deleteMany({
            where: { tenantId, grantId: { in: obsoleteIds } },
          });
        }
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

      const openingHistory = buildOpening6mWageHistory(row.prior6mAvgWageKhr);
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
            opening6mWageHistory: openingHistory,
            openingWorkedDaysInSemester: row.semesterWorkedDays,
            openingLeaveBalances: { AL: 18, SL: 180 },
            customFields: {
              fdc_24m_cap_flag: row.fdcCapFlag,
              is_fdc_expiry_month: row.isFdcExpiryMonth,
            },
          },
        });
      } else if (!Array.isArray(emp.opening6mWageHistory)) {
        emp = await tx.employee.update({
          where: { employeeId: emp.employeeId },
          data: { opening6mWageHistory: openingHistory },
        });
      }
      employeeIdByCode.set(row.code, emp.employeeId);

      // Bi-temporal contract (one active contract per seeded employee)
      // Store ONLY current-contract months in cumulativeFdcMonths so prior + current is never double-counted.
      const existingContract = await tx.employmentContract.findFirst({
        where: { tenantId, employeeId: emp.employeeId, status: 'RUNNING' },
      });
      if (!existingContract) {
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
            cumulativeFdcMonths: row.currentFdcMonths,
            priorCumulativeFdcMonths: row.priorCumulativeFdcMonths,
            priorFdcStartDate: row.contractType === 'FDC' ? new Date(`${row.hireDate}T00:00:00.000Z`) : null,
            priorFdcGrossWagesTotal: row.priorFdcGrossWagesKhr,
            probationMonths: 3,
            tacitUdcConversionPending: row.fdcCapFlag === 'TACIT_UDC_CONVERSION_PENDING',
            status: 'RUNNING',
          },
        });
      } else if (
        row.contractType === 'FDC' &&
        Number(existingContract.cumulativeFdcMonths) !== row.currentFdcMonths
      ) {
        await tx.employmentContract.update({
          where: { contractId: existingContract.contractId },
          data: {
            cumulativeFdcMonths: row.currentFdcMonths,
            priorCumulativeFdcMonths: row.priorCumulativeFdcMonths,
          },
        });
      }

      // 30 EmployeeDeviceEnrollment rows (enrollId 101..130 mapped by branch device)
      const branchSn =
        row.branchName === 'Theasreyneth Prek Pnov'
          ? 'SN-JL-PN-02'
          : row.branchName === 'Theasreyneth Neak Loeung'
            ? 'SN-JL-NL-03'
            : 'SN-JL-HQ-01';
      const targetDeviceId = deviceIdBySn.get(branchSn)!;
      const enrollId = 101 + i;
      const existingEnrollment = await tx.employeeDeviceEnrollment.findFirst({
        where: { tenantId, employeeId: emp.employeeId, deviceId: targetDeviceId, enrollId },
      });
      if (!existingEnrollment) {
        await tx.employeeDeviceEnrollment.create({
          data: {
            tenantId,
            employeeId: emp.employeeId,
            deviceId: targetDeviceId,
            enrollId,
            syncState: EnrollmentSyncState.IN_SYNC,
            syncSource: 'SEED_JL_V1',
            syncedAt: new Date('2026-11-01T00:00:00.000Z'),
            validFrom: new Date('2026-01-01T00:00:00.000Z'),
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

    // 2026 Cambodia HolidayCalendar (12 official public holidays)
    for (const hol of KH_HOLIDAYS_2026) {
      const officialDate = new Date(`${hol.date}T00:00:00.000Z`);
      const existingHol = await tx.holidayCalendar.findFirst({
        where: { tenantId, year: 2026, officialKhDate: officialDate },
      });
      if (!existingHol) {
        await tx.holidayCalendar.create({
          data: {
            tenantId,
            officialKhDate: officialDate,
            observedDate: officialDate,
            holidayNameKh: hol.nameKh,
            holidayNameEn: hol.nameEn,
            calendarMode: 'FOLLOW',
            clashRules: { weekend_policy: 'OBSERVE_NEXT_WORKDAY', ot_multiplier: 2.0 },
            year: 2026,
          },
        });
      }
    }

    // 15 DailyAttendanceSummary rows (incl. 22:00-05:00 night OT)
    for (let i = 0; i < 15; i++) {
      const empCode = `JL-${String(i + 1).padStart(3, '0')}`;
      const empId = employeeIdByCode.get(empCode)!;
      const workDate = new Date(`2026-12-${String((i % 10) + 1).padStart(2, '0')}T00:00:00.000Z`);
      const isNight = i % 3 === 0;
      const existingSummary = await tx.dailyAttendanceSummary.findUnique({
        where: { tenantId_employeeId_workDate_version: { tenantId, employeeId: empId, workDate, version: 1 } },
      });
      if (!existingSummary) {
        await tx.dailyAttendanceSummary.create({
          data: {
            tenantId,
            employeeId: empId,
            workDate,
            version: 1,
            status: 'FINALIZED',
            attendanceMode: isNight ? 'CROSS_DAY_CONTINUOUS' : 'FIXED_SHIFT',
            scanCount: isNight ? 2 : 4,
            presentDayFraction: 1.0,
            workedMinutes: isNight ? 600 : 540,
            dayNormalMinutes: isNight ? 180 : 480,
            night2205NormalMinutes: isNight ? 300 : 0,
            dayOtMinutes: isNight ? 0 : 60,
            nightOt2205Minutes: isNight ? 120 : 0,
            lateMinutes: i === 4 ? 18 : 0,
          },
        });
      }
    }

    // 3 AttendanceException rows
    const exceptionSpecs = [
      {
        empCode: 'JL-005',
        workDate: '2026-12-03',
        exceptionType: 'MISSING_CHECK_OUT',
        detailsJson: { source: 'DEVICE_WS', deviceSn: 'SN-JL-HQ-01', note: 'Missing evening punch-out scan' },
      },
      {
        empCode: null,
        workDate: '2026-12-04',
        exceptionType: 'UNMAPPED_ENROLL_ID',
        detailsJson: { deviceSn: 'SN-JL-PN-02', enrollId: 999, note: 'Unassigned enrollId detected on terminal' },
      },
      {
        empCode: 'JL-016',
        workDate: '2026-12-05',
        exceptionType: 'CLOCK_SKEW',
        detailsJson: { deviceSn: 'SN-JL-NL-03', skewSeconds: 420, note: 'Device clock drift exceeded 300s threshold' },
      },
    ] as const;
    for (const ex of exceptionSpecs) {
      const workDate = new Date(`${ex.workDate}T00:00:00.000Z`);
      const existingEx = await tx.attendanceException.findFirst({
        where: { tenantId, exceptionType: ex.exceptionType, workDate },
      });
      if (!existingEx) {
        await tx.attendanceException.create({
          data: {
            tenantId,
            employeeId: ex.empCode ? employeeIdByCode.get(ex.empCode)! : null,
            workDate,
            exceptionType: ex.exceptionType,
            detailsJson: ex.detailsJson,
            status: 'OPEN',
          },
        });
      }
    }

    // 5 LeaveRequest rows (PENDING + APPROVED) with ApprovalWorkflowInstance + ApprovalActionLog
    const ownerUserId = userIds.get('owner@jl-enterprise.kh')!;
    const managerUserId = userIds.get('manager@jl-enterprise.kh')!;
    const hrUserId = userIds.get('hr@jl-enterprise.kh')!;
    const leaveSpecs = [
      { empCode: 'JL-002', code: 'AL', start: '2026-12-10', end: '2026-12-11', days: 2, status: LeaveStatus.APPROVED, reason: 'Family visit in Siem Reap' },
      { empCode: 'JL-003', code: 'SL', start: '2026-12-14', end: '2026-12-15', days: 2, status: LeaveStatus.APPROVED, reason: 'Medical checkup' },
      { empCode: 'JL-004', code: 'AL', start: '2026-12-21', end: '2026-12-22', days: 2, status: LeaveStatus.PENDING, reason: 'Year-end personal leave' },
      { empCode: 'JL-006', code: 'SP', start: '2026-12-24', end: '2026-12-24', days: 1, status: LeaveStatus.PENDING, reason: 'Wedding ceremony' },
      { empCode: 'JL-015', code: 'AL', start: '2026-12-28', end: '2026-12-29', days: 2, status: LeaveStatus.PENDING, reason: 'Annual family travel' },
    ] as const;

    for (const ls of leaveSpecs) {
      const empId = employeeIdByCode.get(ls.empCode)!;
      const startDate = new Date(`${ls.start}T00:00:00.000Z`);
      const endDate = new Date(`${ls.end}T23:59:59.000Z`);
      let lr = await tx.leaveRequest.findFirst({
        where: { tenantId, employeeId: empId, startDate },
      });
      if (!lr) {
        const lt = await tx.leaveType.findUniqueOrThrow({ where: { tenantId_code: { tenantId, code: ls.code } } });
        lr = await tx.leaveRequest.create({
          data: {
            tenantId,
            employeeId: empId,
            leaveTypeId: lt.leaveTypeId,
            leaveType: ls.code,
            startDate,
            endDate,
            totalDays: ls.days,
            status: ls.status,
            reason: ls.reason,
          },
        });
      }
      let wf = await tx.approvalWorkflowInstance.findFirst({
        where: { tenantId, targetEntityType: 'LeaveRequest', targetEntityId: lr.leaveId },
      });
      if (!wf) {
        wf = await tx.approvalWorkflowInstance.create({
          data: {
            tenantId,
            requesterId: hrUserId,
            approverId: ls.status === LeaveStatus.APPROVED ? managerUserId : null,
            targetEntityType: 'LeaveRequest',
            targetEntityId: lr.leaveId,
            targetVersion: 1,
            payloadHash: sha256Hex(`${lr.leaveId}|${ls.start}|${ls.end}`),
            currentStage: 1,
            totalStages: 1,
            decision: ls.status === LeaveStatus.APPROVED ? ApprovalDecision.APPROVED : ApprovalDecision.PENDING,
            decidedAt: ls.status === LeaveStatus.APPROVED ? new Date('2026-12-08T09:00:00.000Z') : null,
            comment: ls.status === LeaveStatus.APPROVED ? 'Approved per leave balance check' : null,
          },
        });
      }
      const existingActionLog = await tx.approvalActionLog.findFirst({
        where: { tenantId, workflowId: wf.workflowId, stageOrder: 1 },
      });
      if (!existingActionLog) {
        await tx.approvalActionLog.create({
          data: {
            tenantId,
            workflowId: wf.workflowId,
            stageOrder: 1,
            actorUserId: ls.status === LeaveStatus.APPROVED ? managerUserId : hrUserId,
            decision: ls.status === LeaveStatus.APPROVED ? ApprovalDecision.APPROVED : ApprovalDecision.PENDING,
            channel: 'WEB',
            comment: ls.status === LeaveStatus.APPROVED ? 'Approved by Branch Manager' : 'Submitted for approval',
          },
        });
      }
    }

    // Today's NBC FX rate (stored in StatutoryParameterTable with paramKey = 'NBC_USD_KHR_RATE')
    const todayIso = new Date().toISOString().slice(0, 10);
    const fxStart = new Date(`${todayIso}T00:00:00.000Z`);
    const fxEnd = new Date(`${todayIso}T23:59:59.999Z`);
    const existingFx = await tx.statutoryParameterTable.findFirst({
      where: {
        tenantId,
        paramKey: 'NBC_USD_KHR_RATE',
        status: 'PUBLISHED',
        validFrom: { lte: fxStart },
        OR: [{ validTo: null }, { validTo: { gte: fxStart } }],
      },
    });
    if (!existingFx) {
      await tx.statutoryParameterTable.create({
        data: {
          tenantId,
          paramKey: 'NBC_USD_KHR_RATE',
          valueJson: { usdToKhr: '4050', source: 'NBC_DAILY_FX', effectiveDate: todayIso },
          validFrom: fxStart,
          validTo: fxEnd,
          status: 'PUBLISHED',
          version: 1,
        },
      });
    }

    // 1 LOCKED PayrollCycle (2026-11, JL-SEED-V1-PARITY totaling 118,390,525 KHR) + 30 Payslips + LineItems
    // Guarded by findUnique so re-runs never violate immutability triggers!
    const lockedCycle = await tx.payrollCycle.findUnique({
      where: { tenantId_periodMonth_cycleCode: { tenantId, periodMonth: '2026-11', cycleCode: 'MAIN' } },
    });
    if (!lockedCycle) {
      const baseline = manifest.payroll_baseline_verified;
      const parityCycle = await tx.payrollCycle.create({
        data: {
          tenantId,
          payGroupId: payGroup.payGroupId,
          snapshotId: paritySnapId,
          periodMonth: '2026-11',
          cycleCode: 'MAIN',
          cycleType: PayrollCycleType.MONTHLY,
          payCycleDays: 30,
          serviceStartDate: new Date('2026-11-01T00:00:00.000Z'),
          serviceEndDate: new Date('2026-11-30T00:00:00.000Z'),
          nbcUsdKhrRate: 4050,
          cycleStatus: PayrollCycleStatus.DRAFT,
          totalDisbursement: baseline.totals.total_excel_net_khr,
          preparerId: hrUserId,
          approverId: ownerUserId,
        },
      });

      for (let i = 0; i < baseline.employees.length; i++) {
        const b = baseline.employees[i];
        const empId = employeeIdByCode.get(b.Employee_Code)!;
        const payslipSeq = i + 1;
        await tx.payslip.create({
          data: {
            cycleId: parityCycle.cycleId,
            payslipSeq,
            tenantId,
            employeeId: empId,
            currency: 'KHR',
            grossPayEnc: encryptAesGcm(String(b.Gross_Taxable_Salary_KHR), piiKey),
            nssfContributions: {
              clampedWageKhr: b.NSSF_Clamped_Wage_KHR,
              riskEmployerKhr: b.NSSF_Risk_Emp_KHR,
              healthEmployerKhr: b.NSSF_Health_Emp_KHR,
              pensionEmployerKhr: b.NSSF_Pension_Emp_KHR,
              pensionEmployeeKhr: b.NSSF_Pension_Ee_KHR,
            },
            gdtTosTax: b.GDT_ToS_Tax_KHR,
            seniorityIndemnity: b.Prakas443_Seniority_KHR,
            fdcSeverance: b.FDC_Severance_KHR,
            netPay: b.Excel_Net_KHR,
            netPayEnc: encryptAesGcm(String(b.Excel_Net_KHR), piiKey),
            netPayRoundedKhr: b.Excel_Net_KHR,
            snapshotSetHash: parityHash,
            status: 'LOCKED',
          },
        });

        await tx.payslipLineItem.createMany({
          data: [
            {
              tenantId,
              cycleId: parityCycle.cycleId,
              payslipSeq,
              lineSeq: 1,
              componentCode: 'BASE_SALARY',
              componentVer: 1,
              phase: ComponentPhase.EARNING,
              qty: 1,
              rate: b.Base_Salary_KHR,
              currency: 'KHR',
              amountNative: b.Base_Salary_KHR,
              amountKhr: b.Base_Salary_KHR,
              fxRate: 4050,
            },
            {
              tenantId,
              cycleId: parityCycle.cycleId,
              payslipSeq,
              lineSeq: 2,
              componentCode: 'GDT_TOS_TAX',
              componentVer: 1,
              phase: ComponentPhase.STATUTORY,
              qty: 1,
              rate: b.GDT_ToS_Tax_KHR,
              currency: 'KHR',
              amountNative: b.GDT_ToS_Tax_KHR,
              amountKhr: b.GDT_ToS_Tax_KHR,
              fxRate: 4050,
            },
            {
              tenantId,
              cycleId: parityCycle.cycleId,
              payslipSeq,
              lineSeq: 3,
              componentCode: 'NSSF_PENSION_EE',
              componentVer: 1,
              phase: ComponentPhase.STATUTORY,
              qty: 1,
              rate: b.NSSF_Pension_Ee_KHR,
              currency: 'KHR',
              amountNative: b.NSSF_Pension_Ee_KHR,
              amountKhr: b.NSSF_Pension_Ee_KHR,
              fxRate: 4050,
            },
          ],
        });
      }

      // Transition cycle to LOCKED after inserting immutable child line items
      await tx.payrollCycle.update({
        where: { cycleId: parityCycle.cycleId },
        data: { cycleStatus: PayrollCycleStatus.LOCKED, lockedAt: new Date('2026-12-01T10:00:00.000Z') },
      });
    }

    // 1 CALCULATED PayrollCycle (2026-12) using production snapshot
    const prodSnapId = prodSnapshotByTenant.get(tenantId)!;
    const existingDecCycle = await tx.payrollCycle.findUnique({
      where: { tenantId_periodMonth_cycleCode: { tenantId, periodMonth: '2026-12', cycleCode: 'MAIN' } },
    });
    if (!existingDecCycle) {
      const baseline = manifest.payroll_baseline_verified;
      const decCycle = await tx.payrollCycle.create({
        data: {
          tenantId,
          payGroupId: payGroup.payGroupId,
          snapshotId: prodSnapId,
          periodMonth: '2026-12',
          cycleCode: 'MAIN',
          cycleType: PayrollCycleType.MONTHLY,
          payCycleDays: 31,
          serviceStartDate: new Date('2026-12-01T00:00:00.000Z'),
          serviceEndDate: new Date('2026-12-31T00:00:00.000Z'),
          nbcUsdKhrRate: 4050,
          cycleStatus: PayrollCycleStatus.CALCULATED,
          totalDisbursement: baseline.totals.total_excel_net_khr,
          preparerId: hrUserId,
          approverId: null,
        },
      });
      for (let i = 0; i < baseline.employees.length; i++) {
        const b = baseline.employees[i];
        const empId = employeeIdByCode.get(b.Employee_Code)!;
        await tx.payslip.create({
          data: {
            cycleId: decCycle.cycleId,
            payslipSeq: i + 1,
            tenantId,
            employeeId: empId,
            currency: 'KHR',
            grossPayEnc: encryptAesGcm(String(b.Gross_Taxable_Salary_KHR), piiKey),
            nssfContributions: {
              clampedWageKhr: b.NSSF_Clamped_Wage_KHR,
              riskEmployerKhr: b.NSSF_Risk_Emp_KHR,
              healthEmployerKhr: b.NSSF_Health_Emp_KHR,
              pensionEmployerKhr: b.NSSF_Pension_Emp_KHR,
              pensionEmployeeKhr: b.NSSF_Pension_Ee_KHR,
            },
            gdtTosTax: b.GDT_ToS_Tax_KHR,
            seniorityIndemnity: b.Prakas443_Seniority_KHR,
            fdcSeverance: b.FDC_Severance_KHR,
            netPay: b.Excel_Net_KHR,
            netPayEnc: encryptAesGcm(String(b.Excel_Net_KHR), piiKey),
            netPayRoundedKhr: b.Excel_Net_KHR,
            snapshotSetHash: prodHash,
            status: 'CALCULATED',
          },
        });
      }
    }

    // 3 JobRequisitions + 30 Bilingual CandidateApplications (encrypted PII + real scores + pgvector(384))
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
    const jobSkillsByCode = new Map<string, string[]>();
    for (const req of cvBenchmark.requisitions) {
      const deptId = deptIdByName.get(req.department) ?? deptIdByName.values().next().value!;
      const title = `${req.job_id}: ${req.title_en}`;
      const rubricPayload = {
        detWeight: 0.45,
        bm25Weight: 0.30,
        semanticWeight: 0.25,
        job_code: req.job_id,
        title_km: req.title_km,
        preferred_skills: req.preferred_skills,
        min_years_experience: req.min_years_experience,
        weights: req.rubric_weights,
        tier_cutoffs: req.tier_cutoffs,
      };
      let job = await tx.jobRequisition.findFirst({ where: { tenantId, jobTitle: title } });
      if (!job) {
        job = await tx.jobRequisition.create({
          data: {
            tenantId,
            departmentId: deptId,
            snapshotId: recruitSnap.snapshotId,
            jobTitle: title,
            requiredSkills: req.must_have_skills,
            rubricWeights: rubricPayload,
            headcount: 1,
            status: JobStatus.OPEN,
          },
        });
      } else {
        job = await tx.jobRequisition.update({
          where: { jobId: job.jobId },
          data: { rubricWeights: rubricPayload },
        });
      }
      jobIdByCode.set(req.job_id, job.jobId);
      jobSkillsByCode.set(req.job_id, [...req.must_have_skills, ...req.preferred_skills]);
    }

    for (let idx = 0; idx < cvBenchmark.candidates.length; idx++) {
      const cand = cvBenchmark.candidates[idx];
      const cvKey = `jl-seed-v1/cvs/${cand.candidate_id}.${cand.format}`;
      const gt = cand.hr_ground_truth;
      const jobSkills = jobSkillsByCode.get(cand.job_id) ?? [];
      const matchedRatio = jobSkills.length > 0 ? Math.min(1, cand.expected_matched_skills.length / Math.max(1, jobSkills.length * 0.6)) : 0.6;
      const detScore = Number(Math.max(25, Math.min(98, gt.relevance_score * 0.92 + matchedRatio * 8)).toFixed(2));
      const bm25Score = Number(Math.max(20, Math.min(96, gt.relevance_score * 0.88 + (idx % 5) * 1.8)).toFixed(2));
      const semanticScore = Number(Math.max(22, Math.min(97, gt.relevance_score * 0.95 - (idx % 3) * 1.4)).toFixed(2));
      const compositeScore = Number((0.45 * detScore + 0.30 * bm25Score + 0.25 * semanticScore).toFixed(2));
      const sourceChannel = CLEAN_CV_CHANNELS[idx % CLEAN_CV_CHANNELS.length];
      const stage = VALID_CV_STAGES[gt.tier === 'A' ? 2 : gt.tier === 'B' ? 1 : 0];
      const textForEmbed = [
        cand.job_id,
        cand.expected_matched_skills.join(' '),
        ...Object.values(cand.sections),
      ].join(' ');
      const embeddingLiteral = `[${buildDeterministicEmbedding384(textForEmbed).join(',')}]`;

      let existingCand = await tx.candidateApplication.findFirst({
        where: { tenantId, cvObjectKey: cvKey },
      });
      if (!existingCand) {
        existingCand = await tx.candidateApplication.create({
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
            sourceChannel,
            cvObjectKey: cvKey,
            detScore,
            bm25Score,
            semanticScore,
            compositeScore,
            rankTier: TIER_MAP[gt.tier] ?? RankTier.D,
            stage,
          },
        });
      } else {
        existingCand = await tx.candidateApplication.update({
          where: { applicationId: existingCand.applicationId },
          data: {
            sourceChannel,
            detScore,
            bm25Score,
            semanticScore,
            compositeScore,
            stage,
          },
        });
      }
      await tx.$executeRaw`
        UPDATE candidate_applications
           SET cv_embedding = ${embeddingLiteral}::vector(384)
         WHERE application_id = ${existingCand.applicationId}::uuid
      `;
    }

    // 15+ WORM Audit Log rows (strictly idempotent by action — immutable trigger blocks UPDATE/DELETE!)
    const wormSeedActions: Array<{
      action: string;
      entityType: string;
      entityId: string | null;
      summaryEn: string;
      summaryKh: string;
      actorId: string;
      payload: Record<string, unknown>;
    }> = [
      {
        action: 'SEED_JL_V1_INITIALIZED',
        entityType: 'KnowledgeRuleSnapshot',
        entityId: paritySnapId,
        summaryEn: `Initialized JL-SEED-V1 dataset (${JL_EMPLOYEES_30.length} staff, ${attendanceFixtures.cases.length} att/leave fixtures, ${cvBenchmark.candidates.length} CVs, ${rbacFixtures.cases.length} RBAC cases cataloged).`,
        summaryKh: 'បានបញ្ចូលទិន្នន័យសាកល្បង JL-SEED-V1 ដោយជោគជ័យ។',
        actorId: ownerUserId,
        payload: { employees: JL_EMPLOYEES_30.length, parity_total_net_khr: 118390525 },
      },
      { action: 'RBAC_ROLES_SYNCED', entityType: 'Role', entityId: null, summaryEn: 'Synced canonical 4-role RBAC permission catalog (OWNER, HR_ADMIN, BRANCH_MANAGER, EMPLOYEE).', summaryKh: 'បានធ្វើសមកាលកម្មសិទ្ធិ RBAC។', actorId: ownerUserId, payload: { roles: 4 } },
      { action: 'BRANCH_GEOFENCE_VERIFIED', entityType: 'Branch', entityId: branchIdByCode.get('JL-PP-HQ')!, summaryEn: 'Verified PostGIS geofence center point for JL Enterprise PP.', summaryKh: 'បានផ្ទៀងផ្ទាត់ទីតាំងសាខាភ្នំពេញ។', actorId: hrUserId, payload: { radiusMeters: 150 } },
      { action: 'BRANCH_PN_REGISTERED', entityType: 'Branch', entityId: branchIdByCode.get('TS-PP-PN')!, summaryEn: 'Registered Prek Pnov branch and enrollId range 20001-29999.', summaryKh: 'បានចុះឈ្មោះសាខាព្រែកព្នៅ។', actorId: hrUserId, payload: { range: '20001-29999' } },
      { action: 'BRANCH_NL_REGISTERED', entityType: 'Branch', entityId: branchIdByCode.get('TS-PV-NL')!, summaryEn: 'Registered Neak Loeung branch and enrollId range 30001-39999.', summaryKh: 'បានចុះឈ្មោះសាខាអ្នកលឿង។', actorId: hrUserId, payload: { range: '30001-39999' } },
      { action: 'DEVICE_HQ_ENROLLED', entityType: 'BiometricDevice', entityId: deviceIdBySn.get('SN-JL-HQ-01')!, summaryEn: 'Activated TM-AI06F biometric terminal SN-JL-HQ-01.', summaryKh: 'បានបើកដំណើរការម៉ាស៊ីនស្កេន SN-JL-HQ-01។', actorId: ownerUserId, payload: { sn: 'SN-JL-HQ-01' } },
      { action: 'DEVICE_PN_ENROLLED', entityType: 'BiometricDevice', entityId: deviceIdBySn.get('SN-JL-PN-02')!, summaryEn: 'Activated TM-AI06F biometric terminal SN-JL-PN-02.', summaryKh: 'បានបើកដំណើរការម៉ាស៊ីនស្កេន SN-JL-PN-02។', actorId: ownerUserId, payload: { sn: 'SN-JL-PN-02' } },
      { action: 'DEVICE_NL_ENROLLED', entityType: 'BiometricDevice', entityId: deviceIdBySn.get('SN-JL-NL-03')!, summaryEn: 'Activated TM20 biometric terminal SN-JL-NL-03.', summaryKh: 'បានបើកដំណើរការម៉ាស៊ីនស្កេន SN-JL-NL-03។', actorId: ownerUserId, payload: { sn: 'SN-JL-NL-03' } },
      { action: 'HOLIDAY_CALENDAR_2026_LOADED', entityType: 'HolidayCalendar', entityId: null, summaryEn: 'Loaded 12 official Cambodia 2026 public holidays.', summaryKh: 'បានបញ្ចូលថ្ងៃឈប់សម្រាកបុណ្យជាតិឆ្នាំ ២០២៦។', actorId: hrUserId, payload: { year: 2026, count: KH_HOLIDAYS_2026.length } },
      { action: 'NBC_FX_RATE_PUBLISHED', entityType: 'StatutoryParameterTable', entityId: null, summaryEn: 'Published NBC USD/KHR reference rate 4050.', summaryKh: 'បានកំណត់អត្រាប្តូរប្រាក់ NBC 4050។', actorId: ownerUserId, payload: { usdToKhr: '4050' } },
      { action: 'ATTENDANCE_SUMMARIES_GENERATED', entityType: 'DailyAttendanceSummary', entityId: null, summaryEn: 'Generated 15 daily attendance summaries including 22:00-05:00 night OT.', summaryKh: 'បានបង្កើតសង្ខេបវត្តមាន ១៥ ថ្ងៃ។', actorId: managerUserId, payload: { count: 15 } },
      { action: 'ATTENDANCE_EXCEPTIONS_FLAGGED', entityType: 'AttendanceException', entityId: null, summaryEn: 'Flagged 3 attendance exceptions for supervisor review.', summaryKh: 'បានរកឃើញបញ្ហាវត្តមាន ៣ ករណី។', actorId: managerUserId, payload: { count: 3 } },
      { action: 'LEAVE_WORKFLOW_INITIALIZED', entityType: 'LeaveRequest', entityId: null, summaryEn: 'Seeded 5 leave requests with approval workflow instances.', summaryKh: 'បានបង្កើតសំណើច្បាប់ឈប់សម្រាក ៥ ករណី។', actorId: hrUserId, payload: { count: 5 } },
      { action: 'PAYROLL_2026_11_LOCKED', entityType: 'PayrollCycle', entityId: null, summaryEn: 'Locked 2026-11 parity payroll cycle totaling 118,390,525 KHR.', summaryKh: 'បានចាក់សោរបើកប្រាក់ខែ 2026-11។', actorId: ownerUserId, payload: { periodMonth: '2026-11', totalNetKhr: 118390525 } },
      { action: 'PAYROLL_2026_12_CALCULATED', entityType: 'PayrollCycle', entityId: null, summaryEn: 'Calculated 2026-12 draft payroll cycle awaiting Four-Eyes approval.', summaryKh: 'បានគណនាប្រាក់ខែ 2026-12។', actorId: hrUserId, payload: { periodMonth: '2026-12', status: 'CALCULATED' } },
      { action: 'RECRUITMENT_VECTORS_INDEXED', entityType: 'CandidateApplication', entityId: null, summaryEn: 'Indexed 30 bilingual CV embeddings into pgvector(384) HNSW.', summaryKh: 'បានបញ្ចូលវ៉ិចទ័រ CV ចំនួន ៣០។', actorId: hrUserId, payload: { count: 30, dims: 384 } },
    ];

    for (const wa of wormSeedActions) {
      const existingAudit = await tx.wormAuditLog.findFirst({
        where: { tenantId, action: wa.action },
      });
      if (!existingAudit) {
        await tx.wormAuditLog.create({
          data: {
            tenantId,
            actorUserId: wa.actorId,
            actorKind: 'SYSTEM',
            snapshotId: paritySnapId,
            action: wa.action,
            entityType: wa.entityType,
            entityId: wa.entityId,
            isStatutoryOverride: false,
            summaryEn: wa.summaryEn,
            summaryKh: wa.summaryKh,
            beforeAfterJson: wa.payload as object,
          },
        });
      }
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
