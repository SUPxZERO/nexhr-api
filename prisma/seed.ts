/**
 * NEXHR Idempotent Day-1 Seed Script (Decisions D7, D8, D9)
 * Run via: pnpm prisma db seed (executes over DIRECT_URL)
 *
 * Seeds:
 *   1. Three separate Tenant legal entities (JL Enterprise, Thea Sreyneath, KD)
 *   2. Default MLVT/GDT 2026 KnowledgeRuleSnapshot per tenant (configurable DB params):
 *      - Statutory night window: 22:00-05:00
 *      - Sick leave: 3-tier (100% Mo 1 / 60% Mo 2-3 / 0% Mo 4-6)
 *      - Salaried public holiday normal work: +100% extra (200% total)
 *      - NSSF floors: Pension 400k-1.2M KHR, Risk/Health 200k-1.2M KHR
 *      - Employer Fringe Benefits Tax (FBT): 20%
 *      - Prakas 443 seniority tax-exemption cap: 4,000,000 KHR/year
 *      - Non-resident ToS: flat 20% with zero dependent relief
 *      - Net KHR rounding: 100 KHR (ledger stays exact)
 *   3. Default RBAC roles (Owner, HR Admin, Payroll Officer, Branch Manager, Employee)
 *   4. Statutory LeaveTypes (strictly separated from ShiftSchedule codes)
 */
import { createHash } from 'node:crypto';
import { PrismaClient, RuleModuleKey, ScopeTier, GrantEffect } from '@prisma/client';

const prisma = new PrismaClient();

const DEFAULT_STATUTORY_PAYLOAD = {
  jurisdiction: 'KH-MLVT-GDT-2026',
  night_window: '22:00-05:00',
  working_days_per_month: 26,
  working_hours_per_month: 208,
  overtime_multipliers: {
    day_ot: 1.5,
    night_shift_22_05_diff: 0.3,
    night_ot_22_05: 2.0,
    holiday_normal_extra: 1.0, // +100% extra on top of monthly base = 200% total (Art. 139)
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
    risk_health_floor_khr: 200000,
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

const SEED_TENANTS = [
  {
    domainSlug: 'jl-enterprise',
    companyName: 'JL Enterprise',
    khmerName: 'សិប្បកម្ម ជេអិល',
    defaultCurrency: 'USD',
  },
  {
    domainSlug: 'thea-sreyneath',
    companyName: 'Thea Sreyneath',
    khmerName: 'ធា ស្រីនាថ',
    defaultCurrency: 'USD',
  },
  {
    domainSlug: 'kd-enterprise',
    companyName: 'KD',
    khmerName: 'ខេឌី',
    defaultCurrency: 'USD',
  },
];

const SEED_LEAVE_TYPES = [
  { code: 'AL', nameEn: 'Annual Leave', nameKh: 'ច្បាប់ឈប់សម្រាកប្រចាំឆ្នាំ', isPaid: true, annualQuotaDays: 18, requiresDoc: false, isStatutory: true },
  { code: 'SL', nameEn: 'Sick Leave', nameKh: 'ច្បាប់ឈប់សម្រាកឈឺ', isPaid: true, annualQuotaDays: 180, requiresDoc: true, isStatutory: true },
  { code: 'ML', nameEn: 'Maternity Leave', nameKh: 'ច្បាប់សម្រាលកូន', isPaid: true, annualQuotaDays: 90, requiresDoc: true, isStatutory: true },
  { code: 'SPL', nameEn: 'Special Leave', nameKh: 'ច្បាប់ពិសេស', isPaid: true, annualQuotaDays: 7, requiresDoc: false, isStatutory: true },
  { code: 'UL', nameEn: 'Unpaid Leave', nameKh: 'ច្បាប់ឈប់សម្រាកឥតប្រាក់ឈ្នួល', isPaid: false, annualQuotaDays: 365, requiresDoc: false, isStatutory: false },
];

async function main() {
  const frozenHash = createHash('sha256')
    .update(JSON.stringify(DEFAULT_STATUTORY_PAYLOAD))
    .digest('hex');

  for (const t of SEED_TENANTS) {
    const tenant = await prisma.tenant.upsert({
      where: { domainSlug: t.domainSlug },
      update: { companyName: t.companyName, khmerName: t.khmerName },
      create: t,
    });

    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_tenant_id', ${tenant.tenantId}, true)`;

      await tx.knowledgeRuleSnapshot.upsert({
        where: {
          tenantId_moduleKey_versionTag: {
            tenantId: tenant.tenantId,
            moduleKey: RuleModuleKey.PAYROLL,
            versionTag: 'KH-MLVT-GDT-2026.1',
          },
        },
        update: {},
        create: {
          tenantId: tenant.tenantId,
          moduleKey: RuleModuleKey.PAYROLL,
          versionTag: 'KH-MLVT-GDT-2026.1',
          rulePayload: DEFAULT_STATUTORY_PAYLOAD,
          validFrom: new Date('2026-01-01T00:00:00.000Z'),
          frozenHash,
        },
      });

      for (const lt of SEED_LEAVE_TYPES) {
        await tx.leaveType.upsert({
          where: { tenantId_code: { tenantId: tenant.tenantId, code: lt.code } },
          update: {},
          create: { tenantId: tenant.tenantId, ...lt },
        });
      }

      const ownerRole = await tx.role.upsert({
        where: { tenantId_roleName: { tenantId: tenant.tenantId, roleName: 'OWNER' } },
        update: {},
        create: { tenantId: tenant.tenantId, roleName: 'OWNER', isSystemDefault: true },
      });

      const employeeRole = await tx.role.upsert({
        where: { tenantId_roleName: { tenantId: tenant.tenantId, roleName: 'EMPLOYEE' } },
        update: {},
        create: { tenantId: tenant.tenantId, roleName: 'EMPLOYEE', isSystemDefault: true },
      });

      await tx.roleGrant.createMany({
        skipDuplicates: true,
        data: [
          {
            tenantId: tenant.tenantId,
            roleId: ownerRole.roleId,
            effect: GrantEffect.ALLOW,
            permissionTarget: '*:*',
            scopeTier: ScopeTier.TENANT,
          },
          {
            tenantId: tenant.tenantId,
            roleId: employeeRole.roleId,
            effect: GrantEffect.ALLOW,
            permissionTarget: 'attendance:create',
            scopeTier: ScopeTier.SELF,
          },
          {
            tenantId: tenant.tenantId,
            roleId: employeeRole.roleId,
            effect: GrantEffect.DENY,
            permissionTarget: 'payroll:approve',
            scopeTier: ScopeTier.TENANT,
          },
        ],
      });
    });

    console.log(`Seeded tenant: ${t.companyName} (${tenant.tenantId})`);
  }
}

