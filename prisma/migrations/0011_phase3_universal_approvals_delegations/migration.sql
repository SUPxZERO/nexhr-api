-- =============================================================================
-- NEXHR Migration 0011: Phase 3 — Universal "Approve Anything" Approval Engine,
--                       Maker-Checker ChangeRequest Envelope, ApprovalDelegation
--                       Hardening, QR Telegram Self-Linking & Payroll Cutoff Lock
--
-- Forward-only, idempotent migration (safe on fresh and existing databases).
-- Strictly preserves PostgreSQL 16 FORCE RLS, composite (tenant_id, fk) FKs,
-- PG15+ column-scoped ON DELETE SET NULL (<fk_col>), and least-privilege grants.
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- 1. Create New Enums & Expand `ChangeRequestStatus`
--    Note: Newly added `ChangeRequestStatus` value `EXECUTION_FAILED` is NOT
--    referenced in DML/CHECK/predicates within this transaction (PG rule).
-- -----------------------------------------------------------------------------
ALTER TYPE public."ChangeRequestStatus" ADD VALUE IF NOT EXISTS 'EXECUTION_FAILED';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM pg_type t
      JOIN pg_namespace n ON n.oid = t.typnamespace
     WHERE n.nspname = 'public'
       AND t.typname = 'RevisionResumeMode'
  ) THEN
    CREATE TYPE public."RevisionResumeMode" AS ENUM (
      'RESTART_STAGE_1',
      'RESUME_CURRENT_STAGE'
    );
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM pg_type t
      JOIN pg_namespace n ON n.oid = t.typnamespace
     WHERE n.nspname = 'public'
       AND t.typname = 'MutationOperationType'
  ) THEN
    CREATE TYPE public."MutationOperationType" AS ENUM (
      'CREATE',
      'UPDATE',
      'DELETE',
      'UTILITY'
    );
  END IF;
END
$$;

-- -----------------------------------------------------------------------------
-- 2. ApprovalPolicy: Widen `action_key` + Studio Metadata, Floor & Bypass Flags
-- -----------------------------------------------------------------------------
ALTER TABLE public.approval_policies
  ALTER COLUMN action_key TYPE VARCHAR(96);

ALTER TABLE public.approval_policies
  ADD COLUMN IF NOT EXISTS name_en               VARCHAR(128),
  ADD COLUMN IF NOT EXISTS name_kh               VARCHAR(128),
  ADD COLUMN IF NOT EXISTS is_active             BOOLEAN        NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS is_locked_floor       BOOLEAN        NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS owner_bypass_optional BOOLEAN        NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS fallback_chain_json   JSONB,
  ADD COLUMN IF NOT EXISTS updated_at            TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  ADD COLUMN IF NOT EXISTS updated_by_user_id    UUID;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM pg_constraint
     WHERE conname = 'approval_policies_updated_by_user_id_fkey'
       AND conrelid = 'public.approval_policies'::regclass
  ) THEN
    ALTER TABLE public.approval_policies
      ADD CONSTRAINT approval_policies_updated_by_user_id_fkey
      FOREIGN KEY (updated_by_user_id)
      REFERENCES public.user_accounts (user_id)
      ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END
$$;

CREATE INDEX IF NOT EXISTS approval_policies_tenant_id_action_key_is_active_idx
  ON public.approval_policies (tenant_id, action_key, is_active);

CREATE INDEX IF NOT EXISTS approval_policies_updated_by_user_id_idx
  ON public.approval_policies (updated_by_user_id)
  WHERE updated_by_user_id IS NOT NULL;

-- -----------------------------------------------------------------------------
-- 3. ApprovalStage: Bilingual Labels & Revision Step-Back Resume Mode
-- -----------------------------------------------------------------------------
ALTER TABLE public.approval_stages
  ADD COLUMN IF NOT EXISTS label_en           VARCHAR(96),
  ADD COLUMN IF NOT EXISTS label_kh           VARCHAR(96),
  ADD COLUMN IF NOT EXISTS on_revision_action public."RevisionResumeMode" NOT NULL DEFAULT 'RESTART_STAGE_1';

-- -----------------------------------------------------------------------------
-- 4. ChangeRequest: Pattern B Universal Maker-Checker Envelope Columns
-- -----------------------------------------------------------------------------
ALTER TABLE public.change_requests
  ADD COLUMN IF NOT EXISTS action_key            VARCHAR(96),
  ADD COLUMN IF NOT EXISTS operation_type        public."MutationOperationType",
  ADD COLUMN IF NOT EXISTS before_json           JSONB,
  ADD COLUMN IF NOT EXISTS before_hash           CHAR(64),
  ADD COLUMN IF NOT EXISTS sensitive_payload_enc TEXT,
  ADD COLUMN IF NOT EXISTS subject_employee_id   UUID,
  ADD COLUMN IF NOT EXISTS artifact_object_key   VARCHAR(512),
  ADD COLUMN IF NOT EXISTS executed_at           TIMESTAMPTZ(6),
  ADD COLUMN IF NOT EXISTS execution_result_json JSONB,
  ADD COLUMN IF NOT EXISTS execution_error       TEXT;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM pg_constraint
     WHERE conname = 'change_requests_tenant_id_subject_employee_id_fkey'
       AND conrelid = 'public.change_requests'::regclass
  ) THEN
    ALTER TABLE public.change_requests
      ADD CONSTRAINT change_requests_tenant_id_subject_employee_id_fkey
      FOREIGN KEY (tenant_id, subject_employee_id)
      REFERENCES public.employees (tenant_id, employee_id)
      ON DELETE SET NULL (subject_employee_id) ON UPDATE CASCADE;
  END IF;
END
$$;

