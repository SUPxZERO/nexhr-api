-- =============================================================================
-- NEXHR Migration 0013: Flagship Recruitment Intelligence
--   - Extends `job_requisitions` (`job_description`, `job_embedding` vector(384)
--     + HNSW cosine index, `custom_fields`)
--   - Extends `candidate_applications` (`eval_status`, `parsed_cv_json`,
--     `scrubbed_text`, `evidence_spans_json`, `authenticity_flags_json`,
--     `criteria_verdicts_json`, `custom_fields`, `offer_letter_object_key`,
--     `offer_letter_sha256`, `offer_metadata_json`, composite unique key, and
--     validated CHECK constraints on `stage` & `eval_status`)
--   - Adds 3 FORCE RLS tenant-scoped operational tables (Op52..Op54):
--       1. `interview_scorecards`   (blind-calibrated interviewer rubrics)
--       2. `candidate_stage_events` (append-only ATS stage transition timeline)
--       3. `skill_graph_edges`      (bilingual EN/KM skill ontology graph)
--
-- Forward-only, idempotent migration (safe on fresh and existing databases).
-- Strictly preserves PostgreSQL 16 FORCE RLS, composite (tenant_id, fk) FKs,
-- and least-privilege `nexhr_app` role grants.
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- 1. Extend `job_requisitions` (Job Description, 384d HNSW Embedding, Custom Fields)
-- -----------------------------------------------------------------------------
ALTER TABLE public.job_requisitions
  ADD COLUMN IF NOT EXISTS job_description TEXT,
  ADD COLUMN IF NOT EXISTS job_embedding   vector(384),
  ADD COLUMN IF NOT EXISTS custom_fields   JSONB;

CREATE INDEX IF NOT EXISTS idx_job_requisitions_job_embedding_hnsw
  ON public.job_requisitions
  USING hnsw (job_embedding vector_cosine_ops)
  WITH (m = 16, ef_construction = 64);

CREATE INDEX IF NOT EXISTS idx_job_requisitions_custom_fields_gin
  ON public.job_requisitions
  USING gin (custom_fields jsonb_path_ops)
  WHERE custom_fields IS NOT NULL;

-- -----------------------------------------------------------------------------
-- 2. Extend `candidate_applications` (Glass-Box CV Intelligence, Evidence Spans,
--    Authenticity Flags, Criteria Verdicts, Offer Letter & Eval Status)
-- -----------------------------------------------------------------------------
ALTER TABLE public.candidate_applications
  ADD COLUMN IF NOT EXISTS eval_status             VARCHAR(32)  NOT NULL DEFAULT 'SCORED',
  ADD COLUMN IF NOT EXISTS parsed_cv_json          JSONB,
  ADD COLUMN IF NOT EXISTS scrubbed_text           TEXT,
  ADD COLUMN IF NOT EXISTS evidence_spans_json     JSONB,
  ADD COLUMN IF NOT EXISTS authenticity_flags_json JSONB,
  ADD COLUMN IF NOT EXISTS criteria_verdicts_json  JSONB,
  ADD COLUMN IF NOT EXISTS custom_fields           JSONB,
  ADD COLUMN IF NOT EXISTS offer_letter_object_key VARCHAR(512),
  ADD COLUMN IF NOT EXISTS offer_letter_sha256     CHAR(64),
  ADD COLUMN IF NOT EXISTS offer_metadata_json     JSONB;

-- Composite unique key required for tenant-safe composite FKs from Op52 & Op53
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM pg_constraint
     WHERE conname = 'candidate_applications_tenant_id_application_id_key'
       AND conrelid = 'public.candidate_applications'::regclass
  ) THEN
    ALTER TABLE public.candidate_applications
      ADD CONSTRAINT candidate_applications_tenant_id_application_id_key
      UNIQUE (tenant_id, application_id);
  END IF;
END
$$;

