-- =============================================================================
-- NEXHR Migration 0004: Deep Hardening — Additive Auth/ATS Columns, Composite &
--                       Tenant FKs, Leading FK Indexes, Contract GiST Exclusion,
--                       PayrollCycle LOCKED/PAID Trigger Fix & Role Hardening
-- Additive migration — strictly preserves 69 physical tables and 40 enums.
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- 1. Additive Columns on user_accounts, user_sessions & candidate_applications
-- -----------------------------------------------------------------------------
ALTER TABLE "user_accounts"
  ADD COLUMN IF NOT EXISTS "failed_login_attempts" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "locked_until" TIMESTAMPTZ(6);

ALTER TABLE "user_sessions"
  ADD COLUMN IF NOT EXISTS "family_id" UUID;

ALTER TABLE "candidate_applications"
  ADD COLUMN IF NOT EXISTS "knockout_passed" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS "converted_employee_id" UUID;

-- -----------------------------------------------------------------------------
-- 2. Unique Constraints & Missing Leading FK / Partial Indexes
-- -----------------------------------------------------------------------------
CREATE UNIQUE INDEX IF NOT EXISTS "candidate_applications_converted_employee_id_key"
  ON "candidate_applications"("converted_employee_id");

CREATE UNIQUE INDEX IF NOT EXISTS "payslips_tenant_id_cycle_id_employee_id_key"
  ON "payslips"("tenant_id", "cycle_id", "employee_id");

CREATE INDEX IF NOT EXISTS "user_sessions_family_id_idx"
  ON "user_sessions"("family_id");

CREATE INDEX IF NOT EXISTS "employees_user_id_idx"
  ON "employees"("user_id");

CREATE INDEX IF NOT EXISTS "worm_audit_logs_actor_user_id_idx"
  ON "worm_audit_logs"("actor_user_id");

CREATE INDEX IF NOT EXISTS "approval_workflow_instances_approver_id_idx"
  ON "approval_workflow_instances"("approver_id");

CREATE INDEX IF NOT EXISTS "staff_advance_deductions_advance_id_idx"
  ON "staff_advance_deductions"("advance_id");

CREATE INDEX IF NOT EXISTS "attendance_punches_device_id_idx"
  ON "attendance_punches"("device_id");

CREATE INDEX IF NOT EXISTS "web_push_subscriptions_user_id_idx"
  ON "web_push_subscriptions"("user_id");

-- (tenant_id, snapshot_id) composite indexes on all child tables referencing snapshot_id
CREATE INDEX IF NOT EXISTS "policy_overrides_tenant_id_snapshot_id_idx"
  ON "policy_overrides"("tenant_id", "snapshot_id");

CREATE INDEX IF NOT EXISTS "approval_workflow_instances_tenant_id_snapshot_id_idx"
  ON "approval_workflow_instances"("tenant_id", "snapshot_id");

CREATE INDEX IF NOT EXISTS "payroll_cycles_tenant_id_snapshot_id_idx"
  ON "payroll_cycles"("tenant_id", "snapshot_id");

CREATE INDEX IF NOT EXISTS "job_requisitions_tenant_id_snapshot_id_idx"
  ON "job_requisitions"("tenant_id", "snapshot_id");

CREATE INDEX IF NOT EXISTS "rule_execution_traces_tenant_id_snapshot_id_idx"
  ON "rule_execution_traces"("tenant_id", "snapshot_id");

CREATE INDEX IF NOT EXISTS "worm_audit_logs_tenant_id_snapshot_id_idx"
  ON "worm_audit_logs"("tenant_id", "snapshot_id");

-- Partial outbox index for worker FOR UPDATE SKIP LOCKED polling
CREATE INDEX IF NOT EXISTS "idx_telegram_outbox_pending"
  ON "telegram_outbox" ("tenant_id", "next_attempt_at", "created_at")
  WHERE status = 'PENDING';

