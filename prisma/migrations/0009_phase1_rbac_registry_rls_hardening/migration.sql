-- =============================================================================
-- NEXHR Migration 0009: Phase 1 — RBAC Registry, Break-Glass FORCE RLS,
--                       ScopeTier TEAM/DEPARTMENT Expansion, Optimistic
--                       Concurrency `version`, Composite Tenant-Safe FKs &
--                       Proxy-SoD / Solo-Owner Guard Triggers
--
-- Forward-only, idempotent migration (safe on fresh and existing databases).
-- Strictly preserves PostgreSQL 16 FORCE RLS, composite (tenant_id, fk) FKs,
-- and least-privilege `nexhr_app` isolation.
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- 1. Expand `ScopeTier` Enum & Create `BreakGlassLeaseStatus` Enum
--    Note: Newly added `ScopeTier` values (`TEAM`, `DEPARTMENT`) are NOT
--    referenced in DML/CHECK/predicates within this transaction (PG rule).
-- -----------------------------------------------------------------------------
ALTER TYPE public."ScopeTier" ADD VALUE IF NOT EXISTS 'TEAM';
ALTER TYPE public."ScopeTier" ADD VALUE IF NOT EXISTS 'DEPARTMENT';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM pg_type t
      JOIN pg_namespace n ON n.oid = t.typnamespace
     WHERE n.nspname = 'public'
       AND t.typname = 'BreakGlassLeaseStatus'
  ) THEN
    CREATE TYPE public."BreakGlassLeaseStatus" AS ENUM (
      'PENDING_APPROVAL',
      'APPROVED',
      'REVOKED'
    );
  END IF;
END
$$;

-- -----------------------------------------------------------------------------
-- 2. New FORCE RLS Table: `break_glass_leases` (Op Table 50)
--    Migrates Break-Glass JIT leases out of global non-RLS `scheduler_leases`.
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.break_glass_leases (
  lease_id           UUID                          NOT NULL DEFAULT uuid_generate_v4(),
  tenant_id          UUID                          NOT NULL,
  requester_user_id  UUID                          NOT NULL,
  approver_user_id   UUID,
  revoked_by_user_id UUID,
  revoked_at         TIMESTAMPTZ(6),
  revoke_reason      VARCHAR(500),
  reason             VARCHAR(500)                  NOT NULL,
  ttl_minutes        INTEGER                       NOT NULL,
  granted_scopes     TEXT[]                        NOT NULL DEFAULT ARRAY[]::TEXT[],
  status             public."BreakGlassLeaseStatus" NOT NULL DEFAULT 'PENDING_APPROVAL',
  expires_at         TIMESTAMPTZ(6)                NOT NULL,
  created_at         TIMESTAMPTZ(6)                NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at         TIMESTAMPTZ(6)                NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT break_glass_leases_pkey PRIMARY KEY (lease_id)
);

-- Composite unique key for future tenant-safe composite FKs
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM pg_constraint
     WHERE conname = 'break_glass_leases_tenant_id_lease_id_key'
       AND conrelid = 'public.break_glass_leases'::regclass
  ) THEN
    ALTER TABLE public.break_glass_leases
      ADD CONSTRAINT break_glass_leases_tenant_id_lease_id_key
      UNIQUE (tenant_id, lease_id);
  END IF;
END
$$;

-- CHECK constraints on break_glass_leases (Four-Eyes SoD + 4h TTL ceiling)
ALTER TABLE public.break_glass_leases
  DROP CONSTRAINT IF EXISTS chk_break_glass_four_eyes,
  DROP CONSTRAINT IF EXISTS chk_break_glass_ttl_bounds;

ALTER TABLE public.break_glass_leases
  ADD CONSTRAINT chk_break_glass_four_eyes
    CHECK (approver_user_id IS NULL OR requester_user_id <> approver_user_id),
  ADD CONSTRAINT chk_break_glass_ttl_bounds
    CHECK (ttl_minutes BETWEEN 1 AND 240);

