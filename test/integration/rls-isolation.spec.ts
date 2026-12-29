/**
 * Real PostgreSQL RLS Isolation, Composite FK Hardening, WORM Immutability,
 * Least-Privilege Grants & SECURITY DEFINER Integration Tests
 *
 * Connects strictly as the restricted runtime role `nexhr_app` (`DATABASE_URL`,
 * `NOSUPERUSER NOBYPASSRLS`) and verifies:
 *   1. Role attributes: `nexhr_app` is non-superuser and `NOBYPASSRLS`
 *   2. Missing `app.current_tenant_id` -> 0 rows on `employees`, `branches`, `payslips`
 *   3. `jl-enterprise` tenant context -> 30 JL employees, 0 KD rows
 *   4. `kd-enterprise` tenant context -> 1 KD employee (`KD-001`), 0 JL rows
 *   5. Schema-wide RLS invariant: 100% of tenant-scoped tables have ENABLE + FORCE RLS + USING + WITH CHECK
 *   6. RLS bypass (`SET LOCAL row_security = off`) and cross-tenant INSERT (`WITH CHECK`) rejected (`42501`)
 *   7. WORM `worm_audit_logs`, `approval_action_logs`, `biometric_raw_logs` immutability + chain verification
 *   8. Least-privilege revocations: `_prisma_migrations` completely inaccessible, `spatial_ref_sys` read-only
 *   9. Adversarial cross-tenant FK injection on Wave 1 (`0008`) composite FKs rejected with SQLSTATE `23503`
 *  10. `list_user_memberships(uuid)` returns 2 memberships for `owner@jl-enterprise.kh`
 */
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrismaClient } from '@prisma/client';