-- Safe CHECK constraints on `stage` and `eval_status` (NOT VALID -> VALIDATE CONSTRAINT)
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM pg_constraint
     WHERE conname = 'chk_candidate_applications_stage'
       AND conrelid = 'public.candidate_applications'::regclass
  ) THEN
    ALTER TABLE public.candidate_applications
      ADD CONSTRAINT chk_candidate_applications_stage
      CHECK (
        stage IN (
          'APPLIED',
          'SCREENING',
          'SCREENED',
          'SHORTLISTED',
          'INTERVIEW',
          'OFFER',
          'HIRED',
          'REJECTED',
          'WITHDRAWN'
        )
      ) NOT VALID;
  END IF;

  ALTER TABLE public.candidate_applications
    VALIDATE CONSTRAINT chk_candidate_applications_stage;

  IF NOT EXISTS (
    SELECT 1
      FROM pg_constraint
     WHERE conname = 'chk_candidate_applications_eval_status'
       AND conrelid = 'public.candidate_applications'::regclass
  ) THEN
    ALTER TABLE public.candidate_applications
      ADD CONSTRAINT chk_candidate_applications_eval_status
      CHECK (eval_status IN ('QUEUED', 'PARSING', 'SCORED', 'FAILED')) NOT VALID;
  END IF;

  ALTER TABLE public.candidate_applications
    VALIDATE CONSTRAINT chk_candidate_applications_eval_status;
END
$$;

CREATE INDEX IF NOT EXISTS candidate_applications_tenant_id_eval_status_idx
  ON public.candidate_applications (tenant_id, eval_status);

CREATE INDEX IF NOT EXISTS idx_candidate_applications_custom_fields_gin
  ON public.candidate_applications
  USING gin (custom_fields jsonb_path_ops)
  WHERE custom_fields IS NOT NULL;

-- -----------------------------------------------------------------------------
-- 3. New FORCE RLS Table: `interview_scorecards` (Op Table 52)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.interview_scorecards (
  scorecard_id          UUID           NOT NULL DEFAULT uuid_generate_v4(),
  tenant_id             UUID           NOT NULL,
  application_id        UUID           NOT NULL,
  job_id                UUID           NOT NULL,
  interviewer_user_id   UUID           NOT NULL,
  criteria_ratings_json JSONB          NOT NULL,
  overall_rating        DECIMAL(4, 2)  NOT NULL,
  recommendation        VARCHAR(32)    NOT NULL,
  strengths_note        TEXT,
  concerns_note         TEXT,
  blind_mode_used       BOOLEAN        NOT NULL DEFAULT true,
  submitted_at          TIMESTAMPTZ(6),
  created_at            TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at            TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT interview_scorecards_pkey PRIMARY KEY (scorecard_id)
);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM pg_constraint
     WHERE conname = 'interview_scorecards_tenant_id_scorecard_id_key'
       AND conrelid = 'public.interview_scorecards'::regclass
  ) THEN
    ALTER TABLE public.interview_scorecards
      ADD CONSTRAINT interview_scorecards_tenant_id_scorecard_id_key
      UNIQUE (tenant_id, scorecard_id);
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM pg_constraint
     WHERE conname = 'interview_scorecards_tenant_id_application_id_interviewer_u_key'
       AND conrelid = 'public.interview_scorecards'::regclass
  ) THEN
    ALTER TABLE public.interview_scorecards
      ADD CONSTRAINT interview_scorecards_tenant_id_application_id_interviewer_u_key
      UNIQUE (tenant_id, application_id, interviewer_user_id);
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM pg_constraint
     WHERE conname = 'chk_interview_scorecards_recommendation'
       AND conrelid = 'public.interview_scorecards'::regclass
  ) THEN
    ALTER TABLE public.interview_scorecards
      ADD CONSTRAINT chk_interview_scorecards_recommendation
      CHECK (
        recommendation IN (
          'STRONG_HIRE',
          'HIRE',
          'NEUTRAL',
          'NO_HIRE',
          'STRONG_NO_HIRE'
        )
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM pg_constraint
     WHERE conname = 'chk_interview_scorecards_overall_rating'
       AND conrelid = 'public.interview_scorecards'::regclass
  ) THEN
    ALTER TABLE public.interview_scorecards
      ADD CONSTRAINT chk_interview_scorecards_overall_rating
      CHECK (overall_rating >= 0);
  END IF;