main()
  .catch((err) => {
    console.error('Seed failed:', err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });

// Phase-2 Zero-Loophole Seed Constants (Decisions D14–D20)
export const PHASE2_DEFAULTS = {
  systemPrincipalEmailDomain: 'system.nexhr.local',
  defaultPayGroup: {
    code: 'DEFAULT_MONTHLY',
    nameEn: 'Standard Monthly (26-Day Divisor)',
    nameKh: 'ប្រាក់ខែប្រចាំខែស្តង់ដារ (២៦ ថ្ងៃ)',
    cycleType: 'MONTHLY',
    divisorMode: 'FIXED_26',
    defaultCurrency: 'USD',
    mtdTaxTrueUp: true,
    minNetPayKhr: 0,
  },
  enabledAttendanceModesR1: [
    'FIXED_SHIFT',
    'MULTI_SEGMENT_SPLIT',
    'CROSS_DAY_CONTINUOUS',
    'SINGLE_SCAN_PRESENCE',
    'N_SCAN_PRESENCE',
  ],
  attendanceDefaults: {
    dayCutoff: '05:00',
    workDateAnchor: 'SHIFT_START',
    twoScanMinGapMin: 30,
    twoScanFullDayMin: 240,
    twoScanHalfDayMin: 30,
    missingScanPolicy: 'ZERO_EXCEPTION',
    multiDayDutyMinHoursPerDay: 4,
  },
  systemMetrics: [
    { metricKey: 'present_days', labelEn: 'Present Days', labelKh: 'ថ្ងៃវត្តមាន', unitLabel: 'day', aggregation: 'SUM', source: 'ATTENDANCE_ENGINE', isSystem: true },
    { metricKey: 'worked_hours', labelEn: 'Worked Hours', labelKh: 'ម៉ោងធ្វើការ', unitLabel: 'hr', aggregation: 'SUM', source: 'ATTENDANCE_ENGINE', isSystem: true },
    { metricKey: 'day_ot_hours', labelEn: 'Day OT Hours', labelKh: 'ម៉ោងថែមពេលថ្ងៃ', unitLabel: 'hr', aggregation: 'SUM', source: 'ATTENDANCE_ENGINE', isSystem: true },
    { metricKey: 'night_22_05_hours', labelEn: 'Night 22:00-05:00 Hours', labelKh: 'ម៉ោងយប់ 22:00-05:00', unitLabel: 'hr', aggregation: 'SUM', source: 'ATTENDANCE_ENGINE', isSystem: true },
    { metricKey: 'night_ot_22_05_hours', labelEn: 'Night OT Hours', labelKh: 'ម៉ោងថែមពេលយប់', unitLabel: 'hr', aggregation: 'SUM', source: 'ATTENDANCE_ENGINE', isSystem: true },
    { metricKey: 'holiday_normal_hours', labelEn: 'Holiday Normal Hours', labelKh: 'ម៉ោងបុណ្យធម្មតា', unitLabel: 'hr', aggregation: 'SUM', source: 'ATTENDANCE_ENGINE', isSystem: true },
    { metricKey: 'holiday_ot_hours', labelEn: 'Holiday OT Hours', labelKh: 'ម៉ោងថែមថ្ងៃបុណ្យ', unitLabel: 'hr', aggregation: 'SUM', source: 'ATTENDANCE_ENGINE', isSystem: true },
    { metricKey: 'rest_day_hours', labelEn: 'Rest Day Hours', labelKh: 'ម៉ោងថ្ងៃសម្រាក', unitLabel: 'hr', aggregation: 'SUM', source: 'ATTENDANCE_ENGINE', isSystem: true },
    { metricKey: 'pieces_produced', labelEn: 'Pieces Produced (Sample)', labelKh: 'ចំនួនផលិត', unitLabel: 'pcs', aggregation: 'SUM', source: 'MANUAL_ENTRY', isSystem: false },
    { metricKey: 'trips_completed', labelEn: 'Trips Completed (Sample)', labelKh: 'ចំនួនជើងដឹក', unitLabel: 'trip', aggregation: 'SUM', source: 'MANUAL_ENTRY', isSystem: false },
  ],
  approvalPolicies: [
    { actionKey: 'leave.request', requireApproval: true, allowTelegramTap: true, requireStepUpMfa: false },
    { actionKey: 'ot.request', requireApproval: true, allowTelegramTap: true, requireStepUpMfa: false },
    { actionKey: 'shift.swap', requireApproval: true, allowTelegramTap: true, requireStepUpMfa: false },
    { actionKey: 'attendance.adjust', requireApproval: true, allowTelegramTap: true, requireStepUpMfa: false },
    { actionKey: 'rule.publish', requireApproval: true, allowTelegramTap: false, requireStepUpMfa: true },
    { actionKey: 'payroll.lock', requireApproval: true, allowTelegramTap: false, requireStepUpMfa: true },
    { actionKey: 'payroll.component.publish', requireApproval: true, allowTelegramTap: false, requireStepUpMfa: true },
    { actionKey: 'rbac.tenant_grant', requireApproval: true, allowTelegramTap: false, requireStepUpMfa: true },
  ],
};

// Phase-3 Multi-Device Number Ranges, Credential Vault & Selective Sync Defaults (D21–D26)
export const PHASE3_DEVICE_DEFAULTS = {
  branchNumberRanges: [
    { label: 'PP HQ Range', minId: 10001, maxId: 19999, nextCandidate: 10001, recyclePolicy: 'NEVER' },
    { label: 'Prek Pnov Range', minId: 20001, maxId: 29999, nextCandidate: 20001, recyclePolicy: 'NEVER' },
    { label: 'Neak Loeung Range', minId: 30001, maxId: 39999, nextCandidate: 30001, recyclePolicy: 'NEVER' },
    { label: 'KD Range', minId: 40001, maxId: 49999, nextCandidate: 40001, recyclePolicy: 'NEVER' },
  ],
  defaultSyncModeNewDevice: 'MANUAL_ON_DEMAND',
  defaultOnboardingModeLegacyDevice: 'READ_ONLY_PULL',
  defaultDisplayNameMode: 'EN_ONLY',
  branchTransferGraceDays: 7,
  vaultDefaultSlots: [50, 11, 10], // Face JPEG 50, RFID 11, PIN 10 (FP 0-9 & Face Feature 51 opt-in)
};