-- Foreign Keys on break_glass_leases (Tenant + Global IAM + Composite TenantMembership FKs)
DO $$
DECLARE
  fk RECORD;
BEGIN
  FOR fk IN
    SELECT * FROM (VALUES
      ('break_glass_leases_tenant_id_fkey',                           'tenant_id',                      'tenants',            'tenant_id',            'CASCADE'),
      ('break_glass_leases_requester_user_id_fkey',                   'requester_user_id',              'user_accounts',      'user_id',              'RESTRICT'),
      ('break_glass_leases_approver_user_id_fkey',                    'approver_user_id',               'user_accounts',      'user_id',              'RESTRICT'),
      ('break_glass_leases_revoked_by_user_id_fkey',                  'revoked_by_user_id',             'user_accounts',      'user_id',              'RESTRICT'),
      ('break_glass_leases_tenant_id_requester_user_id_fkey',         'tenant_id, requester_user_id',   'tenant_memberships', 'tenant_id, user_id',   'RESTRICT'),
      ('break_glass_leases_tenant_id_approver_user_id_fkey',          'tenant_id, approver_user_id',    'tenant_memberships', 'tenant_id, user_id',   'RESTRICT'),
      ('break_glass_leases_tenant_id_revoked_by_user_id_fkey',        'tenant_id, revoked_by_user_id',  'tenant_memberships', 'tenant_id, user_id',   'RESTRICT')
    ) AS t(conname, child_cols_sql, parent_table, parent_cols_sql, delete_action_sql)
  LOOP
    IF NOT EXISTS (
      SELECT 1
        FROM pg_constraint
       WHERE conname = fk.conname
         AND conrelid = 'public.break_glass_leases'::regclass
    ) THEN
      EXECUTE format(
        'ALTER TABLE public.break_glass_leases ADD CONSTRAINT %I FOREIGN KEY (%s) REFERENCES public.%I (%s) ON DELETE %s ON UPDATE CASCADE;',
        fk.conname,
        fk.child_cols_sql,
        fk.parent_table,
        fk.parent_cols_sql,
        fk.delete_action_sql
      );
    END IF;
  END LOOP;
END
$$;

-- Indexes on break_glass_leases (hot query paths + FK indexes)
CREATE INDEX IF NOT EXISTS break_glass_leases_tenant_id_requester_user_id_status_expire_idx
  ON public.break_glass_leases (tenant_id, requester_user_id, status, expires_at);

CREATE INDEX IF NOT EXISTS break_glass_leases_tenant_id_status_expires_at_idx
  ON public.break_glass_leases (tenant_id, status, expires_at);

CREATE INDEX IF NOT EXISTS break_glass_leases_requester_user_id_idx
  ON public.break_glass_leases (requester_user_id);

CREATE INDEX IF NOT EXISTS break_glass_leases_approver_user_id_idx
  ON public.break_glass_leases (approver_user_id)
  WHERE approver_user_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS break_glass_leases_revoked_by_user_id_idx
  ON public.break_glass_leases (revoked_by_user_id)
  WHERE revoked_by_user_id IS NOT NULL;

-- Strict FORCE ROW LEVEL SECURITY on break_glass_leases (matching 0001_rls_gist_worm)
ALTER TABLE public.break_glass_leases ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.break_glass_leases FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation_policy ON public.break_glass_leases;
CREATE POLICY tenant_isolation_policy ON public.break_glass_leases
  USING (tenant_id::text = current_setting('app.current_tenant_id', true))
  WITH CHECK (tenant_id::text = current_setting('app.current_tenant_id', true));

-- -----------------------------------------------------------------------------
-- 3. Surgical Phase 1 Column Additions on Existing Tables
-- -----------------------------------------------------------------------------

-- Tenant: monotonic tenant-level RBAC version counter
ALTER TABLE public.tenants
  ADD COLUMN IF NOT EXISTS rbac_version INTEGER NOT NULL DEFAULT 1;