END
$$;

DO $$
DECLARE
  fk RECORD;
BEGIN
  FOR fk IN
    SELECT * FROM (VALUES
      ('interview_scorecards_tenant_id_fkey',                'tenant_id',                 'tenants',                'tenant_id',                 'CASCADE'),
      ('interview_scorecards_tenant_id_application_id_fkey', 'tenant_id, application_id', 'candidate_applications', 'tenant_id, application_id', 'CASCADE'),
      ('interview_scorecards_tenant_id_job_id_fkey',         'tenant_id, job_id',         'job_requisitions',       'tenant_id, job_id',         'CASCADE'),
      ('interview_scorecards_interviewer_user_id_fkey',      'interviewer_user_id',       'user_accounts',          'user_id',                   'RESTRICT')
    ) AS t(conname, child_cols_sql, parent_table, parent_cols_sql, delete_action_sql)
  LOOP
    IF NOT EXISTS (
      SELECT 1
        FROM pg_constraint
       WHERE conname = fk.conname
         AND conrelid = 'public.interview_scorecards'::regclass
    ) THEN
      EXECUTE format(
        'ALTER TABLE public.interview_scorecards ADD CONSTRAINT %I FOREIGN KEY (%s) REFERENCES public.%I (%s) ON DELETE %s ON UPDATE CASCADE;',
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

CREATE INDEX IF NOT EXISTS interview_scorecards_tenant_id_application_id_idx
  ON public.interview_scorecards (tenant_id, application_id);

CREATE INDEX IF NOT EXISTS interview_scorecards_tenant_id_job_id_idx
  ON public.interview_scorecards (tenant_id, job_id);

CREATE INDEX IF NOT EXISTS interview_scorecards_interviewer_user_id_idx
  ON public.interview_scorecards (interviewer_user_id);

ALTER TABLE public.interview_scorecards ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.interview_scorecards FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation_policy ON public.interview_scorecards;
CREATE POLICY tenant_isolation_policy ON public.interview_scorecards
  USING (tenant_id::text = current_setting('app.current_tenant_id', true))
  WITH CHECK (tenant_id::text = current_setting('app.current_tenant_id', true));

-- -----------------------------------------------------------------------------
-- 4. New Append-Only FORCE RLS Table: `candidate_stage_events` (Op Table 53)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.candidate_stage_events (
  event_id       UUID           NOT NULL DEFAULT uuid_generate_v4(),
  tenant_id      UUID           NOT NULL,
  application_id UUID           NOT NULL,
  job_id         UUID           NOT NULL,
  from_stage     VARCHAR(64),
  to_stage       VARCHAR(64)    NOT NULL,
  reason_code    VARCHAR(64),
  reason_note    TEXT,
  actor_user_id  UUID,
  created_at     TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT candidate_stage_events_pkey PRIMARY KEY (event_id)
);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM pg_constraint
     WHERE conname = 'candidate_stage_events_tenant_id_event_id_key'
       AND conrelid = 'public.candidate_stage_events'::regclass
  ) THEN
    ALTER TABLE public.candidate_stage_events
      ADD CONSTRAINT candidate_stage_events_tenant_id_event_id_key
      UNIQUE (tenant_id, event_id);
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM pg_constraint
     WHERE conname = 'chk_candidate_stage_events_from_stage'
       AND conrelid = 'public.candidate_stage_events'::regclass
  ) THEN
    ALTER TABLE public.candidate_stage_events
      ADD CONSTRAINT chk_candidate_stage_events_from_stage
      CHECK (
        from_stage IS NULL
        OR from_stage IN (
          'APPLIED',
          'SCREENING',
          'SCREENED',
          'SHORTLISTED',
          'INTERVIEW',
          'OFFER',
          'HIRED',
          'REJECTED',
          'WITHDRAWN'
        )
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM pg_constraint
     WHERE conname = 'chk_candidate_stage_events_to_stage'
       AND conrelid = 'public.candidate_stage_events'::regclass
  ) THEN
    ALTER TABLE public.candidate_stage_events
      ADD CONSTRAINT chk_candidate_stage_events_to_stage
      CHECK (
        to_stage IN (
          'APPLIED',
          'SCREENING',
          'SCREENED',
          'SHORTLISTED',
          'INTERVIEW',
          'OFFER',
          'HIRED',
          'REJECTED',
          'WITHDRAWN'
        )
      );
  END IF;