-- -----------------------------------------------------------------------------
-- 3. Foreign Keys: CandidateApplication->Employee, PayslipLineItem->Payslip,
--    and Tenant FKs across Operational Tables Op16..Op47
-- -----------------------------------------------------------------------------
DO $$
DECLARE
  rec RECORD;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'candidate_applications_converted_employee_id_fkey'
  ) THEN
    ALTER TABLE "candidate_applications"
      ADD CONSTRAINT "candidate_applications_converted_employee_id_fkey"
      FOREIGN KEY ("converted_employee_id")
      REFERENCES "employees"("employee_id")
      ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'payslip_line_items_cycle_id_payslip_seq_fkey'
  ) THEN
    ALTER TABLE "payslip_line_items"
      ADD CONSTRAINT "payslip_line_items_cycle_id_payslip_seq_fkey"
      FOREIGN KEY ("cycle_id", "payslip_seq")
      REFERENCES "payslips"("cycle_id", "payslip_seq")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;

  FOR rec IN
    SELECT * FROM (VALUES
      ('biometric_raw_logs',             'RESTRICT'),
      ('device_command_queue',           'CASCADE'),
      ('employee_device_enrollments',    'CASCADE'),
      ('duty_instances',                 'CASCADE'),
      ('daily_attendance_summaries',     'RESTRICT'),
      ('attendance_adjustments',         'RESTRICT'),
      ('attendance_exceptions',          'CASCADE'),
      ('pay_groups',                     'CASCADE'),
      ('countable_metric_definitions',   'CASCADE'),
      ('employee_metric_entries',        'CASCADE'),
      ('payroll_component_definitions',  'CASCADE'),
      ('contract_component_assignments', 'CASCADE'),
      ('payslip_line_items',             'RESTRICT'),
      ('payroll_adjustments',            'RESTRICT'),
      ('deduction_carry_forwards',       'RESTRICT'),
      ('statutory_parameter_tables',     'CASCADE'),
      ('gl_account_mappings',            'CASCADE'),
      ('gl_export_batches',              'RESTRICT'),
      ('custom_field_definitions',       'CASCADE'),
      ('change_requests',                'RESTRICT'),
      ('approval_policies',              'CASCADE'),
      ('approval_stages',                'CASCADE'),
      ('approval_delegations',           'CASCADE'),
      ('approval_action_logs',           'RESTRICT'),
      ('device_number_ranges',           'CASCADE'),
      ('enroll_id_ledger',               'RESTRICT'),
      ('employee_biometric_credentials', 'CASCADE'),
      ('device_sync_groups',             'CASCADE'),
      ('device_sync_group_devices',      'CASCADE'),
      ('device_sync_rules',              'CASCADE'),
      ('device_sync_jobs',               'CASCADE'),
      ('device_user_inventory',          'CASCADE')
    ) AS t(tbl_name, del_rule)
  LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_constraint WHERE conname = rec.tbl_name || '_tenant_id_fkey'
    ) THEN
      EXECUTE format(
        'ALTER TABLE %I ADD CONSTRAINT %I FOREIGN KEY ("tenant_id") REFERENCES "tenants"("tenant_id") ON DELETE %s ON UPDATE CASCADE;',
        rec.tbl_name,
        rec.tbl_name || '_tenant_id_fkey',
        rec.del_rule
      );
    END IF;
  END LOOP;
END
$$;

-- -----------------------------------------------------------------------------
-- 4. LeaveRequest CHECK & Non-Overlapping RUNNING EmploymentContract GiST Guard
-- -----------------------------------------------------------------------------
ALTER TABLE "leave_requests"
  DROP CONSTRAINT IF EXISTS "chk_leave_requests_dates_and_days";

ALTER TABLE "leave_requests"
  ADD CONSTRAINT "chk_leave_requests_dates_and_days"
  CHECK (end_date >= start_date AND total_days > 0);

ALTER TABLE "employment_contracts"
  DROP CONSTRAINT IF EXISTS "exclude_overlapping_running_contracts";

ALTER TABLE "employment_contracts"
  ADD CONSTRAINT "exclude_overlapping_running_contracts"
  EXCLUDE USING gist (
    tenant_id WITH =,
    employee_id WITH =,
    daterange(valid_from, COALESCE(valid_to, '9999-12-31'::date), '[]') WITH &&
  )
  WHERE (status = 'RUNNING');