-- Role: bilingual metadata, landing route, preset key, optimistic version
ALTER TABLE public.roles
  ADD COLUMN IF NOT EXISTS display_name_kh VARCHAR(128),
  ADD COLUMN IF NOT EXISTS description_en  VARCHAR(500),
  ADD COLUMN IF NOT EXISTS description_kh  VARCHAR(500),
  ADD COLUMN IF NOT EXISTS landing_route   VARCHAR(128),
  ADD COLUMN IF NOT EXISTS preset_key      VARCHAR(64),
  ADD COLUMN IF NOT EXISTS version         INTEGER NOT NULL DEFAULT 1;

-- UserRole: per-user branch/department scope bindings
ALTER TABLE public.user_roles
  ADD COLUMN IF NOT EXISTS scope_bindings_json JSONB;

-- Department: default role auto-fill, fallback approver ref, optimistic version
ALTER TABLE public.departments
  ADD COLUMN IF NOT EXISTS default_role_id      UUID,
  ADD COLUMN IF NOT EXISTS default_approver_ref VARCHAR(128),
  ADD COLUMN IF NOT EXISTS version              INTEGER NOT NULL DEFAULT 1;

-- JobRequisition: default role auto-fill, optimistic version
ALTER TABLE public.job_requisitions
  ADD COLUMN IF NOT EXISTS default_role_id UUID,
  ADD COLUMN IF NOT EXISTS version         INTEGER NOT NULL DEFAULT 1;

-- ApprovalWorkflowInstance: unified approval center routing, proxy SoD & solo-owner flag
ALTER TABLE public.approval_workflow_instances
  ADD COLUMN IF NOT EXISTS action_key            VARCHAR(96),
  ADD COLUMN IF NOT EXISTS policy_id             UUID,
  ADD COLUMN IF NOT EXISTS policy_version        INTEGER,
  ADD COLUMN IF NOT EXISTS subject_user_id       UUID,
  ADD COLUMN IF NOT EXISTS branch_id             UUID,
  ADD COLUMN IF NOT EXISTS department_id         UUID,
  ADD COLUMN IF NOT EXISTS revision_target_stage INTEGER,
  ADD COLUMN IF NOT EXISTS solo_owner_override   BOOLEAN NOT NULL DEFAULT false;

-- PayrollCycle: guarded solo-owner override flag
ALTER TABLE public.payroll_cycles
  ADD COLUMN IF NOT EXISTS solo_owner_override BOOLEAN NOT NULL DEFAULT false;

-- Uniform optimistic concurrency `version` on mutable models lacking it
ALTER TABLE public.leave_requests
  ADD COLUMN IF NOT EXISTS version INTEGER NOT NULL DEFAULT 1;

ALTER TABLE public.attendance_exceptions
  ADD COLUMN IF NOT EXISTS version INTEGER NOT NULL DEFAULT 1;

ALTER TABLE public.branches
  ADD COLUMN IF NOT EXISTS version INTEGER NOT NULL DEFAULT 1;

ALTER TABLE public.biometric_devices
  ADD COLUMN IF NOT EXISTS version INTEGER NOT NULL DEFAULT 1;

ALTER TABLE public.staff_advances
  ADD COLUMN IF NOT EXISTS version INTEGER NOT NULL DEFAULT 1;

-- -----------------------------------------------------------------------------
-- 4. Composite Tenant-Safe Foreign Keys & Supporting Indexes for New Columns
--    Uses PG15+ `ON DELETE SET NULL (<fk_col>)` so `tenant_id` is NEVER nulled.
-- -----------------------------------------------------------------------------
DO $$
DECLARE
  f RECORD;
