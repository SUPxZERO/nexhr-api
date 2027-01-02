-- =============================================================================
-- NEXHR Migration 0012: Phase 4 — 5-Layer Config Hierarchy & Append-Only
--                       Typst Document Template Studio (`document_templates`)
--
-- Forward-only, idempotent migration (safe on fresh and existing databases).
-- Strictly preserves PostgreSQL 16 FORCE RLS, composite (tenant_id, fk) FKs,
-- PG15+ column-scoped ON DELETE SET NULL (<fk_col>), and append-only grants.
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- 1. Create DocumentTemplate Enums
-- -----------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM pg_type t
      JOIN pg_namespace n ON n.oid = t.typnamespace
     WHERE n.nspname = 'public'
       AND t.typname = 'DocumentTemplateType'
  ) THEN
    CREATE TYPE public."DocumentTemplateType" AS ENUM (
      'PAYSLIP',
      'CONTRACT_FDC',
      'CONTRACT_UDC',
      'OFFER_LETTER',
      'WARNING_LETTER',
      'EMPLOYMENT_CERTIFICATE',
      'LEAVE_OT_SLIP'
    );
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM pg_type t
      JOIN pg_namespace n ON n.oid = t.typnamespace
     WHERE n.nspname = 'public'
       AND t.typname = 'DocumentLayoutPreset'
  ) THEN
    CREATE TYPE public."DocumentLayoutPreset" AS ENUM (
      'CAMBODIA_OFFICIAL',
      'MODERN_EDITORIAL',
      'COMPACT_A5'
    );
  END IF;
END
$$;

-- -----------------------------------------------------------------------------
-- 2. New Append-Only FORCE RLS Table: `document_templates` (Op Table 51)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.document_templates (
  template_id        UUID                         NOT NULL DEFAULT uuid_generate_v4(),
  tenant_id          UUID                         NOT NULL,
  branch_id          UUID,
  doc_type           public."DocumentTemplateType" NOT NULL,
  layout_preset      public."DocumentLayoutPreset" NOT NULL DEFAULT 'CAMBODIA_OFFICIAL',
  name_en            VARCHAR(128)                 NOT NULL,
  name_kh            VARCHAR(128)                 NOT NULL,
  config_json        JSONB                        NOT NULL,
  body_blocks_json   JSONB,
  is_default         BOOLEAN                      NOT NULL DEFAULT true,
  is_active          BOOLEAN                      NOT NULL DEFAULT true,
  version            INTEGER                      NOT NULL DEFAULT 1,
  updated_by_user_id UUID,
  created_at         TIMESTAMPTZ(6)               NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at         TIMESTAMPTZ(6)               NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT document_templates_pkey PRIMARY KEY (template_id)
);

-- Composite unique keys & append-only version uniqueness (both branch-scoped and NULL tenant-default)
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM pg_constraint
     WHERE conname = 'document_templates_tenant_id_template_id_key'
       AND conrelid = 'public.document_templates'::regclass
  ) THEN
    ALTER TABLE public.document_templates
      ADD CONSTRAINT document_templates_tenant_id_template_id_key
      UNIQUE (tenant_id, template_id);
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM pg_constraint
     WHERE conname = 'document_templates_tenant_id_doc_type_branch_id_version_key'
       AND conrelid = 'public.document_templates'::regclass
  ) THEN
    ALTER TABLE public.document_templates
      ADD CONSTRAINT document_templates_tenant_id_doc_type_branch_id_version_key
      UNIQUE (tenant_id, doc_type, branch_id, version);
  END IF;
END
$$;

CREATE UNIQUE INDEX IF NOT EXISTS uq_document_templates_tenant_default_ver
  ON public.document_templates (tenant_id, doc_type, version)
  WHERE branch_id IS NULL;

