-- =============================================================================
-- NEXHR Migration 0008: Wave 1 — Composite Tenant-Safe FKs (Op16–Op47 & Core),
--                       Global IAM/Tenant FKs, Supporting FK Indexes &
--                       Least-Privilege Runtime Role Hardening
--
-- Hardens ALL remaining non-polymorphic relational UUID columns across the
-- schema so PostgreSQL physically rejects cross-tenant references (SQLSTATE
-- 23503) even if RLS were ever misconfigured or bypassed.
--
-- Intentionally Unconstrained UUID Columns (5):
--   1. rule_execution_traces.target_record_id  (polymorphic target per module_key)
--   2. worm_audit_logs.entity_id               (polymorphic target per entity_type)
--   3. change_requests.revert_of_id            (polymorphic target entity/snapshot ID)
--   4. user_sessions.family_id                 (RTR session rotation family UUID)
--   5. approval_workflow_instances.requester_id (attendance fallback may store employee_id
--      when actorUserId & employee.userId are absent — tracked for Wave 2 cleanup)
--
-- Forward-only, idempotent migration (safe on fresh and existing databases).
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- 1. Add composite UNIQUE constraints on 16 additional tenant-scoped parent
--    tables (referenced by composite FKs in Section 2) plus candidate_applications
--    (tenant_id, converted_employee_id) for 1:1 Prisma relation sync
-- -----------------------------------------------------------------------------
DO $$
DECLARE
  u RECORD;
BEGIN
  FOR u IN
    SELECT * FROM (VALUES
      ('approval_policies',            'approval_policies_tenant_id_policy_id_key',                 'tenant_id, policy_id'),
      ('approval_workflow_instances',  'approval_workflow_instances_tenant_id_workflow_id_key',     'tenant_id, workflow_id'),
      ('biometric_raw_logs',           'biometric_raw_logs_tenant_id_raw_log_id_key',               'tenant_id, raw_log_id'),
      ('candidate_applications',       'candidate_applications_tenant_id_converted_employee_id_key','tenant_id, converted_employee_id'),
      ('change_requests',              'change_requests_tenant_id_change_request_id_key',           'tenant_id, change_request_id'),
      ('countable_metric_definitions', 'countable_metric_definitions_tenant_id_metric_def_id_key',  'tenant_id, metric_def_id'),
      ('daily_attendance_summaries',   'daily_attendance_summaries_tenant_id_summary_id_key',       'tenant_id, summary_id'),
      ('device_sync_groups',           'device_sync_groups_tenant_id_group_id_key',                 'tenant_id, group_id'),
      ('device_sync_jobs',             'device_sync_jobs_tenant_id_job_id_key',                     'tenant_id, job_id'),
      ('duty_instances',               'duty_instances_tenant_id_duty_id_key',                      'tenant_id, duty_id'),
      ('employee_device_enrollments',  'employee_device_enrollments_tenant_id_enrollment_id_key',   'tenant_id, enrollment_id'),
      ('employment_contracts',         'employment_contracts_tenant_id_contract_id_key',            'tenant_id, contract_id'),
      ('pay_groups',                   'pay_groups_tenant_id_pay_group_id_key',                     'tenant_id, pay_group_id'),
      ('payroll_adjustments',          'payroll_adjustments_tenant_id_adjustment_id_key',           'tenant_id, adjustment_id'),
      ('policy_overrides',             'policy_overrides_tenant_id_override_id_key',                'tenant_id, override_id'),
      ('statutory_parameter_tables',   'statutory_parameter_tables_tenant_id_param_id_key',         'tenant_id, param_id'),
      ('worm_audit_logs',              'worm_audit_logs_tenant_id_audit_id_key',                    'tenant_id, audit_id')
    ) AS t(tbl_name, con_name, cols_sql)
  LOOP
    IF NOT EXISTS (
      SELECT 1
        FROM pg_constraint
       WHERE conname = u.con_name
         AND conrelid = format('public.%I', u.tbl_name)::regclass
    ) THEN
      EXECUTE format(
        'ALTER TABLE public.%I ADD CONSTRAINT %I UNIQUE (%s);',
        u.tbl_name,
        u.con_name,
        u.cols_sql
      );
    END IF;
  END LOOP;
END
$$;