BEGIN
  FOR f IN
    SELECT * FROM (VALUES
      ('departments',                 'departments_tenant_id_default_role_id_fkey',                   'tenant_id, default_role_id', 'roles',             'tenant_id, role_id',       'SET NULL (default_role_id)'),
      ('job_requisitions',            'job_requisitions_tenant_id_default_role_id_fkey',              'tenant_id, default_role_id', 'roles',             'tenant_id, role_id',       'SET NULL (default_role_id)'),
      ('approval_workflow_instances', 'approval_workflow_instances_tenant_id_policy_id_fkey',         'tenant_id, policy_id',       'approval_policies', 'tenant_id, policy_id',     'SET NULL (policy_id)'),
      ('approval_workflow_instances', 'approval_workflow_instances_tenant_id_branch_id_fkey',         'tenant_id, branch_id',       'branches',          'tenant_id, branch_id',     'SET NULL (branch_id)'),
      ('approval_workflow_instances', 'approval_workflow_instances_tenant_id_department_id_fkey',     'tenant_id, department_id',   'departments',       'tenant_id, department_id', 'SET NULL (department_id)')
    ) AS t(child_table, conname, child_cols_sql, parent_table, parent_cols_sql, delete_action_sql)
  LOOP
    IF NOT EXISTS (
      SELECT 1
        FROM pg_constraint
       WHERE conname = f.conname
         AND conrelid = format('public.%I', f.child_table)::regclass
    ) THEN
      EXECUTE format(
        'ALTER TABLE public.%I ADD CONSTRAINT %I FOREIGN KEY (%s) REFERENCES public.%I (%s) ON DELETE %s ON UPDATE CASCADE;',
        f.child_table,
        f.conname,
        f.child_cols_sql,
        f.parent_table,
        f.parent_cols_sql,
        f.delete_action_sql
      );
    END IF;
  END LOOP;

  -- Global IAM FK for approval_workflow_instances.subject_user_id -> user_accounts(user_id)
  IF NOT EXISTS (
    SELECT 1
      FROM pg_constraint
     WHERE conname = 'approval_workflow_instances_subject_user_id_fkey'
       AND conrelid = 'public.approval_workflow_instances'::regclass
  ) THEN
    ALTER TABLE public.approval_workflow_instances
      ADD CONSTRAINT approval_workflow_instances_subject_user_id_fkey
      FOREIGN KEY (subject_user_id)
      REFERENCES public.user_accounts (user_id)
      ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END
$$;

-- Supporting partial / composite B-tree indexes
CREATE INDEX IF NOT EXISTS departments_tenant_id_default_role_id_idx
  ON public.departments (tenant_id, default_role_id)
  WHERE default_role_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS job_requisitions_tenant_id_default_role_id_idx
  ON public.job_requisitions (tenant_id, default_role_id)
  WHERE default_role_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS approval_workflow_instances_subject_user_id_idx
  ON public.approval_workflow_instances (subject_user_id)
  WHERE subject_user_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS approval_workflow_instances_tenant_id_policy_id_idx
  ON public.approval_workflow_instances (tenant_id, policy_id)
  WHERE policy_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS approval_workflow_instances_tenant_id_action_key_decision_idx
  ON public.approval_workflow_instances (tenant_id, action_key, decision)
  WHERE action_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS approval_workflow_instances_tenant_id_branch_id_decision_idx
  ON public.approval_workflow_instances (tenant_id, branch_id, decision)
  WHERE branch_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS approval_workflow_instances_tenant_id_department_id_decision_idx
  ON public.approval_workflow_instances (tenant_id, department_id, decision)
  WHERE department_id IS NOT NULL;

-- -----------------------------------------------------------------------------
-- 5. Upgraded Four-Eyes SoD CHECK Constraints, Solo-Owner Guard Trigger &
--    Expanded Active-Workflow Partial Unique Index
-- -----------------------------------------------------------------------------

-- 5a. Upgrade chk_approval_four_eyes (enforces requester <> approver AND subject <> approver,
--     unless solo_owner_override = true guarded by trigger below)
ALTER TABLE public.approval_workflow_instances
  DROP CONSTRAINT IF EXISTS chk_approval_four_eyes;

ALTER TABLE public.approval_workflow_instances
  ADD CONSTRAINT chk_approval_four_eyes
  CHECK (
    approver_id IS NULL
    OR (
      requester_id <> approver_id
      AND (subject_user_id IS NULL OR subject_user_id <> approver_id)
    )
    OR solo_owner_override = true
  );

