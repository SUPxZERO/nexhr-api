/**
 * Real PostgreSQL RLS Isolation, WORM Immutability & SECURITY DEFINER Integration Tests
 *
 * Connects strictly as the restricted runtime role `nexhr_app` (`DATABASE_URL`,
 * `NOSUPERUSER NOBYPASSRLS`) and verifies:
 *   1. Missing `app.current_tenant_id` -> 0 rows on `employees`, `branches`, `payslips`
 *   2. `jl-enterprise` tenant context -> 30 JL employees, 0 KD rows
 *   3. `kd-enterprise` tenant context -> 1 KD employee (`KD-001`), 0 JL rows
 *   4. `UPDATE` / `DELETE` on `worm_audit_logs` throws DB immutability error
 *   5. `list_user_memberships(uuid)` returns 2 memberships for `owner@jl-enterprise.kh`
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

describe('PostgreSQL FORCE RLS isolation, WORM audit & membership lookup (as nexhr_app)', () => {
  const prisma = new PrismaClient({
    datasources: { db: { url: APP_DB_URL } },
  });

  let jlTenantId: string;
  let tsTenantId: string;
  let kdTenantId: string;
  let ownerUserId: string;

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

    const owner = await prisma.userAccount.findUnique({
      where: { email: 'owner@jl-enterprise.kh' },
      select: { userId: true },
    });
    expect(owner?.userId).toBeTruthy();
    ownerUserId = owner!.userId;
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

  it('blocks UPDATE and DELETE on worm_audit_logs via DB immutability trigger', async () => {
    const sampleAudit = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_tenant_id', ${jlTenantId}, true)`;
      return tx.wormAuditLog.findFirst({ select: { auditId: true, action: true } });
    });
    expect(sampleAudit?.auditId).toBeTruthy();

    await expect(
      prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT set_config('app.current_tenant_id', ${jlTenantId}, true)`;
        await tx.$executeRaw`
          UPDATE worm_audit_logs
             SET action = 'TAMPERED_ACTION'
           WHERE audit_id = ${sampleAudit!.auditId}::uuid
        `;
      }),
    ).rejects.toThrow(/WORM violation|UPDATE and DELETE|42501/i);

    await expect(
      prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT set_config('app.current_tenant_id', ${jlTenantId}, true)`;
        await tx.$executeRaw`
          DELETE FROM worm_audit_logs
           WHERE audit_id = ${sampleAudit!.auditId}::uuid
        `;
      }),
    ).rejects.toThrow(/WORM violation|UPDATE and DELETE|42501/i);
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