-- -----------------------------------------------------------------------------
-- 5. Fix PayrollCycle Immutability Trigger (Allow GL Export Batch ID & -> PAID)
--    - OLD.cycle_status = 'PAID': block ALL UPDATE and DELETE mutations.
--    - OLD.cycle_status = 'LOCKED': block DELETE; allow UPDATE ONLY when
--      NEW.cycle_status IN ('LOCKED', 'PAID') and all columns other than
--      cycle_status, gl_export_batch_id, and updated_at are unchanged.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION prevent_locked_payroll_cycle_mutation()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.cycle_status = 'PAID' THEN
    RAISE EXCEPTION 'Cannot % PAID PayrollCycle % (create PayrollAdjustment in a future cycle)', TG_OP, OLD.cycle_id
      USING ERRCODE = '42501';
  END IF;

  IF OLD.cycle_status = 'LOCKED' THEN
    IF TG_OP = 'DELETE' THEN
      RAISE EXCEPTION 'Cannot DELETE LOCKED PayrollCycle % (create PayrollAdjustment in a future cycle)', OLD.cycle_id
        USING ERRCODE = '42501';
    END IF;

    IF NEW.cycle_status IS NULL OR NEW.cycle_status NOT IN ('LOCKED', 'PAID') THEN
      RAISE EXCEPTION 'Cannot transition LOCKED PayrollCycle % to status % (only LOCKED or PAID allowed)', OLD.cycle_id, NEW.cycle_status
        USING ERRCODE = '42501';
    END IF;

    IF NOT (
      (to_jsonb(NEW) - 'cycle_status' - 'gl_export_batch_id' - 'updated_at')
      =
      (to_jsonb(OLD) - 'cycle_status' - 'gl_export_batch_id' - 'updated_at')
    ) THEN
      RAISE EXCEPTION 'Cannot UPDATE LOCKED PayrollCycle % columns other than cycle_status, gl_export_batch_id, and updated_at (create PayrollAdjustment in a future cycle)', OLD.cycle_id
        USING ERRCODE = '42501';
    END IF;

    RETURN NEW;
  END IF;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_payroll_cycle_immutable ON payroll_cycles;
CREATE TRIGGER trg_payroll_cycle_immutable
  BEFORE UPDATE OR DELETE ON payroll_cycles
  FOR EACH ROW EXECUTE FUNCTION prevent_locked_payroll_cycle_mutation();

-- -----------------------------------------------------------------------------
-- 6. Role Least-Privilege Hardening (nexhr_migrator + nexhr_app Revocations)
-- -----------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'nexhr_migrator') THEN
    BEGIN
      CREATE ROLE nexhr_migrator NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOREPLICATION;
    EXCEPTION
      WHEN insufficient_privilege THEN
        RAISE NOTICE 'Skipping CREATE ROLE nexhr_migrator (current migration user lacks CREATEROLE)';
    END;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'nexhr_migrator') THEN
    GRANT USAGE, CREATE ON SCHEMA public TO nexhr_migrator;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'nexhr_app') THEN
    GRANT USAGE ON SCHEMA public TO nexhr_app;
    GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO nexhr_app;
    GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO nexhr_app;

    IF to_regclass('public._prisma_migrations') IS NOT NULL THEN
      REVOKE INSERT, UPDATE, DELETE ON TABLE public._prisma_migrations FROM nexhr_app;
    END IF;

    REVOKE DELETE ON TABLE public.worm_audit_logs, public.biometric_raw_logs FROM nexhr_app;

    GRANT EXECUTE ON FUNCTION public.list_user_memberships(UUID) TO nexhr_app;
    GRANT EXECUTE ON FUNCTION public.resolve_biometric_device_tenant(TEXT) TO nexhr_app;
    GRANT EXECUTE ON FUNCTION public.allocate_branch_enroll_id(UUID, UUID, UUID, UUID[]) TO nexhr_app;
    GRANT EXECUTE ON FUNCTION public.verify_worm_audit_chain(UUID) TO nexhr_app;
  END IF;
END
$$;

COMMIT;
