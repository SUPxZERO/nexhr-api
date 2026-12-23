-- =============================================================================
-- NEXHR Migration 0001: PostgreSQL 16 Extensions, FORCE RLS, GiST, pgvector,
--                       SECURITY DEFINER Lookups & Deterministic WORM SHA-256 Chain
-- Target DB: nexhr_prod (executed via `prisma migrate deploy` over DIRECT_URL)
-- Place after `0000_init/migration.sql` generated from `prisma/schema.prisma`.
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- 1. Required PostgreSQL 16 Extensions
-- -----------------------------------------------------------------------------
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
CREATE EXTENSION IF NOT EXISTS btree_gist;
CREATE EXTENSION IF NOT EXISTS postgis;
CREATE EXTENSION IF NOT EXISTS vector;

-- -----------------------------------------------------------------------------
-- 2. Strict Multi-Tenant Row-Level Security (ENABLE + FORCE ROW LEVEL SECURITY)
--    Global IAM/lookup tables intentionally OMIT FORCE RLS:
--      - tenants, user_accounts, user_sessions, scheduler_leases, web_push_config
--    Pre-tenant lookups on RLS-protected tables use narrowly scoped SECURITY DEFINER
--    helpers defined in Section 7 below.
-- -----------------------------------------------------------------------------
DO $$
DECLARE
  tbl TEXT;
  tenant_tables TEXT[] := ARRAY[
    'branches',
    'departments',
    'roles',
    'role_grants',
    'employees',
    'employment_contracts',
    'shift_schedules',
    'saved_daily_schedules',
    'holiday_calendars',
    'policy_overrides',
    'attendance_punches',
    'leave_requests',
    'approval_workflow_instances',
    'payroll_cycles',
    'payslips',
    'job_requisitions',
    'candidate_applications',
    'knowledge_rule_snapshots',
    'rule_execution_traces',
    'worm_audit_logs',
    'tenant_memberships',
    'user_roles',
    'idempotency_records',
    'biometric_devices',
    'leave_types',
    'leave_balances',
    'staff_advances',
    'staff_advance_deductions',
    'telegram_bot_configs',
    'telegram_outbox',
    'web_push_subscriptions',
    'feature_flags',
    -- Phase-2 Zero-Loophole Physical Operational Tables (Op16..Op39)
    'biometric_raw_logs',
    'device_command_queue',
    'employee_device_enrollments',
    'duty_instances',
    'daily_attendance_summaries',
    'attendance_adjustments',
    'attendance_exceptions',
    'pay_groups',
    'countable_metric_definitions',
    'employee_metric_entries',
    'payroll_component_definitions',
    'contract_component_assignments',
    'payslip_line_items',
    'payroll_adjustments',
    'deduction_carry_forwards',
    'statutory_parameter_tables',
    'gl_account_mappings',
    'gl_export_batches',
    'custom_field_definitions',
    'change_requests',
    'approval_policies',
    'approval_stages',
    'approval_delegations',
    'approval_action_logs'
  ];
BEGIN
  FOREACH tbl IN ARRAY tenant_tables LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY;', tbl);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY;', tbl);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation_policy ON %I;', tbl);
    EXECUTE format(
      'CREATE POLICY tenant_isolation_policy ON %I
         USING (tenant_id::text = current_setting(''app.current_tenant_id'', true))
         WITH CHECK (tenant_id::text = current_setting(''app.current_tenant_id'', true));',
      tbl
    );
  END LOOP;
END
$$;

-- -----------------------------------------------------------------------------
-- 3. Leave Overlap Exclusion Constraint (Timezone-Aware Generated tstzrange)
-- -----------------------------------------------------------------------------
DO $$
BEGIN
  ALTER TABLE leave_requests DROP CONSTRAINT IF EXISTS exclude_overlapping_leave;
  ALTER TABLE leave_requests DROP COLUMN IF EXISTS leave_range;
  ALTER TABLE leave_requests
    ADD COLUMN leave_range tstzrange
    GENERATED ALWAYS AS (tstzrange(start_date, end_date, '[]')) STORED;
END
$$;