-- 5b. Upgrade chk_payroll_four_eyes (allows solo_owner_override = true guarded by trigger below)
ALTER TABLE public.payroll_cycles
  DROP CONSTRAINT IF EXISTS chk_payroll_four_eyes;

ALTER TABLE public.payroll_cycles
  ADD CONSTRAINT chk_payroll_four_eyes
  CHECK (
    approver_id IS NULL
    OR preparer_id <> approver_id
    OR solo_owner_override = true
  );

-- 5c. Single-Active-Owner Trigger Function guarding `solo_owner_override = true`
--     Rejects `solo_owner_override = true` whenever the tenant has > 1 active OWNER account.
--     On UPDATE, only re-validates when `solo_owner_override` or `approver_id` changes so
--     historical LOCKED records remain transitionable (e.g. LOCKED -> PAID) if a 2nd OWNER joins later.
CREATE OR REPLACE FUNCTION public.enforce_solo_owner_override_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_active_owner_count INTEGER;
  v_should_check       BOOLEAN := false;
BEGIN
  IF NEW.solo_owner_override IS NOT TRUE THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    v_should_check := true;
  ELSIF TG_OP = 'UPDATE' THEN
    IF OLD.solo_owner_override IS DISTINCT FROM NEW.solo_owner_override
       OR OLD.approver_id IS DISTINCT FROM NEW.approver_id THEN
      v_should_check := true;
    END IF;
  END IF;

  IF NOT v_should_check THEN
    RETURN NEW;
  END IF;

  SELECT COUNT(DISTINCT tm.user_id)
    INTO v_active_owner_count
    FROM public.tenant_memberships tm
    JOIN public.user_roles ur
      ON ur.tenant_id = tm.tenant_id
     AND ur.membership_id = tm.membership_id
    JOIN public.roles r
      ON r.tenant_id = ur.tenant_id
     AND r.role_id = ur.role_id
    JOIN public.user_accounts ua
      ON ua.user_id = tm.user_id
   WHERE tm.tenant_id = NEW.tenant_id
     AND tm.status = 'ACTIVE'
     AND ua.status = 'ACTIVE'
     AND UPPER(BTRIM(r.role_name)) = 'OWNER';

  IF v_active_owner_count > 1 THEN
    RAISE EXCEPTION
      'Solo-owner override rejected on %: tenant % has % active OWNER accounts (must be <= 1 to bypass Four-Eyes SoD)',
      TG_TABLE_NAME,
      NEW.tenant_id,
      v_active_owner_count
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_approval_solo_owner_override_guard ON public.approval_workflow_instances;
CREATE TRIGGER trg_approval_solo_owner_override_guard
  BEFORE INSERT OR UPDATE ON public.approval_workflow_instances
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_solo_owner_override_guard();

DROP TRIGGER IF EXISTS trg_payroll_solo_owner_override_guard ON public.payroll_cycles;
CREATE TRIGGER trg_payroll_solo_owner_override_guard
  BEFORE INSERT OR UPDATE ON public.payroll_cycles
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_solo_owner_override_guard();

-- 5d. Expand uq_approval_pending_target to cover ESCALATED and REVISION_REQUESTED
DROP INDEX IF EXISTS public.uq_approval_pending_target;
CREATE UNIQUE INDEX uq_approval_pending_target
  ON public.approval_workflow_instances (tenant_id, target_entity_type, target_entity_id)
  WHERE (decision IN ('PENDING', 'ESCALATED', 'REVISION_REQUESTED'));

-- -----------------------------------------------------------------------------
-- 6. Least-Privilege Grants for Runtime Role `nexhr_app`
--    Break-Glass leases are security audit records (SELECT/INSERT/UPDATE only;
--    no DELETE/TRUNCATE by runtime application role).
-- -----------------------------------------------------------------------------
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'nexhr_app') THEN
    GRANT SELECT, INSERT, UPDATE
      ON TABLE public.break_glass_leases
      TO nexhr_app;
    REVOKE DELETE, TRUNCATE
      ON TABLE public.break_glass_leases
      FROM nexhr_app;
  END IF;
END
$$;

COMMIT;
