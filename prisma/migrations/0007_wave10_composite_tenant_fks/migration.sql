-- =============================================================================
-- NEXHR Migration 0007: Wave 10 — Composite Tenant-Safe Foreign Keys
-- Upgrades ALL 46 remaining tenant-to-tenant FKs (45 single-column + 1
-- non-tenant-scoped composite payslip_line_items FK) to include tenant_id so
-- PostgreSQL physically rejects any cross-tenant reference even if RLS were
-- ever bypassed.
--
-- Notes:
--   - Global tables (tenants, user_accounts, user_sessions, scheduler_leases,
--     web_push_config) remain single-column as intended (66 tenant root FKs +
--     8 global IAM FKs unchanged).
--   - Already composite with tenant_id from migration 0006 (2 FKs unchanged):
--       feature_flags_tenant_id_branch_id_fkey
--       role_layout_preferences_tenant_id_role_id_fkey
--   - Nullable ON DELETE SET NULL FKs (11) use PostgreSQL 15+ column-list
--     syntax `ON DELETE SET NULL (<fk_col>)` so tenant_id is NEVER nulled.
--   - Forward-only, idempotent migration (safe on existing and fresh DBs).
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- 1. Ensure parent tables have UNIQUE (tenant_id, <pk>) constraints
--    (branches & roles already have theirs from migration 0006)
-- -----------------------------------------------------------------------------
DO $$
DECLARE
  u RECORD;