ALTER TABLE leave_requests
  ADD CONSTRAINT exclude_overlapping_leave
  EXCLUDE USING gist (
    tenant_id WITH =,
    employee_id WITH =,
    leave_range WITH &&
  )
  WHERE (status IN ('PENDING', 'APPROVED'));

-- -----------------------------------------------------------------------------
-- 4. Statutory, Precision & Four-Eyes SoD CHECK Constraints
-- -----------------------------------------------------------------------------
ALTER TABLE payroll_cycles
  DROP CONSTRAINT IF EXISTS chk_payroll_fx_positive,
  DROP CONSTRAINT IF EXISTS chk_payroll_cycle_days,
  DROP CONSTRAINT IF EXISTS chk_payroll_four_eyes;

ALTER TABLE payroll_cycles
  ADD CONSTRAINT chk_payroll_fx_positive CHECK (nbc_usd_khr_rate > 0),
  ADD CONSTRAINT chk_payroll_cycle_days CHECK (pay_cycle_days BETWEEN 1 AND 366),
  ADD CONSTRAINT chk_payroll_four_eyes CHECK (approver_id IS NULL OR preparer_id <> approver_id);

ALTER TABLE attendance_punches
  DROP CONSTRAINT IF EXISTS chk_attendance_ot_non_negative,
  DROP CONSTRAINT IF EXISTS chk_attendance_night_non_negative;

ALTER TABLE attendance_punches
  ADD CONSTRAINT chk_attendance_ot_non_negative CHECK (overtime_minutes >= 0),
  ADD CONSTRAINT chk_attendance_night_non_negative CHECK (night_minutes_22_05 >= 0);

ALTER TABLE approval_workflow_instances
  DROP CONSTRAINT IF EXISTS chk_approval_four_eyes;

ALTER TABLE approval_workflow_instances
  ADD CONSTRAINT chk_approval_four_eyes CHECK (approver_id IS NULL OR requester_id <> approver_id);

-- Phase-2 numeric enrollid check for TM-AI06F (Decision D13)
ALTER TABLE employees
  DROP CONSTRAINT IF EXISTS chk_employee_device_pin_numeric;

ALTER TABLE employees
  ADD CONSTRAINT chk_employee_device_pin_numeric
  CHECK (device_pin IS NULL OR device_pin ~ '^[0-9]{1,9}$');

-- Phase-2 partial unique preventing duplicate concurrent PENDING approvals (Decision D18/D19)
CREATE UNIQUE INDEX IF NOT EXISTS uq_approval_pending_target
  ON approval_workflow_instances (tenant_id, target_entity_type, target_entity_id)
  WHERE (decision = 'PENDING');

-- Phase-2 non-overlapping effective-date validity constraints
ALTER TABLE policy_overrides
  DROP CONSTRAINT IF EXISTS exclude_overlapping_policy_override;

ALTER TABLE policy_overrides
  ADD CONSTRAINT exclude_overlapping_policy_override
  EXCLUDE USING gist (
    tenant_id WITH =,
    layer_scope WITH =,
    COALESCE(branch_id, '00000000-0000-0000-0000-000000000000'::uuid) WITH =,
    COALESCE(department_id, '00000000-0000-0000-0000-000000000000'::uuid) WITH =,
    COALESCE(employee_id, '00000000-0000-0000-0000-000000000000'::uuid) WITH =,
    tstzrange(valid_from, COALESCE(valid_to, 'infinity'::timestamptz), '[)') WITH &&
  )
  WHERE (status = 'PUBLISHED');

ALTER TABLE knowledge_rule_snapshots
  DROP CONSTRAINT IF EXISTS exclude_overlapping_snapshot_validity;

ALTER TABLE knowledge_rule_snapshots
  ADD CONSTRAINT exclude_overlapping_snapshot_validity
  EXCLUDE USING gist (
    tenant_id WITH =,
    module_key WITH =,
    tstzrange(valid_from, COALESCE(valid_to, 'infinity'::timestamptz), '[)') WITH &&
  )
  WHERE (status = 'PUBLISHED');

ALTER TABLE statutory_parameter_tables
  DROP CONSTRAINT IF EXISTS exclude_overlapping_statutory_params;