END
$$;

DO $$
DECLARE
  fk RECORD;
BEGIN
  FOR fk IN
    SELECT * FROM (VALUES
      ('candidate_stage_events_tenant_id_fkey',                'tenant_id',                 'tenants',                'tenant_id',                 'CASCADE'),
      ('candidate_stage_events_tenant_id_application_id_fkey', 'tenant_id, application_id', 'candidate_applications', 'tenant_id, application_id', 'CASCADE'),
      ('candidate_stage_events_tenant_id_job_id_fkey',         'tenant_id, job_id',         'job_requisitions',       'tenant_id, job_id',         'CASCADE'),
      ('candidate_stage_events_actor_user_id_fkey',            'actor_user_id',             'user_accounts',          'user_id',                   'SET NULL')
    ) AS t(conname, child_cols_sql, parent_table, parent_cols_sql, delete_action_sql)
  LOOP
    IF NOT EXISTS (
      SELECT 1
        FROM pg_constraint
       WHERE conname = fk.conname
         AND conrelid = 'public.candidate_stage_events'::regclass
    ) THEN
      EXECUTE format(
        'ALTER TABLE public.candidate_stage_events ADD CONSTRAINT %I FOREIGN KEY (%s) REFERENCES public.%I (%s) ON DELETE %s ON UPDATE CASCADE;',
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

CREATE INDEX IF NOT EXISTS candidate_stage_events_tenant_id_application_id_created_at_idx
  ON public.candidate_stage_events (tenant_id, application_id, created_at DESC);

CREATE INDEX IF NOT EXISTS candidate_stage_events_tenant_id_job_id_created_at_idx
  ON public.candidate_stage_events (tenant_id, job_id, created_at DESC);

CREATE INDEX IF NOT EXISTS candidate_stage_events_actor_user_id_idx
  ON public.candidate_stage_events (actor_user_id)
  WHERE actor_user_id IS NOT NULL;

ALTER TABLE public.candidate_stage_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.candidate_stage_events FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation_policy ON public.candidate_stage_events;
CREATE POLICY tenant_isolation_policy ON public.candidate_stage_events
  USING (tenant_id::text = current_setting('app.current_tenant_id', true))
  WITH CHECK (tenant_id::text = current_setting('app.current_tenant_id', true));

-- -----------------------------------------------------------------------------
-- 5. New FORCE RLS Table: `skill_graph_edges` (Op Table 54)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.skill_graph_edges (
  edge_id         UUID           NOT NULL DEFAULT uuid_generate_v4(),
  tenant_id       UUID           NOT NULL,
  source_skill    VARCHAR(120)   NOT NULL,
  target_skill    VARCHAR(120)   NOT NULL,
  relation_type   VARCHAR(32)    NOT NULL,
  transfer_weight DECIMAL(4, 3)  NOT NULL DEFAULT 0.600,
  aliases_km      TEXT[]         NOT NULL DEFAULT ARRAY[]::TEXT[],
  aliases_en      TEXT[]         NOT NULL DEFAULT ARRAY[]::TEXT[],
  domain_tag      VARCHAR(64),
  created_at      TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at      TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT skill_graph_edges_pkey PRIMARY KEY (edge_id)
);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM pg_constraint
     WHERE conname = 'skill_graph_edges_tenant_id_edge_id_key'
       AND conrelid = 'public.skill_graph_edges'::regclass
  ) THEN
    ALTER TABLE public.skill_graph_edges
      ADD CONSTRAINT skill_graph_edges_tenant_id_edge_id_key
      UNIQUE (tenant_id, edge_id);
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM pg_constraint
     WHERE conname = 'skill_graph_edges_tenant_id_source_skill_target_skill_relat_key'
       AND conrelid = 'public.skill_graph_edges'::regclass
  ) THEN
    ALTER TABLE public.skill_graph_edges
      ADD CONSTRAINT skill_graph_edges_tenant_id_source_skill_target_skill_relat_key
      UNIQUE (tenant_id, source_skill, target_skill, relation_type);
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM pg_constraint
     WHERE conname = 'chk_skill_graph_edges_relation_type'
       AND conrelid = 'public.skill_graph_edges'::regclass
  ) THEN
    ALTER TABLE public.skill_graph_edges
      ADD CONSTRAINT chk_skill_graph_edges_relation_type
      CHECK (
        relation_type IN (
          'SYNONYM_OF',
          'ADJACENT_TO',
          'PARENT_OF',
          'IMPLIES'
        )
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM pg_constraint
     WHERE conname = 'chk_skill_graph_edges_transfer_weight'
       AND conrelid = 'public.skill_graph_edges'::regclass
  ) THEN
    ALTER TABLE public.skill_graph_edges
      ADD CONSTRAINT chk_skill_graph_edges_transfer_weight
      CHECK (transfer_weight >= 0 AND transfer_weight <= 1);
  END IF;
