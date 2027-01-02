-- =============================================================================
-- NEXHR Migration 0010: Allow valid_to-Only Capping on PUBLISHED/FROZEN Snapshots
-- Forward-only additive trigger update on top of 0003_hardening_triggers_and_guards.
-- Enables zero-blackout future-dated snapshot activation in PrismaKnowledgeRepository
-- while preserving strict immutability of rule_payload, frozen_hash, valid_from, and
-- all other columns on frozen/published KnowledgeRuleSnapshot rows.
-- =============================================================================

BEGIN;

CREATE OR REPLACE FUNCTION prevent_frozen_snapshot_mutation()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND OLD.status IN ('FROZEN', 'PUBLISHED', 'SUPERSEDED', 'ROLLED_BACK') THEN
    RAISE EXCEPTION 'Cannot DELETE frozen KnowledgeRuleSnapshot % (status=%)', OLD.snapshot_id, OLD.status
      USING ERRCODE = '42501';
  END IF;

  IF TG_OP = 'UPDATE' AND OLD.status IN ('FROZEN', 'PUBLISHED', 'SUPERSEDED', 'ROLLED_BACK') THEN
    -- 1. Existing allowed transition: FROZEN/PUBLISHED -> SUPERSEDED (without mutating payload/hash)
    IF NEW.status = 'SUPERSEDED'
       AND OLD.status IN ('FROZEN', 'PUBLISHED')
       AND NEW.rule_payload = OLD.rule_payload
       AND NEW.frozen_hash = OLD.frozen_hash THEN
      RETURN NEW;
    END IF;

    -- 2. Allowed transition for future-dated freeze: cap valid_to ONLY while remaining PUBLISHED/FROZEN
    --    (strictly tightening valid_to > valid_from, never clearing or extending valid_to, zero other column changes)
    IF OLD.status IN ('FROZEN', 'PUBLISHED')
       AND NEW.status = OLD.status
       AND NEW.rule_payload = OLD.rule_payload
       AND NEW.frozen_hash = OLD.frozen_hash
       AND NEW.valid_from = OLD.valid_from
       AND NEW.valid_to IS NOT NULL
       AND NEW.valid_to > OLD.valid_from
       AND (OLD.valid_to IS NULL OR NEW.valid_to < OLD.valid_to)
       AND (to_jsonb(NEW) - 'valid_to') IS NOT DISTINCT FROM (to_jsonb(OLD) - 'valid_to') THEN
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

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'nexhr_app') THEN
    GRANT EXECUTE ON FUNCTION prevent_frozen_snapshot_mutation() TO nexhr_app;
  END IF;
END
$$;

COMMIT;
