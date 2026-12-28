-- =============================================================================
-- NEXHR Migration 0006: Wave 1 Foundation Hardening — Composite Tenant-Safe
--                       FKs (0005 tables), Layout CHECK/Unique Constraints,
--                       ApprovalActionLog Immutability Trigger & Least-Privilege
--                       nexhr_app Grant Revocations
-- Forward-only, idempotent migration.
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- 1. Composite unique keys required for tenant-safe composite FKs
-- -----------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM pg_constraint
     WHERE conname = 'branches_tenant_id_branch_id_key'
       AND conrelid = 'public.branches'::regclass
  ) THEN
    ALTER TABLE public.branches
      ADD CONSTRAINT branches_tenant_id_branch_id_key
      UNIQUE (tenant_id, branch_id);
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM pg_constraint
     WHERE conname = 'roles_tenant_id_role_id_key'
       AND conrelid = 'public.roles'::regclass
  ) THEN
    ALTER TABLE public.roles
      ADD CONSTRAINT roles_tenant_id_role_id_key
      UNIQUE (tenant_id, role_id);
  END IF;
END
$$;

-- -----------------------------------------------------------------------------
-- 2. feature_flags: replace single-column branch_id FK with tenant-safe
--    composite FK (tenant_id, branch_id) -> branches(tenant_id, branch_id)
-- -----------------------------------------------------------------------------
ALTER TABLE public.feature_flags
  DROP CONSTRAINT IF EXISTS feature_flags_branch_id_fkey;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM pg_constraint
     WHERE conname = 'feature_flags_tenant_id_branch_id_fkey'
       AND conrelid = 'public.feature_flags'::regclass
  ) THEN
    ALTER TABLE public.feature_flags
      ADD CONSTRAINT feature_flags_tenant_id_branch_id_fkey
      FOREIGN KEY (tenant_id, branch_id)
      REFERENCES public.branches(tenant_id, branch_id)
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END
$$;

-- -----------------------------------------------------------------------------
-- 3. saved_filter_views: add FK owner_user_id -> user_accounts(user_id)
--    (user_accounts is a global IAM table without tenant_id)
-- -----------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM pg_constraint
     WHERE conname = 'saved_filter_views_owner_user_id_fkey'
       AND conrelid = 'public.saved_filter_views'::regclass
  ) THEN
    ALTER TABLE public.saved_filter_views
      ADD CONSTRAINT saved_filter_views_owner_user_id_fkey
      FOREIGN KEY (owner_user_id)
      REFERENCES public.user_accounts(user_id)
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END
$$;

-- -----------------------------------------------------------------------------
-- 4. role_layout_preferences: composite tenant-safe role FK, global user FK,
--    surface CHECK, mutually-exclusive role_id/user_id CHECK, and partial
--    unique indexes preventing duplicate preferences
-- -----------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM pg_constraint
     WHERE conname = 'role_layout_preferences_tenant_id_role_id_fkey'
       AND conrelid = 'public.role_layout_preferences'::regclass
  ) THEN
    ALTER TABLE public.role_layout_preferences
      ADD CONSTRAINT role_layout_preferences_tenant_id_role_id_fkey
      FOREIGN KEY (tenant_id, role_id)
      REFERENCES public.roles(tenant_id, role_id)
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM pg_constraint
     WHERE conname = 'role_layout_preferences_user_id_fkey'
       AND conrelid = 'public.role_layout_preferences'::regclass
  ) THEN
    ALTER TABLE public.role_layout_preferences
      ADD CONSTRAINT role_layout_preferences_user_id_fkey
      FOREIGN KEY (user_id)
      REFERENCES public.user_accounts(user_id)
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END
$$;

ALTER TABLE public.role_layout_preferences
  DROP CONSTRAINT IF EXISTS chk_role_layout_preferences_surface;
ALTER TABLE public.role_layout_preferences
  ADD CONSTRAINT chk_role_layout_preferences_surface
  CHECK (surface IN ('sidebar', 'dashboard'));

ALTER TABLE public.role_layout_preferences
  DROP CONSTRAINT IF EXISTS chk_role_layout_preferences_target;
ALTER TABLE public.role_layout_preferences
  ADD CONSTRAINT chk_role_layout_preferences_target
  CHECK (
    (role_id IS NOT NULL AND user_id IS NULL)
    OR (role_id IS NULL AND user_id IS NOT NULL)
  );

CREATE UNIQUE INDEX IF NOT EXISTS role_layout_preferences_tenant_surface_role_uidx
  ON public.role_layout_preferences (tenant_id, surface, role_id)
  WHERE role_id IS NOT NULL AND user_id IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS role_layout_preferences_tenant_surface_user_uidx
  ON public.role_layout_preferences (tenant_id, surface, user_id)
  WHERE user_id IS NOT NULL AND role_id IS NULL;

-- -----------------------------------------------------------------------------
-- 5. Append-only immutability trigger for approval_action_logs
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.prevent_approval_action_log_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION
    'Immutability violation on approval_action_logs (%): UPDATE and DELETE operations are strictly prohibited (action_log_id=%)',
    TG_OP,
    COALESCE(OLD.action_log_id::text, 'unknown')
    USING ERRCODE = '42501';
END;
$$;

DROP TRIGGER IF EXISTS trg_approval_action_log_immutable ON public.approval_action_logs;
CREATE TRIGGER trg_approval_action_log_immutable
  BEFORE UPDATE OR DELETE ON public.approval_action_logs
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_approval_action_log_mutation();

-- -----------------------------------------------------------------------------
-- 6. Least-privilege revocations for runtime role nexhr_app
-- -----------------------------------------------------------------------------
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'nexhr_app') THEN
    IF to_regclass('public._prisma_migrations') IS NOT NULL THEN
      REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE public._prisma_migrations FROM nexhr_app;
    END IF;
    IF to_regclass('public.worm_audit_logs') IS NOT NULL THEN
      REVOKE UPDATE, DELETE, TRUNCATE ON TABLE public.worm_audit_logs FROM nexhr_app;
    END IF;
    IF to_regclass('public.biometric_raw_logs') IS NOT NULL THEN
      REVOKE DELETE, TRUNCATE ON TABLE public.biometric_raw_logs FROM nexhr_app;
    END IF;
    IF to_regclass('public.approval_action_logs') IS NOT NULL THEN
      REVOKE UPDATE, DELETE, TRUNCATE ON TABLE public.approval_action_logs FROM nexhr_app;
    END IF;
  END IF;
END
$$;

COMMIT;