-- -----------------------------------------------------------------------------
-- 2. Add 58 composite tenant-safe FKs (tenant_id, <fk_col>) -> parent(tenant_id, <pk_col>)
--    - Nullable non-immutable columns use PG15+ `ON DELETE SET NULL (<fk_col>)`
--      so `tenant_id` is NEVER nulled.
--    - Append-only / immutable-trigger tables (`worm_audit_logs`, `approval_action_logs`,
--      `biometric_raw_logs`, `daily_attendance_summaries`, `knowledge_rule_snapshots`,
--      `payroll_cycles`, `payslip_line_items`, `saved_daily_schedules`) use RESTRICT
--      so parent deletes cannot trigger immutability violations.
-- -----------------------------------------------------------------------------
DO $$
DECLARE
  f RECORD;
BEGIN
  FOR f IN
    SELECT * FROM (VALUES
      -- child_table, conname, child_cols_sql, parent_table, parent_cols_sql, delete_action_sql
      ('approval_action_logs',           'approval_action_logs_tenant_id_workflow_id_fkey',               'tenant_id, workflow_id',             'approval_workflow_instances',  'tenant_id, workflow_id',          'RESTRICT'),
      ('approval_action_logs',           'approval_action_logs_tenant_id_worm_audit_id_fkey',             'tenant_id, worm_audit_id',           'worm_audit_logs',              'tenant_id, audit_id',             'RESTRICT'),
      ('approval_stages',                'approval_stages_tenant_id_policy_id_fkey',                      'tenant_id, policy_id',               'approval_policies',            'tenant_id, policy_id',            'CASCADE'),
      ('approval_workflow_instances',    'approval_workflow_instances_tenant_id_change_request_id_fkey',  'tenant_id, change_request_id',       'change_requests',              'tenant_id, change_request_id',    'SET NULL (change_request_id)'),
      ('attendance_adjustments',         'attendance_adjustments_tenant_id_approval_workflow_id_fkey',    'tenant_id, approval_workflow_id',    'approval_workflow_instances',  'tenant_id, workflow_id',          'SET NULL (approval_workflow_id)'),
      ('attendance_adjustments',         'attendance_adjustments_tenant_id_employee_id_fkey',             'tenant_id, employee_id',             'employees',                    'tenant_id, employee_id',          'RESTRICT'),
      ('attendance_adjustments',         'attendance_adjustments_tenant_id_origin_summary_id_fkey',       'tenant_id, origin_summary_id',       'daily_attendance_summaries',   'tenant_id, summary_id',           'SET NULL (origin_summary_id)'),
      ('attendance_exceptions',          'attendance_exceptions_tenant_id_approval_workflow_id_fkey',     'tenant_id, approval_workflow_id',    'approval_workflow_instances',  'tenant_id, workflow_id',          'SET NULL (approval_workflow_id)'),
      ('attendance_exceptions',          'attendance_exceptions_tenant_id_employee_id_fkey',              'tenant_id, employee_id',             'employees',                    'tenant_id, employee_id',          'SET NULL (employee_id)'),
      ('attendance_exceptions',          'attendance_exceptions_tenant_id_raw_log_id_fkey',               'tenant_id, raw_log_id',              'biometric_raw_logs',           'tenant_id, raw_log_id',           'RESTRICT'),
      ('attendance_punches',             'attendance_punches_tenant_id_raw_log_id_fkey',                  'tenant_id, raw_log_id',              'biometric_raw_logs',           'tenant_id, raw_log_id',           'RESTRICT'),
      ('biometric_devices',              'biometric_devices_tenant_id_replaces_device_id_fkey',           'tenant_id, replaces_device_id',      'biometric_devices',            'tenant_id, device_id',            'SET NULL (replaces_device_id)'),
      ('biometric_raw_logs',             'biometric_raw_logs_tenant_id_mapped_employee_id_fkey',          'tenant_id, mapped_employee_id',      'employees',                    'tenant_id, employee_id',          'RESTRICT'),
      ('biometric_raw_logs',             'biometric_raw_logs_tenant_id_mapped_enrollment_id_fkey',        'tenant_id, mapped_enrollment_id',    'employee_device_enrollments',  'tenant_id, enrollment_id',        'SET NULL (mapped_enrollment_id)'),
      ('change_requests',                'change_requests_tenant_id_workflow_id_fkey',                    'tenant_id, workflow_id',             'approval_workflow_instances',  'tenant_id, workflow_id',          'SET NULL (workflow_id)'),
      ('contract_component_assignments', 'contract_component_assignments_tenant_id_contract_id_fkey',     'tenant_id, contract_id',             'employment_contracts',         'tenant_id, contract_id',          'CASCADE'),
      ('daily_attendance_summaries',     'daily_attendance_summaries_tenant_id_approval_workflow_id_fkey','tenant_id, approval_workflow_id',    'approval_workflow_instances',  'tenant_id, workflow_id',          'RESTRICT'),
      ('daily_attendance_summaries',     'daily_attendance_summaries_tenant_id_duty_instance_id_fkey',    'tenant_id, duty_instance_id',        'duty_instances',               'tenant_id, duty_id',              'RESTRICT'),
      ('daily_attendance_summaries',     'daily_attendance_summaries_tenant_id_employee_id_fkey',         'tenant_id, employee_id',             'employees',                    'tenant_id, employee_id',          'RESTRICT'),
      ('deduction_carry_forwards',       'deduction_carry_forwards_tenant_id_employee_id_fkey',           'tenant_id, employee_id',             'employees',                    'tenant_id, employee_id',          'RESTRICT'),
      ('deduction_carry_forwards',       'deduction_carry_forwards_tenant_id_origin_cycle_id_fkey',       'tenant_id, origin_cycle_id',         'payroll_cycles',               'tenant_id, cycle_id',             'RESTRICT'),
      ('device_command_queue',           'device_command_queue_tenant_id_enrollment_id_fkey',             'tenant_id, enrollment_id',           'employee_device_enrollments',  'tenant_id, enrollment_id',        'SET NULL (enrollment_id)'),
      ('device_command_queue',           'device_command_queue_tenant_id_sync_job_id_fkey',               'tenant_id, sync_job_id',             'device_sync_jobs',             'tenant_id, job_id',               'SET NULL (sync_job_id)'),
      ('device_number_ranges',           'device_number_ranges_tenant_id_branch_id_fkey',                 'tenant_id, branch_id',               'branches',                     'tenant_id, branch_id',            'SET NULL (branch_id)'),
      ('device_number_ranges',           'device_number_ranges_tenant_id_device_id_fkey',                 'tenant_id, device_id',               'biometric_devices',            'tenant_id, device_id',            'SET NULL (device_id)'),
      ('device_sync_group_devices',      'device_sync_group_devices_tenant_id_device_id_fkey',            'tenant_id, device_id',               'biometric_devices',            'tenant_id, device_id',            'CASCADE'),
      ('device_sync_group_devices',      'device_sync_group_devices_tenant_id_group_id_fkey',             'tenant_id, group_id',                'device_sync_groups',           'tenant_id, group_id',             'CASCADE'),
      ('device_sync_jobs',               'device_sync_jobs_tenant_id_approval_instance_id_fkey',          'tenant_id, approval_instance_id',    'approval_workflow_instances',  'tenant_id, workflow_id',          'SET NULL (approval_instance_id)'),
      ('device_sync_rules',              'device_sync_rules_tenant_id_device_id_fkey',                    'tenant_id, device_id',               'biometric_devices',            'tenant_id, device_id',            'CASCADE'),
      ('device_sync_rules',              'device_sync_rules_tenant_id_group_id_fkey',                     'tenant_id, group_id',                'device_sync_groups',           'tenant_id, group_id',             'CASCADE'),
      ('duty_instances',                 'duty_instances_tenant_id_employee_id_fkey',                     'tenant_id, employee_id',             'employees',                    'tenant_id, employee_id',          'CASCADE'),
      ('employee_biometric_credentials', 'employee_biometric_credentials_tenant_id_employee_id_fkey',     'tenant_id, employee_id',             'employees',                    'tenant_id, employee_id',          'CASCADE'),
      ('employee_biometric_credentials', 'employee_biometric_credentials_tenant_id_source_device_id_fkey','tenant_id, source_device_id',        'biometric_devices',            'tenant_id, device_id',            'SET NULL (source_device_id)'),
      ('employee_device_enrollments',    'employee_device_enrollments_tenant_id_employee_id_fkey',        'tenant_id, employee_id',             'employees',                    'tenant_id, employee_id',          'CASCADE'),
      ('employee_metric_entries',        'employee_metric_entries_tenant_id_approval_workflow_id_fkey',   'tenant_id, approval_workflow_id',    'approval_workflow_instances',  'tenant_id, workflow_id',          'SET NULL (approval_workflow_id)'),
      ('employee_metric_entries',        'employee_metric_entries_tenant_id_cycle_id_fkey',               'tenant_id, cycle_id',                'payroll_cycles',               'tenant_id, cycle_id',             'SET NULL (cycle_id)'),
      ('employee_metric_entries',        'employee_metric_entries_tenant_id_employee_id_fkey',            'tenant_id, employee_id',             'employees',                    'tenant_id, employee_id',          'CASCADE'),
      ('employee_metric_entries',        'employee_metric_entries_tenant_id_metric_def_id_fkey',          'tenant_id, metric_def_id',           'countable_metric_definitions', 'tenant_id, metric_def_id',        'RESTRICT'),
      ('employees',                      'employees_tenant_id_pay_group_id_fkey',                         'tenant_id, pay_group_id',            'pay_groups',                   'tenant_id, pay_group_id',         'SET NULL (pay_group_id)'),
      ('employment_contracts',           'employment_contracts_tenant_id_supersedes_contract_id_fkey',    'tenant_id, supersedes_contract_id',  'employment_contracts',         'tenant_id, contract_id',          'SET NULL (supersedes_contract_id)'),
      ('enroll_id_ledger',               'enroll_id_ledger_tenant_id_employee_id_fkey',                   'tenant_id, employee_id',             'employees',                    'tenant_id, employee_id',          'SET NULL (employee_id)'),
      ('gl_export_batches',              'gl_export_batches_tenant_id_cycle_id_fkey',                     'tenant_id, cycle_id',                'payroll_cycles',               'tenant_id, cycle_id',             'RESTRICT'),
      ('knowledge_rule_snapshots',       'knowledge_rule_snapshots_tenant_id_approval_workflow_id_fkey',  'tenant_id, approval_workflow_id',    'approval_workflow_instances',  'tenant_id, workflow_id',          'RESTRICT'),
      ('knowledge_rule_snapshots',       'knowledge_rule_snapshots_tenant_id_revert_of_id_fkey',          'tenant_id, revert_of_id',            'knowledge_rule_snapshots',     'tenant_id, snapshot_id',          'RESTRICT'),
      ('knowledge_rule_snapshots',       'knowledge_rule_snapshots_tenant_id_supersedes_id_fkey',         'tenant_id, supersedes_id',           'knowledge_rule_snapshots',     'tenant_id, snapshot_id',          'RESTRICT'),
      ('payroll_adjustments',            'payroll_adjustments_tenant_id_approval_workflow_id_fkey',       'tenant_id, approval_workflow_id',    'approval_workflow_instances',  'tenant_id, workflow_id',          'SET NULL (approval_workflow_id)'),
      ('payroll_adjustments',            'payroll_adjustments_tenant_id_employee_id_fkey',                'tenant_id, employee_id',             'employees',                    'tenant_id, employee_id',          'RESTRICT'),
      ('payroll_adjustments',            'payroll_adjustments_tenant_id_origin_cycle_id_fkey',            'tenant_id, origin_cycle_id',         'payroll_cycles',               'tenant_id, cycle_id',             'RESTRICT'),
      ('payroll_adjustments',            'payroll_adjustments_tenant_id_target_cycle_id_fkey',            'tenant_id, target_cycle_id',         'payroll_cycles',               'tenant_id, cycle_id',             'SET NULL (target_cycle_id)'),
      ('payroll_cycles',                 'payroll_cycles_tenant_id_pay_group_id_fkey',                    'tenant_id, pay_group_id',            'pay_groups',                   'tenant_id, pay_group_id',         'RESTRICT'),
      ('payslip_line_items',             'payslip_line_items_tenant_id_adjustment_id_fkey',               'tenant_id, adjustment_id',           'payroll_adjustments',          'tenant_id, adjustment_id',        'RESTRICT'),
      ('policy_overrides',               'policy_overrides_tenant_id_approval_workflow_id_fkey',          'tenant_id, approval_workflow_id',    'approval_workflow_instances',  'tenant_id, workflow_id',          'SET NULL (approval_workflow_id)'),
      ('policy_overrides',               'policy_overrides_tenant_id_change_request_id_fkey',             'tenant_id, change_request_id',       'change_requests',              'tenant_id, change_request_id',    'SET NULL (change_request_id)'),
      ('policy_overrides',               'policy_overrides_tenant_id_supersedes_id_fkey',                 'tenant_id, supersedes_id',           'policy_overrides',             'tenant_id, override_id',          'SET NULL (supersedes_id)'),
      ('saved_daily_schedules',          'saved_daily_schedules_tenant_id_duty_instance_id_fkey',         'tenant_id, duty_instance_id',        'duty_instances',               'tenant_id, duty_id',              'RESTRICT'),
      ('statutory_parameter_tables',     'statutory_parameter_tables_tenant_id_supersedes_id_fkey',       'tenant_id, supersedes_id',           'statutory_parameter_tables',   'tenant_id, param_id',             'SET NULL (supersedes_id)'),
      ('worm_audit_logs',                'worm_audit_logs_tenant_id_change_request_id_fkey',              'tenant_id, change_request_id',       'change_requests',              'tenant_id, change_request_id',    'RESTRICT'),
      ('worm_audit_logs',                'worm_audit_logs_tenant_id_workflow_id_fkey',                    'tenant_id, workflow_id',             'approval_workflow_instances',  'tenant_id, workflow_id',          'RESTRICT')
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
END
$$;

-- -----------------------------------------------------------------------------
-- 3. Add 13 global table FKs to tenants(tenant_id) and user_accounts(user_id)
-- -----------------------------------------------------------------------------
DO $$
DECLARE
  g RECORD;
BEGIN
  FOR g IN
    SELECT * FROM (VALUES
      ('user_sessions',               'user_sessions_active_tenant_id_fkey',               'active_tenant_id',    'tenants',       'tenant_id', 'SET NULL'),
      ('approval_action_logs',        'approval_action_logs_actor_user_id_fkey',           'actor_user_id',       'user_accounts', 'user_id',   'RESTRICT'),
      ('approval_action_logs',        'approval_action_logs_on_behalf_of_id_fkey',         'on_behalf_of_id',     'user_accounts', 'user_id',   'RESTRICT'),
      ('approval_delegations',        'approval_delegations_from_user_id_fkey',            'from_user_id',        'user_accounts', 'user_id',   'CASCADE'),
      ('approval_delegations',        'approval_delegations_to_user_id_fkey',              'to_user_id',          'user_accounts', 'user_id',   'CASCADE'),
      ('approval_workflow_instances', 'approval_workflow_instances_delegated_from_id_fkey','delegated_from_id',   'user_accounts', 'user_id',   'SET NULL'),
      ('change_requests',             'change_requests_requested_by_id_fkey',              'requested_by_id',     'user_accounts', 'user_id',   'RESTRICT'),
      ('device_sync_jobs',            'device_sync_jobs_created_by_user_id_fkey',          'created_by_user_id',  'user_accounts', 'user_id',   'RESTRICT'),
      ('knowledge_rule_snapshots',    'knowledge_rule_snapshots_created_by_user_id_fkey',  'created_by_user_id',  'user_accounts', 'user_id',   'RESTRICT'),
      ('knowledge_rule_snapshots',    'knowledge_rule_snapshots_approved_by_user_id_fkey', 'approved_by_user_id', 'user_accounts', 'user_id',   'RESTRICT'),
      ('payroll_cycles',              'payroll_cycles_preparer_id_fkey',                   'preparer_id',         'user_accounts', 'user_id',   'RESTRICT'),
      ('payroll_cycles',              'payroll_cycles_approver_id_fkey',                   'approver_id',         'user_accounts', 'user_id',   'RESTRICT'),
      ('saved_daily_schedules',       'saved_daily_schedules_locked_by_user_id_fkey',      'locked_by_user_id',   'user_accounts', 'user_id',   'RESTRICT')
    ) AS t(child_table, conname, child_col, parent_table, parent_col, delete_action_sql)
  LOOP
    IF NOT EXISTS (
      SELECT 1
        FROM pg_constraint
       WHERE conname = g.conname
         AND conrelid = format('public.%I', g.child_table)::regclass
    ) THEN
      EXECUTE format(
        'ALTER TABLE public.%I ADD CONSTRAINT %I FOREIGN KEY (%I) REFERENCES public.%I (%I) ON DELETE %s ON UPDATE CASCADE;',
        g.child_table,
        g.conname,
        g.child_col,
        g.parent_table,
        g.parent_col,
        g.delete_action_sql
      );
    END IF;
  END LOOP;
END
$$;

-- -----------------------------------------------------------------------------
-- 4. Supporting B-tree Indexes for Newly Hardened FK Columns
--    Prevents sequential table scans on JOINs and parent DELETE/RESTRICT checks.
--    Sparse nullable columns use partial indexes (`WHERE col IS NOT NULL`).
-- -----------------------------------------------------------------------------
-- Non-nullable composite FKs
CREATE INDEX IF NOT EXISTS "deduction_carry_forwards_tenant_id_origin_cycle_id_idx"
  ON "deduction_carry_forwards" ("tenant_id", "origin_cycle_id");
CREATE INDEX IF NOT EXISTS "device_sync_group_devices_tenant_id_device_id_idx"
  ON "device_sync_group_devices" ("tenant_id", "device_id");
CREATE INDEX IF NOT EXISTS "employee_metric_entries_tenant_id_metric_def_id_idx"
  ON "employee_metric_entries" ("tenant_id", "metric_def_id");
CREATE INDEX IF NOT EXISTS "payroll_adjustments_tenant_id_employee_id_idx"
  ON "payroll_adjustments" ("tenant_id", "employee_id");
CREATE INDEX IF NOT EXISTS "payroll_adjustments_tenant_id_origin_cycle_id_idx"
  ON "payroll_adjustments" ("tenant_id", "origin_cycle_id");

-- Hot nullable composite FKs
CREATE INDEX IF NOT EXISTS "employees_tenant_id_pay_group_id_idx"
  ON "employees" ("tenant_id", "pay_group_id") WHERE "pay_group_id" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "payroll_cycles_tenant_id_pay_group_id_idx"
  ON "payroll_cycles" ("tenant_id", "pay_group_id") WHERE "pay_group_id" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "attendance_exceptions_tenant_id_employee_id_idx"
  ON "attendance_exceptions" ("tenant_id", "employee_id") WHERE "employee_id" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "attendance_exceptions_tenant_id_raw_log_id_idx"
  ON "attendance_exceptions" ("tenant_id", "raw_log_id") WHERE "raw_log_id" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "biometric_raw_logs_tenant_id_mapped_employee_id_idx"
  ON "biometric_raw_logs" ("tenant_id", "mapped_employee_id") WHERE "mapped_employee_id" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "biometric_raw_logs_tenant_id_mapped_enrollment_id_idx"
  ON "biometric_raw_logs" ("tenant_id", "mapped_enrollment_id") WHERE "mapped_enrollment_id" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "device_number_ranges_tenant_id_branch_id_idx"
  ON "device_number_ranges" ("tenant_id", "branch_id") WHERE "branch_id" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "device_number_ranges_tenant_id_device_id_idx"
  ON "device_number_ranges" ("tenant_id", "device_id") WHERE "device_id" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "device_sync_rules_tenant_id_group_id_idx"
  ON "device_sync_rules" ("tenant_id", "group_id") WHERE "group_id" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "employee_metric_entries_tenant_id_cycle_id_idx"
  ON "employee_metric_entries" ("tenant_id", "cycle_id") WHERE "cycle_id" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "enroll_id_ledger_tenant_id_employee_id_idx"
  ON "enroll_id_ledger" ("tenant_id", "employee_id") WHERE "employee_id" IS NOT NULL;

-- Sparse nullable composite FKs (partial indexes)
CREATE INDEX IF NOT EXISTS "approval_action_logs_tenant_id_worm_audit_id_idx"
  ON "approval_action_logs" ("tenant_id", "worm_audit_id") WHERE "worm_audit_id" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "approval_workflow_instances_tenant_id_change_request_id_idx"
  ON "approval_workflow_instances" ("tenant_id", "change_request_id") WHERE "change_request_id" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "attendance_adjustments_tenant_id_approval_workflow_id_idx"
  ON "attendance_adjustments" ("tenant_id", "approval_workflow_id") WHERE "approval_workflow_id" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "attendance_adjustments_tenant_id_origin_summary_id_idx"
  ON "attendance_adjustments" ("tenant_id", "origin_summary_id") WHERE "origin_summary_id" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "attendance_exceptions_tenant_id_approval_workflow_id_idx"
  ON "attendance_exceptions" ("tenant_id", "approval_workflow_id") WHERE "approval_workflow_id" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "biometric_devices_tenant_id_replaces_device_id_idx"
  ON "biometric_devices" ("tenant_id", "replaces_device_id") WHERE "replaces_device_id" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "change_requests_tenant_id_workflow_id_idx"
  ON "change_requests" ("tenant_id", "workflow_id") WHERE "workflow_id" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "daily_attendance_summaries_tenant_id_approval_workflow_id_idx"
  ON "daily_attendance_summaries" ("tenant_id", "approval_workflow_id") WHERE "approval_workflow_id" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "daily_attendance_summaries_tenant_id_duty_instance_id_idx"
  ON "daily_attendance_summaries" ("tenant_id", "duty_instance_id") WHERE "duty_instance_id" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "device_command_queue_tenant_id_enrollment_id_idx"
  ON "device_command_queue" ("tenant_id", "enrollment_id") WHERE "enrollment_id" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "device_command_queue_tenant_id_sync_job_id_idx"
  ON "device_command_queue" ("tenant_id", "sync_job_id") WHERE "sync_job_id" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "device_sync_jobs_tenant_id_approval_instance_id_idx"
  ON "device_sync_jobs" ("tenant_id", "approval_instance_id") WHERE "approval_instance_id" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "employee_biometric_credentials_tenant_id_source_device_id_idx"
  ON "employee_biometric_credentials" ("tenant_id", "source_device_id") WHERE "source_device_id" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "employee_metric_entries_tenant_id_approval_workflow_id_idx"
  ON "employee_metric_entries" ("tenant_id", "approval_workflow_id") WHERE "approval_workflow_id" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "employment_contracts_tenant_id_supersedes_contract_id_idx"
  ON "employment_contracts" ("tenant_id", "supersedes_contract_id") WHERE "supersedes_contract_id" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "knowledge_rule_snapshots_tenant_id_approval_workflow_id_idx"
  ON "knowledge_rule_snapshots" ("tenant_id", "approval_workflow_id") WHERE "approval_workflow_id" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "knowledge_rule_snapshots_tenant_id_revert_of_id_idx"
  ON "knowledge_rule_snapshots" ("tenant_id", "revert_of_id") WHERE "revert_of_id" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "knowledge_rule_snapshots_tenant_id_supersedes_id_idx"
  ON "knowledge_rule_snapshots" ("tenant_id", "supersedes_id") WHERE "supersedes_id" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "payroll_adjustments_tenant_id_approval_workflow_id_idx"
  ON "payroll_adjustments" ("tenant_id", "approval_workflow_id") WHERE "approval_workflow_id" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "payslip_line_items_tenant_id_adjustment_id_idx"
  ON "payslip_line_items" ("tenant_id", "adjustment_id") WHERE "adjustment_id" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "policy_overrides_tenant_id_approval_workflow_id_idx"
  ON "policy_overrides" ("tenant_id", "approval_workflow_id") WHERE "approval_workflow_id" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "policy_overrides_tenant_id_change_request_id_idx"
  ON "policy_overrides" ("tenant_id", "change_request_id") WHERE "change_request_id" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "policy_overrides_tenant_id_supersedes_id_idx"
  ON "policy_overrides" ("tenant_id", "supersedes_id") WHERE "supersedes_id" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "saved_daily_schedules_tenant_id_duty_instance_id_idx"
  ON "saved_daily_schedules" ("tenant_id", "duty_instance_id") WHERE "duty_instance_id" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "statutory_parameter_tables_tenant_id_supersedes_id_idx"
  ON "statutory_parameter_tables" ("tenant_id", "supersedes_id") WHERE "supersedes_id" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "worm_audit_logs_tenant_id_change_request_id_idx"
  ON "worm_audit_logs" ("tenant_id", "change_request_id") WHERE "change_request_id" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "worm_audit_logs_tenant_id_workflow_id_idx"
  ON "worm_audit_logs" ("tenant_id", "workflow_id") WHERE "workflow_id" IS NOT NULL;

-- Global IAM/Tenant FK indexes
CREATE INDEX IF NOT EXISTS "approval_action_logs_actor_user_id_idx"
  ON "approval_action_logs" ("actor_user_id");
CREATE INDEX IF NOT EXISTS "approval_action_logs_on_behalf_of_id_idx"
  ON "approval_action_logs" ("on_behalf_of_id") WHERE "on_behalf_of_id" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "approval_delegations_from_user_id_idx"
  ON "approval_delegations" ("from_user_id");
CREATE INDEX IF NOT EXISTS "approval_delegations_to_user_id_idx"
  ON "approval_delegations" ("to_user_id");
CREATE INDEX IF NOT EXISTS "approval_workflow_instances_delegated_from_id_idx"
  ON "approval_workflow_instances" ("delegated_from_id") WHERE "delegated_from_id" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "change_requests_requested_by_id_idx"
  ON "change_requests" ("requested_by_id");
CREATE INDEX IF NOT EXISTS "device_sync_jobs_created_by_user_id_idx"
  ON "device_sync_jobs" ("created_by_user_id");
CREATE INDEX IF NOT EXISTS "knowledge_rule_snapshots_created_by_user_id_idx"
  ON "knowledge_rule_snapshots" ("created_by_user_id") WHERE "created_by_user_id" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "knowledge_rule_snapshots_approved_by_user_id_idx"
  ON "knowledge_rule_snapshots" ("approved_by_user_id") WHERE "approved_by_user_id" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "payroll_cycles_preparer_id_idx"
  ON "payroll_cycles" ("preparer_id");
CREATE INDEX IF NOT EXISTS "payroll_cycles_approver_id_idx"
  ON "payroll_cycles" ("approver_id") WHERE "approver_id" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "saved_daily_schedules_locked_by_user_id_idx"
  ON "saved_daily_schedules" ("locked_by_user_id") WHERE "locked_by_user_id" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "user_sessions_active_tenant_id_idx"
  ON "user_sessions" ("active_tenant_id") WHERE "active_tenant_id" IS NOT NULL;

-- -----------------------------------------------------------------------------
-- 5. Least-Privilege Runtime Role Hardening (nexhr_app & PUBLIC)
--    - Fully revoke ALL access (including SELECT!) on _prisma_migrations
--    - Revoke write privileges on PostGIS spatial_ref_sys (SELECT-only)
--    - Re-assert WORM/append-only revocations on worm_audit_logs,
--      approval_action_logs, and biometric_raw_logs
--    - Revoke PUBLIC execute on verify_worm_audit_chain(UUID)
-- -----------------------------------------------------------------------------
DO $$
BEGIN
  IF to_regclass('public._prisma_migrations') IS NOT NULL THEN
    REVOKE ALL ON TABLE public._prisma_migrations FROM PUBLIC;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'nexhr_app') THEN
    IF to_regclass('public._prisma_migrations') IS NOT NULL THEN
      REVOKE ALL ON TABLE public._prisma_migrations FROM nexhr_app;
    END IF;
    IF to_regclass('public.spatial_ref_sys') IS NOT NULL THEN
      REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE public.spatial_ref_sys FROM nexhr_app;
    END IF;
    IF to_regclass('public.worm_audit_logs') IS NOT NULL THEN
      REVOKE UPDATE, DELETE, TRUNCATE ON TABLE public.worm_audit_logs FROM nexhr_app;
    END IF;
    IF to_regclass('public.approval_action_logs') IS NOT NULL THEN
      REVOKE UPDATE, DELETE, TRUNCATE ON TABLE public.approval_action_logs FROM nexhr_app;
    END IF;
    IF to_regclass('public.biometric_raw_logs') IS NOT NULL THEN
      REVOKE DELETE, TRUNCATE ON TABLE public.biometric_raw_logs FROM nexhr_app;
    END IF;

    REVOKE EXECUTE ON FUNCTION public.verify_worm_audit_chain(UUID) FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION public.verify_worm_audit_chain(UUID) TO nexhr_app;
  END IF;
END
$$;

COMMIT;