BEGIN
  FOR u IN
    SELECT * FROM (VALUES
      ('biometric_devices',        'biometric_devices_tenant_id_device_id_key',              'tenant_id, device_id'),
      ('branches',                 'branches_tenant_id_branch_id_key',                       'tenant_id, branch_id'),
      ('departments',              'departments_tenant_id_department_id_key',                'tenant_id, department_id'),
      ('employees',                'employees_tenant_id_employee_id_key',                    'tenant_id, employee_id'),
      ('holiday_calendars',        'holiday_calendars_tenant_id_holiday_id_key',             'tenant_id, holiday_id'),
      ('job_requisitions',         'job_requisitions_tenant_id_job_id_key',                  'tenant_id, job_id'),
      ('knowledge_rule_snapshots', 'knowledge_rule_snapshots_tenant_id_snapshot_id_key',     'tenant_id, snapshot_id'),
      ('leave_types',              'leave_types_tenant_id_leave_type_id_key',                'tenant_id, leave_type_id'),
      ('payroll_cycles',           'payroll_cycles_tenant_id_cycle_id_key',                  'tenant_id, cycle_id'),
      ('payslips',                 'payslips_tenant_id_cycle_id_payslip_seq_key',            'tenant_id, cycle_id, payslip_seq'),
      ('roles',                    'roles_tenant_id_role_id_key',                            'tenant_id, role_id'),
      ('saved_daily_schedules',    'saved_daily_schedules_tenant_id_daily_sched_id_key',     'tenant_id, daily_sched_id'),
      ('shift_schedules',          'shift_schedules_tenant_id_shift_id_key',                 'tenant_id, shift_id'),
      ('staff_advances',           'staff_advances_tenant_id_advance_id_key',                'tenant_id, advance_id'),
      ('tenant_memberships',       'tenant_memberships_tenant_id_membership_id_key',         'tenant_id, membership_id')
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
-- 2. Replace 45 single-column + 1 non-tenant composite FKs with tenant-safe
--    composite FKs preserving exact ON DELETE / ON UPDATE behavior.
-- -----------------------------------------------------------------------------
DO $$
DECLARE
  f RECORD;
BEGIN
  FOR f IN
    SELECT * FROM (VALUES
      -- child_table, old_conname, new_conname, child_cols_sql, parent_table, parent_cols_sql, delete_action_sql
      ('approval_workflow_instances', 'approval_workflow_instances_snapshot_id_fkey',            'approval_workflow_instances_tenant_id_snapshot_id_fkey',            'tenant_id, snapshot_id',              'knowledge_rule_snapshots', 'tenant_id, snapshot_id',              'RESTRICT'),
      ('attendance_punches',          'attendance_punches_branch_id_fkey',                       'attendance_punches_tenant_id_branch_id_fkey',                       'tenant_id, branch_id',                'branches',                 'tenant_id, branch_id',                'RESTRICT'),
      ('attendance_punches',          'attendance_punches_daily_sched_id_fkey',                  'attendance_punches_tenant_id_daily_sched_id_fkey',                  'tenant_id, daily_sched_id',           'saved_daily_schedules',    'tenant_id, daily_sched_id',           'SET NULL (daily_sched_id)'),
      ('attendance_punches',          'attendance_punches_device_id_fkey',                       'attendance_punches_tenant_id_device_id_fkey',                       'tenant_id, device_id',                'biometric_devices',        'tenant_id, device_id',                'RESTRICT'),
      ('attendance_punches',          'attendance_punches_employee_id_fkey',                     'attendance_punches_tenant_id_employee_id_fkey',                     'tenant_id, employee_id',              'employees',                'tenant_id, employee_id',              'RESTRICT'),
      ('attendance_punches',          'attendance_punches_shift_id_fkey',                        'attendance_punches_tenant_id_shift_id_fkey',                        'tenant_id, shift_id',                 'shift_schedules',          'tenant_id, shift_id',                 'SET NULL (shift_id)'),
      ('biometric_devices',           'biometric_devices_branch_id_fkey',                        'biometric_devices_tenant_id_branch_id_fkey',                        'tenant_id, branch_id',                'branches',                 'tenant_id, branch_id',                'RESTRICT'),
      ('biometric_raw_logs',          'biometric_raw_logs_device_id_fkey',                       'biometric_raw_logs_tenant_id_device_id_fkey',                       'tenant_id, device_id',                'biometric_devices',        'tenant_id, device_id',                'RESTRICT'),
      ('candidate_applications',      'candidate_applications_converted_employee_id_fkey',       'candidate_applications_tenant_id_converted_employee_id_fkey',       'tenant_id, converted_employee_id',    'employees',                'tenant_id, employee_id',              'SET NULL (converted_employee_id)'),
      ('candidate_applications',      'candidate_applications_job_id_fkey',                      'candidate_applications_tenant_id_job_id_fkey',                      'tenant_id, job_id',                   'job_requisitions',         'tenant_id, job_id',                   'CASCADE'),
      ('departments',                 'departments_branch_id_fkey',                              'departments_tenant_id_branch_id_fkey',                              'tenant_id, branch_id',                'branches',                 'tenant_id, branch_id',                'SET NULL (branch_id)'),
      ('departments',                 'departments_parent_dept_id_fkey',                         'departments_tenant_id_parent_dept_id_fkey',                         'tenant_id, parent_dept_id',           'departments',              'tenant_id, department_id',            'SET NULL (parent_dept_id)'),
      ('device_command_queue',        'device_command_queue_device_id_fkey',                     'device_command_queue_tenant_id_device_id_fkey',                     'tenant_id, device_id',                'biometric_devices',        'tenant_id, device_id',                'RESTRICT'),
      ('device_user_inventory',       'device_user_inventory_device_id_fkey',                    'device_user_inventory_tenant_id_device_id_fkey',                    'tenant_id, device_id',                'biometric_devices',        'tenant_id, device_id',                'RESTRICT'),
      ('employee_device_enrollments', 'employee_device_enrollments_device_id_fkey',              'employee_device_enrollments_tenant_id_device_id_fkey',              'tenant_id, device_id',                'biometric_devices',        'tenant_id, device_id',                'RESTRICT'),
      ('employees',                   'employees_branch_id_fkey',                                'employees_tenant_id_branch_id_fkey',                                'tenant_id, branch_id',                'branches',                 'tenant_id, branch_id',                'RESTRICT'),
      ('employees',                   'employees_department_id_fkey',                            'employees_tenant_id_department_id_fkey',                            'tenant_id, department_id',            'departments',              'tenant_id, department_id',            'RESTRICT'),
      ('employees',                   'employees_manager_id_fkey',                               'employees_tenant_id_manager_id_fkey',                               'tenant_id, manager_id',               'employees',                'tenant_id, employee_id',              'SET NULL (manager_id)'),
      ('employment_contracts',        'employment_contracts_employee_id_fkey',                   'employment_contracts_tenant_id_employee_id_fkey',                   'tenant_id, employee_id',              'employees',                'tenant_id, employee_id',              'CASCADE'),
      ('job_requisitions',            'job_requisitions_department_id_fkey',                     'job_requisitions_tenant_id_department_id_fkey',                     'tenant_id, department_id',            'departments',              'tenant_id, department_id',            'RESTRICT'),
      ('job_requisitions',            'job_requisitions_snapshot_id_fkey',                       'job_requisitions_tenant_id_snapshot_id_fkey',                       'tenant_id, snapshot_id',              'knowledge_rule_snapshots', 'tenant_id, snapshot_id',              'RESTRICT'),
      ('leave_balances',              'leave_balances_employee_id_fkey',                         'leave_balances_tenant_id_employee_id_fkey',                         'tenant_id, employee_id',              'employees',                'tenant_id, employee_id',              'CASCADE'),
      ('leave_balances',              'leave_balances_leave_type_id_fkey',                       'leave_balances_tenant_id_leave_type_id_fkey',                       'tenant_id, leave_type_id',            'leave_types',              'tenant_id, leave_type_id',            'RESTRICT'),
      ('leave_requests',              'leave_requests_employee_id_fkey',                         'leave_requests_tenant_id_employee_id_fkey',                         'tenant_id, employee_id',              'employees',                'tenant_id, employee_id',              'CASCADE'),
      ('leave_requests',              'leave_requests_leave_type_id_fkey',                       'leave_requests_tenant_id_leave_type_id_fkey',                       'tenant_id, leave_type_id',            'leave_types',              'tenant_id, leave_type_id',            'SET NULL (leave_type_id)'),
      ('payroll_cycles',              'payroll_cycles_branch_id_fkey',                           'payroll_cycles_tenant_id_branch_id_fkey',                           'tenant_id, branch_id',                'branches',                 'tenant_id, branch_id',                'SET NULL (branch_id)'),
      ('payroll_cycles',              'payroll_cycles_snapshot_id_fkey',                         'payroll_cycles_tenant_id_snapshot_id_fkey',                         'tenant_id, snapshot_id',              'knowledge_rule_snapshots', 'tenant_id, snapshot_id',              'RESTRICT'),
      ('payslip_line_items',          'payslip_line_items_cycle_id_payslip_seq_fkey',            'payslip_line_items_tenant_id_cycle_id_payslip_seq_fkey',            'tenant_id, cycle_id, payslip_seq',    'payslips',                 'tenant_id, cycle_id, payslip_seq',    'CASCADE'),
      ('payslips',                    'payslips_cycle_id_fkey',                                  'payslips_tenant_id_cycle_id_fkey',                                  'tenant_id, cycle_id',                 'payroll_cycles',           'tenant_id, cycle_id',                 'CASCADE'),
      ('payslips',                    'payslips_employee_id_fkey',                               'payslips_tenant_id_employee_id_fkey',                               'tenant_id, employee_id',              'employees',                'tenant_id, employee_id',              'RESTRICT'),
      ('policy_overrides',            'policy_overrides_branch_id_fkey',                         'policy_overrides_tenant_id_branch_id_fkey',                         'tenant_id, branch_id',                'branches',                 'tenant_id, branch_id',                'CASCADE'),
      ('policy_overrides',            'policy_overrides_department_id_fkey',                     'policy_overrides_tenant_id_department_id_fkey',                     'tenant_id, department_id',            'departments',              'tenant_id, department_id',            'CASCADE'),
      ('policy_overrides',            'policy_overrides_employee_id_fkey',                       'policy_overrides_tenant_id_employee_id_fkey',                       'tenant_id, employee_id',              'employees',                'tenant_id, employee_id',              'CASCADE'),
      ('policy_overrides',            'policy_overrides_snapshot_id_fkey',                       'policy_overrides_tenant_id_snapshot_id_fkey',                       'tenant_id, snapshot_id',              'knowledge_rule_snapshots', 'tenant_id, snapshot_id',              'RESTRICT'),
      ('role_grants',                 'role_grants_role_id_fkey',                                'role_grants_tenant_id_role_id_fkey',                                'tenant_id, role_id',                  'roles',                    'tenant_id, role_id',                  'CASCADE'),
      ('rule_execution_traces',       'rule_execution_traces_snapshot_id_fkey',                  'rule_execution_traces_tenant_id_snapshot_id_fkey',                  'tenant_id, snapshot_id',              'knowledge_rule_snapshots', 'tenant_id, snapshot_id',              'CASCADE'),
      ('saved_daily_schedules',       'saved_daily_schedules_employee_id_fkey',                  'saved_daily_schedules_tenant_id_employee_id_fkey',                  'tenant_id, employee_id',              'employees',                'tenant_id, employee_id',              'CASCADE'),
      ('saved_daily_schedules',       'saved_daily_schedules_holiday_id_fkey',                   'saved_daily_schedules_tenant_id_holiday_id_fkey',                   'tenant_id, holiday_id',               'holiday_calendars',        'tenant_id, holiday_id',               'SET NULL (holiday_id)'),
      ('saved_daily_schedules',       'saved_daily_schedules_shift_id_fkey',                     'saved_daily_schedules_tenant_id_shift_id_fkey',                     'tenant_id, shift_id',                 'shift_schedules',          'tenant_id, shift_id',                 'SET NULL (shift_id)'),
      ('shift_schedules',             'shift_schedules_branch_id_fkey',                          'shift_schedules_tenant_id_branch_id_fkey',                          'tenant_id, branch_id',                'branches',                 'tenant_id, branch_id',                'SET NULL (branch_id)'),
      ('staff_advance_deductions',    'staff_advance_deductions_advance_id_fkey',                'staff_advance_deductions_tenant_id_advance_id_fkey',                'tenant_id, advance_id',               'staff_advances',           'tenant_id, advance_id',               'RESTRICT'),
      ('staff_advance_deductions',    'staff_advance_deductions_cycle_id_fkey',                  'staff_advance_deductions_tenant_id_cycle_id_fkey',                  'tenant_id, cycle_id',                 'payroll_cycles',           'tenant_id, cycle_id',                 'RESTRICT'),
      ('staff_advances',              'staff_advances_employee_id_fkey',                         'staff_advances_tenant_id_employee_id_fkey',                         'tenant_id, employee_id',              'employees',                'tenant_id, employee_id',              'RESTRICT'),
      ('user_roles',                  'user_roles_membership_id_fkey',                           'user_roles_tenant_id_membership_id_fkey',                           'tenant_id, membership_id',            'tenant_memberships',       'tenant_id, membership_id',            'CASCADE'),
      ('user_roles',                  'user_roles_role_id_fkey',                                 'user_roles_tenant_id_role_id_fkey',                                 'tenant_id, role_id',                  'roles',                    'tenant_id, role_id',                  'CASCADE'),
      ('worm_audit_logs',             'worm_audit_logs_snapshot_id_fkey',                        'worm_audit_logs_tenant_id_snapshot_id_fkey',                        'tenant_id, snapshot_id',              'knowledge_rule_snapshots', 'tenant_id, snapshot_id',              'RESTRICT')
    ) AS t(child_table, old_conname, new_conname, child_cols_sql, parent_table, parent_cols_sql, delete_action_sql)
  LOOP
    EXECUTE format(
      'ALTER TABLE public.%I DROP CONSTRAINT IF EXISTS %I;',
      f.child_table,
      f.old_conname
    );

    IF NOT EXISTS (
      SELECT 1
        FROM pg_constraint
       WHERE conname = f.new_conname
         AND conrelid = format('public.%I', f.child_table)::regclass
    ) THEN
      EXECUTE format(
        'ALTER TABLE public.%I ADD CONSTRAINT %I FOREIGN KEY (%s) REFERENCES public.%I (%s) ON DELETE %s ON UPDATE CASCADE;',
        f.child_table,
        f.new_conname,
        f.child_cols_sql,
        f.parent_table,
        f.parent_cols_sql,
        f.delete_action_sql
      );
    END IF;
  END LOOP;
END
$$;

COMMIT;