CREATE INDEX IF NOT EXISTS change_requests_tenant_id_action_key_status_idx
  ON public.change_requests (tenant_id, action_key, status);

CREATE INDEX IF NOT EXISTS change_requests_tenant_id_subject_employee_id_idx
  ON public.change_requests (tenant_id, subject_employee_id)
  WHERE subject_employee_id IS NOT NULL;

-- -----------------------------------------------------------------------------
-- 5. ApprovalDelegation Hardening:
--    - valid_to > valid_from
--    - valid_to <= valid_from + INTERVAL '90 days'
--    - from_user_id <> to_user_id (anti-self-delegation)
--    - Composite tenant-safe FKs -> tenant_memberships(tenant_id, user_id)
-- -----------------------------------------------------------------------------
ALTER TABLE public.approval_delegations
  DROP CONSTRAINT IF EXISTS chk_approval_delegation_valid_window,
  DROP CONSTRAINT IF EXISTS chk_approval_delegation_max_90d,
  DROP CONSTRAINT IF EXISTS chk_approval_delegation_no_self;

ALTER TABLE public.approval_delegations
  ADD CONSTRAINT chk_approval_delegation_valid_window
    CHECK (valid_to > valid_from),
  ADD CONSTRAINT chk_approval_delegation_max_90d
    CHECK (valid_to <= valid_from + INTERVAL '90 days'),
  ADD CONSTRAINT chk_approval_delegation_no_self
    CHECK (from_user_id <> to_user_id);

DO $$
DECLARE
  fk RECORD;
BEGIN
  FOR fk IN
    SELECT * FROM (VALUES
      ('approval_delegations_tenant_id_from_user_id_fkey', 'tenant_id, from_user_id'),
      ('approval_delegations_tenant_id_to_user_id_fkey',   'tenant_id, to_user_id')
    ) AS t(conname, child_cols_sql)
  LOOP
    IF NOT EXISTS (
      SELECT 1
        FROM pg_constraint
       WHERE conname = fk.conname
         AND conrelid = 'public.approval_delegations'::regclass
    ) THEN
      EXECUTE format(
        'ALTER TABLE public.approval_delegations ADD CONSTRAINT %I FOREIGN KEY (%s) REFERENCES public.tenant_memberships (tenant_id, user_id) ON DELETE CASCADE ON UPDATE CASCADE;',
        fk.conname,
        fk.child_cols_sql
      );
    END IF;
  END LOOP;
END
$$;

-- -----------------------------------------------------------------------------
-- 6. UserAccount: QR Telegram Self-Linking Columns (additive only)
--    (`telegram_chat_id` & `telegram_link_token_hash` already exist from 0000)
-- -----------------------------------------------------------------------------
ALTER TABLE public.user_accounts
  ADD COLUMN IF NOT EXISTS telegram_username        VARCHAR(64),
  ADD COLUMN IF NOT EXISTS telegram_link_expires_at TIMESTAMPTZ(6);

CREATE INDEX IF NOT EXISTS user_accounts_telegram_link_token_hash_idx
  ON public.user_accounts (telegram_link_token_hash)
  WHERE telegram_link_token_hash IS NOT NULL;

-- -----------------------------------------------------------------------------
-- 7. Payroll Cutoff Attendance Lock (`locked_by_cycle_id`)
--    Allows locking a PayrollCycle to atomically stamp DailyAttendanceSummary
--    and SavedDailySchedule rows for the pay period and route late approvals to
--    forward-only PayrollAdjustment deltas.
-- -----------------------------------------------------------------------------
ALTER TABLE public.daily_attendance_summaries
  ADD COLUMN IF NOT EXISTS locked_by_cycle_id UUID;

ALTER TABLE public.saved_daily_schedules
  ADD COLUMN IF NOT EXISTS locked_by_cycle_id UUID;

DO $$
DECLARE
  f RECORD;
BEGIN
  FOR f IN
    SELECT * FROM (VALUES
      ('daily_attendance_summaries', 'daily_attendance_summaries_tenant_id_locked_by_cycle_id_fkey'),
      ('saved_daily_schedules',      'saved_daily_schedules_tenant_id_locked_by_cycle_id_fkey')
    ) AS t(child_table, conname)
  LOOP
    IF NOT EXISTS (
      SELECT 1
        FROM pg_constraint
       WHERE conname = f.conname
         AND conrelid = format('public.%I', f.child_table)::regclass
    ) THEN
      EXECUTE format(
        'ALTER TABLE public.%I ADD CONSTRAINT %I FOREIGN KEY (tenant_id, locked_by_cycle_id) REFERENCES public.payroll_cycles (tenant_id, cycle_id) ON DELETE SET NULL (locked_by_cycle_id) ON UPDATE CASCADE;',
        f.child_table,
        f.conname
      );
    END IF;
  END LOOP;
END
$$;

CREATE INDEX IF NOT EXISTS daily_attendance_summaries_tenant_id_locked_by_cycle_id_idx
  ON public.daily_attendance_summaries (tenant_id, locked_by_cycle_id)
  WHERE locked_by_cycle_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS saved_daily_schedules_tenant_id_locked_by_cycle_id_idx
  ON public.saved_daily_schedules (tenant_id, locked_by_cycle_id)
  WHERE locked_by_cycle_id IS NOT NULL;

-- -----------------------------------------------------------------------------
-- 8. Preserve Least-Privilege Grants for `nexhr_app`
-- -----------------------------------------------------------------------------
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'nexhr_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE
      ON TABLE public.approval_policies,
               public.approval_stages,
               public.approval_delegations,
               public.change_requests,
               public.daily_attendance_summaries,
               public.saved_daily_schedules
      TO nexhr_app;
  END IF;
END
$$;

COMMIT;
