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
  DocumentLayoutPreset,
  DocumentTemplateType,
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
  RevisionResumeMode,
  RuleModuleKey,
  ScopeTier,
  StageMode,
} from '@prisma/client';
import {
  ROLE_DEFAULT_GRANTS,
  type SystemRoleKey,
} from '../src/common/constants/permissions.catalog';
import {
  documentBodyBlocksSchema,
  documentTemplateConfigSchema,
} from '../src/core/typst/document-template.types';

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

function mapCatalogGrants(
  roleKey: SystemRoleKey,
): Array<{ effect: GrantEffect; permissionTarget: string; scopeTier: ScopeTier }> {
  return ROLE_DEFAULT_GRANTS[roleKey].map((g) => ({
    effect: GrantEffect[g.effect],
    permissionTarget: g.permissionTarget,
    scopeTier: ScopeTier[g.scopeTier],
  }));
}

const ROLE_DEFS: Array<{
  roleName: SystemRoleKey;
  displayNameKh: string;
  descriptionEn: string;
  descriptionKh: string;
  landingRoute: string;
  presetKey: SystemRoleKey;
  grants: Array<{ effect: GrantEffect; permissionTarget: string; scopeTier: ScopeTier }>;
}> = [
  {
    roleName: 'OWNER',
    displayNameKh: 'ម្ចាស់ក្រុមហ៊ុន',
    descriptionEn: 'Full company administration, statutory approvals, payroll sign-off, and security governance.',
    descriptionKh: 'គ្រប់គ្រងក្រុមហ៊ុនពេញលេញ អនុម័តប្រាក់ខែ គោលការណ៍ច្បាប់ និងសុវត្ថិភាពប្រព័ន្ធ។',
    landingRoute: '/dashboard',
    presetKey: 'OWNER',
    grants: mapCatalogGrants('OWNER'),
  },
  {
    roleName: 'HR_ADMIN',
    displayNameKh: 'អ្នកគ្រប់គ្រងធនធានមនុស្ស',
    descriptionEn: 'Manages employees, contracts, attendance, leave, recruitment, and draft payroll preparation.',
    descriptionKh: 'គ្រប់គ្រងបុគ្គលិក កិច្ចសន្យា វត្តមាន ច្បាប់ឈប់សម្រាក ការជ្រើសរើសបុគ្គលិក និងការគណនាប្រាក់ខែព្រាង។',
    landingRoute: '/employees',
    presetKey: 'HR_ADMIN',
    grants: mapCatalogGrants('HR_ADMIN'),
  },
  {
    roleName: 'BRANCH_MANAGER',
    displayNameKh: 'ប្រធានសាខា',
    descriptionEn: 'Oversees branch staff attendance, daily schedules, leave approvals, and branch operational requests.',
    descriptionKh: 'គ្រប់គ្រងវត្តមាន កាលវិភាគការងារ និងអនុម័តច្បាប់ឈប់សម្រាកសម្រាប់បុគ្គលិកក្នុងសាខារបស់ខ្លួន។',
    landingRoute: '/attendance',
    presetKey: 'BRANCH_MANAGER',
    grants: mapCatalogGrants('BRANCH_MANAGER'),
  },
  {
    roleName: 'EMPLOYEE',
    displayNameKh: 'បុគ្គលិក',
    descriptionEn: 'Self-service access to personal profile, daily attendance check-in, leave requests, and own payslips.',
    descriptionKh: 'មើលព័ត៌មានផ្ទាល់ខ្លួន ចុះវត្តមាន ស្នើសុំច្បាប់ឈប់សម្រាក និងមើលបង្កាន់ដៃប្រាក់ខែផ្ទាល់ខ្លួន។',
    landingRoute: '/attendance',
    presetKey: 'EMPLOYEE',
    grants: mapCatalogGrants('EMPLOYEE'),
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

const KH_HOLIDAYS_2027: Array<{
  date: string;
  nameEn: string;
  nameKh: string;
}> = [
  { date: '2027-01-01', nameEn: 'International New Year Day', nameKh: 'ទិវាចូលឆ្នាំសកល' },
  { date: '2027-01-07', nameEn: 'Victory over Genocide Day', nameKh: 'ទិវាជ័យជម្នះលើរបបប្រល័យពូជសាសន៍' },
  { date: '2027-03-08', nameEn: "International Women's Day", nameKh: 'ទិវានារីអន្តរជាតិ' },
  { date: '2027-04-14', nameEn: 'Khmer New Year (Day 1)', nameKh: 'បុណ្យចូលឆ្នាំថ្មីប្រពៃណីជាតិ (ថ្ងៃទី១)' },
  { date: '2027-04-15', nameEn: 'Khmer New Year (Day 2)', nameKh: 'បុណ្យចូលឆ្នាំថ្មីប្រពៃណីជាតិ (ថ្ងៃទី២)' },
  { date: '2027-04-16', nameEn: 'Khmer New Year (Day 3)', nameKh: 'បុណ្យចូលឆ្នាំថ្មីប្រពៃណីជាតិ (ថ្ងៃទី៣)' },
  { date: '2027-05-01', nameEn: 'International Labor Day', nameKh: 'ទិវាពលកម្មអន្តរជាតិ' },
  { date: '2027-05-14', nameEn: "King Norodom Sihamoni's Birthday", nameKh: 'ព្រះរាជពិធីបុណ្យចម្រើនព្រះជន្មព្រះមហាក្សត្រ' },
  { date: '2027-09-24', nameEn: 'Constitutional Day', nameKh: 'ទិវាប្រកាសរដ្ឋធម្មនុញ្ញ' },
  { date: '2027-09-30', nameEn: 'Pchum Ben Festival (Day 1)', nameKh: 'ពិធីបុណ្យភ្ជុំបិណ្ឌ' },
  { date: '2027-11-09', nameEn: 'Independence Day', nameKh: 'ទិវាបុណ្យឯករាជ្យជាតិ' },
  { date: '2027-11-13', nameEn: 'Water Festival (Bon Om Touk)', nameKh: 'ព្រះរាជពិធីបុណ្យអុំទូក' },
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

const DEFAULT_APPROVAL_FALLBACK_CHAIN = [
  'OOO_DELEGATE',
  'BACKUP_APPROVER',
  'BRANCH_MANAGER_OR_HR',
  'OWNER',
] as const;

interface SeedApprovalStageSpec {
  stageOrder: number;
  mode: StageMode;
  quorum: number;
  approverType: string;
  approverRef: string;
  labelEn: string;
  labelKh: string;
  slaHours: number;
  escalateToRef: string | null;
  onRevisionAction: RevisionResumeMode;
}

interface SeedApprovalPolicySpec {
  actionKey: string;
  nameEn: string;
  nameKh: string;
  requireApproval: boolean;
  isActive: boolean;
  isLockedFloor: boolean;
  ownerBypassOptional: boolean;
  allowTelegramTap: boolean;
  requireStepUpMfa: boolean;
  stages: SeedApprovalStageSpec[];
}

const APPROVAL_POLICIES: SeedApprovalPolicySpec[] = [
  // 7 Core Day-1 Canonical FeatureRegistry Approval Policies (Cambodian SME Defaults)
  {
    actionKey: 'leave.requests.create',
    nameEn: 'Leave Request Approval',
    nameKh: 'ការអនុម័តសំណើសុំច្បាប់ឈប់សម្រាក',
    requireApproval: true,
    isActive: true,
    isLockedFloor: false,
    ownerBypassOptional: true,
    allowTelegramTap: true,
    requireStepUpMfa: false,
    stages: [
      {
        stageOrder: 1,
        mode: StageMode.SEQ,
        quorum: 1,
        approverType: 'DIRECT_MANAGER',
        approverRef: 'DIRECT_MANAGER',
        labelEn: 'Direct Manager',
        labelKh: 'អ្នកគ្រប់គ្រងផ្ទាល់',
        slaHours: 24,
        escalateToRef: 'HR_ADMIN',
        onRevisionAction: RevisionResumeMode.RESTART_STAGE_1,
      },
      {
        stageOrder: 2,
        mode: StageMode.SEQ,
        quorum: 1,
        approverType: 'ROLE',
        approverRef: 'HR_ADMIN',
        labelEn: 'HR Manager',
        labelKh: 'ប្រធានធនធានមនុស្ស',
        slaHours: 24,
        escalateToRef: 'OWNER',
        onRevisionAction: RevisionResumeMode.RESUME_CURRENT_STAGE,
      },
    ],
  },
  {
    actionKey: 'attendance.exceptions.resolve',
    nameEn: 'Attendance Exception Resolution',
    nameKh: 'ការអនុម័តកែសម្រួលករណីវត្តមាន',
    requireApproval: true,
    isActive: true,
    isLockedFloor: false,
    ownerBypassOptional: true,
    allowTelegramTap: true,
    requireStepUpMfa: false,
    stages: [
      {
        stageOrder: 1,
        mode: StageMode.SEQ,
        quorum: 1,
        approverType: 'DIRECT_MANAGER',
        approverRef: 'DIRECT_MANAGER',
        labelEn: 'Direct Manager',
        labelKh: 'អ្នកគ្រប់គ្រងផ្ទាល់',
        slaHours: 24,
        escalateToRef: 'HR_ADMIN',
        onRevisionAction: RevisionResumeMode.RESTART_STAGE_1,
      },
    ],
  },
  {
    actionKey: 'payroll.cycles.lock',
    nameEn: 'Payroll Cycle Lock & Sign-Off',
    nameKh: 'ការចាក់សោ និងអនុម័តបញ្ជីប្រាក់បៀវត្សរ៍',
    requireApproval: true,
    isActive: true,
    isLockedFloor: true,
    ownerBypassOptional: false,
    allowTelegramTap: false,
    requireStepUpMfa: true,
    stages: [
      {
        stageOrder: 1,
        mode: StageMode.SEQ,
        quorum: 1,
        approverType: 'ROLE',
        approverRef: 'OWNER',
        labelEn: 'Company Owner Sign-Off',
        labelKh: 'ការអនុម័តពីម្ចាស់ក្រុមហ៊ុន',
        slaHours: 24,
        escalateToRef: null,
        onRevisionAction: RevisionResumeMode.RESTART_STAGE_1,
      },
    ],
  },
  {
    actionKey: 'config.snapshots.freeze',
    nameEn: 'Policy Snapshot Freeze & Publish',
    nameKh: 'ការចាក់សោ និងផ្សព្វផ្សាយគោលនយោបាយ',
    requireApproval: true,
    isActive: true,
    isLockedFloor: true,
    ownerBypassOptional: false,
    allowTelegramTap: false,
    requireStepUpMfa: true,
    stages: [
      {
        stageOrder: 1,
        mode: StageMode.SEQ,
        quorum: 1,
        approverType: 'ROLE',
        approverRef: 'OWNER',
        labelEn: 'Company Owner Sign-Off',
        labelKh: 'ការអនុម័តពីម្ចាស់ក្រុមហ៊ុន',
        slaHours: 24,
        escalateToRef: null,
        onRevisionAction: RevisionResumeMode.RESTART_STAGE_1,
      },
    ],
  },
  {
    actionKey: 'rbac.grants.update',
    nameEn: 'Role Permission Grant Update',
    nameKh: 'ការកែប្រែសិទ្ធិតួនាទីប្រព័ន្ធ',
    requireApproval: true,
    isActive: true,
    isLockedFloor: true,
    ownerBypassOptional: false,
    allowTelegramTap: false,
    requireStepUpMfa: true,
    stages: [
      {
        stageOrder: 1,
        mode: StageMode.SEQ,
        quorum: 1,
        approverType: 'ROLE',
        approverRef: 'OWNER',
        labelEn: 'Company Owner Sign-Off',
        labelKh: 'ការអនុម័តពីម្ចាស់ក្រុមហ៊ុន',
        slaHours: 24,
        escalateToRef: null,
        onRevisionAction: RevisionResumeMode.RESTART_STAGE_1,
      },
    ],
  },
  {
    actionKey: 'integrations.devices.approve',
    nameEn: 'Biometric Device Activation',
    nameKh: 'ការអនុម័តដាក់ឱ្យប្រើម៉ាស៊ីនស្កេនវត្តមាន',
    requireApproval: true,
    isActive: true,
    isLockedFloor: false,
    ownerBypassOptional: true,
    allowTelegramTap: false,
    requireStepUpMfa: false,
    stages: [
      {
        stageOrder: 1,
        mode: StageMode.SEQ,
        quorum: 1,
        approverType: 'ROLE',
        approverRef: 'HR_ADMIN',
        labelEn: 'HR Verification',
        labelKh: 'ការផ្ទៀងផ្ទាត់ដោយធនធានមនុស្ស',
        slaHours: 24,
        escalateToRef: 'OWNER',
        onRevisionAction: RevisionResumeMode.RESTART_STAGE_1,
      },
      {
        stageOrder: 2,
        mode: StageMode.SEQ,
        quorum: 1,
        approverType: 'ROLE',
        approverRef: 'OWNER',
        labelEn: 'Company Owner Activation',
        labelKh: 'ការអនុម័តដាក់ឱ្យប្រើដោយម្ចាស់ក្រុមហ៊ុន',
        slaHours: 24,
        escalateToRef: null,
        onRevisionAction: RevisionResumeMode.RESUME_CURRENT_STAGE,
      },
    ],
  },
  {
    actionKey: 'core-hr.contracts.salary.update',
    nameEn: 'Employee Salary & Contract Revision',
    nameKh: 'ការកែប្រែប្រាក់បៀវត្សរ៍ និងកិច្ចសន្យាការងារ',
    requireApproval: true,
    isActive: true,
    isLockedFloor: false,
    ownerBypassOptional: true,
    allowTelegramTap: false,
    requireStepUpMfa: true,
    stages: [
      {
        stageOrder: 1,
        mode: StageMode.SEQ,
        quorum: 1,
        approverType: 'ROLE',
        approverRef: 'OWNER',
        labelEn: 'Company Owner Approval',
        labelKh: 'ការអនុម័តពីម្ចាស់ក្រុមហ៊ុន',
        slaHours: 48,
        escalateToRef: null,
        onRevisionAction: RevisionResumeMode.RESTART_STAGE_1,
      },
    ],
  },
  // Backward-compatible legacy action-key aliases (kept cleanly aligned for existing workflows/tests)
  {
    actionKey: 'leave.request',
    nameEn: 'Leave Request Approval (Legacy Alias)',
    nameKh: 'ការអនុម័តសំណើសុំច្បាប់ឈប់សម្រាក',
    requireApproval: true,
    isActive: true,
    isLockedFloor: false,
    ownerBypassOptional: true,
    allowTelegramTap: true,
    requireStepUpMfa: false,
    stages: [
      {
        stageOrder: 1,
        mode: StageMode.SEQ,
        quorum: 1,
        approverType: 'DIRECT_MANAGER',
        approverRef: 'DIRECT_MANAGER',
        labelEn: 'Direct Manager',
        labelKh: 'អ្នកគ្រប់គ្រងផ្ទាល់',
        slaHours: 24,
        escalateToRef: 'HR_ADMIN',
        onRevisionAction: RevisionResumeMode.RESTART_STAGE_1,
      },
      {
        stageOrder: 2,
        mode: StageMode.SEQ,
        quorum: 1,
        approverType: 'ROLE',
        approverRef: 'HR_ADMIN',
        labelEn: 'HR Manager',
        labelKh: 'ប្រធានធនធានមនុស្ស',
        slaHours: 24,
        escalateToRef: 'OWNER',
        onRevisionAction: RevisionResumeMode.RESUME_CURRENT_STAGE,
      },
    ],
  },
  {
    actionKey: 'ot.request',
    nameEn: 'Overtime Request Approval',
    nameKh: 'ការអនុម័តសំណើថែមម៉ោង',
    requireApproval: true,
    isActive: true,
    isLockedFloor: false,
    ownerBypassOptional: true,
    allowTelegramTap: true,
    requireStepUpMfa: false,
    stages: [
      {
        stageOrder: 1,
        mode: StageMode.SEQ,
        quorum: 1,
        approverType: 'DIRECT_MANAGER',
        approverRef: 'DIRECT_MANAGER',
        labelEn: 'Direct Manager',
        labelKh: 'អ្នកគ្រប់គ្រងផ្ទាល់',
        slaHours: 24,
        escalateToRef: 'HR_ADMIN',
        onRevisionAction: RevisionResumeMode.RESTART_STAGE_1,
      },
    ],
  },
  {
    actionKey: 'shift.swap',
    nameEn: 'Shift Swap Approval',
    nameKh: 'ការអនុម័តផ្លាស់ប្តូរវេនការងារ',
    requireApproval: true,
    isActive: true,
    isLockedFloor: false,
    ownerBypassOptional: true,
    allowTelegramTap: true,
    requireStepUpMfa: false,
    stages: [
      {
        stageOrder: 1,
        mode: StageMode.SEQ,
        quorum: 1,
        approverType: 'DIRECT_MANAGER',
        approverRef: 'DIRECT_MANAGER',
        labelEn: 'Direct Manager',
        labelKh: 'អ្នកគ្រប់គ្រងផ្ទាល់',
        slaHours: 24,
        escalateToRef: 'HR_ADMIN',
        onRevisionAction: RevisionResumeMode.RESTART_STAGE_1,
      },
    ],
  },
  {
    actionKey: 'attendance.adjust',
    nameEn: 'Attendance Adjustment Approval',
    nameKh: 'ការអនុម័តកែសម្រួលវត្តមាន',
    requireApproval: true,
    isActive: true,
    isLockedFloor: false,
    ownerBypassOptional: true,
    allowTelegramTap: true,
    requireStepUpMfa: false,
    stages: [
      {
        stageOrder: 1,
        mode: StageMode.SEQ,
        quorum: 1,
        approverType: 'DIRECT_MANAGER',
        approverRef: 'DIRECT_MANAGER',
        labelEn: 'Direct Manager',
        labelKh: 'អ្នកគ្រប់គ្រងផ្ទាល់',
        slaHours: 24,
        escalateToRef: 'HR_ADMIN',
        onRevisionAction: RevisionResumeMode.RESTART_STAGE_1,
      },
    ],
  },
  {
    actionKey: 'rule.publish',
    nameEn: 'Rule Snapshot Publish (Legacy Alias)',
    nameKh: 'ការផ្សព្វផ្សាយគោលនយោបាយ',
    requireApproval: true,
    isActive: true,
    isLockedFloor: true,
    ownerBypassOptional: false,
    allowTelegramTap: false,
    requireStepUpMfa: true,
    stages: [
      {
        stageOrder: 1,
        mode: StageMode.SEQ,
        quorum: 1,
        approverType: 'ROLE',
        approverRef: 'OWNER',
        labelEn: 'Company Owner Sign-Off',
        labelKh: 'ការអនុម័តពីម្ចាស់ក្រុមហ៊ុន',
        slaHours: 24,
        escalateToRef: null,
        onRevisionAction: RevisionResumeMode.RESTART_STAGE_1,
      },
    ],
  },
  {
    actionKey: 'payroll.lock',
    nameEn: 'Payroll Lock Sign-Off (Legacy Alias)',
    nameKh: 'ការចាក់សោបញ្ជីប្រាក់បៀវត្សរ៍',
    requireApproval: true,
    isActive: true,
    isLockedFloor: true,
    ownerBypassOptional: false,
    allowTelegramTap: false,
    requireStepUpMfa: true,
    stages: [
      {
        stageOrder: 1,
        mode: StageMode.SEQ,
        quorum: 1,
        approverType: 'ROLE',
        approverRef: 'OWNER',
        labelEn: 'Company Owner Sign-Off',
        labelKh: 'ការអនុម័តពីម្ចាស់ក្រុមហ៊ុន',
        slaHours: 24,
        escalateToRef: null,
        onRevisionAction: RevisionResumeMode.RESTART_STAGE_1,
      },
    ],
  },
  {
    actionKey: 'payroll.component.publish',
    nameEn: 'Payroll Component Publish',
    nameKh: 'ការផ្សព្វផ្សាយធាតុផ្សំប្រាក់ខែ',
    requireApproval: true,
    isActive: true,
    isLockedFloor: false,
    ownerBypassOptional: true,
    allowTelegramTap: false,
    requireStepUpMfa: true,
    stages: [
      {
        stageOrder: 1,
        mode: StageMode.SEQ,
        quorum: 1,
        approverType: 'ROLE',
        approverRef: 'OWNER',
        labelEn: 'Company Owner Sign-Off',
        labelKh: 'ការអនុម័តពីម្ចាស់ក្រុមហ៊ុន',
        slaHours: 24,
        escalateToRef: null,
        onRevisionAction: RevisionResumeMode.RESTART_STAGE_1,
      },
    ],
  },
  {
    actionKey: 'rbac.tenant_grant',
    nameEn: 'Tenant RBAC Grant Change (Legacy Alias)',
    nameKh: 'ការកែប្រែសិទ្ធិតួនាទីប្រព័ន្ធ',
    requireApproval: true,
    isActive: true,
    isLockedFloor: true,
    ownerBypassOptional: false,
    allowTelegramTap: false,
    requireStepUpMfa: true,
    stages: [
      {
        stageOrder: 1,
        mode: StageMode.SEQ,
        quorum: 1,
        approverType: 'ROLE',
        approverRef: 'OWNER',
        labelEn: 'Company Owner Sign-Off',
        labelKh: 'ការអនុម័តពីម្ចាស់ក្រុមហ៊ុន',
        slaHours: 24,
        escalateToRef: null,
        onRevisionAction: RevisionResumeMode.RESTART_STAGE_1,
      },
    ],
  },
];

const DEFAULT_TENANT_BRANDING_V2 = {
  defaultPreset: 'nordic-pine',
  defaultColorMode: 'system',
  lockThemePreset: false,
  allowUserColorMode: true,
  primaryHex: '#1D5E4C',
} as const;

interface SeedDocumentTemplateSpec {
  docType: DocumentTemplateType;
  layoutPreset: DocumentLayoutPreset;
  nameEn: string;
  nameKh: string;
  configJson: Record<string, unknown>;
  bodyBlocksJson: Array<{
    headingEn: string;
    headingKh: string;
    bodyEn: string;
    bodyKh: string;
    enabled: boolean;
  }>;
}

const DEFAULT_DOCUMENT_TEMPLATES: SeedDocumentTemplateSpec[] = [
  {
    docType: DocumentTemplateType.PAYSLIP,
    layoutPreset: DocumentLayoutPreset.CAMBODIA_OFFICIAL,
    nameEn: 'Cambodia Official Monthly Payslip',
    nameKh: 'បណ្ណប្រាក់បៀវត្សរ៍ផ្លូវការប្រចាំខែ',
    configJson: {
      paperSize: 'A4',
      logoPosition: 'left',
      languageMode: 'BILINGUAL',
      showBranchSuffix: true,
      showTaxNssfId: true,
      showEmployerNssf: true,
      showItemizedComponents: true,
      showYtdLeave: true,
      showMaskedBank: true,
      showVerificationQr: true,
      showDualCurrency: true,
      showCompanyStamp: true,
      signatureColumns: 2,
      signatureLabels: [
        { roleEn: 'Prepared & Approved By', roleKh: 'រៀបចំ និងអនុម័តដោយ' },
        { roleEn: 'Employee Acknowledgment', roleKh: 'ការទទួលស្គាល់របស់បុគ្គលិក' },
      ],
      footerNoteEn:
        'Confidential payroll statement issued under the Cambodia Labor Law & GDT Tax on Salary rules.',
      footerNoteKh:
        'ឯកសារប្រាក់បៀវត្សរ៍សម្ងាត់ ចេញស្របតាមច្បាប់ស្តីពីការងារ និងបទប្បញ្ញត្តិពន្ធលើប្រាក់បៀវត្សកម្ពុជា។',
    },
    bodyBlocksJson: [
      {
        headingEn: 'Salary Disbursement Notice',
        headingKh: 'សេចក្តីជូនដំណឹងអំពីការបើកប្រាក់បៀវត្សរ៍',
        bodyEn:
          'This payslip confirms net salary computation for {{employee.fullNameEn}} ({{employee.code}}) at {{employee.branch}} issued on {{document.issueDate}} (Ref: {{document.referenceNo}}).',
        bodyKh:
          'បណ្ណប្រាក់បៀវត្សរ៍នេះបញ្ជាក់ការគណនាប្រាក់ខែសុទ្ធសម្រាប់ {{employee.fullNameKh}} ({{employee.code}}) នៅសាខា {{employee.branch}} ចេញថ្ងៃទី {{document.issueDate}} (លេខយោង {{document.referenceNo}})។',
        enabled: true,
      },
    ],
  },
  {
    docType: DocumentTemplateType.CONTRACT_FDC,
    layoutPreset: DocumentLayoutPreset.CAMBODIA_OFFICIAL,
    nameEn: 'Fixed-Duration Employment Contract (FDC)',
    nameKh: 'កិច្ចសន្យាការងារមានថិរវេលាកំណត់ (FDC)',
    configJson: {
      paperSize: 'A4',
      logoPosition: 'left',
      languageMode: 'BILINGUAL',
      showBranchSuffix: true,
      showTaxNssfId: true,
      showEmployerNssf: true,
      showItemizedComponents: true,
      showYtdLeave: false,
      showMaskedBank: true,
      showVerificationQr: true,
      showDualCurrency: true,
      showCompanyStamp: true,
      signatureColumns: 2,
      signatureLabels: [
        { roleEn: 'Employer Representative', roleKh: 'តំណាងនិយោជក' },
        { roleEn: 'Employee Signature & Thumbprint', roleKh: 'ហត្ថលេខា និងស្នាមមេដៃនិយោជិត' },
      ],
      footerNoteEn:
        'Subject to Cambodia Labor Law Art. 67 (24-month maximum cumulative FDC duration) and Art. 73 (5% severance pay).',
      footerNoteKh:
        'អនុលោមតាមមាត្រា ៦៧ (ថិរវេលាអតិបរមា ២៤ ខែ) និងមាត្រា ៧៣ (ប្រាក់បំណាច់ ៥%) នៃច្បាប់ស្តីពីការងារកម្ពុជា។',
    },
    bodyBlocksJson: [
      {
        headingEn: '1. Parties & Position',
        headingKh: '១. ភាគីនៃកិច្ចសន្យា និងតួនាទី',
        bodyEn:
          '{{tenant.companyName}} (TIN: {{tenant.taxId}}, NSSF: {{tenant.nssfId}}) agrees to employ {{employee.fullNameEn}} ({{employee.code}}) as {{employee.position}} in {{employee.department}}, {{employee.branch}}.',
        bodyKh:
          '{{tenant.khmerName}} (លេខពន្ធដារ {{tenant.taxId}}, ប.ស.ស. {{tenant.nssfId}}) យល់ព្រមជួល {{employee.fullNameKh}} ({{employee.code}}) ក្នុងតួនាទី {{employee.position}} ផ្នែក {{employee.department}} សាខា {{employee.branch}}។',
        enabled: true,
      },
      {
        headingEn: '2. Contract Duration & Compensation',
        headingKh: '២. ថិរវេលាកិច្ចសន្យា និងប្រាក់បៀវត្សរ៍',
        bodyEn:
          'This {{contract.type}} contract is valid from {{contract.validFrom}} through {{contract.validTo}} with a monthly base salary of USD {{contract.baseSalaryUsd}}.',
        bodyKh:
          'កិច្ចសន្យាប្រភេទ {{contract.type}} នេះមានសុពលភាពចាប់ពីថ្ងៃទី {{contract.validFrom}} ដល់ថ្ងៃទី {{contract.validTo}} ដោយមានប្រាក់បៀវត្សរ៍គោល USD {{contract.baseSalaryUsd}} ក្នុងមួយខែ។',
        enabled: true,
      },
    ],
  },
  {
    docType: DocumentTemplateType.CONTRACT_UDC,
    layoutPreset: DocumentLayoutPreset.CAMBODIA_OFFICIAL,
    nameEn: 'Undetermined-Duration Employment Contract (UDC)',
    nameKh: 'កិច្ចសន្យាការងារមានថិរវេលាមិនកំណត់ (UDC)',
    configJson: {
      paperSize: 'A4',
      logoPosition: 'left',
      languageMode: 'BILINGUAL',
      showBranchSuffix: true,
      showTaxNssfId: true,
      showEmployerNssf: true,
      showItemizedComponents: true,
      showYtdLeave: false,
      showMaskedBank: true,
      showVerificationQr: true,
      showDualCurrency: true,
      showCompanyStamp: true,
      signatureColumns: 2,
      signatureLabels: [
        { roleEn: 'Employer Representative', roleKh: 'តំណាងនិយោជក' },
        { roleEn: 'Employee Signature & Thumbprint', roleKh: 'ហត្ថលេខា និងស្នាមមេដៃនិយោជិត' },
      ],
      footerNoteEn:
        'Subject to Cambodia Labor Law Art. 75 (notice period) and Art. 89 (bi-annual seniority indemnity).',
      footerNoteKh:
        'អនុលោមតាមមាត្រា ៧៥ (ការជូនដំណឹងជាមុន) និងមាត្រា ៨៩ (ប្រាក់បំណាច់អតីតភាពការងារ) នៃច្បាប់ស្តីពីការងារ។',
    },
    bodyBlocksJson: [
      {
        headingEn: '1. Permanent Appointment',
        headingKh: '១. ការតែងតាំងអចិន្ត្រៃយ៍',
        bodyEn:
          '{{tenant.companyName}} appoints {{employee.fullNameEn}} ({{employee.code}}) under an Undetermined-Duration Contract ({{contract.type}}) effective {{contract.validFrom}} as {{employee.position}}.',
        bodyKh:
          '{{tenant.khmerName}} តែងតាំង {{employee.fullNameKh}} ({{employee.code}}) ក្រោមកិច្ចសន្យាមានថិរវេលាមិនកំណត់ ({{contract.type}}) ចាប់ពីថ្ងៃទី {{contract.validFrom}} ក្នុងតួនាទី {{employee.position}}។',
        enabled: true,
      },
      {
        headingEn: '2. Base Salary & Statutory Benefits',
        headingKh: '២. ប្រាក់បៀវត្សរ៍គោល និងអត្ថប្រយោជន៍តាមច្បាប់',
        bodyEn:
          'Monthly base salary is USD {{contract.baseSalaryUsd}}, with NSSF social security coverage and statutory annual leave per Cambodia Labor Law.',
        bodyKh:
          'ប្រាក់បៀវត្សរ៍គោលប្រចាំខែគឺ USD {{contract.baseSalaryUsd}} រួមជាមួយរបប ប.ស.ស. និងច្បាប់ឈប់សម្រាកប្រចាំឆ្នាំតាមច្បាប់ស្តីពីការងារ។',
        enabled: true,
      },
    ],
  },
  {
    docType: DocumentTemplateType.OFFER_LETTER,
    layoutPreset: DocumentLayoutPreset.CAMBODIA_OFFICIAL,
    nameEn: 'Official Employment Offer Letter',
    nameKh: 'លិខិតផ្តល់ជូនការងារផ្លូវការ',
    configJson: {
      paperSize: 'A4',
      logoPosition: 'left',
      languageMode: 'BILINGUAL',
      showBranchSuffix: true,
      showTaxNssfId: true,
      showEmployerNssf: false,
      showItemizedComponents: false,
      showYtdLeave: false,
      showMaskedBank: false,
      showVerificationQr: true,
      showDualCurrency: true,
      showCompanyStamp: true,
      signatureColumns: 2,
      signatureLabels: [
        { roleEn: 'Authorized Signatory', roleKh: 'អ្នកមានសិទ្ធិចុះហត្ថលេខា' },
        { roleEn: 'Candidate Acceptance', roleKh: 'ការយល់ព្រមរបស់បេក្ខជន' },
      ],
      footerNoteEn:
        'Offer issued by {{tenant.companyName}} — {{tenant.address}} | {{tenant.phone}}.',
      footerNoteKh:
        'ចេញដោយ {{tenant.khmerName}} — {{tenant.address}} | {{tenant.phone}}។',
    },
    bodyBlocksJson: [
      {
        headingEn: 'Offer of Employment',
        headingKh: 'ការផ្តល់ជូនការងារ',
        bodyEn:
          'We are pleased to offer {{employee.fullNameEn}} the position of {{employee.position}} in {{employee.department}} ({{employee.branch}}), starting {{employee.hireDate}} with a base salary of USD {{contract.baseSalaryUsd}}.',
        bodyKh:
          'យើងខ្ញុំមានសេចក្តីរីករាយសូមផ្តល់ជូន {{employee.fullNameKh}} នូវតួនាទីជា {{employee.position}} ក្នុងផ្នែក {{employee.department}} ({{employee.branch}}) ចាប់ផ្តើមថ្ងៃទី {{employee.hireDate}} ជាមួយប្រាក់ខែគោល USD {{contract.baseSalaryUsd}}។',
        enabled: true,
      },
    ],
  },
  {
    docType: DocumentTemplateType.WARNING_LETTER,
    layoutPreset: DocumentLayoutPreset.CAMBODIA_OFFICIAL,
    nameEn: 'Formal Disciplinary Warning Notice',
    nameKh: 'លិខិតព្រមានផ្លូវការផ្នែកវិន័យការងារ',
    configJson: {
      paperSize: 'A4',
      logoPosition: 'left',
      languageMode: 'BILINGUAL',
      showBranchSuffix: true,
      showTaxNssfId: true,
      showEmployerNssf: false,
      showItemizedComponents: false,
      showYtdLeave: false,
      showMaskedBank: false,
      showVerificationQr: true,
      showDualCurrency: false,
      showCompanyStamp: true,
      signatureColumns: 3,
      signatureLabels: [
        { roleEn: 'HR / Management', roleKh: 'ធនធានមនុស្ស / គណៈគ្រប់គ្រង' },
        { roleEn: 'Direct Supervisor', roleKh: 'អ្នកគ្រប់គ្រងផ្ទាល់' },
        { roleEn: 'Employee Acknowledgment', roleKh: 'ការទទួលជ្រាបរបស់បុគ្គលិក' },
      ],
      footerNoteEn:
        'Issued under company Internal Work Rules registered with the Ministry of Labour and Vocational Training.',
      footerNoteKh:
        'ចេញអនុលោមតាមបទបញ្ជាផ្ទៃក្នុងក្រុមហ៊ុន ដែលបានចុះបញ្ជីនៅក្រសួងការងារ និងបណ្តុះបណ្តាលវិជ្ជាជីវៈ។',
    },
    bodyBlocksJson: [
      {
        headingEn: 'Notice of Policy Non-Compliance',
        headingKh: 'សេចក្តីជូនដំណឹងអំពីការមិនគោរពវិន័យការងារ',
        bodyEn:
          'This formal notice (Ref: {{document.referenceNo}}, dated {{document.issueDate}}) is issued to {{employee.fullNameEn}} ({{employee.code}}), {{employee.position}} at {{employee.branch}}, regarding adherence to Internal Work Rules.',
        bodyKh:
          'លិខិតព្រមានផ្លូវការនេះ (លេខយោង {{document.referenceNo}} ចុះថ្ងៃទី {{document.issueDate}}) ចេញជូន {{employee.fullNameKh}} ({{employee.code}}) តួនាទី {{employee.position}} សាខា {{employee.branch}} ដើម្បីរំលឹកអំពីការគោរពបទបញ្ជាផ្ទៃក្នុង។',
        enabled: true,
      },
    ],
  },
  {
    docType: DocumentTemplateType.EMPLOYMENT_CERTIFICATE,
    layoutPreset: DocumentLayoutPreset.CAMBODIA_OFFICIAL,
    nameEn: 'Certificate of Employment',
    nameKh: 'លិខិតបញ្ជាក់ការងារ',
    configJson: {
      paperSize: 'A4',
      logoPosition: 'left',
      languageMode: 'BILINGUAL',
      showBranchSuffix: true,
      showTaxNssfId: true,
      showEmployerNssf: false,
      showItemizedComponents: false,
      showYtdLeave: false,
      showMaskedBank: false,
      showVerificationQr: true,
      showDualCurrency: false,
      showCompanyStamp: true,
      signatureColumns: 2,
      signatureLabels: [
        { roleEn: 'HR Manager', roleKh: 'ប្រធានធនធានមនុស្ស' },
        { roleEn: 'Managing Director', roleKh: 'អគ្គនាយក' },
      ],
      footerNoteEn:
        'Issued upon employee request under Cambodia Labor Law Art. 93.',
      footerNoteKh:
        'ចេញជូនតាមសំណើរបស់និយោជិត ស្របតាមមាត្រា ៩៣ នៃច្បាប់ស្តីពីការងារកម្ពុជា។',
    },
    bodyBlocksJson: [
      {
        headingEn: 'To Whom It May Concern',
        headingKh: 'ជូនចំពោះអ្នកពាក់ព័ន្ធ',
        bodyEn:
          '{{tenant.companyName}} hereby certifies that {{employee.fullNameEn}} ({{employee.code}}) has been employed as {{employee.position}} in {{employee.department}} since {{employee.hireDate}}. Issued on {{document.issueDate}} (Ref: {{document.referenceNo}}).',
        bodyKh:
          '{{tenant.khmerName}} សូមបញ្ជាក់ថា {{employee.fullNameKh}} ({{employee.code}}) បានបម្រើការងារក្នុងតួនាទី {{employee.position}} ផ្នែក {{employee.department}} ចាប់តាំងពីថ្ងៃទី {{employee.hireDate}}។ ចេញថ្ងៃទី {{document.issueDate}} (លេខយោង {{document.referenceNo}})។',
        enabled: true,
      },
    ],
  },
  {
    docType: DocumentTemplateType.LEAVE_OT_SLIP,
    layoutPreset: DocumentLayoutPreset.COMPACT_A5,
    nameEn: 'Leave & Overtime Approval Slip',
    nameKh: 'បណ្ណអនុម័តច្បាប់ឈប់សម្រាក និងការថែមម៉ោង',
    configJson: {
      paperSize: 'A5',
      logoPosition: 'left',
      languageMode: 'BILINGUAL',
      showBranchSuffix: true,
      showTaxNssfId: false,
      showEmployerNssf: false,
      showItemizedComponents: false,
      showYtdLeave: true,
      showMaskedBank: false,
      showVerificationQr: true,
      showDualCurrency: false,
      showCompanyStamp: false,
      signatureColumns: 2,
      signatureLabels: [
        { roleEn: 'Approving Manager', roleKh: 'អ្នកគ្រប់គ្រងអនុម័ត' },
        { roleEn: 'Employee Signature', roleKh: 'ហត្ថលេខាបុគ្គលិក' },
      ],
      footerNoteEn: 'Operational approval record generated by NEXHR.',
      footerNoteKh: 'ឯកសារកំណត់ត្រាអនុម័តប្រតិបត្តិការ បង្កើតដោយ NEXHR។',
    },
    bodyBlocksJson: [
      {
        headingEn: 'Approved Request Record',
        headingKh: 'កំណត់ត្រាសំណើដែលបានអនុម័ត',
        bodyEn:
          'Confirmed request for {{employee.fullNameEn}} ({{employee.code}}), {{employee.department}} — {{employee.branch}} on {{document.issueDate}} (Ref: {{document.referenceNo}}).',
        bodyKh:
          'បញ្ជាក់ការអនុម័តសំណើសម្រាប់ {{employee.fullNameKh}} ({{employee.code}}) ផ្នែក {{employee.department}} — {{employee.branch}} នៅថ្ងៃទី {{document.issueDate}} (លេខយោង {{document.referenceNo}})។',
        enabled: true,
      },
    ],
  },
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
  if (existsSync(fullPath)) {
    return JSON.parse(readFileSync(fullPath, 'utf8')) as T;
  }
  const fallback = EMBEDDED_JL_SEED_V1_FALLBACKS[filename];
  if (fallback !== undefined) {
    return fallback as T;
  }
  throw new Error(`Dataset file not found: ${fullPath} (and no embedded fallback for ${filename})`);
}

export async function seedJlV1(prisma: PrismaClient): Promise<void> {
  loadDotEnvIfNeeded();

  const piiKey = parseKey('PII_ENCRYPTION_KEY', process.env.PII_ENCRYPTION_KEY);
  const telegramKey = parseKey('TELEGRAM_BOT_SECRET_KEY', process.env.TELEGRAM_BOT_SECRET_KEY);

  // DEV-ONLY password — override with SEED_DEFAULT_PASSWORD in local/CI environments.
  // Fail closed in production so a weak dev password can never be seeded silently.
  const configuredSeedPassword = process.env.SEED_DEFAULT_PASSWORD?.trim();
  if (!configuredSeedPassword && process.env.NODE_ENV === 'production') {
    throw new Error('SEED_DEFAULT_PASSWORD must be explicitly configured when NODE_ENV=production.');
  }
  const devPassword = configuredSeedPassword || 'NexhrDev!2027';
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
  // 1. Seed 3 Tenants (Global table, no RLS) + clean v2 brandingJson defaults
  // ---------------------------------------------------------------------------
  const tenantsBySlug = new Map<string, { tenantId: string; companyName: string }>();
  for (const t of SEED_TENANTS) {
    const existingTenant = await prisma.tenant.findUnique({
      where: { domainSlug: t.domainSlug },
      select: { tenantId: true, brandingJson: true },
    });
    const existingBranding =
      existingTenant?.brandingJson &&
      typeof existingTenant.brandingJson === 'object' &&
      !Array.isArray(existingTenant.brandingJson)
        ? (existingTenant.brandingJson as Record<string, unknown>)
        : {};
    const mergedBranding = {
      ...DEFAULT_TENANT_BRANDING_V2,
      ...existingBranding,
    };

    const tenant = await prisma.tenant.upsert({
      where: { domainSlug: t.domainSlug },
      update: {
        companyName: t.companyName,
        khmerName: t.khmerName,
        taxId: t.taxId,
        brandingJson: mergedBranding,
      },
      create: {
        domainSlug: t.domainSlug,
        companyName: t.companyName,
        khmerName: t.khmerName,
        taxId: t.taxId,
        defaultCurrency: t.defaultCurrency,
        brandingJson: DEFAULT_TENANT_BRANDING_V2,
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
            displayNameKh: rd.displayNameKh,
            descriptionEn: rd.descriptionEn,
            descriptionKh: rd.descriptionKh,
            landingRoute: rd.landingRoute,
            presetKey: rd.presetKey,
            permissionStrings: rd.grants
              .filter((g) => g.effect === GrantEffect.ALLOW)
              .map((g) => g.permissionTarget),
          },
          create: {
            tenantId,
            roleName: rd.roleName,
            displayNameKh: rd.displayNameKh,
            descriptionEn: rd.descriptionEn,
            descriptionKh: rd.descriptionKh,
            landingRoute: rd.landingRoute,
            presetKey: rd.presetKey,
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

      // Approval policies & default bilingual stages (idempotent by actionKey)
      const existingPolicies = await tx.approvalPolicy.findMany({
        where: { tenantId, validTo: null },
        include: { stages: { select: { stageId: true } } },
        orderBy: { version: 'desc' },
      });
      const existingPolicyByKey = new Map<
        string,
        { policyId: string; stageCount: number; nameEn: string | null }
      >();
      for (const p of existingPolicies) {
        if (!existingPolicyByKey.has(p.actionKey)) {
          existingPolicyByKey.set(p.actionKey, {
            policyId: p.policyId,
            stageCount: p.stages.length,
            nameEn: p.nameEn,
          });
        }
      }

      for (const pol of APPROVAL_POLICIES) {
        const existing = existingPolicyByKey.get(pol.actionKey);
        if (!existing) {
          const created = await tx.approvalPolicy.create({
            data: {
              tenantId,
              actionKey: pol.actionKey,
              nameEn: pol.nameEn,
              nameKh: pol.nameKh,
              requireApproval: pol.requireApproval,
              isActive: pol.isActive,
              isLockedFloor: pol.isLockedFloor,
              ownerBypassOptional: pol.ownerBypassOptional,
              allowTelegramTap: pol.allowTelegramTap,
              requireStepUpMfa: pol.requireStepUpMfa,
              fallbackChainJson: [...DEFAULT_APPROVAL_FALLBACK_CHAIN],
              priority: 100,
            },
          });
          if (pol.stages.length > 0) {
            await tx.approvalStage.createMany({
              data: pol.stages.map((st) => ({
                tenantId,
                policyId: created.policyId,
                ...st,
              })),
            });
          }
        } else {
          // Backfill Phase 3 bilingual metadata/flags & stages only if not yet populated
          if (!existing.nameEn) {
            await tx.approvalPolicy.update({
              where: { policyId: existing.policyId },
              data: {
                nameEn: pol.nameEn,
                nameKh: pol.nameKh,
                isActive: pol.isActive,
                isLockedFloor: pol.isLockedFloor,
                ownerBypassOptional: pol.ownerBypassOptional,
                fallbackChainJson: [...DEFAULT_APPROVAL_FALLBACK_CHAIN],
              },
            });
          }
          if (existing.stageCount === 0 && pol.stages.length > 0) {
            await tx.approvalStage.createMany({
              data: pol.stages.map((st) => ({
                tenantId,
                policyId: existing.policyId,
                ...st,
              })),
            });
          }
        }
      }

      // Custom field definitions (strictly entityType = 'employees')
      await tx.customFieldDefinition.deleteMany({
        where: {
          tenantId,
          entityType: { in: ['employee', 'Employee', 'EMPLOYEES'] },
          fieldKey: { in: CUSTOM_FIELD_DEFS.map((c) => c.fieldKey) },
        },
      });
      for (const cf of CUSTOM_FIELD_DEFS) {
        await tx.customFieldDefinition.upsert({
          where: {
            tenantId_entityType_fieldKey: {
              tenantId,
              entityType: cf.entityType,
              fieldKey: cf.fieldKey,
            },
          },
          update: {
            labelEn: cf.labelEn,
            labelKh: cf.labelKh,
            dataType: cf.dataType,
            sensitivity: cf.sensitivity,
          },
          create: { tenantId, ...cf },
        });
      }

      // Seed default v1 Cambodia Official DocumentTemplates (all 7 docTypes, idempotent + schema-repair on legacy v1)
      const existingDefaultTemplates = await tx.documentTemplate.findMany({
        where: { tenantId, branchId: null },
        select: { templateId: true, docType: true, version: true, configJson: true },
        orderBy: { version: 'asc' },
      });
      const existingByType = new Map<
        DocumentTemplateType,
        Array<{ templateId: string; version: number; configJson: unknown }>
      >();
      for (const dt of existingDefaultTemplates) {
        const list = existingByType.get(dt.docType) ?? [];
        list.push({ templateId: dt.templateId, version: dt.version, configJson: dt.configJson });
        existingByType.set(dt.docType, list);
      }
      for (const tpl of DEFAULT_DOCUMENT_TEMPLATES) {
        // Assert seed payload obeys canonical Typst Zod schemas (zero future drift)
        documentTemplateConfigSchema.parse(tpl.configJson);
        documentBodyBlocksSchema.parse(tpl.bodyBlocksJson);

        const existingRows = existingByType.get(tpl.docType) ?? [];
        if (existingRows.length === 0) {
          await tx.documentTemplate.create({
            data: {
              tenantId,
              branchId: null,
              docType: tpl.docType,
              layoutPreset: tpl.layoutPreset,
              nameEn: tpl.nameEn,
              nameKh: tpl.nameKh,
              configJson: tpl.configJson,
              bodyBlocksJson: tpl.bodyBlocksJson,
              isDefault: true,
              isActive: true,
              version: 1,
            },
          });
        } else {
          // Repair legacy seeded v1 rows whose configJson fails canonical schema (e.g. `{ en, kh }` -> `{ roleEn, roleKh }`)
          const v1Row = existingRows.find((r) => r.version === 1);
          if (v1Row && !documentTemplateConfigSchema.safeParse(v1Row.configJson).success) {
            await tx.documentTemplate.update({
              where: { templateId: v1Row.templateId },
              data: { configJson: tpl.configJson },
            });
          }
        }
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
    const branchManagerUserId = userIds.get('manager@jl-enterprise.kh')!;
    const alType = await tx.leaveType.findUniqueOrThrow({ where: { tenantId_code: { tenantId, code: 'AL' } } });
    const slType = await tx.leaveType.findUniqueOrThrow({ where: { tenantId_code: { tenantId, code: 'SL' } } });
    const employeeIdByCode = new Map<string, string>();

    for (let i = 0; i < JL_EMPLOYEES_30.length; i++) {
      const row = JL_EMPLOYEES_30[i];
      const branchId = branchIdByName.get(row.branchName)!;
      const departmentId = deptIdByName.get(row.department)!;
      // Bind P4 EMPLOYEE -> JL-001 and P3 BRANCH_MANAGER -> JL-002 (existing JL-PP-HQ employee; no 31st row)
      const linkedUserId =
        row.code === 'JL-001'
          ? employeeUserId
          : row.code === 'JL-002'
            ? branchManagerUserId
            : null;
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
            userId: linkedUserId,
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
      } else {
        const updateData: { opening6mWageHistory?: typeof openingHistory; userId?: string } = {};
        if (!Array.isArray(emp.opening6mWageHistory)) {
          updateData.opening6mWageHistory = openingHistory;
        }
        if (linkedUserId && emp.userId !== linkedUserId) {
          updateData.userId = linkedUserId;
        }
        if (Object.keys(updateData).length > 0) {
          emp = await tx.employee.update({
            where: { employeeId: emp.employeeId },
            data: updateData,
          });
        }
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
            validTo: row.contractType === 'FDC' ? new Date('2027-12-31T00:00:00.000Z') : null,
            cumulativeFdcMonths: row.currentFdcMonths,
            priorCumulativeFdcMonths: row.priorCumulativeFdcMonths,
            priorFdcStartDate: row.contractType === 'FDC' ? new Date(`${row.hireDate}T00:00:00.000Z`) : null,
            priorFdcGrossWagesTotal: row.priorFdcGrossWagesKhr,
            probationMonths: 3,
            tacitUdcConversionPending: row.fdcCapFlag === 'TACIT_UDC_CONVERSION_PENDING',
            status: 'RUNNING',
          },
        });
      } else if (row.contractType === 'FDC') {
        const needsFdcMonthsSync =
          Number(existingContract.cumulativeFdcMonths) !== row.currentFdcMonths ||
          Number(existingContract.priorCumulativeFdcMonths) !== row.priorCumulativeFdcMonths;
        const legacyValidToIso = existingContract.validTo?.toISOString().slice(0, 10);
        const needsValidToExtend =
          existingContract.contractType === ContractType.FDC &&
          legacyValidToIso === '2026-12-31';

        if (needsFdcMonthsSync || needsValidToExtend) {
          await tx.employmentContract.update({
            where: { contractId: existingContract.contractId },
            data: {
              ...(needsFdcMonthsSync
                ? {
                    cumulativeFdcMonths: row.currentFdcMonths,
                    priorCumulativeFdcMonths: row.priorCumulativeFdcMonths,
                  }
                : {}),
              ...(needsValidToExtend
                ? {
                    validTo: new Date('2027-12-31T00:00:00.000Z'),
                  }
                : {}),
            },
          });
        }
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

      // Opening Leave Balances (2026 & 2027)
      for (const year of [2026, 2027] as const) {
        await tx.leaveBalance.upsert({
          where: {
            tenantId_employeeId_leaveTypeId_year: {
              tenantId,
              employeeId: emp.employeeId,
              leaveTypeId: alType.leaveTypeId,
              year,
            },
          },
          update: {},
          create: {
            tenantId,
            employeeId: emp.employeeId,
            leaveTypeId: alType.leaveTypeId,
            year,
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
              year,
            },
          },
          update: {},
          create: {
            tenantId,
            employeeId: emp.employeeId,
            leaveTypeId: slType.leaveTypeId,
            year,
            openingDays: 180,
            accruedDays: 0,
            usedDays: 0,
            carriedDays: 0,
          },
        });
      }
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

    // 2026 & 2027 Cambodia HolidayCalendar (12 + 12 official public holidays)
    const holidaySeedBatches: Array<{
      year: number;
      holidays: ReadonlyArray<{ date: string; nameEn: string; nameKh: string }>;
    }> = [
      { year: 2026, holidays: KH_HOLIDAYS_2026 },
      { year: 2027, holidays: KH_HOLIDAYS_2027 },
    ];
    for (const batch of holidaySeedBatches) {
      for (const hol of batch.holidays) {
        const officialDate = new Date(`${hol.date}T00:00:00.000Z`);
        const existingHol = await tx.holidayCalendar.findFirst({
          where: { tenantId, year: batch.year, officialKhDate: officialDate },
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
              year: batch.year,
            },
          });
        }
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
    const leavePolicy = await tx.approvalPolicy.findFirst({
      where: { tenantId, actionKey: 'leave.requests.create', validTo: null },
      include: { stages: { orderBy: { stageOrder: 'asc' } } },
    });
    const frozenLeaveAt = new Date('2026-12-07T08:00:00.000Z');
    const leaveDueAt = new Date(frozenLeaveAt.getTime() + 24 * 60 * 60 * 1000);
    const leaveStepsSnapshot = {
      actionKey: 'leave.requests.create',
      policyId: leavePolicy?.policyId ?? 'seeded-leave-policy',
      policyVersion: leavePolicy?.version ?? 1,
      requireApproval: true,
      allowTelegramTap: true,
      requireStepUpMfa: false,
      ownerBypassOptional: true,
      isLockedFloor: false,
      subjectUserId: null,
      branchId: hqBranchId,
      departmentId: null,
      frozenAt: frozenLeaveAt.toISOString(),
      fallbackChain: ['PRIMARY'],
      stages:
        leavePolicy && leavePolicy.stages.length > 0
          ? leavePolicy.stages.map((st) => ({
              stageId: st.stageId,
              stageOrder: st.stageOrder,
              originalStageOrder: st.stageOrder,
              mode: st.mode,
              quorum: st.quorum,
              approverType: st.approverType,
              approverRef: st.approverRef,
              labelEn: st.labelEn ?? null,
              labelKh: st.labelKh ?? null,
              onRevisionAction: st.onRevisionAction,
              slaHours: st.slaHours,
              escalateToRef: st.escalateToRef ?? null,
              allowInlineEdit: false,
              allowTelegramTap: true,
              requireStepUpMfa: false,
              resolvedApproverUserIds:
                st.stageOrder === 1
                  ? [managerUserId, hrUserId, ownerUserId]
                  : [hrUserId, ownerUserId],
              fallbackTierUsed: 'PRIMARY',
              fallbackReason: null,
              delegatedFromUserIds: [],
            }))
          : [
              {
                stageId: 'seeded-leave-stage-1',
                stageOrder: 1,
                originalStageOrder: 1,
                mode: StageMode.SEQ,
                quorum: 1,
                approverType: 'DIRECT_MANAGER',
                approverRef: 'DIRECT_MANAGER',
                labelEn: 'Direct Manager',
                labelKh: 'អ្នកគ្រប់គ្រងផ្ទាល់',
                onRevisionAction: RevisionResumeMode.RESTART_STAGE_1,
                slaHours: 24,
                escalateToRef: 'HR_ADMIN',
                allowInlineEdit: false,
                allowTelegramTap: true,
                requireStepUpMfa: false,
                resolvedApproverUserIds: [managerUserId, hrUserId, ownerUserId],
                fallbackTierUsed: 'PRIMARY',
                fallbackReason: null,
                delegatedFromUserIds: [],
              },
            ],
      deduplicatedStages: [],
      soloOwnerRequired: false,
      warnings: [],
    };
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
            actionKey: 'leave.requests.create',
            policyId: leavePolicy?.policyId ?? null,
            policyVersion: leavePolicy?.version ?? null,
            targetEntityType: 'LeaveRequest',
            targetEntityId: lr.leaveId,
            targetVersion: 1,
            payloadHash: sha256Hex(`${lr.leaveId}|${ls.start}|${ls.end}`),
            currentStage: 1,
            totalStages: leaveStepsSnapshot.stages.length,
            stepsSnapshot: leaveStepsSnapshot,
            dueAt: ls.status === LeaveStatus.PENDING ? leaveDueAt : null,
            decision: ls.status === LeaveStatus.APPROVED ? ApprovalDecision.APPROVED : ApprovalDecision.PENDING,
            decidedAt: ls.status === LeaveStatus.APPROVED ? new Date('2026-12-08T09:00:00.000Z') : null,
            comment: ls.status === LeaveStatus.APPROVED ? 'Approved per leave balance check' : null,
          },
        });
      } else if (!wf.actionKey || !wf.stepsSnapshot || (ls.status === LeaveStatus.PENDING && !wf.dueAt)) {
        wf = await tx.approvalWorkflowInstance.update({
          where: { workflowId: wf.workflowId },
          data: {
            actionKey: 'leave.requests.create',
            policyId: leavePolicy?.policyId ?? null,
            policyVersion: leavePolicy?.version ?? null,
            totalStages: leaveStepsSnapshot.stages.length,
            stepsSnapshot: leaveStepsSnapshot,
            dueAt: ls.status === LeaveStatus.PENDING ? leaveDueAt : wf.dueAt,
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

    // 2026-2027 NBC FX rate (stored in StatutoryParameterTable with paramKey = 'NBC_USD_KHR_RATE')
    const fxStart = new Date('2026-01-01T00:00:00.000Z');
    const fxEnd = new Date('2027-12-31T23:59:59.999Z');
    const existingPublishedFxRows = await tx.statutoryParameterTable.findMany({
      where: {
        tenantId,
        paramKey: 'NBC_USD_KHR_RATE',
        status: 'PUBLISHED',
      },
      orderBy: [{ validFrom: 'asc' }, { version: 'desc' }],
    });
    const hasFullWindowFx = existingPublishedFxRows.some(
      (row) =>
        row.validFrom.getTime() <= fxStart.getTime() &&
        (row.validTo === null || row.validTo.getTime() >= fxEnd.getTime()),
    );
    if (!hasFullWindowFx) {
      const overlappingFxRows = existingPublishedFxRows.filter((row) => {
        const rowEnd = row.validTo ? row.validTo.getTime() : Number.POSITIVE_INFINITY;
        return row.validFrom.getTime() < fxEnd.getTime() && rowEnd > fxStart.getTime();
      });
      if (overlappingFxRows.length === 0) {
        await tx.statutoryParameterTable.create({
          data: {
            tenantId,
            paramKey: 'NBC_USD_KHR_RATE',
            valueJson: { usdToKhr: '4050', source: 'NBC_DAILY_FX', effectiveDate: '2026-01-01' },
            validFrom: fxStart,
            validTo: fxEnd,
            status: 'PUBLISHED',
            version: 1,
          },
        });
      } else {
        const [primaryRow, ...extraRows] = overlappingFxRows;
        if (extraRows.length > 0) {
          await tx.statutoryParameterTable.updateMany({
            where: {
              tenantId,
              paramId: { in: extraRows.map((row) => row.paramId) },
            },
            data: { status: 'SUPERSEDED' },
          });
        }
        await tx.statutoryParameterTable.update({
          where: { paramId: primaryRow.paramId },
          data: {
            valueJson: { usdToKhr: '4050', source: 'NBC_DAILY_FX', effectiveDate: '2026-01-01' },
            validFrom: fxStart,
            validTo: fxEnd,
            status: 'PUBLISHED',
          },
        });
      }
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
      const rankTier = TIER_MAP[gt.tier] ?? RankTier.D;
      const knockoutPassed =
        typeof cand.knockout_checks?.passed === 'boolean'
          ? cand.knockout_checks.passed
          : rankTier !== RankTier.D;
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
            rankTier,
            knockoutPassed,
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
            rankTier,
            knockoutPassed,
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
      { action: 'HOLIDAY_CALENDAR_2027_LOADED', entityType: 'HolidayCalendar', entityId: null, summaryEn: 'Loaded 12 official Cambodia 2027 public holidays.', summaryKh: 'បានបញ្ចូលថ្ងៃឈប់សម្រាកបុណ្យជាតិឆ្នាំ ២០២៧។', actorId: hrUserId, payload: { year: 2027, count: KH_HOLIDAYS_2027.length } },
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
  }, { maxWait: 15_000, timeout: 60_000 });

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

// Embedded JL-SEED-V1 dataset fallback for standalone nexhr-api CI runners (without ../doc checkout)
const EMBEDDED_JL_SEED_V1_FALLBACKS: Record<string, unknown> = {"FROZEN_MANIFEST.json":{"working_schedules":[{"schedule_id":"SCH-MON-FRI","name":"Monday-Friday (08:00-17:00)","days_covered":["MON","TUE","WED","THU","FRI"],"shift_codes":["M1","A1"],"periods":[{"label":"Morning","start":"08:00","end":"12:30","hours":4.5},{"label":"Afternoon","start":"13:30","end":"17:00","hours":3.5}],"daily_hours":8,"weekly_hours":40,"crosses_midnight":false,"overlaps_night_22_05":false,"statutory_night_22_05_hours":0},{"schedule_id":"SCH-MON-SAT","name":"Monday-Saturday (07:30-16:30)","days_covered":["MON","TUE","WED","THU","FRI","SAT"],"shift_codes":["M2","A2"],"periods":[{"label":"Morning","start":"07:30","end":"11:30","hours":4},{"label":"Afternoon","start":"12:30","end":"16:30","hours":4}],"daily_hours":8,"weekly_hours":48,"crosses_midnight":false,"overlaps_night_22_05":false,"statutory_night_22_05_hours":0,"note":"Normalizes legacy HR typo 'Monday-Saturdau' and misleading label '8:00 to 12:00'"},{"schedule_id":"SCH-PREK-PNOV-OVERNIGHT","name":"Theasreyneth Prek Pnov Overnight (17:30-07:30)","branch":"Theasreyneth Prek Pnov","days_covered":["MON","TUE","WED","THU","FRI","SAT","SUN"],"shift_codes":["E1"],"periods":[{"label":"Overnight","start":"17:30","end":"07:30","hours":14}],"daily_hours":14,"crosses_midnight":true,"overlaps_night_22_05":true,"statutory_night_22_05_hours":7,"day_window_split_hours":7,"note":"Spans full Cambodian statutory 22:00-05:00 night window (7.0h night + 7.0h day)"},{"schedule_id":"SCH-NEAK-LOEUNG-SPLIT","name":"Theasreyneth Neak Loeung Split (07:00-19:00 + 01:00-03:00)","branch":"Theasreyneth Neak Loeung","days_covered":["MON","TUE","WED","THU","FRI","SAT","SUN"],"shift_codes":["M3","N1"],"periods":[{"label":"Morning Full","start":"07:00","end":"19:00","hours":12},{"label":"Night Late Split","start":"01:00","end":"03:00","hours":2}],"daily_hours":14,"crosses_midnight":false,"overlaps_night_22_05":true,"statutory_night_22_05_hours":2,"day_window_split_hours":12,"note":"01:00-03:00 split period falls 100% inside Cambodian statutory 22:00-05:00 night window"}],"payroll_baseline_verified":{"totals":{"staff_count":30,"total_base_salary_khr":95609500,"total_gross_taxable_khr":97371062,"total_nssf_risk_employer_khr":265530,"total_nssf_health_employer_khr":862970,"total_nssf_pension_employer_khr":663824,"total_nssf_pension_employee_khr":663824,"total_gdt_tos_tax_khr":5995137,"total_prakas443_seniority_khr":24192549,"total_fdc_severance_khr":3485875,"total_excel_net_khr":118390525},"employees":[{"Employee_Code":"JL-001","Base_Salary_KHR":3240000,"Day_OT_KHR":93462,"Night_Shift_Diff_KHR":0,"Night_OT_KHR":0,"Holiday_OT_KHR":0,"Unpaid_Leave_Ded_KHR":0,"Sick_Tier1_Days":0,"Sick_Tier2_Days":0,"Sick_Tier3_Days":0,"Sick_Leave_Ded_KHR":0,"Gross_Taxable_Salary_KHR":3333462,"NSSF_Clamped_Wage_KHR":1200000,"NSSF_Risk_Emp_KHR":9600,"NSSF_Health_Emp_KHR":31200,"NSSF_Pension_Emp_KHR":24000,"NSSF_Pension_Ee_KHR":24000,"Tax_Relief_KHR":300000,"Taxable_Salary_KHR":3033462,"GDT_ToS_Tax_KHR":128346,"Prakas443_Seniority_KHR":923077,"FDC_Severance_KHR":0,"FDC_24M_Cap_Flag":"N/A_UDC","Excel_Net_KHR":4104193},{"Employee_Code":"JL-002","Base_Salary_KHR":2025000,"Day_OT_KHR":0,"Night_Shift_Diff_KHR":0,"Night_OT_KHR":0,"Holiday_OT_KHR":0,"Unpaid_Leave_Ded_KHR":0,"Sick_Tier1_Days":5,"Sick_Tier2_Days":0,"Sick_Tier3_Days":0,"Sick_Leave_Ded_KHR":0,"Gross_Taxable_Salary_KHR":2025000,"NSSF_Clamped_Wage_KHR":1200000,"NSSF_Risk_Emp_KHR":9600,"NSSF_Health_Emp_KHR":31200,"NSSF_Pension_Emp_KHR":24000,"NSSF_Pension_Ee_KHR":24000,"Tax_Relief_KHR":150000,"Taxable_Salary_KHR":1875000,"GDT_ToS_Tax_KHR":18750,"Prakas443_Seniority_KHR":584135,"FDC_Severance_KHR":0,"FDC_24M_Cap_Flag":"N/A_UDC","Excel_Net_KHR":2566385},{"Employee_Code":"JL-003","Base_Salary_KHR":10125000,"Day_OT_KHR":438101,"Night_Shift_Diff_KHR":0,"Night_OT_KHR":0,"Holiday_OT_KHR":778846,"Unpaid_Leave_Ded_KHR":0,"Sick_Tier1_Days":0,"Sick_Tier2_Days":0,"Sick_Tier3_Days":0,"Sick_Leave_Ded_KHR":0,"Gross_Taxable_Salary_KHR":11341947,"NSSF_Clamped_Wage_KHR":1200000,"NSSF_Risk_Emp_KHR":9600,"NSSF_Health_Emp_KHR":31200,"NSSF_Pension_Emp_KHR":24000,"NSSF_Pension_Ee_KHR":24000,"Tax_Relief_KHR":450000,"Taxable_Salary_KHR":10891947,"GDT_ToS_Tax_KHR":1033792,"Prakas443_Seniority_KHR":2920673,"FDC_Severance_KHR":0,"FDC_24M_Cap_Flag":"N/A_UDC","Excel_Net_KHR":13204828},{"Employee_Code":"JL-004","Base_Salary_KHR":14580000,"Day_OT_KHR":0,"Night_Shift_Diff_KHR":0,"Night_OT_KHR":0,"Holiday_OT_KHR":0,"Unpaid_Leave_Ded_KHR":0,"Sick_Tier1_Days":0,"Sick_Tier2_Days":0,"Sick_Tier3_Days":0,"Sick_Leave_Ded_KHR":0,"Gross_Taxable_Salary_KHR":14580000,"NSSF_Clamped_Wage_KHR":1200000,"NSSF_Risk_Emp_KHR":9600,"NSSF_Health_Emp_KHR":31200,"NSSF_Pension_Emp_KHR":24000,"NSSF_Pension_Ee_KHR":24000,"Tax_Relief_KHR":300000,"Taxable_Salary_KHR":14280000,"GDT_ToS_Tax_KHR":1631000,"Prakas443_Seniority_KHR":4205769,"FDC_Severance_KHR":0,"FDC_24M_Cap_Flag":"N/A_UDC","Excel_Net_KHR":17130769},{"Employee_Code":"JL-005","Base_Salary_KHR":1450000,"Day_OT_KHR":104567,"Night_Shift_Diff_KHR":0,"Night_OT_KHR":0,"Holiday_OT_KHR":0,"Unpaid_Leave_Ded_KHR":0,"Sick_Tier1_Days":5,"Sick_Tier2_Days":5,"Sick_Tier3_Days":0,"Sick_Leave_Ded_KHR":111538,"Gross_Taxable_Salary_KHR":1443029,"NSSF_Clamped_Wage_KHR":1200000,"NSSF_Risk_Emp_KHR":9600,"NSSF_Health_Emp_KHR":31200,"NSSF_Pension_Emp_KHR":24000,"NSSF_Pension_Ee_KHR":24000,"Tax_Relief_KHR":150000,"Taxable_Salary_KHR":1293029,"GDT_ToS_Tax_KHR":0,"Prakas443_Seniority_KHR":418269,"FDC_Severance_KHR":0,"FDC_24M_Cap_Flag":"N/A_UDC","Excel_Net_KHR":1837298},{"Employee_Code":"JL-006","Base_Salary_KHR":1800000,"Day_OT_KHR":103846,"Night_Shift_Diff_KHR":62308,"Night_OT_KHR":103846,"Holiday_OT_KHR":0,"Unpaid_Leave_Ded_KHR":69231,"Sick_Tier1_Days":0,"Sick_Tier2_Days":0,"Sick_Tier3_Days":0,"Sick_Leave_Ded_KHR":0,"Gross_Taxable_Salary_KHR":2000769,"NSSF_Clamped_Wage_KHR":1200000,"NSSF_Risk_Emp_KHR":9600,"NSSF_Health_Emp_KHR":31200,"NSSF_Pension_Emp_KHR":24000,"NSSF_Pension_Ee_KHR":24000,"Tax_Relief_KHR":0,"Taxable_Salary_KHR":2000769,"GDT_ToS_Tax_KHR":25077,"Prakas443_Seniority_KHR":519231,"FDC_Severance_KHR":0,"FDC_24M_Cap_Flag":"N/A_UDC","Excel_Net_KHR":2470923},{"Employee_Code":"JL-007","Base_Salary_KHR":1150000,"Day_OT_KHR":0,"Night_Shift_Diff_KHR":185769,"Night_OT_KHR":132692,"Holiday_OT_KHR":88462,"Unpaid_Leave_Ded_KHR":0,"Sick_Tier1_Days":0,"Sick_Tier2_Days":15,"Sick_Tier3_Days":0,"Sick_Leave_Ded_KHR":265385,"Gross_Taxable_Salary_KHR":1291538,"NSSF_Clamped_Wage_KHR":1200000,"NSSF_Risk_Emp_KHR":9600,"NSSF_Health_Emp_KHR":31200,"NSSF_Pension_Emp_KHR":24000,"NSSF_Pension_Ee_KHR":24000,"Tax_Relief_KHR":300000,"Taxable_Salary_KHR":991538,"GDT_ToS_Tax_KHR":0,"Prakas443_Seniority_KHR":331731,"FDC_Severance_KHR":0,"FDC_24M_Cap_Flag":"N/A_UDC","Excel_Net_KHR":1599269},{"Employee_Code":"JL-008","Base_Salary_KHR":1215000,"Day_OT_KHR":105144,"Night_Shift_Diff_KHR":0,"Night_OT_KHR":0,"Holiday_OT_KHR":0,"Unpaid_Leave_Ded_KHR":0,"Sick_Tier1_Days":0,"Sick_Tier2_Days":0,"Sick_Tier3_Days":0,"Sick_Leave_Ded_KHR":0,"Gross_Taxable_Salary_KHR":1320144,"NSSF_Clamped_Wage_KHR":1200000,"NSSF_Risk_Emp_KHR":9600,"NSSF_Health_Emp_KHR":31200,"NSSF_Pension_Emp_KHR":24000,"NSSF_Pension_Ee_KHR":24000,"Tax_Relief_KHR":150000,"Taxable_Salary_KHR":1170144,"GDT_ToS_Tax_KHR":0,"Prakas443_Seniority_KHR":0,"FDC_Severance_KHR":0,"FDC_24M_Cap_Flag":"WARN_90D_CAP","Excel_Net_KHR":1296144},{"Employee_Code":"JL-009","Base_Salary_KHR":1300000,"Day_OT_KHR":37500,"Night_Shift_Diff_KHR":0,"Night_OT_KHR":0,"Holiday_OT_KHR":100000,"Unpaid_Leave_Ded_KHR":0,"Sick_Tier1_Days":0,"Sick_Tier2_Days":0,"Sick_Tier3_Days":0,"Sick_Leave_Ded_KHR":0,"Gross_Taxable_Salary_KHR":1437500,"NSSF_Clamped_Wage_KHR":1200000,"NSSF_Risk_Emp_KHR":9600,"NSSF_Health_Emp_KHR":31200,"NSSF_Pension_Emp_KHR":24000,"NSSF_Pension_Ee_KHR":24000,"Tax_Relief_KHR":0,"Taxable_Salary_KHR":1437500,"GDT_ToS_Tax_KHR":0,"Prakas443_Seniority_KHR":0,"FDC_Severance_KHR":1496875,"FDC_24M_Cap_Flag":"TACIT_UDC_CONVERSION_PENDING","Excel_Net_KHR":2910375},{"Employee_Code":"JL-010","Base_Salary_KHR":1620000,"Day_OT_KHR":58413,"Night_Shift_Diff_KHR":0,"Night_OT_KHR":0,"Holiday_OT_KHR":0,"Unpaid_Leave_Ded_KHR":124615,"Sick_Tier1_Days":0,"Sick_Tier2_Days":0,"Sick_Tier3_Days":0,"Sick_Leave_Ded_KHR":0,"Gross_Taxable_Salary_KHR":1553798,"NSSF_Clamped_Wage_KHR":1200000,"NSSF_Risk_Emp_KHR":9600,"NSSF_Health_Emp_KHR":31200,"NSSF_Pension_Emp_KHR":24000,"NSSF_Pension_Ee_KHR":24000,"Tax_Relief_KHR":0,"Taxable_Salary_KHR":1553798,"GDT_ToS_Tax_KHR":2690,"Prakas443_Seniority_KHR":0,"FDC_Severance_KHR":0,"FDC_24M_Cap_Flag":"N/A_UDC","Excel_Net_KHR":1527108},{"Employee_Code":"JL-011","Base_Salary_KHR":1400000,"Day_OT_KHR":0,"Night_Shift_Diff_KHR":0,"Night_OT_KHR":0,"Holiday_OT_KHR":0,"Unpaid_Leave_Ded_KHR":0,"Sick_Tier1_Days":0,"Sick_Tier2_Days":5,"Sick_Tier3_Days":5,"Sick_Leave_Ded_KHR":376923,"Gross_Taxable_Salary_KHR":1023077,"NSSF_Clamped_Wage_KHR":1023077,"NSSF_Risk_Emp_KHR":8185,"NSSF_Health_Emp_KHR":26600,"NSSF_Pension_Emp_KHR":20462,"NSSF_Pension_Ee_KHR":20462,"Tax_Relief_KHR":150000,"Taxable_Salary_KHR":873077,"GDT_ToS_Tax_KHR":0,"Prakas443_Seniority_KHR":201923,"FDC_Severance_KHR":0,"FDC_24M_Cap_Flag":"N/A_UDC","Excel_Net_KHR":1204538},{"Employee_Code":"JL-012","Base_Salary_KHR":1400000,"Day_OT_KHR":0,"Night_Shift_Diff_KHR":0,"Night_OT_KHR":0,"Holiday_OT_KHR":0,"Unpaid_Leave_Ded_KHR":0,"Sick_Tier1_Days":0,"Sick_Tier2_Days":0,"Sick_Tier3_Days":0,"Sick_Leave_Ded_KHR":0,"Gross_Taxable_Salary_KHR":1400000,"NSSF_Clamped_Wage_KHR":1200000,"NSSF_Risk_Emp_KHR":9600,"NSSF_Health_Emp_KHR":31200,"NSSF_Pension_Emp_KHR":24000,"NSSF_Pension_Ee_KHR":24000,"Tax_Relief_KHR":300000,"Taxable_Salary_KHR":1100000,"GDT_ToS_Tax_KHR":0,"Prakas443_Seniority_KHR":0,"FDC_Severance_KHR":840000,"FDC_24M_Cap_Flag":"OK","Excel_Net_KHR":2216000},{"Employee_Code":"JL-013","Base_Salary_KHR":1050000,"Day_OT_KHR":0,"Night_Shift_Diff_KHR":127212,"Night_OT_KHR":80769,"Holiday_OT_KHR":161538,"Unpaid_Leave_Ded_KHR":0,"Sick_Tier1_Days":0,"Sick_Tier2_Days":0,"Sick_Tier3_Days":20,"Sick_Leave_Ded_KHR":807692,"Gross_Taxable_Salary_KHR":611827,"NSSF_Clamped_Wage_KHR":611827,"NSSF_Risk_Emp_KHR":4895,"NSSF_Health_Emp_KHR":15908,"NSSF_Pension_Emp_KHR":12237,"NSSF_Pension_Ee_KHR":12237,"Tax_Relief_KHR":0,"Taxable_Salary_KHR":611827,"GDT_ToS_Tax_KHR":0,"Prakas443_Seniority_KHR":302885,"FDC_Severance_KHR":0,"FDC_24M_Cap_Flag":"N/A_UDC","Excel_Net_KHR":902475},{"Employee_Code":"JL-014","Base_Salary_KHR":4860000,"Day_OT_KHR":0,"Night_Shift_Diff_KHR":0,"Night_OT_KHR":0,"Holiday_OT_KHR":0,"Unpaid_Leave_Ded_KHR":0,"Sick_Tier1_Days":0,"Sick_Tier2_Days":0,"Sick_Tier3_Days":0,"Sick_Leave_Ded_KHR":0,"Gross_Taxable_Salary_KHR":4860000,"NSSF_Clamped_Wage_KHR":1200000,"NSSF_Risk_Emp_KHR":9600,"NSSF_Health_Emp_KHR":31200,"NSSF_Pension_Emp_KHR":24000,"NSSF_Pension_Ee_KHR":24000,"Tax_Relief_KHR":600000,"Taxable_Salary_KHR":4260000,"GDT_ToS_Tax_KHR":251000,"Prakas443_Seniority_KHR":1401923,"FDC_Severance_KHR":0,"FDC_24M_Cap_Flag":"N/A_UDC","Excel_Net_KHR":5986923},{"Employee_Code":"JL-015","Base_Salary_KHR":2835000,"Day_OT_KHR":163558,"Night_Shift_Diff_KHR":0,"Night_OT_KHR":0,"Holiday_OT_KHR":0,"Unpaid_Leave_Ded_KHR":0,"Sick_Tier1_Days":0,"Sick_Tier2_Days":0,"Sick_Tier3_Days":0,"Sick_Leave_Ded_KHR":0,"Gross_Taxable_Salary_KHR":2998558,"NSSF_Clamped_Wage_KHR":1200000,"NSSF_Risk_Emp_KHR":9600,"NSSF_Health_Emp_KHR":31200,"NSSF_Pension_Emp_KHR":24000,"NSSF_Pension_Ee_KHR":24000,"Tax_Relief_KHR":450000,"Taxable_Salary_KHR":2548558,"GDT_ToS_Tax_KHR":79856,"Prakas443_Seniority_KHR":817788,"FDC_Severance_KHR":0,"FDC_24M_Cap_Flag":"N/A_UDC","Excel_Net_KHR":3712490},{"Employee_Code":"JL-016","Base_Salary_KHR":1250000,"Day_OT_KHR":54087,"Night_Shift_Diff_KHR":72115,"Night_OT_KHR":48077,"Holiday_OT_KHR":0,"Unpaid_Leave_Ded_KHR":0,"Sick_Tier1_Days":0,"Sick_Tier2_Days":0,"Sick_Tier3_Days":0,"Sick_Leave_Ded_KHR":0,"Gross_Taxable_Salary_KHR":1424279,"NSSF_Clamped_Wage_KHR":1200000,"NSSF_Risk_Emp_KHR":9600,"NSSF_Health_Emp_KHR":31200,"NSSF_Pension_Emp_KHR":24000,"NSSF_Pension_Ee_KHR":24000,"Tax_Relief_KHR":150000,"Taxable_Salary_KHR":1274279,"GDT_ToS_Tax_KHR":0,"Prakas443_Seniority_KHR":360577,"FDC_Severance_KHR":0,"FDC_24M_Cap_Flag":"N/A_UDC","Excel_Net_KHR":1760856},{"Employee_Code":"JL-017","Base_Salary_KHR":1950000,"Day_OT_KHR":0,"Night_Shift_Diff_KHR":0,"Night_OT_KHR":0,"Holiday_OT_KHR":0,"Unpaid_Leave_Ded_KHR":0,"Sick_Tier1_Days":10,"Sick_Tier2_Days":0,"Sick_Tier3_Days":0,"Sick_Leave_Ded_KHR":0,"Gross_Taxable_Salary_KHR":1950000,"NSSF_Clamped_Wage_KHR":1200000,"NSSF_Risk_Emp_KHR":9600,"NSSF_Health_Emp_KHR":31200,"NSSF_Pension_Emp_KHR":24000,"NSSF_Pension_Ee_KHR":24000,"Tax_Relief_KHR":0,"Taxable_Salary_KHR":1950000,"GDT_ToS_Tax_KHR":22500,"Prakas443_Seniority_KHR":562500,"FDC_Severance_KHR":0,"FDC_24M_Cap_Flag":"N/A_UDC","Excel_Net_KHR":2466000},{"Employee_Code":"JL-018","Base_Salary_KHR":1053000,"Day_OT_KHR":75938,"Night_Shift_Diff_KHR":0,"Night_OT_KHR":0,"Holiday_OT_KHR":81000,"Unpaid_Leave_Ded_KHR":0,"Sick_Tier1_Days":0,"Sick_Tier2_Days":0,"Sick_Tier3_Days":0,"Sick_Leave_Ded_KHR":0,"Gross_Taxable_Salary_KHR":1209938,"NSSF_Clamped_Wage_KHR":1200000,"NSSF_Risk_Emp_KHR":9600,"NSSF_Health_Emp_KHR":31200,"NSSF_Pension_Emp_KHR":24000,"NSSF_Pension_Ee_KHR":24000,"Tax_Relief_KHR":150000,"Taxable_Salary_KHR":1059938,"GDT_ToS_Tax_KHR":0,"Prakas443_Seniority_KHR":0,"FDC_Severance_KHR":0,"FDC_24M_Cap_Flag":"OK","Excel_Net_KHR":1185938},{"Employee_Code":"JL-019","Base_Salary_KHR":980000,"Day_OT_KHR":0,"Night_Shift_Diff_KHR":0,"Night_OT_KHR":0,"Holiday_OT_KHR":0,"Unpaid_Leave_Ded_KHR":0,"Sick_Tier1_Days":0,"Sick_Tier2_Days":0,"Sick_Tier3_Days":0,"Sick_Leave_Ded_KHR":0,"Gross_Taxable_Salary_KHR":980000,"NSSF_Clamped_Wage_KHR":980000,"NSSF_Risk_Emp_KHR":7840,"NSSF_Health_Emp_KHR":25480,"NSSF_Pension_Emp_KHR":19600,"NSSF_Pension_Ee_KHR":19600,"Tax_Relief_KHR":0,"Taxable_Salary_KHR":980000,"GDT_ToS_Tax_KHR":0,"Prakas443_Seniority_KHR":0,"FDC_Severance_KHR":1149000,"FDC_24M_Cap_Flag":"TACIT_UDC_CONVERSION_PENDING","Excel_Net_KHR":2109400},{"Employee_Code":"JL-020","Base_Salary_KHR":920000,"Day_OT_KHR":0,"Night_Shift_Diff_KHR":127385,"Night_OT_KHR":88462,"Holiday_OT_KHR":0,"Unpaid_Leave_Ded_KHR":0,"Sick_Tier1_Days":0,"Sick_Tier2_Days":0,"Sick_Tier3_Days":15,"Sick_Leave_Ded_KHR":530769,"Gross_Taxable_Salary_KHR":605078,"NSSF_Clamped_Wage_KHR":605078,"NSSF_Risk_Emp_KHR":4841,"NSSF_Health_Emp_KHR":15732,"NSSF_Pension_Emp_KHR":12102,"NSSF_Pension_Ee_KHR":12102,"Tax_Relief_KHR":150000,"Taxable_Salary_KHR":455078,"GDT_ToS_Tax_KHR":0,"Prakas443_Seniority_KHR":265385,"FDC_Severance_KHR":0,"FDC_24M_Cap_Flag":"N/A_UDC","Excel_Net_KHR":858361},{"Employee_Code":"JL-021","Base_Salary_KHR":180000,"Day_OT_KHR":0,"Night_Shift_Diff_KHR":0,"Night_OT_KHR":0,"Holiday_OT_KHR":0,"Unpaid_Leave_Ded_KHR":0,"Sick_Tier1_Days":0,"Sick_Tier2_Days":0,"Sick_Tier3_Days":0,"Sick_Leave_Ded_KHR":0,"Gross_Taxable_Salary_KHR":180000,"NSSF_Clamped_Wage_KHR":200000,"NSSF_Risk_Emp_KHR":1600,"NSSF_Health_Emp_KHR":5200,"NSSF_Pension_Emp_KHR":4000,"NSSF_Pension_Ee_KHR":4000,"Tax_Relief_KHR":0,"Taxable_Salary_KHR":180000,"GDT_ToS_Tax_KHR":0,"Prakas443_Seniority_KHR":51923,"FDC_Severance_KHR":0,"FDC_24M_Cap_Flag":"N/A_UDC","Excel_Net_KHR":227923},{"Employee_Code":"JL-022","Base_Salary_KHR":8910000,"Day_OT_KHR":0,"Night_Shift_Diff_KHR":0,"Night_OT_KHR":0,"Holiday_OT_KHR":0,"Unpaid_Leave_Ded_KHR":0,"Sick_Tier1_Days":0,"Sick_Tier2_Days":0,"Sick_Tier3_Days":0,"Sick_Leave_Ded_KHR":0,"Gross_Taxable_Salary_KHR":8910000,"NSSF_Clamped_Wage_KHR":1200000,"NSSF_Risk_Emp_KHR":9600,"NSSF_Health_Emp_KHR":31200,"NSSF_Pension_Emp_KHR":24000,"NSSF_Pension_Ee_KHR":24000,"Tax_Relief_KHR":300000,"Taxable_Salary_KHR":8610000,"GDT_ToS_Tax_KHR":691500,"Prakas443_Seniority_KHR":2570192,"FDC_Severance_KHR":0,"FDC_24M_Cap_Flag":"N/A_UDC","Excel_Net_KHR":10764692},{"Employee_Code":"JL-023","Base_Salary_KHR":3442500,"Day_OT_KHR":148954,"Night_Shift_Diff_KHR":0,"Night_OT_KHR":0,"Holiday_OT_KHR":264808,"Unpaid_Leave_Ded_KHR":0,"Sick_Tier1_Days":0,"Sick_Tier2_Days":0,"Sick_Tier3_Days":0,"Sick_Leave_Ded_KHR":0,"Gross_Taxable_Salary_KHR":3856262,"NSSF_Clamped_Wage_KHR":1200000,"NSSF_Risk_Emp_KHR":9600,"NSSF_Health_Emp_KHR":31200,"NSSF_Pension_Emp_KHR":24000,"NSSF_Pension_Ee_KHR":24000,"Tax_Relief_KHR":300000,"Taxable_Salary_KHR":3556262,"GDT_ToS_Tax_KHR":180626,"Prakas443_Seniority_KHR":993029,"FDC_Severance_KHR":0,"FDC_24M_Cap_Flag":"N/A_UDC","Excel_Net_KHR":4644665},{"Employee_Code":"JL-024","Base_Salary_KHR":1750000,"Day_OT_KHR":0,"Night_Shift_Diff_KHR":0,"Night_OT_KHR":0,"Holiday_OT_KHR":0,"Unpaid_Leave_Ded_KHR":201923,"Sick_Tier1_Days":0,"Sick_Tier2_Days":0,"Sick_Tier3_Days":0,"Sick_Leave_Ded_KHR":0,"Gross_Taxable_Salary_KHR":1548077,"NSSF_Clamped_Wage_KHR":1200000,"NSSF_Risk_Emp_KHR":9600,"NSSF_Health_Emp_KHR":31200,"NSSF_Pension_Emp_KHR":24000,"NSSF_Pension_Ee_KHR":24000,"Tax_Relief_KHR":150000,"Taxable_Salary_KHR":1398077,"GDT_ToS_Tax_KHR":0,"Prakas443_Seniority_KHR":504808,"FDC_Severance_KHR":0,"FDC_24M_Cap_Flag":"N/A_UDC","Excel_Net_KHR":2028885},{"Employee_Code":"JL-025","Base_Salary_KHR":13200000,"Day_OT_KHR":0,"Night_Shift_Diff_KHR":0,"Night_OT_KHR":0,"Holiday_OT_KHR":0,"Unpaid_Leave_Ded_KHR":0,"Sick_Tier1_Days":0,"Sick_Tier2_Days":0,"Sick_Tier3_Days":0,"Sick_Leave_Ded_KHR":0,"Gross_Taxable_Salary_KHR":13200000,"NSSF_Clamped_Wage_KHR":1200000,"NSSF_Risk_Emp_KHR":9600,"NSSF_Health_Emp_KHR":31200,"NSSF_Pension_Emp_KHR":24000,"NSSF_Pension_Ee_KHR":24000,"Tax_Relief_KHR":150000,"Taxable_Salary_KHR":13050000,"GDT_ToS_Tax_KHR":1385000,"Prakas443_Seniority_KHR":3807692,"FDC_Severance_KHR":0,"FDC_24M_Cap_Flag":"N/A_UDC","Excel_Net_KHR":15598692},{"Employee_Code":"JL-026","Base_Salary_KHR":1134000,"Day_OT_KHR":114490,"Night_Shift_Diff_KHR":32712,"Night_OT_KHR":43615,"Holiday_OT_KHR":0,"Unpaid_Leave_Ded_KHR":0,"Sick_Tier1_Days":0,"Sick_Tier2_Days":0,"Sick_Tier3_Days":0,"Sick_Leave_Ded_KHR":0,"Gross_Taxable_Salary_KHR":1324817,"NSSF_Clamped_Wage_KHR":1200000,"NSSF_Risk_Emp_KHR":9600,"NSSF_Health_Emp_KHR":31200,"NSSF_Pension_Emp_KHR":24000,"NSSF_Pension_Ee_KHR":24000,"Tax_Relief_KHR":0,"Taxable_Salary_KHR":1324817,"GDT_ToS_Tax_KHR":0,"Prakas443_Seniority_KHR":0,"FDC_Severance_KHR":0,"FDC_24M_Cap_Flag":"WARN_90D_CAP","Excel_Net_KHR":1300817},{"Employee_Code":"JL-027","Base_Salary_KHR":1200000,"Day_OT_KHR":34615,"Night_Shift_Diff_KHR":0,"Night_OT_KHR":0,"Holiday_OT_KHR":0,"Unpaid_Leave_Ded_KHR":0,"Sick_Tier1_Days":0,"Sick_Tier2_Days":10,"Sick_Tier3_Days":0,"Sick_Leave_Ded_KHR":184615,"Gross_Taxable_Salary_KHR":1050000,"NSSF_Clamped_Wage_KHR":1050000,"NSSF_Risk_Emp_KHR":8400,"NSSF_Health_Emp_KHR":27300,"NSSF_Pension_Emp_KHR":21000,"NSSF_Pension_Ee_KHR":21000,"Tax_Relief_KHR":150000,"Taxable_Salary_KHR":900000,"GDT_ToS_Tax_KHR":0,"Prakas443_Seniority_KHR":0,"FDC_Severance_KHR":0,"FDC_24M_Cap_Flag":"OK","Excel_Net_KHR":1029000},{"Employee_Code":"JL-028","Base_Salary_KHR":990000,"Day_OT_KHR":0,"Night_Shift_Diff_KHR":148500,"Night_OT_KHR":76154,"Holiday_OT_KHR":76154,"Unpaid_Leave_Ded_KHR":0,"Sick_Tier1_Days":0,"Sick_Tier2_Days":0,"Sick_Tier3_Days":0,"Sick_Leave_Ded_KHR":0,"Gross_Taxable_Salary_KHR":1290808,"NSSF_Clamped_Wage_KHR":1200000,"NSSF_Risk_Emp_KHR":9600,"NSSF_Health_Emp_KHR":31200,"NSSF_Pension_Emp_KHR":24000,"NSSF_Pension_Ee_KHR":24000,"Tax_Relief_KHR":450000,"Taxable_Salary_KHR":840808,"GDT_ToS_Tax_KHR":0,"Prakas443_Seniority_KHR":285577,"FDC_Severance_KHR":0,"FDC_24M_Cap_Flag":"N/A_UDC","Excel_Net_KHR":1552385},{"Employee_Code":"JL-029","Base_Salary_KHR":1100000,"Day_OT_KHR":63462,"Night_Shift_Diff_KHR":0,"Night_OT_KHR":0,"Holiday_OT_KHR":0,"Unpaid_Leave_Ded_KHR":42308,"Sick_Tier1_Days":0,"Sick_Tier2_Days":0,"Sick_Tier3_Days":0,"Sick_Leave_Ded_KHR":0,"Gross_Taxable_Salary_KHR":1121154,"NSSF_Clamped_Wage_KHR":1121154,"NSSF_Risk_Emp_KHR":8969,"NSSF_Health_Emp_KHR":29150,"NSSF_Pension_Emp_KHR":22423,"NSSF_Pension_Ee_KHR":22423,"Tax_Relief_KHR":0,"Taxable_Salary_KHR":1121154,"GDT_ToS_Tax_KHR":0,"Prakas443_Seniority_KHR":0,"FDC_Severance_KHR":0,"FDC_24M_Cap_Flag":"OK","Excel_Net_KHR":1098731},{"Employee_Code":"JL-030","Base_Salary_KHR":7500000,"Day_OT_KHR":0,"Night_Shift_Diff_KHR":0,"Night_OT_KHR":0,"Holiday_OT_KHR":0,"Unpaid_Leave_Ded_KHR":0,"Sick_Tier1_Days":0,"Sick_Tier2_Days":0,"Sick_Tier3_Days":0,"Sick_Leave_Ded_KHR":0,"Gross_Taxable_Salary_KHR":7500000,"NSSF_Clamped_Wage_KHR":1200000,"NSSF_Risk_Emp_KHR":9600,"NSSF_Health_Emp_KHR":31200,"NSSF_Pension_Emp_KHR":24000,"NSSF_Pension_Ee_KHR":24000,"Tax_Relief_KHR":300000,"Taxable_Salary_KHR":7200000,"GDT_ToS_Tax_KHR":545000,"Prakas443_Seniority_KHR":2163462,"FDC_Severance_KHR":0,"FDC_24M_Cap_Flag":"N/A_UDC","Excel_Net_KHR":9094462}]}},"attendance_leave_fixtures.json":{"cases":[{"case_id":"ATT-01","category":"SAVED_DAILY_SCHEDULE","description":"Frozen schedule ignores retroactive company shift edit","input":{"work_date":"2026-12-01","saved_snapshot":{"shift_start":"08:00","shift_end":"17:00","grace_min":10,"is_frozen":true},"current_template":{"shift_start":"07:30","shift_end":"16:30","grace_min":0},"punch_in":"2026-12-01T08:08:00+07:00","punch_out":"2026-12-01T17:00:00+07:00"},"expected":{"used_snapshot":true,"late_minutes":0,"status":"ON_TIME_WITHIN_GRACE"}},{"case_id":"ATT-02","category":"SAVED_DAILY_SCHEDULE","description":"Future open day picks up updated template","input":{"work_date":"2026-12-20","saved_snapshot":null,"current_template":{"shift_start":"07:30","shift_end":"16:30","grace_min":5},"punch_in":"2026-12-20T07:45:00+07:00","punch_out":"2026-12-20T16:30:00+07:00"},"expected":{"used_snapshot":false,"late_minutes":15,"status":"LATE"}},{"case_id":"ATT-03","category":"SAVED_DAILY_SCHEDULE","description":"Overnight 22:00-06:00 schedule anchored to start date","input":{"work_date":"2026-12-02","saved_snapshot":{"shift_start":"22:00","shift_end":"06:00","crosses_midnight":true,"is_frozen":true},"punch_in":"2026-12-02T21:55:00+07:00","punch_out":"2026-12-03T06:05:00+07:00"},"expected":{"anchored_work_date":"2026-12-02","crosses_midnight":true,"status":"COMPLETED"}},{"case_id":"ATT-04","category":"SAVED_DAILY_SCHEDULE","description":"Frozen holiday flag preserved after mid-year decree on closed period","input":{"work_date":"2026-11-10","period_status":"CLOSED","saved_snapshot":{"is_holiday":false,"is_frozen":true},"retroactive_decree_holiday":true,"punch_in":"2026-11-10T08:00:00+07:00","punch_out":"2026-11-10T17:00:00+07:00"},"expected":{"is_holiday":false,"holiday_ot_minutes":0,"status":"CLOSED_PERIOD_IMMUTABLE"}},{"case_id":"ATT-05","category":"SAVED_DAILY_SCHEDULE","description":"L5 RosterEntry overrides L1-L4 default on open date before freeze","input":{"work_date":"2026-12-05","saved_snapshot":{"shift_start":"14:00","shift_end":"22:00","source_layer":"L5_ROSTER","is_frozen":true},"punch_in":"2026-12-05T14:00:00+07:00","punch_out":"2026-12-05T22:00:00+07:00"},"expected":{"source_layer":"L5_ROSTER","late_minutes":0,"status":"ON_TIME"}},{"case_id":"ATT-06","category":"SAVED_DAILY_SCHEDULE","description":"L6 Approved ShiftSwap updates SavedDailySchedule for swap date","input":{"work_date":"2026-12-06","saved_snapshot":{"shift_start":"06:00","shift_end":"14:00","source_layer":"L6_SHIFT_SWAP","is_frozen":true},"punch_in":"2026-12-06T06:02:00+07:00","punch_out":"2026-12-06T14:00:00+07:00"},"expected":{"source_layer":"L6_SHIFT_SWAP","late_minutes":2,"status":"ON_TIME_WITHIN_GRACE"}},{"case_id":"ATT-07","category":"POLICY_INHERITANCE","description":"L1 Company default applies when no lower override exists","input":{"layers":{"company":{"grace_min":15,"round_min":5,"late_from":"scheduled_start"},"branch":null,"dept":null,"employee":null},"scheduled_start":"08:00","actual_in":"08:12"},"expected":{"effective_grace_min":15,"effective_source":"COMPANY","late_minutes":0,"status":"ON_TIME_WITHIN_GRACE"}},{"case_id":"ATT-08","category":"POLICY_INHERITANCE","description":"L2 Branch overrides L1 Company grace period (Theasreyneth Prek Pnov 10m)","input":{"layers":{"company":{"grace_min":15},"branch":{"grace_min":10},"dept":null,"employee":null},"scheduled_start":"08:00","actual_in":"08:12"},"expected":{"effective_grace_min":10,"effective_source":"BRANCH","late_minutes":12,"status":"LATE"}},{"case_id":"ATT-09","category":"POLICY_INHERITANCE","description":"L3 Dept overrides L2 Branch (Workshop Operations 5m)","input":{"layers":{"company":{"grace_min":15},"branch":{"grace_min":10},"dept":{"grace_min":5},"employee":null},"scheduled_start":"08:00","actual_in":"08:07"},"expected":{"effective_grace_min":5,"effective_source":"DEPARTMENT","late_minutes":7,"status":"LATE"}},{"case_id":"ATT-10","category":"POLICY_INHERITANCE","description":"L4 Employee overrides L3 Dept (Driver flexible 30m)","input":{"layers":{"company":{"grace_min":15},"branch":{"grace_min":10},"dept":{"grace_min":5},"employee":{"grace_min":30}},"scheduled_start":"08:00","actual_in":"08:25"},"expected":{"effective_grace_min":30,"effective_source":"EMPLOYEE","late_minutes":0,"status":"ON_TIME_WITHIN_GRACE"}},{"case_id":"ATT-11","category":"POLICY_INHERITANCE","description":"Grace mode: from_grace_threshold deducts only minutes past grace","input":{"layers":{"company":{"grace_min":10,"late_from":"grace_threshold"},"branch":null,"dept":null,"employee":null},"scheduled_start":"08:00","actual_in":"08:18"},"expected":{"effective_grace_min":10,"effective_source":"COMPANY","late_minutes":8,"status":"LATE"}},{"case_id":"ATT-12","category":"POLICY_INHERITANCE","description":"Rounding 15m policy inherited from Branch","input":{"layers":{"company":{"round_min":5},"branch":{"round_min":15},"dept":null,"employee":null},"raw_ot_minutes":52},"expected":{"effective_round_min":15,"effective_source":"BRANCH","rounded_ot_minutes":45}},{"case_id":"ATT-13","category":"POLICY_INHERITANCE","description":"Partial key override merges Dept pairing_mode with Company grace_min","input":{"layers":{"company":{"grace_min":15,"pairing_mode":"FILO"},"branch":null,"dept":{"pairing_mode":"CHRONOLOGICAL"},"employee":null}},"expected":{"effective_grace_min":15,"grace_source":"COMPANY","effective_pairing_mode":"CHRONOLOGICAL","pairing_source":"DEPARTMENT"}},{"case_id":"ATT-14","category":"POLICY_INHERITANCE","description":"L4 Employee strict_no_grace (0m) overrides L1 15m","input":{"layers":{"company":{"grace_min":15},"branch":null,"dept":null,"employee":{"grace_min":0}},"scheduled_start":"08:00","actual_in":"08:01"},"expected":{"effective_grace_min":0,"effective_source":"EMPLOYEE","late_minutes":1,"status":"LATE"}},{"case_id":"ATT-15","category":"HOLIDAY_CLASH_CASE_1","description":"Appendix E #1: Holiday on Sunday, Mon-Fri staff -> observed Monday","input":{"original_date":"2026-03-08","day_of_week":"SUN","work_days":["MON","TUE","WED","THU","FRI"],"trigger":"SUNDAY_ONLY","rule":"MOVE_NEXT_WORKING_DAY","existing_holidays":[]},"expected":{"observed_date":"2026-03-09","extra_days_added":0,"clash_resolved":true}},{"case_id":"ATT-16","category":"HOLIDAY_CLASH_CASE_2","description":"Appendix E #2: Holiday on Saturday, 6-day staff work Sat -> no trigger","input":{"original_date":"2026-05-02","day_of_week":"SAT","work_days":["MON","TUE","WED","THU","FRI","SAT"],"trigger":"SAT_AND_SUN","rule":"MOVE_NEXT_WORKING_DAY","existing_holidays":[]},"expected":{"observed_date":"2026-05-02","extra_days_added":0,"clash_resolved":false}},{"case_id":"ATT-17","category":"HOLIDAY_CLASH_CASE_3","description":"Appendix E #3: Holiday on Saturday, Mon-Fri rest Sat -> add 1 extra paid day Monday","input":{"original_date":"2026-05-02","day_of_week":"SAT","work_days":["MON","TUE","WED","THU","FRI"],"trigger":"SAT_AND_SUN","rule":"ADD_EXTRA_DAY","existing_holidays":[]},"expected":{"observed_date":"2026-05-04","extra_days_added":1,"clash_resolved":true}},{"case_id":"ATT-18","category":"HOLIDAY_CLASH_CASE_4","description":"Appendix E #4: Holiday on Sunday, strict NO_CHANGE company -> stays Sunday","input":{"original_date":"2026-03-08","day_of_week":"SUN","work_days":["MON","TUE","WED","THU","FRI"],"trigger":"SUNDAY_ONLY","rule":"NO_CHANGE","existing_holidays":[]},"expected":{"observed_date":"2026-03-08","extra_days_added":0,"clash_resolved":false}},{"case_id":"ATT-19","category":"HOLIDAY_CLASH_CASE_5","description":"Appendix E #5: Rolling rest day (Wed), holiday on Wed -> observed Thu for that person","input":{"original_date":"2026-06-18","day_of_week":"THU","employee_rest_days":["WED"],"holiday_date":"2026-06-17","holiday_dow":"WED","trigger":"ANY_REST_DAY","rule":"MOVE_NEXT_WORKING_DAY","existing_holidays":[]},"expected":{"observed_date":"2026-06-18","per_employee_scope":true,"clash_resolved":true}},{"case_id":"ATT-20","category":"HOLIDAY_CLASH_CASE_6","description":"Appendix E #6: 3-day holiday covering Sat & Sun + Mon -> Sat/Sun move to Tue & Wed","input":{"holiday_dates":["2026-04-11","2026-04-12","2026-04-13"],"work_days":["MON","TUE","WED","THU","FRI"],"trigger":"SAT_AND_SUN","rule":"MOVE_NEXT_WORKING_DAY"},"expected":{"observed_dates":["2026-04-13","2026-04-14","2026-04-15"],"moved_count":2}},{"case_id":"ATT-21","category":"HOLIDAY_CLASH_CASE_7","description":"Appendix E #7: Moved Sunday holiday lands on existing Monday holiday -> moves to Tuesday","input":{"original_date":"2026-11-08","day_of_week":"SUN","work_days":["MON","TUE","WED","THU","FRI"],"trigger":"SUNDAY_ONLY","rule":"MOVE_NEXT_WORKING_DAY","existing_holidays":["2026-11-09"]},"expected":{"observed_date":"2026-11-10","cascade_hops":2,"clash_resolved":true}},{"case_id":"ATT-22","category":"HOLIDAY_CLASH_CASE_8","description":"Appendix E #8: Security 4-on-2-off roster cycle holiday on rest day","input":{"original_date":"2026-12-10","roster_status":"REST_DAY","trigger":"ANY_REST_DAY","rule":"MOVE_NEXT_WORKING_DAY","next_working_date":"2026-12-11"},"expected":{"observed_date":"2026-12-11","per_employee_scope":true,"clash_resolved":true}},{"case_id":"ATT-23","category":"HOLIDAY_CLASH_CASE_9","description":"Appendix E #9: Mid-year decree adds holiday; closed period untouched, own-calendar skips","input":{"decree_date":"2026-10-15","period_status":"CLOSED","tenant_calendar_mode":"OWN"},"expected":{"applied_to_closed_period":false,"tenant_auto_adopted":false}},{"case_id":"ATT-24","category":"HOLIDAY_CLASH_CASE_10","description":"Appendix E #10: Working on observed_date gets 200% holiday OT; original_date is normal","input":{"original_date":"2026-03-08","observed_date":"2026-03-09","worked_on":"2026-03-09","worked_hours":8},"expected":{"holiday_ot_minutes":480,"multiplier":2,"original_date_is_normal":true}},{"case_id":"ATT-25","category":"NIGHT_SPLIT_22_05","description":"Overnight shift 22:00-06:00 splits 7h night (+30%) + 1h day (05:00-06:00)","input":{"shift_start":"22:00","shift_end":"06:00","punch_in":"2026-12-03T22:00:00+07:00","punch_out":"2026-12-04T06:00:00+07:00","night_window":"22:00-05:00"},"expected":{"night_shift_22_05_minutes":420,"day_normal_minutes":60,"night_diff_multiplier":0.3}},{"case_id":"ATT-26","category":"NIGHT_SPLIT_22_05","description":"Day shift 08:00-17:00 with OT until 23:30 splits 5h day OT (150%) + 1.5h night OT (200%)","input":{"shift_start":"08:00","shift_end":"17:00","punch_in":"2026-12-03T08:00:00+07:00","punch_out":"2026-12-03T23:30:00+07:00","ot_approved":true,"night_window":"22:00-05:00"},"expected":{"day_ot_minutes":300,"night_ot_22_05_minutes":90}},{"case_id":"ATT-27","category":"NIGHT_SPLIT_22_05","description":"Overnight OT 03:00-07:00 splits 2h night OT (200%) + 2h day OT (150%)","input":{"shift_start":"18:00","shift_end":"03:00","punch_in":"2026-12-03T18:00:00+07:00","punch_out":"2026-12-04T07:00:00+07:00","ot_approved":true,"night_window":"22:00-05:00"},"expected":{"night_shift_22_05_minutes":300,"night_ot_22_05_minutes":120,"day_ot_minutes":120}},{"case_id":"ATT-28","category":"NIGHT_SPLIT_22_05","description":"Early arrival 04:00 before 08:00 shift with pre-shift OT -> 1h night OT + 3h day OT","input":{"shift_start":"08:00","shift_end":"17:00","punch_in":"2026-12-04T04:00:00+07:00","punch_out":"2026-12-04T17:00:00+07:00","pre_shift_ot_approved":true,"night_window":"22:00-05:00"},"expected":{"night_ot_22_05_minutes":60,"day_ot_minutes":180}},{"case_id":"ATT-29","category":"NIGHT_SPLIT_22_05","description":"Tenant audited override 22:00-06:00 with WORM Statutory Override Flag","input":{"shift_start":"22:00","shift_end":"06:00","punch_in":"2026-12-04T22:00:00+07:00","punch_out":"2026-12-05T06:00:00+07:00","night_window":"22:00-06:00","worm_statutory_override":true},"expected":{"night_shift_minutes":480,"day_normal_minutes":0,"worm_override_logged":true}},{"case_id":"ATT-30","category":"NIGHT_SPLIT_22_05","description":"Unapproved stay until 23:00 yields 0 OT minutes","input":{"shift_start":"08:00","shift_end":"17:00","punch_in":"2026-12-04T08:00:00+07:00","punch_out":"2026-12-04T23:00:00+07:00","ot_approved":false,"night_window":"22:00-05:00"},"expected":{"day_ot_minutes":0,"night_ot_22_05_minutes":0,"unapproved_overstay_minutes":360}},{"case_id":"ATT-31","category":"NIGHT_SPLIT_22_05","description":"Public holiday overnight shift 22:00-05:00 uses 200% holiday rate","input":{"shift_start":"22:00","shift_end":"05:00","is_holiday":true,"punch_in":"2026-12-10T22:00:00+07:00","punch_out":"2026-12-11T05:00:00+07:00"},"expected":{"holiday_ot_minutes":420,"multiplier":2}},{"case_id":"ATT-32","category":"NIGHT_SPLIT_22_05","description":"Evening shift 14:00-22:30 gets 30m night differential (22:00-22:30)","input":{"shift_start":"14:00","shift_end":"22:30","break_minutes":30,"punch_in":"2026-12-05T14:00:00+07:00","punch_out":"2026-12-05T22:30:00+07:00","night_window":"22:00-05:00"},"expected":{"night_shift_22_05_minutes":30,"day_normal_minutes":450}},{"case_id":"ATT-33","category":"NIGHT_SPLIT_22_05","description":"Rest day OT 20:00-01:00 counts 300m at 200% rest-day multiplier","input":{"is_rest_day":true,"punch_in":"2026-12-06T20:00:00+07:00","punch_out":"2026-12-07T01:00:00+07:00","ot_approved":true},"expected":{"rest_day_ot_minutes":300,"multiplier":2}},{"case_id":"ATT-34","category":"NIGHT_SPLIT_22_05","description":"Daily OT cap (2h max per company rule) caps 4h OT to 2h payable + anomaly flag","input":{"shift_start":"08:00","shift_end":"17:00","punch_in":"2026-12-07T08:00:00+07:00","punch_out":"2026-12-07T21:00:00+07:00","ot_approved":true,"daily_ot_cap_minutes":120},"expected":{"payable_day_ot_minutes":120,"capped_excess_minutes":120,"anomaly_flagged":true}},{"case_id":"ATT-35","category":"DEBOUNCE_FSM","description":"TM-AI06F double tap at +45s is debounced (ignored)","input":{"source":"TM-AI06F","punches":["2026-12-08T07:58:00+07:00","2026-12-08T07:58:45+07:00"],"debounce_sec":120},"expected":{"accepted_punches":1,"debounced_punches":1,"fsm_state":"CHECKED_IN"}},{"case_id":"ATT-36","category":"DEBOUNCE_FSM","description":"Boundary check: punch at exactly +120s is debounced","input":{"source":"TM-AI06F","punches":["2026-12-08T08:00:00+07:00","2026-12-08T08:02:00+07:00"],"debounce_sec":120},"expected":{"accepted_punches":1,"debounced_punches":1,"fsm_state":"CHECKED_IN"}},{"case_id":"ATT-37","category":"DEBOUNCE_FSM","description":"Boundary check: punch at +121s is accepted as next FSM transition","input":{"source":"TM-AI06F","punches":["2026-12-08T08:00:00+07:00","2026-12-08T08:02:01+07:00"],"debounce_sec":120,"fsm_mode":"CHRONOLOGICAL"},"expected":{"accepted_punches":2,"debounced_punches":0,"fsm_state":"MEAL_BREAK_OUT"}},{"case_id":"ATT-38","category":"DEBOUNCE_FSM","description":"Full 5-state Multi-Punch FSM sequence with meal break and OT out","input":{"source":"TM-AI06F","fsm_mode":"CHRONOLOGICAL","debounce_sec":120,"punches":["2026-12-08T08:00:00+07:00","2026-12-08T12:00:00+07:00","2026-12-08T13:00:00+07:00","2026-12-08T17:00:00+07:00","2026-12-08T19:00:00+07:00"]},"expected":{"accepted_punches":5,"fsm_states":["CHECKED_IN","MEAL_BREAK_OUT","MEAL_BREAK_IN","CHECKED_OUT","OVERTIME_OUT"],"worked_minutes":600}},{"case_id":"ATT-39","category":"DEBOUNCE_FSM","description":"FILO pairing ignores intermediate midday corridor punches","input":{"source":"TM-AI06F","fsm_mode":"FILO","debounce_sec":120,"punches":["2026-12-08T08:00:00+07:00","2026-12-08T10:15:00+07:00","2026-12-08T14:20:00+07:00","2026-12-08T17:05:00+07:00"]},"expected":{"paired_in":"2026-12-08T08:00:00+07:00","paired_out":"2026-12-08T17:05:00+07:00","fsm_state":"CHECKED_OUT"}},{"case_id":"ATT-40","category":"DEBOUNCE_FSM","description":"Missing check-out after 14h triggers ATT-40 auto-regularization anomaly","input":{"source":"TM-AI06F","punches":["2026-12-08T08:00:00+07:00"],"eval_time":"2026-12-08T22:30:00+07:00","auto_regularize_hours":14},"expected":{"fsm_state":"MISSING_CHECKOUT_REGULARIZATION","anomaly_flagged":true}},{"case_id":"ATT-41","category":"DEBOUNCE_FSM","description":"Offline PWA IndexedDB retry with identical UUIDv7 idempotency_key deduplicates","input":{"source":"PWA","idempotency_key":"0193b5a0-1111-7000-8000-000000000041","duplicate_replay":true},"expected":{"accepted_punches":1,"idempotent_deduped":true}},{"case_id":"ATT-42","category":"DEBOUNCE_FSM","description":"Offline PWA clock skew >5m rejected/flagged per ATT-35","input":{"source":"PWA","device_clock":"2026-12-08T07:45:00+07:00","server_received_at":"2026-12-08T08:01:00+07:00","offline_flag":false,"max_skew_sec":300},"expected":{"clock_skew_seconds":960,"status":"CLOCK_SKEW_FLAGGED"}},{"case_id":"ATT-43","category":"GEOFENCE_ANTISPOOF","description":"PWA punch inside JL Enterprise PP 150m radius (42m) accepted","input":{"branch":"JL Enterprise PP","branch_geo":{"lat":11.5564,"lng":104.9282,"radius_m":150,"device_serial":"TM-AI06F-PP-01","status":"ACTIVE"},"punch_lat":11.5567,"punch_lng":104.9284,"accuracy_m":12},"expected":{"within_geofence":true,"status":"ACCEPTED"}},{"case_id":"ATT-44","category":"GEOFENCE_ANTISPOOF","description":"PWA punch outside JL Enterprise PP 150m radius (320m) rejected","input":{"branch":"JL Enterprise PP","branch_geo":{"lat":11.5564,"lng":104.9282,"radius_m":150,"device_serial":"TM-AI06F-PP-01","status":"ACTIVE"},"punch_lat":11.5592,"punch_lng":104.9282,"accuracy_m":15},"expected":{"within_geofence":false,"status":"OUTSIDE_GEOFENCE"}},{"case_id":"ATT-45","category":"GEOFENCE_ANTISPOOF","description":"PWA punch inside Theasreyneth Prek Pnov 200m radius (95m) accepted","input":{"branch":"Theasreyneth Prek Pnov","branch_geo":{"lat":11.6531,"lng":104.8634,"radius_m":200,"device_serial":"TM-AI06F-TSP-01","status":"ACTIVE"},"punch_lat":11.6539,"punch_lng":104.8636,"accuracy_m":18},"expected":{"within_geofence":true,"status":"ACCEPTED"}},{"case_id":"ATT-46","category":"GEOFENCE_ANTISPOOF","description":"PWA punch outside Theasreyneth Neak Loeung 200m radius (480m) rejected","input":{"branch":"Theasreyneth Neak Loeung","branch_geo":{"lat":11.2597,"lng":105.2806,"radius_m":200,"device_serial":"TM-AI06F-TSN-01","status":"ACTIVE"},"punch_lat":11.264,"punch_lng":105.2806,"accuracy_m":20},"expected":{"within_geofence":false,"status":"OUTSIDE_GEOFENCE"}},{"case_id":"ATT-47","category":"GEOFENCE_ANTISPOOF","description":"Low GPS accuracy (180m > 50m threshold) triggers review flag","input":{"branch":"JL Enterprise PP","branch_geo":{"lat":11.5564,"lng":104.9282,"radius_m":150,"device_serial":"TM-AI06F-PP-01","status":"ACTIVE"},"punch_lat":11.5565,"punch_lng":104.9283,"accuracy_m":180,"max_accuracy_m":50},"expected":{"within_geofence":true,"low_accuracy_flagged":true,"status":"FLAGGED_FOR_REVIEW"}},{"case_id":"ATT-48","category":"GEOFENCE_ANTISPOOF","description":"TOTP QR older than 15s window rejected","input":{"source":"QR","qr_age_seconds":18,"qr_window_seconds":15},"expected":{"qr_valid":false,"status":"QR_EXPIRED"}},{"case_id":"ATT-49","category":"GEOFENCE_ANTISPOOF","description":"WebAuthn passkey replay (signCount <= stored) blocked","input":{"source":"WEBAUTHN","stored_sign_count":14,"asserted_sign_count":14},"expected":{"passkey_valid":false,"status":"WEBAUTHN_REPLAY_BLOCKED"}},{"case_id":"ATT-50","category":"GEOFENCE_ANTISPOOF","description":"Approved remote work request allows outside-geofence PWA + WebP selfie","input":{"branch":"JL Enterprise PP","branch_geo":{"lat":11.5564,"lng":104.9282,"radius_m":150,"device_serial":"TM-AI06F-PP-01","status":"ACTIVE"},"punch_lat":11.58,"punch_lng":104.91,"approved_remote":true,"has_selfie":true},"expected":{"within_geofence":false,"remote_override":true,"status":"ACCEPTED_REMOTE"}},{"case_id":"ATT-51","category":"LEAVE_GIST_TIERS","description":"Overlapping APPROVED leave [Dec 10..12] blocks [Dec 11..14] via GiST tsrange &&","input":{"employee_id":"JL-002","existing_leaves":[{"start":"2026-12-10T00:00:00Z","end":"2026-12-12T23:59:59Z","status":"APPROVED"}],"new_leave":{"start":"2026-12-11T00:00:00Z","end":"2026-12-14T23:59:59Z"}},"expected":{"gist_overlap":true,"status":"REJECTED_GIST_OVERLAP"}},{"case_id":"ATT-52","category":"LEAVE_GIST_TIERS","description":"Previously REJECTED/CANCELLED leave does NOT block GiST tsrange","input":{"employee_id":"JL-002","existing_leaves":[{"start":"2026-12-10T00:00:00Z","end":"2026-12-12T23:59:59Z","status":"CANCELLED"}],"new_leave":{"start":"2026-12-11T00:00:00Z","end":"2026-12-12T23:59:59Z"}},"expected":{"gist_overlap":false,"status":"ALLOWED"}},{"case_id":"ATT-53","category":"LEAVE_GIST_TIERS","description":"Annual leave escalation: 18 base + 1 day per 3 years (7 years tenure = 20 days)","input":{"tenure_years":7,"base_annual_days":18,"step_years":3},"expected":{"annual_entitlement_days":20}},{"case_id":"ATT-54","category":"LEAVE_GIST_TIERS","description":"Sick leave tier boundary crossing (prior 25d + new 10d -> 5d @100% + 5d @60%)","input":{"prior_sick_days":25,"requested_sick_days":10},"expected":{"tier1_100pct_days":5,"tier2_60pct_days":5,"tier3_0pct_days":0}},{"case_id":"ATT-55","category":"LEAVE_GIST_TIERS","description":"Sick leave tier 3 boundary (prior 85d + new 10d -> 5d @60% + 5d @0%)","input":{"prior_sick_days":85,"requested_sick_days":10},"expected":{"tier1_100pct_days":0,"tier2_60pct_days":5,"tier3_0pct_days":5}},{"case_id":"ATT-56","category":"LEAVE_GIST_TIERS","description":"Unused annual leave 100% encashment on termination (6.5 days)","input":{"unused_annual_days":6.5,"daily_rate_khr":125000,"is_termination":true},"expected":{"encashment_khr":812500}},{"case_id":"ATT-57","category":"APPROVAL_SOD_DAG","description":"Manager attempting to approve own leave request blocked by SoD","input":{"requester_id":"JL-003","approver_id":"JL-003","leave_days":2},"expected":{"allowed":false,"status":"SOD_SELF_APPROVAL_BLOCKED"}},{"case_id":"ATT-58","category":"APPROVAL_SOD_DAG","description":"Leave >3 days routes through 2-stage DAG (Branch Manager -> HR Officer)","input":{"requester_id":"JL-005","leave_days":5,"dag_threshold_days":3},"expected":{"required_stages":["BRANCH_MANAGER","HR_OFFICER"],"stage_count":2}},{"case_id":"ATT-59","category":"APPROVAL_SOD_DAG","description":"Leave <=3 days routes through 1-stage DAG (Branch Manager only)","input":{"requester_id":"JL-005","leave_days":2,"dag_threshold_days":3},"expected":{"required_stages":["BRANCH_MANAGER"],"stage_count":1}},{"case_id":"ATT-60","category":"APPROVAL_SOD_DAG","description":"Acting-manager delegation routes approval when primary manager is on leave","input":{"requester_id":"JL-006","primary_approver_id":"JL-003","primary_on_leave":true,"delegate_approver_id":"JL-001","actor_id":"JL-001"},"expected":{"allowed":true,"effective_approver":"JL-001","delegated":true}}]},"cv_benchmark_30_en_km.json":{"requisitions":[{"job_id":"JOB-HR-001","title_en":"HR & Payroll Officer","title_km":"មន្ត្រីធនធានមនុស្ស និងប្រាក់បៀវត្ស","department":"Admin & Finance","branch":"JL Enterprise PP","must_have_skills":["Cambodia Labor Law","NSSF","GDT Tax on Salary"],"preferred_skills":["Prakas 443","Excel","Khmer Unicode","Payroll","HRIS"],"min_years_experience":2,"rubric_weights":{"w_det":0.45,"w_bm25":0.3,"w_sem":0.25},"tier_cutoffs":{"A":85,"B":70,"C":50}},{"job_id":"JOB-WKS-002","title_en":"Workshop Supervisor","title_km":"ប្រធានគ្រប់គ្រងរោងជាង","department":"Workshop Operations","branch":"Theasreyneth Prek Pnov","must_have_skills":["Workshop Supervision","Safety Compliance","Shift Scheduling"],"preferred_skills":["Preventive Maintenance","Quality Control","Inventory","CNC","Khmer"],"min_years_experience":3,"rubric_weights":{"w_det":0.45,"w_bm25":0.3,"w_sem":0.25},"tier_cutoffs":{"A":85,"B":70,"C":50}},{"job_id":"JOB-ENG-003","title_en":"Full-Stack TypeScript Engineer","title_km":"វិស្វករសូហ្វវែរ Full-Stack TypeScript","department":"Engineering & IT","branch":"JL Enterprise PP","must_have_skills":["TypeScript","NestJS","PostgreSQL"],"preferred_skills":["Next.js","Prisma","Redis","Docker","Playwright","Row-Level Security"],"min_years_experience":2,"rubric_weights":{"w_det":0.45,"w_bm25":0.3,"w_sem":0.25},"tier_cutoffs":{"A":85,"B":70,"C":50}}],"candidates":[{"candidate_id":"CV-HR-01","job_id":"JOB-HR-001","anonymized_code":"ANON-CV-HR-01","format":"pdf","language_mix":"en+km","years_experience":6,"education_level":"Bachelor","expected_matched_skills":["Cambodia Labor Law","NSSF","GDT Tax on Salary","Prakas 443","Excel","Khmer Unicode","Payroll","HRIS"],"sections":{"summary":"មន្ត្រីប្រាក់បៀវត្ស និងធនធានមនុស្សជាន់ខ្ពស់ (Senior HR & Payroll Specialist) មានបទពិសោធន៍ ៦ឆ្នាំ លើការអនុវត្ត Cambodia Labor Law និង Prakas 443។","experience":"2020-2026: Managed monthly payroll for 240 staff using Excel & HRIS, NSSF 3-scheme filings (ប.ស.ស), GDT Tax on Salary (ពន្ធលើប្រាក់បៀវត្ស), Prakas 443 seniority indemnity, Khmer Unicode payslips.","education":"បរិញ្ញាបត្រគ្រប់គ្រងធនធានមនុស្ស (Bachelor in HR Management), Royal University of Law and Economics.","skills":"Cambodia Labor Law, NSSF, GDT Tax on Salary, Prakas 443, Excel, Khmer Unicode, Payroll, HRIS"},"knockout_checks":{"passed":true,"missing_must_haves":[],"min_experience_met":true},"hr_ground_truth":{"relevance_score":94.5,"tier":"A","rank_within_job":1,"hr_notes":"Top Tier A benchmark: meets all must-haves + all preferred skills + 6y seniority."}},{"candidate_id":"CV-HR-02","job_id":"JOB-HR-001","anonymized_code":"ANON-CV-HR-02","format":"docx","language_mix":"en+km","years_experience":4,"education_level":"Bachelor","expected_matched_skills":["Cambodia Labor Law","NSSF","GDT Tax on Salary","Prakas 443","Excel","Payroll","HRIS"],"sections":{"summary":"Experienced Payroll Officer fluent in English & Khmer (យូនីកូដខ្មែរ) specializing in NSSF and GDT Tax on Salary compliance.","experience":"2022-2026: Processed Payroll in Excel & HRIS, calculated Prakas 443 semi-annual seniority (ប្រាក់បំណាច់អតីតភាពការងារ) and FDC 5% severance under Cambodia Labor Law.","education":"Bachelor of Accounting & Finance, National University of Management (សាកលវិទ្យាល័យជាតិគ្រប់គ្រង).","skills":"Cambodia Labor Law, NSSF, GDT Tax on Salary, Prakas 443, Excel, Payroll, HRIS"},"knockout_checks":{"passed":true,"missing_must_haves":[],"min_experience_met":true},"hr_ground_truth":{"relevance_score":88,"tier":"A","rank_within_job":2,"hr_notes":"Tier A: strong statutory payroll compliance."}},{"candidate_id":"CV-HR-03","job_id":"JOB-HR-001","anonymized_code":"ANON-CV-HR-03","format":"pdf","language_mix":"en+km","years_experience":3,"education_level":"Bachelor","expected_matched_skills":["Cambodia Labor Law","NSSF","GDT Tax on Salary","Excel","Payroll"],"sections":{"summary":"HR & Payroll Officer handling monthly salary computation and NSSF portal submissions.","experience":"2023-2026: Prepared monthly payroll in Excel, handled បេឡាជាតិសន្តិសុខសង្គម (NSSF) and GDT Tax on Salary declarations under Cambodia Labor Law.","education":"Bachelor in Business Administration (បរិញ្ញាបត្រគ្រប់គ្រងពាណិជ្ជកម្ម).","skills":"Cambodia Labor Law, NSSF, GDT Tax on Salary, Excel, Payroll"},"knockout_checks":{"passed":true,"missing_must_haves":[],"min_experience_met":true},"hr_ground_truth":{"relevance_score":78.5,"tier":"B","rank_within_job":3,"hr_notes":"Tier B: all must-haves met, missing Prakas 443 & HRIS."}},{"candidate_id":"CV-HR-04","job_id":"JOB-HR-001","anonymized_code":"ANON-CV-HR-04","format":"scanned_pdf_ocr","language_mix":"en+km","years_experience":4,"education_level":"Bachelor","expected_matched_skills":["Cambodia Labor Law","NSSF","GDT Tax on Salary","Khmer Unicode","Excel"],"sections":{"summary":"មន្ត្រីធនធានមនុស្ស (HR Officer) ជំនាញច្បាប់ការងារកម្ពុជា និងការបង់ភាគទាន ប.ស.ស។","experience":"2022-2026: Administered staff contracts, NSSF claims, GDT Tax on Salary withholding (ពន្ធលើប្រាក់បៀវត្ស), Khmer Unicode reports in Microsoft Excel.","education":"Bachelor of Laws (LLB), Phnom Penh.","skills":"Cambodia Labor Law, NSSF, GDT Tax on Salary, Khmer Unicode, Excel"},"knockout_checks":{"passed":true,"missing_must_haves":[],"min_experience_met":true},"hr_ground_truth":{"relevance_score":75,"tier":"B","rank_within_job":4,"hr_notes":"Tier B (OCR sample): bilingual Khmer/English statutory match."}},{"candidate_id":"CV-HR-05","job_id":"JOB-HR-001","anonymized_code":"ANON-CV-HR-05","format":"pdf","language_mix":"en+km","years_experience":2,"education_level":"Bachelor","expected_matched_skills":["Cambodia Labor Law","NSSF","GDT Tax on Salary","Payroll","Excel"],"sections":{"summary":"Junior Payroll & Compliance Officer with 2 years experience in Cambodia Labor Law and GDT filings.","experience":"2024-2026: Assisted monthly Payroll runs, NSSF registration, and GDT Tax on Salary reporting in Excel.","education":"Bachelor of Finance and Banking.","skills":"Cambodia Labor Law, NSSF, GDT Tax on Salary, Payroll, Excel"},"knockout_checks":{"passed":true,"missing_must_haves":[],"min_experience_met":true},"hr_ground_truth":{"relevance_score":71,"tier":"B","rank_within_job":5,"hr_notes":"Tier B: meets 2-year minimum and all 3 must-haves."}},{"candidate_id":"CV-HR-06","job_id":"JOB-HR-001","anonymized_code":"ANON-CV-HR-06","format":"docx","language_mix":"en+km","years_experience":2,"education_level":"Associate","expected_matched_skills":["Cambodia Labor Law","NSSF","GDT Tax on Salary"],"sections":{"summary":"HR Assistant familiar with NSSF and Tax on Salary filings.","experience":"2024-2026: Supported NSSF monthly portal uploads and GDT Tax on Salary preparation per Cambodia Labor Law.","education":"Associate Degree in Business Management (បរិញ្ញាបត្ររង).","skills":"Cambodia Labor Law, NSSF, GDT Tax on Salary"},"knockout_checks":{"passed":true,"missing_must_haves":[],"min_experience_met":true},"hr_ground_truth":{"relevance_score":58,"tier":"C","rank_within_job":6,"hr_notes":"Tier C: must-haves present but lacks Excel/Payroll/Prakas depth."}},{"candidate_id":"CV-HR-07","job_id":"JOB-HR-001","anonymized_code":"ANON-CV-HR-07","format":"pdf","language_mix":"en+km","years_experience":3,"education_level":"Bachelor","expected_matched_skills":["Cambodia Labor Law","NSSF","GDT Tax on Salary","Khmer Unicode"],"sections":{"summary":"Administrative & HR Coordinator with strong Khmer Unicode documentation skills.","experience":"2023-2026: Maintained employee records, Cambodia Labor Law onboarding, NSSF and GDT Tax on Salary coordination.","education":"Bachelor of English & Public Administration.","skills":"Cambodia Labor Law, NSSF, GDT Tax on Salary, Khmer Unicode"},"knockout_checks":{"passed":true,"missing_must_haves":[],"min_experience_met":true},"hr_ground_truth":{"relevance_score":54.5,"tier":"C","rank_within_job":7,"hr_notes":"Tier C: mostly general admin rather than hands-on payroll."}},{"candidate_id":"CV-HR-08","job_id":"JOB-HR-001","anonymized_code":"ANON-CV-HR-08","format":"pdf","language_mix":"en+km","years_experience":4,"education_level":"Bachelor","expected_matched_skills":["Cambodia Labor Law","Excel","Payroll","HRIS"],"sections":{"summary":"HR Operations Specialist experienced in Payroll and HRIS administration.","experience":"2022-2026: Managed HRIS onboarding, Excel attendance sheets, and Cambodia Labor Law contracts. No NSSF or GDT Tax on Salary filing experience.","education":"Bachelor in Management.","skills":"Cambodia Labor Law, Excel, Payroll, HRIS"},"knockout_checks":{"passed":false,"missing_must_haves":["NSSF","GDT Tax on Salary"],"min_experience_met":true},"hr_ground_truth":{"relevance_score":41,"tier":"D","rank_within_job":8,"hr_notes":"Knockout D: lacks NSSF and GDT Tax on Salary must-haves."}},{"candidate_id":"CV-HR-09","job_id":"JOB-HR-001","anonymized_code":"ANON-CV-HR-09","format":"docx","language_mix":"en+km","years_experience":1,"education_level":"Bachelor","expected_matched_skills":["Cambodia Labor Law","NSSF","GDT Tax on Salary","Excel"],"sections":{"summary":"Recent graduate HR Intern with 1 year payroll exposure.","experience":"2025-2026: 1 year internship assisting with NSSF, GDT Tax on Salary, and Cambodia Labor Law checklists in Excel.","education":"Bachelor of Human Resource Management.","skills":"Cambodia Labor Law, NSSF, GDT Tax on Salary, Excel"},"knockout_checks":{"passed":false,"missing_must_haves":[],"min_experience_met":false},"hr_ground_truth":{"relevance_score":38,"tier":"D","rank_within_job":9,"hr_notes":"Knockout D: only 1 year experience (<2 years required)."}},{"candidate_id":"CV-HR-10","job_id":"JOB-HR-001","anonymized_code":"ANON-CV-HR-10","format":"scanned_pdf_ocr","language_mix":"en+km","years_experience":5,"education_level":"Bachelor","expected_matched_skills":["Excel","Khmer Unicode"],"sections":{"summary":"General Office Receptionist fluent in Khmer Unicode and Microsoft Excel.","experience":"2021-2026: Front desk reception, stationary inventory, scheduling meetings in Excel.","education":"Bachelor of Arts.","skills":"Excel, Khmer Unicode"},"knockout_checks":{"passed":false,"missing_must_haves":["Cambodia Labor Law","NSSF","GDT Tax on Salary"],"min_experience_met":true},"hr_ground_truth":{"relevance_score":18,"tier":"D","rank_within_job":10,"hr_notes":"Knockout D: unrelated receptionist profile."}},{"candidate_id":"CV-WKS-01","job_id":"JOB-WKS-002","anonymized_code":"ANON-CV-WKS-01","format":"pdf","language_mix":"en+km","years_experience":7,"education_level":"Bachelor","expected_matched_skills":["Workshop Supervision","Safety Compliance","Shift Scheduling","Preventive Maintenance","Quality Control","Inventory","CNC","Khmer"],"sections":{"summary":"ប្រធានគ្រប់គ្រងរោងជាង (Senior Workshop Supervisor) មានបទពិសោធន៍ ៧ឆ្នាំ ក្នុងរោងចក្រផលិតកម្ម។","experience":"2019-2026: Led 65 workshop technicians, enforced Safety Compliance (OHS/PPE), Shift Scheduling across 3 rotations, CNC machining, Preventive Maintenance, Quality Control, and Inventory in Khmer & English.","education":"បរិញ្ញាបត្រវិស្វកម្មមេកានិច (Bachelor of Mechanical Engineering), ITC.","skills":"Workshop Supervision, Safety Compliance, Shift Scheduling, Preventive Maintenance, Quality Control, Inventory, CNC, Khmer"},"knockout_checks":{"passed":true,"missing_must_haves":[],"min_experience_met":true},"hr_ground_truth":{"relevance_score":93,"tier":"A","rank_within_job":1,"hr_notes":"Tier A: complete match on all workshop supervision & technical skills."}},{"candidate_id":"CV-WKS-02","job_id":"JOB-WKS-002","anonymized_code":"ANON-CV-WKS-02","format":"docx","language_mix":"en+km","years_experience":5,"education_level":"Bachelor","expected_matched_skills":["Workshop Supervision","Safety Compliance","Shift Scheduling","Preventive Maintenance","Quality Control","Khmer"],"sections":{"summary":"Production & Workshop Supervisor experienced in shift planning and safety audits.","experience":"2021-2026: Workshop Supervision for Theasreyneth Prek Pnov site, daily Shift Scheduling (រៀបចំវេនការងារ), Safety Compliance inspections, Preventive Maintenance & Quality Control.","education":"Bachelor in Industrial Engineering.","skills":"Workshop Supervision, Safety Compliance, Shift Scheduling, Preventive Maintenance, Quality Control, Khmer"},"knockout_checks":{"passed":true,"missing_must_haves":[],"min_experience_met":true},"hr_ground_truth":{"relevance_score":86.5,"tier":"A","rank_within_job":2,"hr_notes":"Tier A: strong supervision, safety, and maintenance background."}},{"candidate_id":"CV-WKS-03","job_id":"JOB-WKS-002","anonymized_code":"ANON-CV-WKS-03","format":"scanned_pdf_ocr","language_mix":"en+km","years_experience":4,"education_level":"Diploma","expected_matched_skills":["Workshop Supervision","Safety Compliance","Shift Scheduling","Preventive Maintenance","Inventory"],"sections":{"summary":"ប្រធានក្រុមរោងជាង (Workshop Team Lead) គ្រប់គ្រងស្តុក និងការថែទាំបង្ការ។","experience":"2022-2026: Supervised 25 staff, managed Shift Scheduling, Safety Compliance PPE checks, Preventive Maintenance, and spare-parts Inventory.","education":"Higher Diploma in Industrial Mechanics.","skills":"Workshop Supervision, Safety Compliance, Shift Scheduling, Preventive Maintenance, Inventory"},"knockout_checks":{"passed":true,"missing_must_haves":[],"min_experience_met":true},"hr_ground_truth":{"relevance_score":77,"tier":"B","rank_within_job":3,"hr_notes":"Tier B: solid practical workshop & inventory lead."}},{"candidate_id":"CV-WKS-04","job_id":"JOB-WKS-002","anonymized_code":"ANON-CV-WKS-04","format":"pdf","language_mix":"en+km","years_experience":4,"education_level":"Bachelor","expected_matched_skills":["Workshop Supervision","Safety Compliance","Shift Scheduling","Quality Control","Khmer"],"sections":{"summary":"Manufacturing Floor Supervisor focused on QA/QC and occupational safety.","experience":"2022-2026: Workshop Supervision, weekly Shift Scheduling, Safety Compliance training, and Quality Control (ត្រួតពិនិត្យគុណភាព) in Khmer.","education":"Bachelor of Science in Manufacturing.","skills":"Workshop Supervision, Safety Compliance, Shift Scheduling, Quality Control, Khmer"},"knockout_checks":{"passed":true,"missing_must_haves":[],"min_experience_met":true},"hr_ground_truth":{"relevance_score":74,"tier":"B","rank_within_job":4,"hr_notes":"Tier B: strong QA/QC and safety compliance."}},{"candidate_id":"CV-WKS-05","job_id":"JOB-WKS-002","anonymized_code":"ANON-CV-WKS-05","format":"docx","language_mix":"en+km","years_experience":3,"education_level":"Diploma","expected_matched_skills":["Workshop Supervision","Safety Compliance","Shift Scheduling","CNC"],"sections":{"summary":"CNC & Workshop Supervisor with 3 years managing machining shifts.","experience":"2023-2026: Managed CNC workshop team, Safety Compliance checklists, and Shift Scheduling.","education":"Technical Diploma in CNC Machining.","skills":"Workshop Supervision, Safety Compliance, Shift Scheduling, CNC"},"knockout_checks":{"passed":true,"missing_must_haves":[],"min_experience_met":true},"hr_ground_truth":{"relevance_score":70.5,"tier":"B","rank_within_job":5,"hr_notes":"Tier B: meets 3y minimum and all must-haves."}},{"candidate_id":"CV-WKS-06","job_id":"JOB-WKS-002","anonymized_code":"ANON-CV-WKS-06","format":"pdf","language_mix":"en+km","years_experience":3,"education_level":"High School","expected_matched_skills":["Workshop Supervision","Safety Compliance","Shift Scheduling"],"sections":{"summary":"Line Leader handling floor supervision and shift schedules.","experience":"2023-2026: Workshop Supervision for small assembly line, basic Safety Compliance and Shift Scheduling.","education":"BacII High School Certificate.","skills":"Workshop Supervision, Safety Compliance, Shift Scheduling"},"knockout_checks":{"passed":true,"missing_must_haves":[],"min_experience_met":true},"hr_ground_truth":{"relevance_score":56,"tier":"C","rank_within_job":6,"hr_notes":"Tier C: meets minimums with basic scope."}},{"candidate_id":"CV-WKS-07","job_id":"JOB-WKS-002","anonymized_code":"ANON-CV-WKS-07","format":"scanned_pdf_ocr","language_mix":"en+km","years_experience":4,"education_level":"Diploma","expected_matched_skills":["Workshop Supervision","Safety Compliance","Shift Scheduling","Khmer"],"sections":{"summary":"អ្នកគ្រប់គ្រងវេនការងាររោងជាង (Shift Leader) ភាសាខ្មែរ។","experience":"2022-2026: Shift Scheduling, Safety Compliance briefings, and Workshop Supervision in Khmer.","education":"Vocational Certificate, NPIC.","skills":"Workshop Supervision, Safety Compliance, Shift Scheduling, Khmer"},"knockout_checks":{"passed":true,"missing_must_haves":[],"min_experience_met":true},"hr_ground_truth":{"relevance_score":53,"tier":"C","rank_within_job":7,"hr_notes":"Tier C: lacks preventive maintenance / QC / inventory."}},{"candidate_id":"CV-WKS-08","job_id":"JOB-WKS-002","anonymized_code":"ANON-CV-WKS-08","format":"pdf","language_mix":"en+km","years_experience":5,"education_level":"Bachelor","expected_matched_skills":["Safety Compliance","Preventive Maintenance","Quality Control","CNC"],"sections":{"summary":"Senior Maintenance Engineer specializing in CNC equipment.","experience":"2021-2026: Preventive Maintenance, CNC repair, Quality Control, and Safety Compliance. Individual contributor without Workshop Supervision or Shift Scheduling.","education":"Bachelor of Mechanical Engineering.","skills":"Safety Compliance, Preventive Maintenance, Quality Control, CNC"},"knockout_checks":{"passed":false,"missing_must_haves":["Workshop Supervision","Shift Scheduling"],"min_experience_met":true},"hr_ground_truth":{"relevance_score":43,"tier":"D","rank_within_job":8,"hr_notes":"Knockout D: individual technician, lacks supervision & scheduling."}},{"candidate_id":"CV-WKS-09","job_id":"JOB-WKS-002","anonymized_code":"ANON-CV-WKS-09","format":"docx","language_mix":"en+km","years_experience":2,"education_level":"Diploma","expected_matched_skills":["Workshop Supervision","Safety Compliance","Shift Scheduling","Inventory"],"sections":{"summary":"Assistant Supervisor with 2 years workshop experience.","experience":"2024-2026: 2 years assisting Workshop Supervision, Safety Compliance, Shift Scheduling, Inventory.","education":"Technical Diploma.","skills":"Workshop Supervision, Safety Compliance, Shift Scheduling, Inventory"},"knockout_checks":{"passed":false,"missing_must_haves":[],"min_experience_met":false},"hr_ground_truth":{"relevance_score":39,"tier":"D","rank_within_job":9,"hr_notes":"Knockout D: only 2 years experience (<3 years required)."}},{"candidate_id":"CV-WKS-10","job_id":"JOB-WKS-002","anonymized_code":"ANON-CV-WKS-10","format":"pdf","language_mix":"en+km","years_experience":4,"education_level":"Bachelor","expected_matched_skills":["Inventory","Khmer"],"sections":{"summary":"Warehouse Stock Clerk managing goods receipts.","experience":"2022-2026: Warehouse Inventory tracking and delivery paperwork in Khmer.","education":"Bachelor of Supply Chain.","skills":"Inventory, Khmer"},"knockout_checks":{"passed":false,"missing_must_haves":["Workshop Supervision","Safety Compliance","Shift Scheduling"],"min_experience_met":true},"hr_ground_truth":{"relevance_score":19,"tier":"D","rank_within_job":10,"hr_notes":"Knockout D: warehouse clerk, misses all 3 must-haves."}},{"candidate_id":"CV-ENG-01","job_id":"JOB-ENG-003","anonymized_code":"ANON-CV-ENG-01","format":"pdf","language_mix":"en+km","years_experience":5,"education_level":"Bachelor","expected_matched_skills":["TypeScript","NestJS","PostgreSQL","Next.js","Prisma","Redis","Docker","Playwright","Row-Level Security"],"sections":{"summary":"វិស្វករសូហ្វវែរ Full-Stack TypeScript (Senior Full-Stack Engineer) ជំនាញ NestJS, Next.js និង PostgreSQL RLS។","experience":"2021-2026: Built multi-tenant SaaS HRIS using TypeScript, NestJS, Prisma, PostgreSQL with Row-Level Security (RLS), Redis/BullMQ queues, Next.js App Router, Docker, and Playwright E2E tests.","education":"បរិញ្ញាបត្រវិទ្យាសាស្ត្រកុំព្យូទ័រ (BSc Computer Science), RUPP.","skills":"TypeScript, NestJS, PostgreSQL, Next.js, Prisma, Redis, Docker, Playwright, Row-Level Security"},"knockout_checks":{"passed":true,"missing_must_haves":[],"min_experience_met":true},"hr_ground_truth":{"relevance_score":96,"tier":"A","rank_within_job":1,"hr_notes":"Tier A: exact stack match including PostgreSQL RLS, Prisma, BullMQ, Playwright."}},{"candidate_id":"CV-ENG-02","job_id":"JOB-ENG-003","anonymized_code":"ANON-CV-ENG-02","format":"docx","language_mix":"en+km","years_experience":4,"education_level":"Bachelor","expected_matched_skills":["TypeScript","NestJS","PostgreSQL","Next.js","Prisma","Redis","Docker"],"sections":{"summary":"Full-Stack TypeScript Developer experienced in NestJS microservices and Next.js PWA.","experience":"2022-2026: Architected REST APIs with TypeScript, NestJS, Prisma ORM, PostgreSQL, Redis caching, Docker Compose, and Next.js frontend.","education":"BSc in Software Engineering.","skills":"TypeScript, NestJS, PostgreSQL, Next.js, Prisma, Redis, Docker"},"knockout_checks":{"passed":true,"missing_must_haves":[],"min_experience_met":true},"hr_ground_truth":{"relevance_score":89,"tier":"A","rank_within_job":2,"hr_notes":"Tier A: strong full-stack TypeScript/NestJS/PostgreSQL profile."}},{"candidate_id":"CV-ENG-03","job_id":"JOB-ENG-003","anonymized_code":"ANON-CV-ENG-03","format":"pdf","language_mix":"en+km","years_experience":3,"education_level":"Bachelor","expected_matched_skills":["TypeScript","NestJS","PostgreSQL","Prisma","Docker"],"sections":{"summary":"Backend-leaning TypeScript Engineer building APIs in NestJS and PostgreSQL.","experience":"2023-2026: Developed TypeScript backend services with NestJS, Prisma, PostgreSQL, and Docker deployments.","education":"BSc Computer Science, CADT.","skills":"TypeScript, NestJS, PostgreSQL, Prisma, Docker"},"knockout_checks":{"passed":true,"missing_must_haves":[],"min_experience_met":true},"hr_ground_truth":{"relevance_score":76.5,"tier":"B","rank_within_job":3,"hr_notes":"Tier B: strong backend core, lacks Next.js/Redis/Playwright."}},{"candidate_id":"CV-ENG-04","job_id":"JOB-ENG-003","anonymized_code":"ANON-CV-ENG-04","format":"pdf","language_mix":"en+km","years_experience":3,"education_level":"Bachelor","expected_matched_skills":["TypeScript","NestJS","PostgreSQL","Next.js","Redis"],"sections":{"summary":"Full-Stack Developer working on TypeScript web platforms (ភាសាខ្មែរ និងអង់គ្លេស).","experience":"2023-2026: Built Next.js and NestJS applications in TypeScript backed by PostgreSQL and Redis.","education":"BSc Information Technology.","skills":"TypeScript, NestJS, PostgreSQL, Next.js, Redis"},"knockout_checks":{"passed":true,"missing_must_haves":[],"min_experience_met":true},"hr_ground_truth":{"relevance_score":74,"tier":"B","rank_within_job":4,"hr_notes":"Tier B: balanced NestJS + Next.js + PostgreSQL."}},{"candidate_id":"CV-ENG-05","job_id":"JOB-ENG-003","anonymized_code":"ANON-CV-ENG-05","format":"docx","language_mix":"en+km","years_experience":2,"education_level":"Bachelor","expected_matched_skills":["TypeScript","NestJS","PostgreSQL","Docker","Playwright"],"sections":{"summary":"Software Engineer with 2 years production experience in NestJS and PostgreSQL.","experience":"2024-2026: Implemented TypeScript NestJS modules, PostgreSQL queries, Docker builds, and Playwright integration suites.","education":"BSc Computer Science.","skills":"TypeScript, NestJS, PostgreSQL, Docker, Playwright"},"knockout_checks":{"passed":true,"missing_must_haves":[],"min_experience_met":true},"hr_ground_truth":{"relevance_score":70,"tier":"B","rank_within_job":5,"hr_notes":"Tier B: meets 2-year minimum and all 3 must-haves."}},{"candidate_id":"CV-ENG-06","job_id":"JOB-ENG-003","anonymized_code":"ANON-CV-ENG-06","format":"pdf","language_mix":"en+km","years_experience":2,"education_level":"Bachelor","expected_matched_skills":["TypeScript","NestJS","PostgreSQL"],"sections":{"summary":"Junior Backend Engineer using TypeScript, NestJS, and PostgreSQL.","experience":"2024-2026: Maintained CRUD endpoints in TypeScript/NestJS with PostgreSQL database migrations.","education":"BSc Computer Science.","skills":"TypeScript, NestJS, PostgreSQL"},"knockout_checks":{"passed":true,"missing_must_haves":[],"min_experience_met":true},"hr_ground_truth":{"relevance_score":55,"tier":"C","rank_within_job":6,"hr_notes":"Tier C: must-haves only, minimal ecosystem depth."}},{"candidate_id":"CV-ENG-07","job_id":"JOB-ENG-003","anonymized_code":"ANON-CV-ENG-07","format":"scanned_pdf_ocr","language_mix":"en+km","years_experience":3,"education_level":"Associate","expected_matched_skills":["TypeScript","NestJS","PostgreSQL","Next.js"],"sections":{"summary":"អ្នកអភិវឌ្ឍន៍កម្មវិធី TypeScript / Next.js និង NestJS។","experience":"2023-2026: Built small SME portals with TypeScript, Next.js, NestJS, and PostgreSQL.","education":"Associate Degree in Web Development.","skills":"TypeScript, NestJS, PostgreSQL, Next.js"},"knockout_checks":{"passed":true,"missing_must_haves":[],"min_experience_met":true},"hr_ground_truth":{"relevance_score":52,"tier":"C","rank_within_job":7,"hr_notes":"Tier C: meets must-haves, limited scale/testing experience."}},{"candidate_id":"CV-ENG-08","job_id":"JOB-ENG-003","anonymized_code":"ANON-CV-ENG-08","format":"pdf","language_mix":"en+km","years_experience":4,"education_level":"Bachelor","expected_matched_skills":["TypeScript","Next.js","Docker","Playwright"],"sections":{"summary":"Frontend React/Next.js Engineer with TypeScript expertise.","experience":"2022-2026: Built Next.js frontends in TypeScript with Playwright tests and Docker CI. No NestJS or PostgreSQL backend experience.","education":"BSc Information Systems.","skills":"TypeScript, Next.js, Docker, Playwright"},"knockout_checks":{"passed":false,"missing_must_haves":["NestJS","PostgreSQL"],"min_experience_met":true},"hr_ground_truth":{"relevance_score":42,"tier":"D","rank_within_job":8,"hr_notes":"Knockout D: frontend-only, lacks NestJS and PostgreSQL."}},{"candidate_id":"CV-ENG-09","job_id":"JOB-ENG-003","anonymized_code":"ANON-CV-ENG-09","format":"docx","language_mix":"en+km","years_experience":1,"education_level":"Bachelor","expected_matched_skills":["TypeScript","NestJS","PostgreSQL","Prisma","Next.js"],"sections":{"summary":"Fresh Graduate Developer with 1 year project experience in NestJS & Next.js.","experience":"2025-2026: 1 year internship building TypeScript, NestJS, Prisma, PostgreSQL, and Next.js capstone.","education":"BSc Computer Science.","skills":"TypeScript, NestJS, PostgreSQL, Prisma, Next.js"},"knockout_checks":{"passed":false,"missing_must_haves":[],"min_experience_met":false},"hr_ground_truth":{"relevance_score":40,"tier":"D","rank_within_job":9,"hr_notes":"Knockout D: only 1 year experience (<2 years required)."}},{"candidate_id":"CV-ENG-10","job_id":"JOB-ENG-003","anonymized_code":"ANON-CV-ENG-10","format":"pdf","language_mix":"en+km","years_experience":5,"education_level":"Bachelor","expected_matched_skills":["Docker","Redis"],"sections":{"summary":"PHP/Laravel Developer & Linux SysAdmin.","experience":"2021-2026: Maintained PHP Laravel apps with MySQL, Redis, and Docker containers.","education":"BSc Network Engineering.","skills":"Docker, Redis"},"knockout_checks":{"passed":false,"missing_must_haves":["TypeScript","NestJS","PostgreSQL"],"min_experience_met":true},"hr_ground_truth":{"relevance_score":16,"tier":"D","rank_within_job":10,"hr_notes":"Knockout D: PHP/MySQL stack, misses all TypeScript/NestJS/PostgreSQL must-haves."}}]},"rbac_permission_fixtures.json":{"cases":[{"case_id":"RBAC-01","description":"Role has employees:edit:name and employees:edit:id (Branch) -> Edit name of employee in same branch"},{"case_id":"RBAC-02","description":"Same role -> Edit phone of same-branch employee (no grant covers phone)"},{"case_id":"RBAC-03","description":"Same role -> Edit name of employee in another branch (outside Branch scope)"},{"case_id":"RBAC-04","description":"HR Admin has employees:edit (Tenant) and !employees:edit:salary -> name allowed, salary denied by explicit !deny"},{"case_id":"RBAC-05","description":"Payroll officer has employees:read:salary (Tenant) -> read salary allowed; edit salary denied; read national_id denied"},{"case_id":"RBAC-06","description":"Tenant owner has ONLY employees:* (Tenant) -> Read salary denied because wildcards never cover Sensitive fields"},{"case_id":"RBAC-07","description":"Role has both employees:edit and employees:edit:name -> Edit phone allowed via table-level non-sensitive union"},{"case_id":"RBAC-08","description":"Employee has employees:edit:phone (Self, needs_hr_approval) -> own phone pending; own name denied; colleague phone denied"},{"case_id":"RBAC-09","description":"Employee has leave_requests:edit (Self, status==Draft) -> Draft allowed, Submitted denied"},{"case_id":"RBAC-10","description":"Branch manager has leave_requests:approve (Branch, actor!=creator) -> team member allowed, own denied"},{"case_id":"RBAC-11","description":"Attendance officer has attendance:edit:check_out (Branch, period_open) -> open check_out allowed; closed denied; check_in denied"},{"case_id":"RBAC-12","description":"User holds two roles: role A allows phone edit, role B explicitly denies -> !Deny beats Allow"},{"case_id":"RBAC-13","description":"employees:list + read without employees:export -> export denied; with export granted, unreadable sensitive fields stripped"},{"case_id":"RBAC-14","description":"Branch manager queries export/API for colleague salary via wildcard read -> refused & logged in perm_denials"},{"case_id":"RBAC-15","description":"Employee has employees:edit:@contact (Self) + Group scope check -> @contact expands to phone/email/address; salary & national_id denied"}]}};