function loadDotEnvIfNeeded(): void {
  const envPath = resolve(__dirname, '../../.env');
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

loadDotEnvIfNeeded();

const APP_DB_URL = process.env.DATABASE_URL;
if (!APP_DB_URL) {
  throw new Error('DATABASE_URL (nexhr_app role) is required for RLS isolation tests.');
}

interface PrismaRawError {
  code?: string;
  message?: string;
  meta?: {
    code?: string;
    message?: string;
  };
}

async function expectPgError(
  action: () => Promise<unknown>,
  expectedSqlState: string,
  expectedText?: RegExp | string,
): Promise<void> {
  let caught: unknown = null;
  try {
    await action();
  } catch (err) {
    caught = err;
  }

  expect(caught, `Expected PostgreSQL SQLSTATE ${expectedSqlState} but query succeeded`).not.toBeNull();
  const errObj = caught as PrismaRawError;
  const pgCode = errObj.meta?.code ?? '';
  const combinedMessage = `${errObj.meta?.message ?? ''} ${errObj.message ?? String(caught)}`;

  expect(
    pgCode === expectedSqlState || combinedMessage.includes(expectedSqlState),
    `Expected SQLSTATE ${expectedSqlState}, got code="${pgCode}" message="${combinedMessage}"`,
  ).toBe(true);

  if (expectedText instanceof RegExp) {
    expect(combinedMessage).toMatch(expectedText);
  } else if (typeof expectedText === 'string') {
    expect(combinedMessage).toContain(expectedText);
  }
}

describe('PostgreSQL FORCE RLS isolation, composite FKs, WORM audit & least-privilege (as nexhr_app)', () => {
  const prisma = new PrismaClient({
    datasources: { db: { url: APP_DB_URL } },
  });

  let jlTenantId: string;
  let tsTenantId: string;
  let kdTenantId: string;
  let ownerUserId: string;
  let kdAdminUserId: string;

  // Real seeded JL entity UUIDs used for cross-tenant FK injection attacks from KD context
  let jlEmployeeId: string;
  let jlBranchId: string;
  let jlDeviceId: string;
  let jlContractId: string;
  let jlCycleId: string;
  let jlPayGroupId: string;
  let jlPolicyId: string;
  let jlWorkflowId: string;
  let jlMetricDefId: string;
  let jlSummaryId: string;

  // Real seeded KD entity UUIDs used as valid local siblings in cross-tenant injection tests
  let kdEmployeeId: string;
  let kdBranchId: string;
  let kdDeptId: string;
  let kdSnapshotId: string;

  beforeAll(async () => {
    const tenants = await prisma.tenant.findMany({
      where: { domainSlug: { in: ['jl-enterprise', 'thea-sreyneath', 'kd-enterprise'] } },
      select: { tenantId: true, domainSlug: true },
    });
    const bySlug = new Map(tenants.map((t) => [t.domainSlug, t.tenantId]));
    jlTenantId = bySlug.get('jl-enterprise') ?? '';
    tsTenantId = bySlug.get('thea-sreyneath') ?? '';
    kdTenantId = bySlug.get('kd-enterprise') ?? '';

    expect(jlTenantId).toBeTruthy();
    expect(tsTenantId).toBeTruthy();
    expect(kdTenantId).toBeTruthy();

    const [owner, kdAdmin] = await Promise.all([
      prisma.userAccount.findUnique({
        where: { email: 'owner@jl-enterprise.kh' },
        select: { userId: true },
      }),
      prisma.userAccount.findUnique({
        where: { email: 'admin@kd-enterprise.kh' },
        select: { userId: true },
      }),
    ]);
    expect(owner?.userId).toBeTruthy();
    expect(kdAdmin?.userId).toBeTruthy();
    ownerUserId = owner!.userId;
    kdAdminUserId = kdAdmin!.userId;

    // Harvest real seeded JL UUIDs under JL tenant context
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_tenant_id', ${jlTenantId}, true)`;
      const [emp, branch, dev, contract, cycle, payGroup, policy, workflow, metricDef, summary] =
        await Promise.all([
          tx.employee.findFirstOrThrow({ select: { employeeId: true } }),
          tx.branch.findFirstOrThrow({ select: { branchId: true } }),
          tx.biometricDevice.findFirstOrThrow({ select: { deviceId: true } }),
          tx.employmentContract.findFirstOrThrow({ select: { contractId: true } }),
          tx.payrollCycle.findFirstOrThrow({ select: { cycleId: true } }),
          tx.payGroup.findFirstOrThrow({ select: { payGroupId: true } }),
          tx.approvalPolicy.findFirstOrThrow({ select: { policyId: true } }),
          tx.approvalWorkflowInstance.findFirstOrThrow({ select: { workflowId: true } }),
          tx.countableMetricDefinition.findFirstOrThrow({ select: { metricDefId: true } }),
          tx.dailyAttendanceSummary.findFirstOrThrow({ select: { summaryId: true } }),
        ]);

      jlEmployeeId = emp.employeeId;
      jlBranchId = branch.branchId;
      jlDeviceId = dev.deviceId;
      jlContractId = contract.contractId;
      jlCycleId = cycle.cycleId;
      jlPayGroupId = payGroup.payGroupId;
      jlPolicyId = policy.policyId;
      jlWorkflowId = workflow.workflowId;
      jlMetricDefId = metricDef.metricDefId;
      jlSummaryId = summary.summaryId;
    });

    // Harvest real seeded KD UUIDs under KD tenant context
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_tenant_id', ${kdTenantId}, true)`;
      const [emp, branch, dept, snap] = await Promise.all([
        tx.employee.findFirstOrThrow({ select: { employeeId: true } }),
        tx.branch.findFirstOrThrow({ select: { branchId: true } }),
        tx.department.findFirstOrThrow({ select: { departmentId: true } }),
        tx.knowledgeRuleSnapshot.findFirstOrThrow({ select: { snapshotId: true } }),
      ]);

      kdEmployeeId = emp.employeeId;
      kdBranchId = branch.branchId;
      kdDeptId = dept.departmentId;
      kdSnapshotId = snap.snapshotId;
    });
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it('connects strictly as non-superuser, NOBYPASSRLS role (nexhr_app)', async () => {
    const rows = await prisma.$queryRaw<
      Array<{ current_user: string; rolsuper: boolean; rolbypassrls: boolean }>
    >`
      SELECT current_user, r.rolsuper, r.rolbypassrls
        FROM pg_roles r
       WHERE r.rolname = current_user
    `;
    expect(rows).toHaveLength(1);
    expect(rows[0].current_user).toBe('nexhr_app');
    expect(rows[0].rolsuper).toBe(false);
    expect(rows[0].rolbypassrls).toBe(false);
  });

  it('enforces ENABLE + FORCE ROW LEVEL SECURITY with USING and WITH CHECK on 100% of tenant-scoped tables', async () => {
    const rows = await prisma.$queryRaw<
      Array<{
        table_name: string;
        rls_enabled: boolean;
        rls_forced: boolean;
        policy_count: bigint;
        has_using: boolean | null;
        has_with_check: boolean | null;
      }>
    >`
      SELECT c.relname AS table_name,
             c.relrowsecurity AS rls_enabled,
             c.relforcerowsecurity AS rls_forced,
             COUNT(p.polname) AS policy_count,
             bool_and(p.polqual IS NOT NULL) AS has_using,
             bool_and(p.polwithcheck IS NOT NULL) AS has_with_check
        FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
        JOIN information_schema.columns col
          ON col.table_schema = n.nspname
         AND col.table_name = c.relname
         AND col.column_name = 'tenant_id'
        LEFT JOIN pg_policy p ON p.polrelid = c.oid
       WHERE n.nspname = 'public'
         AND c.relkind = 'r'
         AND c.relname <> 'tenants'
       GROUP BY c.relname, c.relrowsecurity, c.relforcerowsecurity
       ORDER BY c.relname
    `;

    expect(rows.length).toBeGreaterThanOrEqual(66);
    const unprotected = rows.filter(
      (r) =>
        !r.rls_enabled ||
        !r.rls_forced ||
        Number(r.policy_count) < 1 ||
        r.has_using !== true ||
        r.has_with_check !== true,
    );
    expect(unprotected).toEqual([]);
  });

  it('returns 0 rows from employees, branches, and payslips when app.current_tenant_id is unset', async () => {
    const [employees, branches, payslips] = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_tenant_id', '', true)`;
      return Promise.all([
        tx.employee.findMany({ select: { employeeId: true } }),
        tx.branch.findMany({ select: { branchId: true } }),
        tx.payslip.findMany({ select: { cycleId: true } }),
      ]);
    });

    expect(employees).toHaveLength(0);
    expect(branches).toHaveLength(0);
    expect(payslips).toHaveLength(0);
  });

  it('scopes jl-enterprise context to exactly 30 JL employees and 0 KD rows', async () => {
    const employees = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_tenant_id', ${jlTenantId}, true)`;
      return tx.employee.findMany({
        select: { employeeCode: true, tenantId: true },
        orderBy: { employeeCode: 'asc' },
      });
    });

    expect(employees).toHaveLength(30);
    expect(employees.every((e) => e.tenantId === jlTenantId)).toBe(true);
    expect(employees.some((e) => e.employeeCode.startsWith('KD-'))).toBe(false);
    expect(employees[0].employeeCode).toBe('JL-001');
    expect(employees[29].employeeCode).toBe('JL-030');
  });

  it('scopes kd-enterprise context to exactly 1 KD employee (KD-001) and 0 JL rows', async () => {
    const employees = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_tenant_id', ${kdTenantId}, true)`;
      return tx.employee.findMany({
        select: { employeeCode: true, tenantId: true },
      });
    });

    expect(employees).toHaveLength(1);
    expect(employees[0].employeeCode).toBe('KD-001');
    expect(employees[0].tenantId).toBe(kdTenantId);
    expect(employees.some((e) => e.employeeCode.startsWith('JL-'))).toBe(false);
  });

  it('prevents nexhr_app from bypassing RLS via SET LOCAL row_security = off or cross-tenant INSERT', async () => {
    // 1. Attempting SET LOCAL row_security = off must raise 42501 when querying RLS-protected table
    await expectPgError(
      () =>
        prisma.$transaction(async (tx) => {
          await tx.$executeRaw`SELECT set_config('app.current_tenant_id', ${kdTenantId}, true)`;
          await tx.$executeRaw`SET LOCAL row_security = off`;
          return tx.$queryRaw`SELECT count(*) FROM employees`;
        }),
      '42501',
      /row-level security policy/i,
    );

    // 2. Cross-tenant INSERT with mismatched tenant_id must fail WITH CHECK policy (42501)
    await expectPgError(
      () =>
        prisma.$transaction(async (tx) => {
          await tx.$executeRaw`SELECT set_config('app.current_tenant_id', ${kdTenantId}, true)`;
          await tx.$executeRaw`
            INSERT INTO branches (tenant_id, branch_name, is_pilot, radius_meters, updated_at)
            VALUES (${jlTenantId}::uuid, 'ROGUE_CROSS_TENANT_BRANCH', false, 150, now())
          `;
        }),
      '42501',
      /row-level security policy/i,
    );
  });

  it('blocks UPDATE, DELETE, and TRUNCATE on worm_audit_logs and verifies intact WORM SHA-256 chain', async () => {
    const sampleAudit = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_tenant_id', ${jlTenantId}, true)`;
      return tx.wormAuditLog.findFirst({ select: { auditId: true, action: true } });
    });
    expect(sampleAudit?.auditId).toBeTruthy();

    await expectPgError(
      () =>
        prisma.$transaction(async (tx) => {
          await tx.$executeRaw`SELECT set_config('app.current_tenant_id', ${jlTenantId}, true)`;
          await tx.$executeRaw`
            UPDATE worm_audit_logs
               SET action = 'TAMPERED_ACTION'
             WHERE audit_id = ${sampleAudit!.auditId}::uuid
          `;
        }),
      '42501',
      /permission denied|WORM violation|UPDATE and DELETE/i,
    );

    await expectPgError(
      () =>
        prisma.$transaction(async (tx) => {
          await tx.$executeRaw`SELECT set_config('app.current_tenant_id', ${jlTenantId}, true)`;
          await tx.$executeRaw`
            DELETE FROM worm_audit_logs
             WHERE audit_id = ${sampleAudit!.auditId}::uuid
          `;
        }),
      '42501',
      /permission denied|WORM violation|UPDATE and DELETE/i,
    );

    await expectPgError(
      () =>
        prisma.$transaction(async (tx) => {
          await tx.$executeRaw`SELECT set_config('app.current_tenant_id', ${jlTenantId}, true)`;
          await tx.$executeRaw`TRUNCATE TABLE worm_audit_logs`;
        }),
      '42501',
      /permission denied/i,
    );

    const chainCheck = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_tenant_id', ${jlTenantId}, true)`;
      return tx.$queryRaw<
        Array<{ is_valid: boolean; total_rows: bigint; broken_audit_id: string | null; reason: string }>
      >`SELECT * FROM verify_worm_audit_chain(${jlTenantId}::uuid)`;
    });
    expect(chainCheck).toHaveLength(1);
    expect(chainCheck[0].is_valid).toBe(true);
    expect(Number(chainCheck[0].total_rows)).toBeGreaterThanOrEqual(16);
    expect(chainCheck[0].broken_audit_id).toBeNull();
  });

  it('enforces least-privilege revocations on _prisma_migrations, approval_action_logs, biometric_raw_logs, and spatial_ref_sys', async () => {
    // _prisma_migrations: SELECT and DELETE both denied
    await expectPgError(
      () => prisma.$queryRaw`SELECT migration_name FROM _prisma_migrations LIMIT 1`,
      '42501',
      /permission denied for table _prisma_migrations/i,
    );
    await expectPgError(
      () => prisma.$executeRaw`DELETE FROM _prisma_migrations`,
      '42501',
      /permission denied for table _prisma_migrations/i,
    );

    // approval_action_logs: append-only (UPDATE & DELETE denied)
    await expectPgError(
      () =>
        prisma.$transaction(async (tx) => {
          await tx.$executeRaw`SELECT set_config('app.current_tenant_id', ${jlTenantId}, true)`;
          await tx.$executeRaw`UPDATE approval_action_logs SET comment = 'TAMPERED'`;
        }),
      '42501',
      /permission denied|Immutability violation/i,
    );
    await expectPgError(
      () =>
        prisma.$transaction(async (tx) => {
          await tx.$executeRaw`SELECT set_config('app.current_tenant_id', ${jlTenantId}, true)`;
          await tx.$executeRaw`DELETE FROM approval_action_logs`;
        }),
      '42501',
      /permission denied|Immutability violation/i,
    );

    // biometric_raw_logs: DELETE denied
    await expectPgError(
      () =>
        prisma.$transaction(async (tx) => {
          await tx.$executeRaw`SELECT set_config('app.current_tenant_id', ${jlTenantId}, true)`;
          await tx.$executeRaw`DELETE FROM biometric_raw_logs`;
        }),
      '42501',
      /permission denied|Cannot DELETE immutable/i,
    );

    // spatial_ref_sys: SELECT works for PostGIS, but DELETE/INSERT denied
    const sridRows = await prisma.$queryRaw<Array<{ cnt: bigint }>>`
      SELECT count(*) AS cnt FROM spatial_ref_sys WHERE srid = 4326
    `;
    expect(Number(sridRows[0].cnt)).toBe(1);

    await expectPgError(
      () => prisma.$executeRaw`DELETE FROM spatial_ref_sys WHERE srid = 99999999`,
      '42501',
      /permission denied for table spatial_ref_sys/i,
    );
  });

  it('rejects cross-tenant FK injection on Wave 1 (0008) composite FKs with SQLSTATE 23503', async () => {
    const runInKdTx = async (
      fn: (tx: Parameters<Parameters<PrismaClient['$transaction']>[0]>[0]) => Promise<unknown>,
    ): Promise<void> => {
      await prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT set_config('app.current_tenant_id', ${kdTenantId}, true)`;
        await fn(tx);
      });
    };

    // 1. employees -> pay_groups (tenant_id, pay_group_id)
    await expectPgError(
      () =>
        runInKdTx((tx) =>
          tx.$executeRaw`
            INSERT INTO employees (
              tenant_id, branch_id, department_id, pay_group_id, employee_code,
              full_name_en, full_name_kh, hire_date, updated_at
            )
            VALUES (
              ${kdTenantId}::uuid, ${kdBranchId}::uuid, ${kdDeptId}::uuid, ${jlPayGroupId}::uuid,
              'KD-FK-TEST-01', 'Cross Tenant', 'សាកល្បង', DATE '2026-01-01', now()
            )
          `,
        ),
      '23503',
      'employees_tenant_id_pay_group_id_fkey',
    );

    // 2. device_number_ranges -> branches (tenant_id, branch_id)
    await expectPgError(
      () =>
        runInKdTx((tx) =>
          tx.$executeRaw`
            INSERT INTO device_number_ranges (
              tenant_id, scope, branch_id, label, min_id, max_id, next_candidate
            )
            VALUES (
              ${kdTenantId}::uuid, 'BRANCH', ${jlBranchId}::uuid, 'Cross-Tenant Range', 50001, 59999, 50001
            )
          `,
        ),
      '23503',
      'device_number_ranges_tenant_id_branch_id_fkey',
    );

    // 3. device_number_ranges -> biometric_devices (tenant_id, device_id)
    await expectPgError(
      () =>
        runInKdTx((tx) =>
          tx.$executeRaw`
            INSERT INTO device_number_ranges (
              tenant_id, scope, device_id, label, min_id, max_id, next_candidate
            )
            VALUES (
              ${kdTenantId}::uuid, 'DEVICE', ${jlDeviceId}::uuid, 'Cross-Tenant Device Range', 60001, 69999, 60001
            )
          `,
        ),
      '23503',
      'device_number_ranges_tenant_id_device_id_fkey',
    );

    // 4. daily_attendance_summaries -> employees (tenant_id, employee_id)
    await expectPgError(
      () =>
        runInKdTx((tx) =>
          tx.$executeRaw`
            INSERT INTO daily_attendance_summaries (
              tenant_id, employee_id, work_date, attendance_mode
            )
            VALUES (
              ${kdTenantId}::uuid, ${jlEmployeeId}::uuid, DATE '2026-12-15', 'FIXED_SHIFT'
            )
          `,
        ),
      '23503',
      'daily_attendance_summaries_tenant_id_employee_id_fkey',
    );

    // 5. attendance_adjustments -> employees (tenant_id, employee_id)
    await expectPgError(
      () =>
        runInKdTx((tx) =>
          tx.$executeRaw`
            INSERT INTO attendance_adjustments (
              tenant_id, employee_id, work_date, proposed_json, reason
            )
            VALUES (
              ${kdTenantId}::uuid, ${jlEmployeeId}::uuid, DATE '2026-12-15', '{}'::jsonb, 'Cross-tenant test'
            )
          `,
        ),
      '23503',
      'attendance_adjustments_tenant_id_employee_id_fkey',
    );

    // 6. attendance_adjustments -> daily_attendance_summaries (tenant_id, origin_summary_id)
    await expectPgError(
      () =>
        runInKdTx((tx) =>
          tx.$executeRaw`
            INSERT INTO attendance_adjustments (
              tenant_id, employee_id, work_date, origin_summary_id, proposed_json, reason
            )
            VALUES (
              ${kdTenantId}::uuid, ${kdEmployeeId}::uuid, DATE '2026-12-15', ${jlSummaryId}::uuid, '{}'::jsonb, 'Cross-tenant summary'
            )
          `,
        ),
      '23503',
      'attendance_adjustments_tenant_id_origin_summary_id_fkey',
    );

    // 7. attendance_exceptions -> employees (tenant_id, employee_id)
    await expectPgError(
      () =>
        runInKdTx((tx) =>
          tx.$executeRaw`
            INSERT INTO attendance_exceptions (
              tenant_id, employee_id, work_date, exception_type, details_json
            )
            VALUES (
              ${kdTenantId}::uuid, ${jlEmployeeId}::uuid, DATE '2026-12-15', 'MISSING_CHECK_OUT', '{}'::jsonb
            )
          `,
        ),
      '23503',
      'attendance_exceptions_tenant_id_employee_id_fkey',
    );

    // 8. contract_component_assignments -> employment_contracts (tenant_id, contract_id)
    await expectPgError(
      () =>
        runInKdTx((tx) =>
          tx.$executeRaw`
            INSERT INTO contract_component_assignments (
              tenant_id, contract_id, component_code, rate_or_amount, valid_from
            )
            VALUES (
              ${kdTenantId}::uuid, ${jlContractId}::uuid, 'BONUS', 50, DATE '2026-01-01'
            )
          `,
        ),
      '23503',
      'contract_component_assignments_tenant_id_contract_id_fkey',
    );

    // 9. approval_stages -> approval_policies (tenant_id, policy_id)
    await expectPgError(
      () =>
        runInKdTx((tx) =>
          tx.$executeRaw`
            INSERT INTO approval_stages (
              tenant_id, policy_id, stage_order, approver_type, approver_ref
            )
            VALUES (
              ${kdTenantId}::uuid, ${jlPolicyId}::uuid, 1, 'ROLE', 'OWNER'
            )
          `,
        ),
      '23503',
      'approval_stages_tenant_id_policy_id_fkey',
    );

    // 10. approval_action_logs -> approval_workflow_instances (tenant_id, workflow_id)
    await expectPgError(
      () =>
        runInKdTx((tx) =>
          tx.$executeRaw`
            INSERT INTO approval_action_logs (
              tenant_id, workflow_id, stage_order, actor_user_id, decision
            )
            VALUES (
              ${kdTenantId}::uuid, ${jlWorkflowId}::uuid, 1, ${kdAdminUserId}::uuid, 'APPROVED'
            )
          `,
        ),
      '23503',
      'approval_action_logs_tenant_id_workflow_id_fkey',
    );

    // 11. gl_export_batches -> payroll_cycles (tenant_id, cycle_id)
    await expectPgError(
      () =>
        runInKdTx((tx) =>
          tx.$executeRaw`
            INSERT INTO gl_export_batches (
              tenant_id, cycle_id, batch_code, journal_json
            )
            VALUES (
              ${kdTenantId}::uuid, ${jlCycleId}::uuid, 'GL-CROSS-TENANT-01', '{}'::jsonb
            )
          `,
        ),
      '23503',
      'gl_export_batches_tenant_id_cycle_id_fkey',
    );

    // 12. payroll_adjustments -> payroll_cycles (tenant_id, origin_cycle_id)
    await expectPgError(
      () =>
        runInKdTx((tx) =>
          tx.$executeRaw`
            INSERT INTO payroll_adjustments (
              tenant_id, employee_id, origin_cycle_id, component_code, delta_amount_khr, source_type, diff_json
            )
            VALUES (
              ${kdTenantId}::uuid, ${kdEmployeeId}::uuid, ${jlCycleId}::uuid, 'BASE_SALARY', 10000, 'MANUAL', '{}'::jsonb
            )
          `,
        ),
      '23503',
      'payroll_adjustments_tenant_id_origin_cycle_id_fkey',
    );

    // 13. deduction_carry_forwards -> payroll_cycles (tenant_id, origin_cycle_id)
    await expectPgError(
      () =>
        runInKdTx((tx) =>
          tx.$executeRaw`
            INSERT INTO deduction_carry_forwards (
              tenant_id, employee_id, origin_cycle_id, component_code, amount_khr, remaining_khr
            )
            VALUES (
              ${kdTenantId}::uuid, ${kdEmployeeId}::uuid, ${jlCycleId}::uuid, 'LOAN', 50000, 50000
            )
          `,
        ),
      '23503',
      'deduction_carry_forwards_tenant_id_origin_cycle_id_fkey',
    );

    // 14. employee_metric_entries -> countable_metric_definitions (tenant_id, metric_def_id)
    await expectPgError(
      () =>
        runInKdTx((tx) =>
          tx.$executeRaw`
            INSERT INTO employee_metric_entries (
              tenant_id, employee_id, metric_def_id, metric_date, value, source
            )
            VALUES (
              ${kdTenantId}::uuid, ${kdEmployeeId}::uuid, ${jlMetricDefId}::uuid, DATE '2026-12-15', 1, 'MANUAL_ENTRY'
            )
          `,
        ),
      '23503',
      'employee_metric_entries_tenant_id_metric_def_id_fkey',
    );

    // 15. duty_instances -> employees (tenant_id, employee_id)
    await expectPgError(
      () =>
        runInKdTx((tx) =>
          tx.$executeRaw`
            INSERT INTO duty_instances (
              tenant_id, employee_id, start_at, planned_end_at
            )
            VALUES (
              ${kdTenantId}::uuid, ${jlEmployeeId}::uuid, now(), now() + interval '24 hours'
            )
          `,
        ),
      '23503',
      'duty_instances_tenant_id_employee_id_fkey',
    );

    // 16. employee_biometric_credentials -> employees (tenant_id, employee_id)
    await expectPgError(
      () =>
        runInKdTx((tx) =>
          tx.$executeRaw`
            INSERT INTO employee_biometric_credentials (
              tenant_id, employee_id, credential_type, backup_num, content_sha256
            )
            VALUES (
              ${kdTenantId}::uuid, ${jlEmployeeId}::uuid, 'FP', 0, repeat('a', 64)
            )
          `,
        ),
      '23503',
      'employee_biometric_credentials_tenant_id_employee_id_fkey',
    );

    // 17. enroll_id_ledger -> employees (tenant_id, employee_id)
    await expectPgError(
      () =>
        runInKdTx((tx) =>
          tx.$executeRaw`
            INSERT INTO enroll_id_ledger (
              tenant_id, namespace, enroll_id, employee_id
            )
            VALUES (
              ${kdTenantId}::uuid, 'KD-TEST', 77777, ${jlEmployeeId}::uuid
            )
          `,
        ),
      '23503',
      'enroll_id_ledger_tenant_id_employee_id_fkey',
    );

    // 18. device_sync_rules -> biometric_devices (tenant_id, device_id)
    await expectPgError(
      () =>
        runInKdTx((tx) =>
          tx.$executeRaw`
            INSERT INTO device_sync_rules (
              tenant_id, device_id, scope_type, scope_ref_id
            )
            VALUES (
              ${kdTenantId}::uuid, ${jlDeviceId}::uuid, 'EMPLOYEE', ${kdEmployeeId}
            )
          `,
        ),
      '23503',
      'device_sync_rules_tenant_id_device_id_fkey',
    );

    // 19. payroll_cycles -> pay_groups (tenant_id, pay_group_id)
    await expectPgError(
      () =>
        runInKdTx((tx) =>
          tx.$executeRaw`
            INSERT INTO payroll_cycles (
              tenant_id, pay_group_id, snapshot_id, period_month, cycle_code,
              service_start_date, service_end_date, nbc_usd_khr_rate, preparer_id, updated_at
            )
            VALUES (
              ${kdTenantId}::uuid, ${jlPayGroupId}::uuid, ${kdSnapshotId}::uuid,
              '2027-01', 'FKTEST', DATE '2027-01-01', DATE '2027-01-31', 4050, ${kdAdminUserId}::uuid, now()
            )
          `,
        ),
      '23503',
      'payroll_cycles_tenant_id_pay_group_id_fkey',
    );

    // 20. employee_device_enrollments -> employees (using temporary KD device rolled back on error)
    await expectPgError(
      () =>
        runInKdTx(async (tx) => {
          const tempDev = await tx.biometricDevice.create({
            data: {
              tenantId: kdTenantId,
              branchId: kdBranchId,
              serialNumber: 'SN-KD-TEMP-FK-TEST',
              protocol: 'TIMMY_AIFACE_WS',
            },
            select: { deviceId: true },
          });
          await tx.$executeRaw`
            INSERT INTO employee_device_enrollments (
              tenant_id, employee_id, device_id, enroll_id
            )
            VALUES (
              ${kdTenantId}::uuid, ${jlEmployeeId}::uuid, ${tempDev.deviceId}::uuid, 88888
            )
          `;
        }),
      '23503',
      'employee_device_enrollments_tenant_id_employee_id_fkey',
    );

    // 21. device_sync_group_devices -> biometric_devices (using temporary KD group rolled back on error)
    await expectPgError(
      () =>
        runInKdTx(async (tx) => {
          const tempGroup = await tx.deviceSyncGroup.create({
            data: {
              tenantId: kdTenantId,
              name: 'KD-TEMP-SYNC-GROUP',
            },
            select: { groupId: true },
          });
          await tx.$executeRaw`
            INSERT INTO device_sync_group_devices (
              tenant_id, group_id, device_id
            )
            VALUES (
              ${kdTenantId}::uuid, ${tempGroup.groupId}::uuid, ${jlDeviceId}::uuid
            )
          `;
        }),
      '23503',
      'device_sync_group_devices_tenant_id_device_id_fkey',
    );
  });

  it('returns 2 active memberships for owner@jl-enterprise.kh via list_user_memberships(uuid)', async () => {
    const memberships = await prisma.$queryRaw<
      Array<{
        membership_id: string;
        tenant_id: string;
        company_name: string;
        domain_slug: string;
        is_default: boolean;
        status: string;
      }>
    >`SELECT * FROM list_user_memberships(${ownerUserId}::uuid)`;

    expect(memberships).toHaveLength(2);
    const slugs = memberships.map((m) => m.domain_slug).sort();
    expect(slugs).toEqual(['jl-enterprise', 'thea-sreyneath']);
    expect(memberships.find((m) => m.domain_slug === 'jl-enterprise')?.is_default).toBe(true);
    expect(memberships.every((m) => m.status === 'ACTIVE')).toBe(true);
  });
});
