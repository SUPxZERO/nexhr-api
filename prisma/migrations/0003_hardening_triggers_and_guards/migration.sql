-- =============================================================================
-- NEXHR Migration 0003: Hardening Triggers, Immutability Guards & Role Grants
-- Additive migration — safe to apply on top of 0000_init, 0001_rls_gist_worm,
-- and 0002_multidevice_ranges_and_sync.
-- =============================================================================

BEGIN;

-- 1. SchedulerLease payload column for durable lease metadata / cursor state
ALTER TABLE scheduler_leases
  ADD COLUMN IF NOT EXISTS payload_json JSONB;

-- 2. Harden KnowledgeRuleSnapshot immutability trigger (include 'FROZEN')
CREATE OR REPLACE FUNCTION prevent_frozen_snapshot_mutation()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND OLD.status IN ('FROZEN', 'PUBLISHED', 'SUPERSEDED', 'ROLLED_BACK') THEN
    RAISE EXCEPTION 'Cannot DELETE frozen KnowledgeRuleSnapshot % (status=%)', OLD.snapshot_id, OLD.status
      USING ERRCODE = '42501';
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.status IN ('FROZEN', 'PUBLISHED', 'SUPERSEDED', 'ROLLED_BACK') THEN
    IF NEW.status = 'SUPERSEDED' AND OLD.status IN ('FROZEN', 'PUBLISHED')
       AND NEW.rule_payload = OLD.rule_payload AND NEW.frozen_hash = OLD.frozen_hash THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'Cannot UPDATE frozen KnowledgeRuleSnapshot % (status=%; create superseding version instead)', OLD.snapshot_id, OLD.status
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_snapshot_immutable ON knowledge_rule_snapshots;
CREATE TRIGGER trg_snapshot_immutable
  BEFORE UPDATE OR DELETE ON knowledge_rule_snapshots
  FOR EACH ROW EXECUTE FUNCTION prevent_frozen_snapshot_mutation();

-- 3. Refine Payslip immutability trigger:
--    When OLD.status = 'LOCKED', allow updates changing ONLY pdf_object_key / png_object_key / updated_at.
--    All other column mutations and DELETEs (or any change to 'PAID') raise an exception.
CREATE OR REPLACE FUNCTION prevent_locked_payslip_mutation()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status = 'PAID' THEN
    RAISE EXCEPTION 'Cannot % paid Payslip (use PayrollAdjustment)', TG_OP
      USING ERRCODE = '42501';
  END IF;
  IF OLD.status = 'LOCKED' THEN
    IF TG_OP = 'DELETE' THEN
      RAISE EXCEPTION 'Cannot DELETE locked Payslip (use PayrollAdjustment)'
        USING ERRCODE = '42501';
    END IF;
    IF (to_jsonb(NEW) - 'pdf_object_key' - 'png_object_key' - 'updated_at')
       IS DISTINCT FROM
       (to_jsonb(OLD) - 'pdf_object_key' - 'png_object_key' - 'updated_at') THEN
      RAISE EXCEPTION 'Cannot UPDATE locked Payslip columns other than pdf_object_key/png_object_key/updated_at (use PayrollAdjustment)'
        USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_payslip_immutable ON payslips;
CREATE TRIGGER trg_payslip_immutable
  BEFORE UPDATE OR DELETE ON payslips
  FOR EACH ROW EXECUTE FUNCTION prevent_locked_payslip_mutation();

-- 4. PayrollCycle immutability trigger when LOCKED
CREATE OR REPLACE FUNCTION prevent_locked_payroll_cycle_mutation()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.cycle_status = 'LOCKED' THEN
    RAISE EXCEPTION 'Cannot % LOCKED PayrollCycle % (create PayrollAdjustment in a future cycle)', TG_OP, OLD.cycle_id
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_payroll_cycle_immutable ON payroll_cycles;
CREATE TRIGGER trg_payroll_cycle_immutable
  BEFORE UPDATE OR DELETE ON payroll_cycles
  FOR EACH ROW EXECUTE FUNCTION prevent_locked_payroll_cycle_mutation();

-- 5. SavedDailySchedule immutability trigger when is_locked = true
CREATE OR REPLACE FUNCTION prevent_locked_daily_schedule_mutation()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.is_locked = true THEN
    RAISE EXCEPTION 'Cannot % locked SavedDailySchedule %', TG_OP, OLD.daily_sched_id
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_saved_daily_schedule_immutable ON saved_daily_schedules;
CREATE TRIGGER trg_saved_daily_schedule_immutable
  BEFORE UPDATE OR DELETE ON saved_daily_schedules
  FOR EACH ROW EXECUTE FUNCTION prevent_locked_daily_schedule_mutation();

-- 6. Safe least-privilege grants to nexhr_app runtime role (when present)
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'nexhr_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO nexhr_app;
    GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO nexhr_app;
    GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO nexhr_app;
  END IF;
END
$$;

COMMIT;