ALTER TABLE statutory_parameter_tables
  ADD CONSTRAINT exclude_overlapping_statutory_params
  EXCLUDE USING gist (
    tenant_id WITH =,
    param_key WITH =,
    tstzrange(valid_from, COALESCE(valid_to, 'infinity'::timestamptz), '[)') WITH &&
  )
  WHERE (status = 'PUBLISHED');

-- -----------------------------------------------------------------------------
-- 4B. Phase-2 DB Immutability Triggers (Snapshots, Locked Summaries & Payslips)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION prevent_frozen_snapshot_mutation()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND OLD.status IN ('PUBLISHED', 'SUPERSEDED', 'ROLLED_BACK') THEN
    RAISE EXCEPTION 'Cannot DELETE frozen KnowledgeRuleSnapshot % (status=%)', OLD.snapshot_id, OLD.status
      USING ERRCODE = '42501';
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.status IN ('PUBLISHED', 'SUPERSEDED', 'ROLLED_BACK') THEN
    IF NEW.status = 'SUPERSEDED' AND OLD.status = 'PUBLISHED'
       AND NEW.rule_payload = OLD.rule_payload AND NEW.frozen_hash = OLD.frozen_hash THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'Cannot UPDATE frozen KnowledgeRuleSnapshot % (create superseding version instead)', OLD.snapshot_id
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_snapshot_immutable ON knowledge_rule_snapshots;
CREATE TRIGGER trg_snapshot_immutable
  BEFORE UPDATE OR DELETE ON knowledge_rule_snapshots
  FOR EACH ROW EXECUTE FUNCTION prevent_frozen_snapshot_mutation();

CREATE OR REPLACE FUNCTION prevent_locked_summary_mutation()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND OLD.status IN ('LOCKED', 'SUPERSEDED') THEN
    RAISE EXCEPTION 'Cannot DELETE locked DailyAttendanceSummary %', OLD.summary_id
      USING ERRCODE = '42501';
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.status = 'LOCKED' THEN
    IF NEW.status = 'SUPERSEDED' THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'Cannot UPDATE locked DailyAttendanceSummary % (use AttendanceAdjustment)', OLD.summary_id
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_summary_immutable ON daily_attendance_summaries;
CREATE TRIGGER trg_summary_immutable
  BEFORE UPDATE OR DELETE ON daily_attendance_summaries
  FOR EACH ROW EXECUTE FUNCTION prevent_locked_summary_mutation();

CREATE OR REPLACE FUNCTION prevent_locked_payslip_mutation()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status IN ('LOCKED', 'PAID') THEN
    RAISE EXCEPTION 'Cannot % locked/paid Payslip (use PayrollAdjustment)', TG_OP
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_payslip_immutable ON payslips;
CREATE TRIGGER trg_payslip_immutable
  BEFORE UPDATE OR DELETE ON payslips
  FOR EACH ROW EXECUTE FUNCTION prevent_locked_payslip_mutation();

CREATE OR REPLACE FUNCTION prevent_locked_payslip_line_mutation()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE v_status VARCHAR;
BEGIN
  SELECT cycle_status INTO v_status FROM payroll_cycles WHERE cycle_id = OLD.cycle_id;
  IF v_status IN ('LOCKED', 'PAID') THEN
    RAISE EXCEPTION 'Cannot % PayslipLineItem in % PayrollCycle %', TG_OP, v_status, OLD.cycle_id
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_payslip_line_immutable ON payslip_line_items;
CREATE TRIGGER trg_payslip_line_immutable
  BEFORE UPDATE OR DELETE ON payslip_line_items
  FOR EACH ROW EXECUTE FUNCTION prevent_locked_payslip_line_mutation();

-- -----------------------------------------------------------------------------
-- 5. Spatial (PostGIS), JSONB (GIN) & Semantic Vector (pgvector HNSW) Indexes
-- -----------------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS idx_branches_geofence_gist
  ON branches USING gist (geofence_polygon);

CREATE INDEX IF NOT EXISTS idx_branches_center_gist
  ON branches USING gist (center_point);

