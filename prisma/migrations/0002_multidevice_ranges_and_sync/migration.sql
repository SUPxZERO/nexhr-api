-- =============================================================================
-- NEXHR Migration 0002: Multi-Device Number Ranges, Biometric Credential Vault,
--                       Permanent Tombstones, Selective Sync & Raw-Log Immutability
-- Decisions Applied: D21 (per-branch integer ranges), D22 (READ_ONLY_PULL onboarding),
--                    D23 (permanent tombstones / never recycle), D24 (encrypted vault),
--                    D25 (selective sync & Dry-Run plan), D26 (7d transfer grace)
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- 1. FORCE RLS on all 8 new Phase-3 tenant-scoped operational tables (Op40–Op47)
-- -----------------------------------------------------------------------------
DO $$
DECLARE
  tbl TEXT;
  p3_tables TEXT[] := ARRAY[
    'device_number_ranges',
    'enroll_id_ledger',
    'employee_biometric_credentials',
    'device_sync_groups',
    'device_sync_group_devices',
    'device_sync_rules',
    'device_sync_jobs',
    'device_user_inventory'
  ];
BEGIN
  FOREACH tbl IN ARRAY p3_tables LOOP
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
-- 2. Append-Only Trigger on biometric_raw_logs (raw evidence can never mutate!)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION prevent_biometric_raw_log_mutation()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Cannot DELETE immutable BiometricRawLog %', OLD.raw_log_id
      USING ERRCODE = '42501';
  END IF;
  IF NEW.device_sn <> OLD.device_sn
     OR NEW.enroll_id <> OLD.enroll_id
     OR NEW.device_time <> OLD.device_time
     OR NEW.dedup_key <> OLD.dedup_key
     OR NEW.raw_payload <> OLD.raw_payload
     OR COALESCE(NEW.verify_mode, -1) <> COALESCE(OLD.verify_mode, -1)
     OR COALESCE(NEW.inout_flag, -1) <> COALESCE(OLD.inout_flag, -1)
     OR COALESCE(NEW.log_index, -1) <> COALESCE(OLD.log_index, -1) THEN
    RAISE EXCEPTION 'Cannot modify raw punch fields on BiometricRawLog %', OLD.raw_log_id
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_biometric_raw_log_immutable ON biometric_raw_logs;
CREATE TRIGGER trg_biometric_raw_log_immutable
  BEFORE UPDATE OR DELETE ON biometric_raw_logs
  FOR EACH ROW EXECUTE FUNCTION prevent_biometric_raw_log_mutation();

-- -----------------------------------------------------------------------------
-- 3. Non-Overlapping GiST Constraints (Ranges, Tombstones & Enrollments)
-- -----------------------------------------------------------------------------
ALTER TABLE device_number_ranges
  DROP CONSTRAINT IF EXISTS exclude_overlapping_number_ranges;
ALTER TABLE device_number_ranges
  ADD CONSTRAINT exclude_overlapping_number_ranges
  EXCLUDE USING gist (
    tenant_id WITH =,
    int4range(min_id, max_id, '[]') WITH &&
  )
  WHERE (status = 'ACTIVE' AND scope <> 'DEVICE');

ALTER TABLE enroll_id_ledger
  DROP CONSTRAINT IF EXISTS exclude_overlapping_enroll_ledger;
ALTER TABLE enroll_id_ledger
  ADD CONSTRAINT exclude_overlapping_enroll_ledger
  EXCLUDE USING gist (
    tenant_id WITH =,
    namespace WITH =,
    enroll_id WITH =,
    tstzrange(held_from, COALESCE(reusable_after, 'infinity'::timestamptz), '[)') WITH &&
  );

ALTER TABLE employee_device_enrollments
  DROP CONSTRAINT IF EXISTS exclude_overlapping_device_enrollment;
ALTER TABLE employee_device_enrollments
  ADD CONSTRAINT exclude_overlapping_device_enrollment
  EXCLUDE USING gist (
    tenant_id WITH =,
    device_id WITH =,
    enroll_id WITH =,
    tstzrange(valid_from, COALESCE(valid_to, 'infinity'::timestamptz), '[)') WITH &&
  );

-- -----------------------------------------------------------------------------
-- 4. Partial Unique Indexes & Bounds CHECK Constraints
-- -----------------------------------------------------------------------------
CREATE UNIQUE INDEX IF NOT EXISTS uq_active_employee_device_enrollment
  ON employee_device_enrollments (tenant_id, employee_id, device_id)
  WHERE (valid_to IS NULL);

CREATE UNIQUE INDEX IF NOT EXISTS uq_active_employee_credential_slot
  ON employee_biometric_credentials (tenant_id, employee_id, backup_num)
  WHERE (revoked_at IS NULL);

