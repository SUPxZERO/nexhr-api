-- =============================================================================
-- NEXHR Migration 0005: Phase-2 Meta-Config, Tenant Branding, Branch-Scoped
--                       Feature Flags, Saved Filter Views & Role Layouts
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- 1. Tenant branding JSON
-- -----------------------------------------------------------------------------
ALTER TABLE tenants
  ADD COLUMN IF NOT EXISTS branding_json JSONB;

-- -----------------------------------------------------------------------------
-- 2. Branch-scoped Feature Flags
-- -----------------------------------------------------------------------------
ALTER TABLE feature_flags
  ADD COLUMN IF NOT EXISTS branch_id UUID;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM pg_constraint
     WHERE conname = 'feature_flags_branch_id_fkey'
  ) THEN
    ALTER TABLE feature_flags
      ADD CONSTRAINT feature_flags_branch_id_fkey
      FOREIGN KEY (branch_id) REFERENCES branches(branch_id)
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END
$$;

ALTER TABLE feature_flags
  DROP CONSTRAINT IF EXISTS feature_flags_tenant_id_flag_key_key;

DROP INDEX IF EXISTS feature_flags_tenant_id_flag_key_key;

CREATE UNIQUE INDEX IF NOT EXISTS feature_flags_tenant_id_flag_key_branch_id_key
  ON feature_flags (tenant_id, flag_key, branch_id);

CREATE INDEX IF NOT EXISTS feature_flags_tenant_id_flag_key_idx
  ON feature_flags (tenant_id, flag_key);

CREATE UNIQUE INDEX IF NOT EXISTS feature_flags_tenant_flag_default_idx
  ON feature_flags (tenant_id, flag_key)
  WHERE branch_id IS NULL;

-- -----------------------------------------------------------------------------
-- 3. Saved Filter Views
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS saved_filter_views (
  view_id       UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  tenant_id     UUID NOT NULL REFERENCES tenants(tenant_id) ON DELETE CASCADE ON UPDATE CASCADE,
  owner_user_id UUID NOT NULL,
  entity_key    VARCHAR(64) NOT NULL,
  name_en       VARCHAR(120) NOT NULL,
  name_kh       VARCHAR(120) NOT NULL,
  query_json    JSONB NOT NULL,
  columns_json  JSONB,
  is_shared     BOOLEAN NOT NULL DEFAULT false,
  is_default    BOOLEAN NOT NULL DEFAULT false,
  created_at    TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ(6) NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS saved_filter_views_tenant_id_entity_key_owner_user_id_idx
  ON saved_filter_views (tenant_id, entity_key, owner_user_id);

-- -----------------------------------------------------------------------------
-- 4. Role Layout Preferences
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS role_layout_preferences (
  layout_id   UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  tenant_id   UUID NOT NULL REFERENCES tenants(tenant_id) ON DELETE CASCADE ON UPDATE CASCADE,
  role_id     UUID,
  user_id     UUID,
  surface     VARCHAR(32) NOT NULL,
  layout_json JSONB NOT NULL,
  updated_at  TIMESTAMPTZ(6) NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS role_layout_preferences_tenant_id_surface_role_id_user_id_idx
  ON role_layout_preferences (tenant_id, surface, role_id, user_id);

-- -----------------------------------------------------------------------------
-- 5. FORCE ROW LEVEL SECURITY + tenant_isolation_policy
-- -----------------------------------------------------------------------------
DO $$
DECLARE
  tbl TEXT;
  tenant_tables TEXT[] := ARRAY[
    'saved_filter_views',
    'role_layout_preferences'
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
-- 6. Grants for runtime role nexhr_app (safe on shadow/fresh DBs)
-- -----------------------------------------------------------------------------
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'nexhr_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE
      ON saved_filter_views, role_layout_preferences
      TO nexhr_app;
  END IF;
END
$$;

COMMIT;