CREATE INDEX IF NOT EXISTS idx_attendance_punches_geo_gist
  ON attendance_punches USING gist (geo_point);

CREATE INDEX IF NOT EXISTS idx_employees_custom_fields_gin
  ON employees USING gin (custom_fields jsonb_path_ops);

CREATE INDEX IF NOT EXISTS idx_candidate_applications_cv_embedding_hnsw
  ON candidate_applications
  USING hnsw (cv_embedding vector_cosine_ops)
  WITH (m = 16, ef_construction = 64);

-- -----------------------------------------------------------------------------
-- 6. Deterministic WORM Audit Log Trigger & SHA-256 Hash-Chain (P0 #6 Fixed)
--    - Serialized per tenant via pg_advisory_xact_lock
--    - Monotonic `tenant_seq` + `clock_timestamp()` (no multi-row tx tie forks!)
--    - Unconditionally computes created_at, tenant_seq, prev_hash & row_hash in DB
--    - Canonical jsonb_build_array(...)::text (no concat_ws('|') ambiguity)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION prevent_worm_audit_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION
    'WORM violation on worm_audit_logs (%): UPDATE and DELETE operations are strictly prohibited (audit_id=%)',
    TG_OP,
    COALESCE(OLD.audit_id::text, 'unknown')
    USING ERRCODE = '42501';
END;
$$;

DROP TRIGGER IF EXISTS trg_worm_audit_prevent_update_delete ON worm_audit_logs;

CREATE TRIGGER trg_worm_audit_prevent_update_delete
  BEFORE UPDATE OR DELETE ON worm_audit_logs
  FOR EACH ROW
  EXECUTE FUNCTION prevent_worm_audit_mutation();

CREATE OR REPLACE FUNCTION compute_worm_audit_hash_chain()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  v_last_hash CHAR(64);
  v_last_seq  BIGINT;
  v_payload   TEXT;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(NEW.tenant_id::text || ':worm_audit', 0));

  -- Never trust caller-supplied timestamp, sequence, prev_hash, or row_hash
  NEW.created_at := clock_timestamp();

  SELECT tenant_seq, row_hash
    INTO v_last_seq, v_last_hash
    FROM worm_audit_logs
   WHERE tenant_id = NEW.tenant_id
   ORDER BY tenant_seq DESC
   LIMIT 1;

  NEW.tenant_seq := COALESCE(v_last_seq, 0) + 1;
  NEW.prev_hash  := COALESCE(v_last_hash, repeat('0', 64));

  v_payload := jsonb_build_array(
    NEW.tenant_seq,
    NEW.prev_hash,
    to_char(NEW.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    NEW.actor_user_id::text,
    NEW.tenant_id::text,
    NEW.action,
    NEW.entity_type,
    NEW.entity_id::text,
    NEW.snapshot_id::text,
    NEW.is_statutory_override,
    NEW.before_after_json
  )::text;

  NEW.row_hash := encode(sha256(convert_to(v_payload, 'UTF8')), 'hex');

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_worm_audit_hash_chain ON worm_audit_logs;

CREATE TRIGGER trg_worm_audit_hash_chain
  BEFORE INSERT ON worm_audit_logs
  FOR EACH ROW
  EXECUTE FUNCTION compute_worm_audit_hash_chain();

CREATE OR REPLACE FUNCTION verify_worm_audit_chain(p_tenant_id UUID)
RETURNS TABLE (
  is_valid        BOOLEAN,
  total_rows      BIGINT,
  broken_audit_id UUID,
  reason          TEXT
)
LANGUAGE plpgsql
STABLE
AS $$
DECLARE
  rec             RECORD;
  v_prev          CHAR(64) := repeat('0', 64);
  v_expected_seq  BIGINT   := 0;
  v_count         BIGINT   := 0;
  v_payload       TEXT;
  v_expected_hash CHAR(64);
BEGIN
  FOR rec IN
    SELECT audit_id, tenant_id, tenant_seq, actor_user_id, snapshot_id, action, entity_type,
           entity_id, is_statutory_override, before_after_json, prev_hash, row_hash, created_at
      FROM worm_audit_logs
     WHERE tenant_id = p_tenant_id
     ORDER BY tenant_seq ASC
  LOOP
    v_count := v_count + 1;
    v_expected_seq := v_expected_seq + 1;

    IF rec.tenant_seq <> v_expected_seq THEN
      RETURN QUERY SELECT false, v_count, rec.audit_id,
        format('tenant_seq gap/tamper at audit_id=%s (expected=%s, actual=%s)', rec.audit_id, v_expected_seq, rec.tenant_seq);
      RETURN;
    END IF;

    IF rec.prev_hash <> v_prev THEN
      RETURN QUERY SELECT false, v_count, rec.audit_id,
        format('prev_hash mismatch at audit_id=%s (expected=%s, actual=%s)', rec.audit_id, v_prev, rec.prev_hash);
      RETURN;
    END IF;

    v_payload := jsonb_build_array(
      rec.tenant_seq,
      rec.prev_hash,
      to_char(rec.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
      rec.actor_user_id::text,
      rec.tenant_id::text,
      rec.action,
      rec.entity_type,
      rec.entity_id::text,
      rec.snapshot_id::text,
      rec.is_statutory_override,
      rec.before_after_json
    )::text;

    v_expected_hash := encode(sha256(convert_to(v_payload, 'UTF8')), 'hex');

    IF rec.row_hash <> v_expected_hash THEN
      RETURN QUERY SELECT false, v_count, rec.audit_id,
        format('row_hash tamper detected at audit_id=%s (expected=%s, actual=%s)', rec.audit_id, v_expected_hash, rec.row_hash);
      RETURN;
    END IF;

    v_prev := rec.row_hash;
  END LOOP;

  RETURN QUERY SELECT true, v_count, NULL::UUID, 'WORM SHA-256 chain intact (tenant_seq + prev_hash + recomputed row_hash verified)';
END;
$$;

-- -----------------------------------------------------------------------------
-- 7. Narrowly Scoped SECURITY DEFINER Pre-Tenant Lookups (P1 #1 & #2 Fixes)
--    Allow login tenant listing & ADMS ?SN= routing BEFORE app.current_tenant_id is bound.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION list_user_memberships(p_user_id UUID)
RETURNS TABLE (
  membership_id UUID,
  tenant_id     UUID,
  company_name  VARCHAR,
  khmer_name    VARCHAR,
  domain_slug   VARCHAR,
  is_default    BOOLEAN,
  status        VARCHAR
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT m.membership_id, m.tenant_id, t.company_name, t.khmer_name, t.domain_slug, m.is_default, m.status
    FROM tenant_memberships m
    JOIN tenants t ON t.tenant_id = m.tenant_id
   WHERE m.user_id = p_user_id
     AND m.status = 'ACTIVE'
     AND t.status = 'ACTIVE'
   ORDER BY m.is_default DESC, t.company_name ASC;
$$;

DROP FUNCTION IF EXISTS resolve_biometric_device_tenant(TEXT);

CREATE OR REPLACE FUNCTION resolve_biometric_device_tenant(p_serial TEXT)
RETURNS TABLE (
  device_id         UUID,
  tenant_id         UUID,
  branch_id         UUID,
  protocol          "BiometricProtocol",
  device_status     VARCHAR,
  hw_fingerprint    VARCHAR,
  field_map_profile VARCHAR,
  secret_hash       CHAR(64),
  allowed_cidrs     TEXT[],
  is_active         BOOLEAN
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT d.device_id, d.tenant_id, d.branch_id, d.protocol, d.device_status,
         d.hw_fingerprint, d.field_map_profile, d.secret_hash, d.allowed_cidrs, d.is_active
    FROM biometric_devices d
   WHERE d.serial_number = p_serial
     AND d.is_active = true
   LIMIT 1;
$$;

REVOKE EXECUTE ON FUNCTION list_user_memberships(UUID) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION resolve_biometric_device_tenant(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION list_user_memberships(UUID) TO nexhr_app;
GRANT EXECUTE ON FUNCTION resolve_biometric_device_tenant(TEXT) TO nexhr_app;

COMMIT;