CREATE UNIQUE INDEX IF NOT EXISTS uq_active_rfid_card_hmac
  ON employee_biometric_credentials (tenant_id, card_hmac)
  WHERE (card_hmac IS NOT NULL AND revoked_at IS NULL);

ALTER TABLE device_number_ranges
  DROP CONSTRAINT IF EXISTS chk_number_range_bounds;
ALTER TABLE device_number_ranges
  ADD CONSTRAINT chk_number_range_bounds
  CHECK (min_id >= 1 AND max_id >= min_id AND next_candidate >= min_id AND max_id <= 999999999);

ALTER TABLE employee_device_enrollments
  DROP CONSTRAINT IF EXISTS chk_enrollment_id_bounds;
ALTER TABLE employee_device_enrollments
  ADD CONSTRAINT chk_enrollment_id_bounds
  CHECK (enroll_id BETWEEN 1 AND 999999999 AND (valid_to IS NULL OR valid_to > valid_from));

ALTER TABLE employee_biometric_credentials
  DROP CONSTRAINT IF EXISTS chk_credential_backup_num;
ALTER TABLE employee_biometric_credentials
  ADD CONSTRAINT chk_credential_backup_num
  CHECK (backup_num IN (0,1,2,3,4,5,6,7,8,9,10,11,50,51));

-- -----------------------------------------------------------------------------
-- 5. Atomic Advisory-Locked Branch Number Allocator (Zero Race / Zero Collision)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION allocate_branch_enroll_id(
  p_tenant_id   UUID,
  p_range_id    UUID,
  p_employee_id UUID,
  p_device_ids  UUID[]
)
RETURNS INT
LANGUAGE plpgsql
AS $$
DECLARE
  v_range     RECORD;
  v_namespace VARCHAR(64);
  v_cand      INT;
  v_dev       RECORD;
  v_used      INT;
BEGIN
  SELECT * INTO v_range
    FROM device_number_ranges
   WHERE tenant_id = p_tenant_id AND range_id = p_range_id AND status = 'ACTIVE'
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'RANGE_NOT_FOUND: active range % not found', p_range_id;
  END IF;

  v_namespace := COALESCE(v_range.branch_id::text, v_range.device_id::text, 'T');
  PERFORM pg_advisory_xact_lock(hashtextextended(p_tenant_id::text || ':enroll:' || v_namespace, 0));

  -- Capacity guard across all target devices
  FOR v_dev IN
    SELECT device_id, max_users
      FROM biometric_devices
     WHERE tenant_id = p_tenant_id AND device_id = ANY(p_device_ids)
     FOR UPDATE
  LOOP
    SELECT count(*) INTO v_used
      FROM employee_device_enrollments
     WHERE tenant_id = p_tenant_id AND device_id = v_dev.device_id AND valid_to IS NULL;
    IF v_used >= v_dev.max_users THEN
      RAISE EXCEPTION 'DEVICE_CAPACITY_EXCEEDED: device % at %/%', v_dev.device_id, v_used, v_dev.max_users;
    END IF;
  END LOOP;

  v_cand := v_range.next_candidate;
  WHILE v_cand <= v_range.max_id LOOP
    IF NOT EXISTS (
      SELECT 1 FROM enroll_id_ledger
       WHERE tenant_id = p_tenant_id AND namespace = v_namespace AND enroll_id = v_cand
         AND (reusable_after IS NULL OR reusable_after > now())
    ) AND NOT EXISTS (
      SELECT 1 FROM device_user_inventory
       WHERE tenant_id = p_tenant_id AND device_id = ANY(p_device_ids) AND enroll_id = v_cand
    ) THEN
      UPDATE device_number_ranges SET next_candidate = v_cand + 1 WHERE range_id = p_range_id;
      INSERT INTO enroll_id_ledger (tenant_id, namespace, enroll_id, employee_id, kind, held_from, reusable_after)
      VALUES (p_tenant_id, v_namespace, v_cand, p_employee_id, 'ASSIGNED', now(), NULL);
      RETURN v_cand;
    END IF;
    v_cand := v_cand + 1;
  END LOOP;

  RAISE EXCEPTION 'RANGE_EXHAUSTED: no free enrollId left in range % (%..%)', p_range_id, v_range.min_id, v_range.max_id;
END;
$$;

REVOKE EXECUTE ON FUNCTION allocate_branch_enroll_id(UUID, UUID, UUID, UUID[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION allocate_branch_enroll_id(UUID, UUID, UUID, UUID[]) TO nexhr_app;

COMMIT;