-- Foreign Keys on document_templates (Tenant + PG15+ Branch composite FK + UserAccount)
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM pg_constraint
     WHERE conname = 'document_templates_tenant_id_fkey'
       AND conrelid = 'public.document_templates'::regclass
  ) THEN
    ALTER TABLE public.document_templates
      ADD CONSTRAINT document_templates_tenant_id_fkey
      FOREIGN KEY (tenant_id)
      REFERENCES public.tenants (tenant_id)
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM pg_constraint
     WHERE conname = 'document_templates_tenant_id_branch_id_fkey'
       AND conrelid = 'public.document_templates'::regclass
  ) THEN
    ALTER TABLE public.document_templates
      ADD CONSTRAINT document_templates_tenant_id_branch_id_fkey
      FOREIGN KEY (tenant_id, branch_id)
      REFERENCES public.branches (tenant_id, branch_id)
      ON DELETE SET NULL (branch_id) ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM pg_constraint
     WHERE conname = 'document_templates_updated_by_user_id_fkey'
       AND conrelid = 'public.document_templates'::regclass
  ) THEN
    ALTER TABLE public.document_templates
      ADD CONSTRAINT document_templates_updated_by_user_id_fkey
      FOREIGN KEY (updated_by_user_id)
      REFERENCES public.user_accounts (user_id)
      ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END
$$;

-- Supporting indexes on document_templates
CREATE INDEX IF NOT EXISTS document_templates_tenant_id_doc_type_is_active_idx
  ON public.document_templates (tenant_id, doc_type, is_active);

CREATE INDEX IF NOT EXISTS document_templates_tenant_id_branch_id_doc_type_idx
  ON public.document_templates (tenant_id, branch_id, doc_type)
  WHERE branch_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS document_templates_updated_by_user_id_idx
  ON public.document_templates (updated_by_user_id)
  WHERE updated_by_user_id IS NOT NULL;

-- Strict FORCE ROW LEVEL SECURITY on document_templates (matching 0001_rls_gist_worm)
ALTER TABLE public.document_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.document_templates FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation_policy ON public.document_templates;
CREATE POLICY tenant_isolation_policy ON public.document_templates
  USING (tenant_id::text = current_setting('app.current_tenant_id', true))
  WITH CHECK (tenant_id::text = current_setting('app.current_tenant_id', true));

-- -----------------------------------------------------------------------------
-- 3. Surgical L2 / L3 / L4 Config Hierarchy Columns
-- -----------------------------------------------------------------------------

-- L4 Global Personal Preferences on UserAccount
ALTER TABLE public.user_accounts
  ADD COLUMN IF NOT EXISTS preferences_json JSONB;

-- L2 Sparse Branch Delta Overrides on Branch
ALTER TABLE public.branches
  ADD COLUMN IF NOT EXISTS config_json JSONB;

-- L2 Per-Branch Holiday Overrides on HolidayCalendar
ALTER TABLE public.holiday_calendars
  ADD COLUMN IF NOT EXISTS branch_id UUID;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM pg_constraint
     WHERE conname = 'holiday_calendars_tenant_id_branch_id_fkey'
       AND conrelid = 'public.holiday_calendars'::regclass
  ) THEN
    ALTER TABLE public.holiday_calendars
      ADD CONSTRAINT holiday_calendars_tenant_id_branch_id_fkey
      FOREIGN KEY (tenant_id, branch_id)
      REFERENCES public.branches (tenant_id, branch_id)
      ON DELETE SET NULL (branch_id) ON UPDATE CASCADE;
  END IF;
END
$$;

CREATE INDEX IF NOT EXISTS holiday_calendars_tenant_id_branch_id_idx
  ON public.holiday_calendars (tenant_id, branch_id)
  WHERE branch_id IS NOT NULL;

-- L3 Role Layout Lock Flag on RoleLayoutPreference
ALTER TABLE public.role_layout_preferences
  ADD COLUMN IF NOT EXISTS is_locked BOOLEAN NOT NULL DEFAULT false;

-- -----------------------------------------------------------------------------
-- 4. Least-Privilege Append-Only Grants for Runtime Role `nexhr_app`
--    DocumentTemplate version history is append-only (SELECT/INSERT/UPDATE only;
--    no DELETE/TRUNCATE by runtime application role).
-- -----------------------------------------------------------------------------
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'nexhr_app') THEN
    GRANT SELECT, INSERT, UPDATE
      ON TABLE public.document_templates
      TO nexhr_app;
    REVOKE DELETE, TRUNCATE
      ON TABLE public.document_templates
      FROM nexhr_app;
  END IF;
END
$$;

COMMIT;