END
$$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM pg_constraint
     WHERE conname = 'skill_graph_edges_tenant_id_fkey'
       AND conrelid = 'public.skill_graph_edges'::regclass
  ) THEN
    ALTER TABLE public.skill_graph_edges
      ADD CONSTRAINT skill_graph_edges_tenant_id_fkey
      FOREIGN KEY (tenant_id)
      REFERENCES public.tenants (tenant_id)
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END
$$;

CREATE INDEX IF NOT EXISTS skill_graph_edges_tenant_id_source_skill_idx
  ON public.skill_graph_edges (tenant_id, source_skill);

CREATE INDEX IF NOT EXISTS skill_graph_edges_tenant_id_target_skill_idx
  ON public.skill_graph_edges (tenant_id, target_skill);

CREATE INDEX IF NOT EXISTS skill_graph_edges_tenant_id_domain_tag_idx
  ON public.skill_graph_edges (tenant_id, domain_tag)
  WHERE domain_tag IS NOT NULL;

ALTER TABLE public.skill_graph_edges ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.skill_graph_edges FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation_policy ON public.skill_graph_edges;
CREATE POLICY tenant_isolation_policy ON public.skill_graph_edges
  USING (tenant_id::text = current_setting('app.current_tenant_id', true))
  WITH CHECK (tenant_id::text = current_setting('app.current_tenant_id', true));

-- -----------------------------------------------------------------------------
-- 6. Least-Privilege Grants for Runtime Role `nexhr_app`
--    - Operational recruitment tables: SELECT, INSERT, UPDATE, DELETE
--    - Append-only stage timeline (`candidate_stage_events`): SELECT, INSERT only
-- -----------------------------------------------------------------------------
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'nexhr_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE
      ON TABLE public.job_requisitions,
               public.candidate_applications,
               public.interview_scorecards,
               public.skill_graph_edges
      TO nexhr_app;

    GRANT SELECT, INSERT
      ON TABLE public.candidate_stage_events
      TO nexhr_app;
    REVOKE UPDATE, DELETE, TRUNCATE
      ON TABLE public.candidate_stage_events
      FROM nexhr_app;
  END IF;
END
$$;

COMMIT;
