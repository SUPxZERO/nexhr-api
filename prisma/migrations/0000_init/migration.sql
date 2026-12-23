-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateExtension
CREATE EXTENSION IF NOT EXISTS "btree_gist";

-- CreateExtension
CREATE EXTENSION IF NOT EXISTS "postgis";

-- CreateExtension
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- CreateExtension
CREATE EXTENSION IF NOT EXISTS "vector";

-- CreateEnum
CREATE TYPE "GrantEffect" AS ENUM ('ALLOW', 'DENY');

-- CreateEnum
CREATE TYPE "ScopeTier" AS ENUM ('SELF', 'GROUP', 'BRANCH', 'TENANT');

-- CreateEnum
CREATE TYPE "ContractType" AS ENUM ('UDC', 'FDC');

-- CreateEnum
CREATE TYPE "PolicyLayerScope" AS ENUM ('COMPANY', 'BRANCH', 'DEPT', 'EMPLOYEE');

-- CreateEnum
CREATE TYPE "PunchSource" AS ENUM ('DEVICE_WS', 'ADMS', 'TCP', 'PWA', 'QR', 'TELEGRAM', 'MANUAL_ADJUSTED');

-- CreateEnum
CREATE TYPE "BiometricProtocol" AS ENUM ('TIMMY_AIFACE_WS', 'TIMMY_AIFACE_HTTP', 'ZKTECO_ADMS', 'TCP_RAW');

-- CreateEnum
CREATE TYPE "AttendanceMode" AS ENUM ('FIXED_SHIFT', 'MULTI_SEGMENT_SPLIT', 'CROSS_DAY_CONTINUOUS', 'OPEN_FLEX_HOURS', 'SINGLE_SCAN_PRESENCE', 'N_SCAN_PRESENCE', 'AUTO_MATCH_SHIFT_POOL', 'EXEMPT_AUTO_PRESENT');

-- CreateEnum
CREATE TYPE "PayBasis" AS ENUM ('MONTHLY_FIXED', 'DAILY_RATE', 'HOURLY_RATE', 'PIECE_UNIT_RATE', 'COMMISSION_KPI', 'HYBRID');

-- CreateEnum
CREATE TYPE "DivisorMode" AS ENUM ('FIXED_26', 'CALENDAR_DAYS', 'SCHEDULED_WORKING_DAYS');

-- CreateEnum
CREATE TYPE "MetricAggregation" AS ENUM ('SUM', 'AVG', 'MAX', 'COUNT', 'LAST');

-- CreateEnum
CREATE TYPE "MetricSource" AS ENUM ('ATTENDANCE_ENGINE', 'MANUAL_ENTRY', 'CSV_IMPORT', 'WEBHOOK_API');

-- CreateEnum
CREATE TYPE "ComponentPhase" AS ENUM ('EARNING', 'STATUTORY', 'DEDUCTION', 'EMPLOYER_CONTRIB');

-- CreateEnum
CREATE TYPE "ComponentCalcMode" AS ENUM ('FIXED', 'RATE_X_METRIC', 'PERCENT_OF', 'TIERED_BRACKET', 'FORMULA_AST', 'STATUTORY_NSSF', 'STATUTORY_TOS', 'STATUTORY_PRAKAS443', 'STATUTORY_FDC');

-- CreateEnum
CREATE TYPE "TaxTreatment" AS ENUM ('TAXABLE_TOS', 'FRINGE_BENEFIT_20PCT', 'TAX_EXEMPT');

-- CreateEnum
CREATE TYPE "ShortfallPolicy" AS ENUM ('CARRY_FORWARD', 'PARTIAL', 'WRITE_OFF_APPROVAL', 'BLOCK');

-- CreateEnum
CREATE TYPE "StageMode" AS ENUM ('SEQ', 'PAR_ALL', 'PAR_ANY');

-- CreateEnum
CREATE TYPE "ChangeRequestStatus" AS ENUM ('DRAFT', 'SANDBOXED', 'PENDING_APPROVAL', 'APPROVED', 'PUBLISHED', 'REJECTED', 'INVALIDATED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "DeviceSyncMode" AS ENUM ('AUTO_SYNC', 'MANUAL_ON_DEMAND', 'READ_ONLY_PULL');

-- CreateEnum
CREATE TYPE "DeviceStatus" AS ENUM ('PENDING_APPROVAL', 'ACTIVE', 'QUARANTINED', 'DECOMMISSIONED');

-- CreateEnum
CREATE TYPE "DeviceCommandType" AS ENUM ('SET_USER_INFO', 'GET_USER_INFO', 'GET_USER_LIST', 'DELETE_USER', 'GET_NEW_LOG', 'GET_ALL_LOG', 'SET_TIME');

-- CreateEnum
CREATE TYPE "DeviceDisplayNameMode" AS ENUM ('EN_ONLY', 'KH_EN');

-- CreateEnum
CREATE TYPE "EnrollRangeScope" AS ENUM ('BRANCH', 'DEVICE', 'TENANT');

-- CreateEnum
CREATE TYPE "EnrollRecyclePolicy" AS ENUM ('NEVER', 'COOLDOWN');

-- CreateEnum
CREATE TYPE "EnrollLedgerKind" AS ENUM ('ASSIGNED', 'LEGACY_FOREIGN', 'RESERVED');

-- CreateEnum
CREATE TYPE "BiometricCredentialType" AS ENUM ('FP', 'PIN', 'CARD', 'FACE_PHOTO', 'FACE_TEMPLATE', 'PALM');

-- CreateEnum
CREATE TYPE "SyncRuleEffect" AS ENUM ('INCLUDE', 'EXCLUDE');

-- CreateEnum
CREATE TYPE "SyncJobStatus" AS ENUM ('DRAFT_PLAN', 'PENDING_APPROVAL', 'RUNNING', 'COMPLETED', 'FAILED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "EnrollmentSyncState" AS ENUM ('PENDING_PUSH', 'IN_SYNC', 'PENDING_DELETE', 'DELETED', 'COLLISION', 'FAILED');

-- CreateEnum
CREATE TYPE "RawLogMapStatus" AS ENUM ('PENDING', 'MAPPED', 'UNMAPPED_ENROLL_ID', 'POST_TERMINATION', 'DUPLICATE');

-- CreateEnum
CREATE TYPE "FsmState" AS ENUM ('CHECKED_IN', 'MEAL_BREAK_OUT', 'MEAL_BREAK_IN', 'CHECKED_OUT', 'OVERTIME_OUT');

-- CreateEnum
CREATE TYPE "LeaveStatus" AS ENUM ('DRAFT', 'PENDING', 'APPROVED', 'REJECTED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "ApprovalDecision" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'ESCALATED', 'CANCELLED', 'REVISION_REQUESTED', 'EXPIRED', 'INVALIDATED', 'EDITED_AND_APPROVED');

-- CreateEnum
CREATE TYPE "PayrollCycleType" AS ENUM ('MONTHLY', 'BIMONTHLY_15D', 'WEEKLY', 'TEN_DAY', 'OFF_CYCLE', 'CUSTOM');

-- CreateEnum
CREATE TYPE "PayrollCycleStatus" AS ENUM ('DRAFT', 'CALCULATED', 'RECONCILED', 'APPROVED', 'LOCKED', 'PAID', 'VOIDED');

-- CreateEnum
CREATE TYPE "DepartureReason" AS ENUM ('RESIGNATION', 'TERMINATION_CAUSE', 'TERMINATION_NO_CAUSE', 'FDC_EXPIRY', 'RETIREMENT', 'MUTUAL_AGREEMENT', 'PROBATION_FAIL');

-- CreateEnum
CREATE TYPE "JobStatus" AS ENUM ('DRAFT', 'OPEN', 'CLOSED');

-- CreateEnum
CREATE TYPE "RankTier" AS ENUM ('A', 'B', 'C', 'D');

-- CreateEnum
CREATE TYPE "RuleModuleKey" AS ENUM ('AUTH_RBAC', 'ATTENDANCE_LEAVE', 'PAYROLL', 'PAY_COMPONENTS', 'RECRUITMENT', 'APPROVAL_ROUTING', 'SCHEDULING', 'LEAVE_POLICY', 'CUSTOM_FIELDS');

-- CreateEnum
CREATE TYPE "OutboxStatus" AS ENUM ('PENDING', 'SENDING', 'SENT', 'FAILED', 'DEAD_LETTER');

-- CreateEnum
CREATE TYPE "AdvanceStatus" AS ENUM ('ACTIVE', 'PAID_OFF', 'CANCELLED');

-- CreateTable
CREATE TABLE "tenants" (
    "tenant_id" UUID NOT NULL DEFAULT uuid_generate_v4(),
    "company_name" VARCHAR(200) NOT NULL,
    "khmer_name" VARCHAR(200) NOT NULL,
    "tax_id" VARCHAR(64),
    "domain_slug" VARCHAR(100) NOT NULL,
    "status" VARCHAR(32) NOT NULL DEFAULT 'ACTIVE',
    "default_currency" VARCHAR(8) NOT NULL DEFAULT 'USD',
    "retention_policy_json" JSONB,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "tenants_pkey" PRIMARY KEY ("tenant_id")
);

-- CreateTable
CREATE TABLE "branches" (
    "branch_id" UUID NOT NULL DEFAULT uuid_generate_v4(),
    "tenant_id" UUID NOT NULL,
    "branch_name" VARCHAR(200) NOT NULL,
    "is_pilot" BOOLEAN NOT NULL DEFAULT false,
    "geofence_polygon" geometry(Polygon, 4326),
    "center_point" geography(Point, 4326),
    "radius_meters" INTEGER NOT NULL DEFAULT 150,
    "device_ips" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "branches_pkey" PRIMARY KEY ("branch_id")
);

-- CreateTable
CREATE TABLE "departments" (
    "department_id" UUID NOT NULL DEFAULT uuid_generate_v4(),
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID,
    "parent_dept_id" UUID,
    "dept_name" VARCHAR(200) NOT NULL,
    "cost_center_code" VARCHAR(64),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "departments_pkey" PRIMARY KEY ("department_id")
);

-- CreateTable
CREATE TABLE "user_accounts" (
    "user_id" UUID NOT NULL DEFAULT uuid_generate_v4(),
    "email" VARCHAR(255) NOT NULL,
    "password_hash" TEXT NOT NULL,
    "token_version" INTEGER NOT NULL DEFAULT 1,
    "mfa_enabled" BOOLEAN NOT NULL DEFAULT false,
    "totp_secret_enc" TEXT,
    "webauthn_credentials_json" JSONB,
    "passkey_sign_count" BIGINT NOT NULL DEFAULT 0,
    "telegram_chat_id" VARCHAR(64),
    "telegram_link_token_hash" CHAR(64),
    "is_system_principal" BOOLEAN NOT NULL DEFAULT false,
    "status" VARCHAR(32) NOT NULL DEFAULT 'ACTIVE',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "user_accounts_pkey" PRIMARY KEY ("user_id")
);

-- CreateTable
CREATE TABLE "roles" (
    "role_id" UUID NOT NULL DEFAULT uuid_generate_v4(),
    "tenant_id" UUID NOT NULL,
    "role_name" VARCHAR(128) NOT NULL,
    "permission_strings" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "role_version" INTEGER NOT NULL DEFAULT 1,
    "is_system_default" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "roles_pkey" PRIMARY KEY ("role_id")
);

-- CreateTable
CREATE TABLE "role_grants" (
    "grant_id" UUID NOT NULL DEFAULT uuid_generate_v4(),
    "tenant_id" UUID NOT NULL,
    "role_id" UUID NOT NULL,
    "effect" "GrantEffect" NOT NULL DEFAULT 'ALLOW',
    "permission_target" VARCHAR(255) NOT NULL,
    "scope_tier" "ScopeTier" NOT NULL DEFAULT 'SELF',
    "conditions_json" JSONB,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "role_grants_pkey" PRIMARY KEY ("grant_id")
);

-- CreateTable
CREATE TABLE "employees" (
    "employee_id" UUID NOT NULL DEFAULT uuid_generate_v4(),
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "department_id" UUID NOT NULL,
    "manager_id" UUID,
    "user_id" UUID,
    "employee_code" VARCHAR(64) NOT NULL,
    "full_name_en" VARCHAR(200) NOT NULL,
    "full_name_kh" VARCHAR(200) NOT NULL,
    "national_id_enc" TEXT,
    "nssf_id" VARCHAR(64),
    "bank_code" VARCHAR(32),
    "bank_account_enc" TEXT,
    "dependents_count" INTEGER NOT NULL DEFAULT 0,
    "residency_status" VARCHAR(32) NOT NULL DEFAULT 'RESIDENT',
    "enable_salary_tax" BOOLEAN NOT NULL DEFAULT true,
    "enable_seniority" BOOLEAN NOT NULL DEFAULT true,
    "pay_group_id" UUID,
    "device_pin" VARCHAR(32),
    "version" INTEGER NOT NULL DEFAULT 1,
    "hire_date" DATE NOT NULL,
    "termination_date" DATE,
    "departure_reason" "DepartureReason",
    "status" VARCHAR(32) NOT NULL DEFAULT 'ACTIVE',
    "opening_6m_wage_history" JSONB,
    "opening_worked_days_in_semester" INTEGER NOT NULL DEFAULT 0,
    "opening_leave_balances" JSONB,
    "custom_fields" JSONB,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "employees_pkey" PRIMARY KEY ("employee_id")
);

-- CreateTable
CREATE TABLE "employment_contracts" (
    "contract_id" UUID NOT NULL DEFAULT uuid_generate_v4(),
    "tenant_id" UUID NOT NULL,
    "employee_id" UUID NOT NULL,
    "contract_type" "ContractType" NOT NULL,
    "pay_basis" "PayBasis" NOT NULL DEFAULT 'MONTHLY_FIXED',
    "base_salary_enc" TEXT NOT NULL,
    "salary_currency" VARCHAR(8) NOT NULL DEFAULT 'USD',
    "valid_from" DATE NOT NULL,
    "valid_to" DATE,
    "system_valid_from" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "supersedes_contract_id" UUID,
    "version" INTEGER NOT NULL DEFAULT 1,
    "cumulative_fdc_months" DECIMAL(6,2) NOT NULL DEFAULT 0,
    "prior_cumulative_fdc_months" DECIMAL(6,2) NOT NULL DEFAULT 0,
    "prior_fdc_start_date" DATE,
    "prior_fdc_gross_wages_total" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "probation_months" INTEGER NOT NULL DEFAULT 3,
    "tacit_udc_conversion_pending" BOOLEAN NOT NULL DEFAULT false,
    "status" VARCHAR(32) NOT NULL DEFAULT 'RUNNING',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "employment_contracts_pkey" PRIMARY KEY ("contract_id")
);

-- CreateTable
CREATE TABLE "shift_schedules" (
    "shift_id" UUID NOT NULL DEFAULT uuid_generate_v4(),
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID,
    "shift_name" VARCHAR(128) NOT NULL,
    "start_time" VARCHAR(8),
    "end_time" VARCHAR(8),
    "segments_json" JSONB,
    "end_day_offset" INTEGER NOT NULL DEFAULT 0,
    "duration_minutes" INTEGER,
    "crosses_midnight" BOOLEAN NOT NULL DEFAULT false,
    "break_minutes" INTEGER NOT NULL DEFAULT 60,
    "break_paid" BOOLEAN NOT NULL DEFAULT false,
    "valid_from" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "valid_to" TIMESTAMPTZ(6),
    "version" INTEGER NOT NULL DEFAULT 1,
    "grace_minutes" INTEGER NOT NULL DEFAULT 15,
    "rounding_minutes" INTEGER NOT NULL DEFAULT 5,
    "priority" INTEGER NOT NULL DEFAULT 100,
    "weekly_pattern_json" JSONB NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "shift_schedules_pkey" PRIMARY KEY ("shift_id")
);

-- CreateTable
CREATE TABLE "saved_daily_schedules" (
    "daily_sched_id" UUID NOT NULL DEFAULT uuid_generate_v4(),
    "tenant_id" UUID NOT NULL,
    "shift_id" UUID,
    "holiday_id" UUID,
    "employee_id" UUID NOT NULL,
    "duty_instance_id" UUID,
    "attendance_mode" "AttendanceMode" NOT NULL DEFAULT 'FIXED_SHIFT',
    "work_date" DATE NOT NULL,
    "resolved_shift_snap" JSONB NOT NULL,
    "is_night_22_05" BOOLEAN NOT NULL DEFAULT false,
    "is_locked" BOOLEAN NOT NULL DEFAULT false,
    "locked_by_user_id" UUID,
    "locked_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "saved_daily_schedules_pkey" PRIMARY KEY ("daily_sched_id")
);

-- CreateTable
CREATE TABLE "holiday_calendars" (
    "holiday_id" UUID NOT NULL DEFAULT uuid_generate_v4(),
    "tenant_id" UUID NOT NULL,
    "official_kh_date" DATE NOT NULL,
    "observed_date" DATE NOT NULL,
    "holiday_name_kh" VARCHAR(200) NOT NULL,
    "holiday_name_en" VARCHAR(200) NOT NULL,
    "calendar_mode" VARCHAR(16) NOT NULL DEFAULT 'FOLLOW',
    "clash_rules" JSONB NOT NULL,
    "year" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "holiday_calendars_pkey" PRIMARY KEY ("holiday_id")
);

-- CreateTable
CREATE TABLE "policy_overrides" (
    "override_id" UUID NOT NULL DEFAULT uuid_generate_v4(),
    "tenant_id" UUID NOT NULL,
    "snapshot_id" UUID NOT NULL,
    "branch_id" UUID,
    "department_id" UUID,
    "employee_id" UUID,
    "layer_scope" "PolicyLayerScope" NOT NULL,
    "override_rules_json" JSONB NOT NULL,
    "effective_policy" JSONB,
    "valid_from" TIMESTAMPTZ(6) NOT NULL,
    "valid_to" TIMESTAMPTZ(6),
    "status" VARCHAR(32) NOT NULL DEFAULT 'PUBLISHED',
    "approval_workflow_id" UUID,
    "change_request_id" UUID,
    "supersedes_id" UUID,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "policy_overrides_pkey" PRIMARY KEY ("override_id")
);

-- CreateTable
CREATE TABLE "attendance_punches" (
    "punch_id" UUID NOT NULL DEFAULT uuid_generate_v4(),
    "tenant_id" UUID NOT NULL,
    "employee_id" UUID NOT NULL,
    "shift_id" UUID,
    "daily_sched_id" UUID,
    "branch_id" UUID NOT NULL,
    "device_id" UUID,
    "raw_log_id" UUID,
    "punched_at" TIMESTAMPTZ(6) NOT NULL,
    "server_received_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "clock_skew_seconds" INTEGER NOT NULL DEFAULT 0,
    "source" "PunchSource" NOT NULL,
    "geo_point" geography(Point, 4326),
    "geofence_valid" BOOLEAN NOT NULL DEFAULT true,
    "debounced" BOOLEAN NOT NULL DEFAULT false,
    "accuracy_meters" DECIMAL(8,2),
    "fsm_state" "FsmState",
    "overtime_minutes" INTEGER NOT NULL DEFAULT 0,
    "night_minutes_22_05" INTEGER NOT NULL DEFAULT 0,
    "risk_score" INTEGER NOT NULL DEFAULT 0,
    "selfie_object_key" VARCHAR(512),
    "client_request_id" VARCHAR(64),
    "idempotency_key" VARCHAR(64) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "attendance_punches_pkey" PRIMARY KEY ("punch_id")
);

-- CreateTable
CREATE TABLE "leave_requests" (
    "leave_id" UUID NOT NULL DEFAULT uuid_generate_v4(),
    "tenant_id" UUID NOT NULL,
    "employee_id" UUID NOT NULL,
    "leave_type_id" UUID,
    "leave_type" VARCHAR(64) NOT NULL,
    "start_date" TIMESTAMPTZ(6) NOT NULL,
    "end_date" TIMESTAMPTZ(6) NOT NULL,
    "leave_range" tstzrange,
    "total_days" DECIMAL(5,2) NOT NULL,
    "sick_month_tier" INTEGER,
    "status" "LeaveStatus" NOT NULL DEFAULT 'PENDING',
    "reason" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "leave_requests_pkey" PRIMARY KEY ("leave_id")
);

-- CreateTable
CREATE TABLE "approval_workflow_instances" (
    "workflow_id" UUID NOT NULL DEFAULT uuid_generate_v4(),
    "tenant_id" UUID NOT NULL,
    "snapshot_id" UUID,
    "change_request_id" UUID,
    "requester_id" UUID NOT NULL,
    "approver_id" UUID,
    "delegated_from_id" UUID,
    "target_entity_type" VARCHAR(64) NOT NULL,
    "target_entity_id" VARCHAR(128) NOT NULL,
    "target_version" INTEGER NOT NULL DEFAULT 1,
    "payload_hash" CHAR(64) NOT NULL DEFAULT '',
    "current_stage" INTEGER NOT NULL DEFAULT 1,
    "total_stages" INTEGER NOT NULL DEFAULT 1,
    "steps_snapshot" JSONB,
    "decision" "ApprovalDecision" NOT NULL DEFAULT 'PENDING',
    "due_at" TIMESTAMPTZ(6),
    "escalate_at" TIMESTAMPTZ(6),
    "decided_at" TIMESTAMPTZ(6),
    "comment" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "approval_workflow_instances_pkey" PRIMARY KEY ("workflow_id")
);

-- CreateTable
CREATE TABLE "payroll_cycles" (
    "cycle_id" UUID NOT NULL DEFAULT uuid_generate_v4(),
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID,
    "pay_group_id" UUID,
    "snapshot_id" UUID NOT NULL,
    "period_month" VARCHAR(7) NOT NULL,
    "cycle_code" VARCHAR(32) NOT NULL DEFAULT 'MAIN',
    "cycle_type" "PayrollCycleType" NOT NULL DEFAULT 'MONTHLY',
    "pay_cycle_days" INTEGER NOT NULL DEFAULT 30,
    "service_start_date" DATE NOT NULL,
    "service_end_date" DATE NOT NULL,
    "nbc_usd_khr_rate" DECIMAL(10,2) NOT NULL,
    "cycle_status" "PayrollCycleStatus" NOT NULL DEFAULT 'DRAFT',
    "total_disbursement" DECIMAL(16,2) NOT NULL DEFAULT 0,
    "preparer_id" UUID NOT NULL,
    "approver_id" UUID,
    "gl_export_batch_id" VARCHAR(64),
    "locked_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "payroll_cycles_pkey" PRIMARY KEY ("cycle_id")
);

-- CreateTable
CREATE TABLE "payslips" (
    "cycle_id" UUID NOT NULL,
    "payslip_seq" INTEGER NOT NULL,
    "tenant_id" UUID NOT NULL,
    "employee_id" UUID NOT NULL,
    "currency" VARCHAR(8) NOT NULL DEFAULT 'USD',
    "gross_pay_enc" TEXT NOT NULL,
    "nssf_contributions" JSONB NOT NULL,
    "gdt_tos_tax" DECIMAL(14,2) NOT NULL,
    "fbt_employer_tax" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "seniority_indemnity" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "fdc_severance" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "loan_deduction" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "advance_deduction" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "net_pay" DECIMAL(14,2) NOT NULL,
    "net_pay_enc" TEXT,
    "net_pay_rounded_khr" DECIMAL(14,0) NOT NULL DEFAULT 0,
    "snapshot_set_hash" CHAR(64),
    "status" VARCHAR(32) NOT NULL DEFAULT 'CALCULATED',
    "pdf_object_key" VARCHAR(512),
    "png_object_key" VARCHAR(512),
    "is_reversed" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "payslips_pkey" PRIMARY KEY ("cycle_id","payslip_seq")
);

-- CreateTable
CREATE TABLE "job_requisitions" (
    "job_id" UUID NOT NULL DEFAULT uuid_generate_v4(),
    "tenant_id" UUID NOT NULL,
    "department_id" UUID NOT NULL,
    "snapshot_id" UUID NOT NULL,
    "job_title" VARCHAR(200) NOT NULL,
    "required_skills" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "rubric_weights" JSONB NOT NULL,
    "headcount" INTEGER NOT NULL DEFAULT 1,
    "status" "JobStatus" NOT NULL DEFAULT 'OPEN',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "job_requisitions_pkey" PRIMARY KEY ("job_id")
);

-- CreateTable
CREATE TABLE "candidate_applications" (
    "application_id" UUID NOT NULL DEFAULT uuid_generate_v4(),
    "tenant_id" UUID NOT NULL,
    "job_id" UUID NOT NULL,
    "candidate_pii_enc" TEXT NOT NULL,
    "source_channel" VARCHAR(64) NOT NULL DEFAULT 'DIRECT',
    "cv_object_key" VARCHAR(512) NOT NULL,
    "cv_embedding" vector(384),
    "det_score" DECIMAL(7,4),
    "bm25_score" DECIMAL(7,4),
    "semantic_score" DECIMAL(7,4),
    "composite_score" DECIMAL(7,4),
    "rank_tier" "RankTier",
    "stage" VARCHAR(64) NOT NULL DEFAULT 'APPLIED',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "candidate_applications_pkey" PRIMARY KEY ("application_id")
);

-- CreateTable
CREATE TABLE "knowledge_rule_snapshots" (
    "snapshot_id" UUID NOT NULL DEFAULT uuid_generate_v4(),
    "tenant_id" UUID NOT NULL,
    "module_key" "RuleModuleKey" NOT NULL,
    "version_tag" VARCHAR(64) NOT NULL,
    "rule_payload" JSONB NOT NULL,
    "valid_from" TIMESTAMPTZ(6) NOT NULL,
    "valid_to" TIMESTAMPTZ(6),
    "frozen_hash" CHAR(64) NOT NULL,
    "is_statutory_override" BOOLEAN NOT NULL DEFAULT false,
    "status" VARCHAR(32) NOT NULL DEFAULT 'PUBLISHED',
    "supersedes_id" UUID,
    "revert_of_id" UUID,
    "approval_workflow_id" UUID,
    "created_by_user_id" UUID,
    "approved_by_user_id" UUID,
    "published_at" TIMESTAMPTZ(6),
    "version" INTEGER NOT NULL DEFAULT 1,
    "sandbox_diff_json" JSONB,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "knowledge_rule_snapshots_pkey" PRIMARY KEY ("snapshot_id")
);

-- CreateTable
CREATE TABLE "rule_execution_traces" (
    "snapshot_id" UUID NOT NULL,
    "trace_seq" INTEGER NOT NULL,
    "tenant_id" UUID NOT NULL,
    "module_key" "RuleModuleKey" NOT NULL,
    "target_record_id" UUID NOT NULL,
    "facts_summary" JSONB NOT NULL,
    "filter_verdict" VARCHAR(64) NOT NULL,
    "rank_position" INTEGER,
    "explain_json" JSONB NOT NULL,
    "executed_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "rule_execution_traces_pkey" PRIMARY KEY ("snapshot_id","trace_seq")
);

-- CreateTable
CREATE TABLE "worm_audit_logs" (
    "audit_id" UUID NOT NULL DEFAULT uuid_generate_v4(),
    "tenant_id" UUID NOT NULL,
    "tenant_seq" BIGINT NOT NULL DEFAULT 0,
    "actor_user_id" UUID NOT NULL,
    "actor_kind" VARCHAR(16) NOT NULL DEFAULT 'HUMAN',
    "snapshot_id" UUID,
    "change_request_id" UUID,
    "workflow_id" UUID,
    "action" VARCHAR(128) NOT NULL,
    "entity_type" VARCHAR(64) NOT NULL,
    "entity_id" UUID,
    "is_statutory_override" BOOLEAN NOT NULL DEFAULT false,
    "summary_en" VARCHAR(500),
    "summary_kh" VARCHAR(500),
    "before_after_json" JSONB NOT NULL,
    "prev_hash" CHAR(64) NOT NULL DEFAULT '',
    "row_hash" CHAR(64) NOT NULL DEFAULT '',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "worm_audit_logs_pkey" PRIMARY KEY ("audit_id")
);

-- CreateTable
CREATE TABLE "tenant_memberships" (
    "membership_id" UUID NOT NULL DEFAULT uuid_generate_v4(),
    "tenant_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "is_default" BOOLEAN NOT NULL DEFAULT false,
    "status" VARCHAR(32) NOT NULL DEFAULT 'ACTIVE',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "tenant_memberships_pkey" PRIMARY KEY ("membership_id")
);

-- CreateTable
CREATE TABLE "user_roles" (
    "user_role_id" UUID NOT NULL DEFAULT uuid_generate_v4(),
    "tenant_id" UUID NOT NULL,
    "membership_id" UUID NOT NULL,
    "role_id" UUID NOT NULL,
    "assigned_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "user_roles_pkey" PRIMARY KEY ("user_role_id")
);

-- CreateTable
CREATE TABLE "user_sessions" (
    "session_id" UUID NOT NULL DEFAULT uuid_generate_v4(),
    "user_id" UUID NOT NULL,
    "active_tenant_id" UUID,
    "refresh_token_hash" CHAR(64) NOT NULL,
    "token_version" INTEGER NOT NULL DEFAULT 1,
    "user_agent" VARCHAR(512),
    "ip_address" VARCHAR(64),
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "revoked_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "user_sessions_pkey" PRIMARY KEY ("session_id")
);

-- CreateTable
CREATE TABLE "idempotency_records" (
    "record_id" UUID NOT NULL DEFAULT uuid_generate_v4(),
    "tenant_id" UUID NOT NULL,
    "idempotency_key" VARCHAR(128) NOT NULL,
    "request_method" VARCHAR(16) NOT NULL,
    "request_path" VARCHAR(255) NOT NULL,
    "request_hash" CHAR(64) NOT NULL,
    "status_code" INTEGER NOT NULL,
    "response_body" JSONB,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "idempotency_records_pkey" PRIMARY KEY ("record_id")
);

-- CreateTable
CREATE TABLE "biometric_devices" (
    "device_id" UUID NOT NULL DEFAULT uuid_generate_v4(),
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "serial_number" VARCHAR(64) NOT NULL,
    "model_name" VARCHAR(64),
    "protocol" "BiometricProtocol" NOT NULL,
    "device_status" "DeviceStatus" NOT NULL DEFAULT 'PENDING_APPROVAL',
    "sync_mode" "DeviceSyncMode" NOT NULL DEFAULT 'MANUAL_ON_DEMAND',
    "display_name_mode" "DeviceDisplayNameMode" NOT NULL DEFAULT 'EN_ONLY',
    "device_timezone" VARCHAR(64) NOT NULL DEFAULT 'Asia/Phnom_Penh',
    "max_users" INTEGER NOT NULL DEFAULT 3000,
    "used_users" INTEGER NOT NULL DEFAULT 0,
    "max_faces" INTEGER NOT NULL DEFAULT 3000,
    "used_faces" INTEGER NOT NULL DEFAULT 0,
    "max_fp" INTEGER NOT NULL DEFAULT 3000,
    "max_cards" INTEGER NOT NULL DEFAULT 3000,
    "max_logs" INTEGER NOT NULL DEFAULT 100000,
    "max_enroll_digits" INTEGER NOT NULL DEFAULT 9,
    "min_enroll_id" INTEGER NOT NULL DEFAULT 1,
    "max_enroll_id" INTEGER NOT NULL DEFAULT 999999999,
    "hw_fingerprint" VARCHAR(128),
    "firmware_version" VARCHAR(64),
    "field_map_profile" VARCHAR(32) NOT NULL DEFAULT 'TIMMY_V1',
    "secret_hash" CHAR(64),
    "allowed_cidrs" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "last_seen_ip" VARCHAR(64),
    "last_log_index" BIGINT,
    "last_inventory_at" TIMESTAMPTZ(6),
    "replaces_device_id" UUID,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "last_heartbeat_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "biometric_devices_pkey" PRIMARY KEY ("device_id")
);

-- CreateTable
CREATE TABLE "leave_types" (
    "leave_type_id" UUID NOT NULL DEFAULT uuid_generate_v4(),
    "tenant_id" UUID NOT NULL,
    "code" VARCHAR(32) NOT NULL,
    "name_en" VARCHAR(128) NOT NULL,
    "name_kh" VARCHAR(128) NOT NULL,
    "is_paid" BOOLEAN NOT NULL DEFAULT true,
    "annual_quota_days" DECIMAL(5,2) NOT NULL DEFAULT 18,
    "requires_doc" BOOLEAN NOT NULL DEFAULT false,
    "is_statutory" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "leave_types_pkey" PRIMARY KEY ("leave_type_id")
);

-- CreateTable
CREATE TABLE "leave_balances" (
    "balance_id" UUID NOT NULL DEFAULT uuid_generate_v4(),
    "tenant_id" UUID NOT NULL,
    "employee_id" UUID NOT NULL,
    "leave_type_id" UUID NOT NULL,
    "year" INTEGER NOT NULL,
    "opening_days" DECIMAL(6,2) NOT NULL DEFAULT 0,
    "accrued_days" DECIMAL(6,2) NOT NULL DEFAULT 0,
    "used_days" DECIMAL(6,2) NOT NULL DEFAULT 0,
    "carried_days" DECIMAL(6,2) NOT NULL DEFAULT 0,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "leave_balances_pkey" PRIMARY KEY ("balance_id")
);

-- CreateTable
CREATE TABLE "staff_advances" (
    "advance_id" UUID NOT NULL DEFAULT uuid_generate_v4(),
    "tenant_id" UUID NOT NULL,
    "employee_id" UUID NOT NULL,
    "currency" VARCHAR(8) NOT NULL DEFAULT 'USD',
    "principal_amt" DECIMAL(14,2) NOT NULL,
    "remaining_amt" DECIMAL(14,2) NOT NULL,
    "issued_date" DATE NOT NULL,
    "reason" TEXT,
    "status" "AdvanceStatus" NOT NULL DEFAULT 'ACTIVE',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "staff_advances_pkey" PRIMARY KEY ("advance_id")
);

-- CreateTable
CREATE TABLE "staff_advance_deductions" (
    "deduction_id" UUID NOT NULL DEFAULT uuid_generate_v4(),
    "tenant_id" UUID NOT NULL,
    "advance_id" UUID NOT NULL,
    "cycle_id" UUID NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "staff_advance_deductions_pkey" PRIMARY KEY ("deduction_id")
);

-- CreateTable
CREATE TABLE "telegram_bot_configs" (
    "config_id" UUID NOT NULL DEFAULT uuid_generate_v4(),
    "tenant_id" UUID NOT NULL,
    "bot_token_enc" TEXT NOT NULL,
    "bot_username" VARCHAR(64) NOT NULL,
    "hr_group_chat_id" VARCHAR(64),
    "is_enabled" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "telegram_bot_configs_pkey" PRIMARY KEY ("config_id")
);

-- CreateTable
CREATE TABLE "telegram_outbox" (
    "outbox_id" UUID NOT NULL DEFAULT uuid_generate_v4(),
    "tenant_id" UUID NOT NULL,
    "chat_id" VARCHAR(64) NOT NULL,
    "message_type" VARCHAR(64) NOT NULL,
    "payload_json" JSONB NOT NULL,
    "dedupe_key" VARCHAR(128) NOT NULL,
    "status" "OutboxStatus" NOT NULL DEFAULT 'PENDING',
    "retry_count" INTEGER NOT NULL DEFAULT 0,
    "next_attempt_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_error" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "telegram_outbox_pkey" PRIMARY KEY ("outbox_id")
);

-- CreateTable
CREATE TABLE "web_push_config" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "public_key" TEXT NOT NULL,
    "private_key_enc" TEXT NOT NULL,
    "subject" VARCHAR(255) NOT NULL DEFAULT 'mailto:admin@nexhr.io',
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "web_push_config_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "web_push_subscriptions" (
    "subscription_id" UUID NOT NULL DEFAULT uuid_generate_v4(),
    "tenant_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "endpoint" TEXT NOT NULL,
    "p256dh" TEXT NOT NULL,
    "auth" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "web_push_subscriptions_pkey" PRIMARY KEY ("subscription_id")
);

-- CreateTable
CREATE TABLE "feature_flags" (
    "flag_id" UUID NOT NULL DEFAULT uuid_generate_v4(),
    "tenant_id" UUID NOT NULL,
    "flag_key" VARCHAR(128) NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "config_json" JSONB,
    "description" VARCHAR(255),
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "feature_flags_pkey" PRIMARY KEY ("flag_id")
);

-- CreateTable
CREATE TABLE "scheduler_leases" (
    "job_key" VARCHAR(128) NOT NULL,
    "holder_id" VARCHAR(128) NOT NULL,
    "leased_until" TIMESTAMPTZ(6) NOT NULL,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "scheduler_leases_pkey" PRIMARY KEY ("job_key")
);

-- CreateTable
CREATE TABLE "biometric_raw_logs" (
    "raw_log_id" UUID NOT NULL DEFAULT uuid_generate_v4(),
    "tenant_id" UUID NOT NULL,
    "device_id" UUID NOT NULL,
    "device_sn" VARCHAR(64) NOT NULL,
    "enroll_id" INTEGER NOT NULL,
    "device_time" TIMESTAMPTZ(6) NOT NULL,
    "verify_mode" INTEGER,
    "inout_flag" INTEGER,
    "log_index" BIGINT,
    "image_key" VARCHAR(512),
    "dedup_key" CHAR(64) NOT NULL,
    "raw_payload" JSONB NOT NULL,
    "clock_suspect" BOOLEAN NOT NULL DEFAULT false,
    "map_status" "RawLogMapStatus" NOT NULL DEFAULT 'PENDING',
    "mapped_employee_id" UUID,
    "mapped_enrollment_id" UUID,
    "received_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "biometric_raw_logs_pkey" PRIMARY KEY ("raw_log_id")
);

-- CreateTable
CREATE TABLE "device_command_queue" (
    "command_id" UUID NOT NULL DEFAULT uuid_generate_v4(),
    "tenant_id" UUID NOT NULL,
    "device_id" UUID NOT NULL,
    "cmd" "DeviceCommandType" NOT NULL,
    "payload_ref_json" JSONB,
    "dedupe_key" CHAR(64) NOT NULL,
    "seq_ref" VARCHAR(64),
    "sync_job_id" UUID,
    "enrollment_id" UUID,
    "status" VARCHAR(32) NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "next_retry_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "acked_at" TIMESTAMPTZ(6),
    "last_error" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "device_command_queue_pkey" PRIMARY KEY ("command_id")
);

-- CreateTable
CREATE TABLE "employee_device_enrollments" (
    "enrollment_id" UUID NOT NULL DEFAULT uuid_generate_v4(),
    "tenant_id" UUID NOT NULL,
    "employee_id" UUID NOT NULL,
    "device_id" UUID NOT NULL,
    "enroll_id" INTEGER NOT NULL,
    "sync_state" "EnrollmentSyncState" NOT NULL DEFAULT 'PENDING_PUSH',
    "sync_source" VARCHAR(32) NOT NULL DEFAULT 'AUTO_GROUP',
    "last_pushed_hash" CHAR(64),
    "synced_at" TIMESTAMPTZ(6),
    "grace_delete_at" TIMESTAMPTZ(6),
    "version" INTEGER NOT NULL DEFAULT 1,
    "valid_from" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "valid_to" TIMESTAMPTZ(6),

    CONSTRAINT "employee_device_enrollments_pkey" PRIMARY KEY ("enrollment_id")
);

-- CreateTable
CREATE TABLE "duty_instances" (
    "duty_id" UUID NOT NULL DEFAULT uuid_generate_v4(),
    "tenant_id" UUID NOT NULL,
    "employee_id" UUID NOT NULL,
    "start_at" TIMESTAMPTZ(6) NOT NULL,
    "planned_end_at" TIMESTAMPTZ(6) NOT NULL,
    "actual_end_at" TIMESTAMPTZ(6),
    "status" VARCHAR(32) NOT NULL DEFAULT 'ACTIVE',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "duty_instances_pkey" PRIMARY KEY ("duty_id")
);

-- CreateTable
CREATE TABLE "daily_attendance_summaries" (
    "summary_id" UUID NOT NULL DEFAULT uuid_generate_v4(),
    "tenant_id" UUID NOT NULL,
    "employee_id" UUID NOT NULL,
    "work_date" DATE NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "status" VARCHAR(32) NOT NULL DEFAULT 'DRAFT',
    "attendance_mode" "AttendanceMode" NOT NULL,
    "policy_snapshot_hash" CHAR(64),
    "duty_instance_id" UUID,
    "scan_count" INTEGER NOT NULL DEFAULT 0,
    "present_day_fraction" DECIMAL(4,2) NOT NULL DEFAULT 0,
    "half_day_flag" BOOLEAN NOT NULL DEFAULT false,
    "absent_day_fraction" DECIMAL(4,2) NOT NULL DEFAULT 0,
    "leave_day_fraction" DECIMAL(4,2) NOT NULL DEFAULT 0,
    "holiday_worked_fraction" DECIMAL(4,2) NOT NULL DEFAULT 0,
    "rest_day_worked_fraction" DECIMAL(4,2) NOT NULL DEFAULT 0,
    "worked_minutes" INTEGER,
    "day_normal_minutes" INTEGER NOT NULL DEFAULT 0,
    "night_22_05_normal_minutes" INTEGER NOT NULL DEFAULT 0,
    "day_ot_minutes" INTEGER NOT NULL DEFAULT 0,
    "night_ot_22_05_minutes" INTEGER NOT NULL DEFAULT 0,
    "holiday_normal_minutes" INTEGER NOT NULL DEFAULT 0,
    "holiday_night_minutes" INTEGER NOT NULL DEFAULT 0,
    "holiday_ot_minutes" INTEGER NOT NULL DEFAULT 0,
    "rest_day_minutes" INTEGER NOT NULL DEFAULT 0,
    "unapproved_overstay_min" INTEGER NOT NULL DEFAULT 0,
    "late_minutes" INTEGER NOT NULL DEFAULT 0,
    "early_leave_minutes" INTEGER NOT NULL DEFAULT 0,
    "anomalies_json" JSONB,
    "custom_tags_json" JSONB,
    "approval_workflow_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "daily_attendance_summaries_pkey" PRIMARY KEY ("summary_id")
);

-- CreateTable
CREATE TABLE "attendance_adjustments" (
    "adjustment_id" UUID NOT NULL DEFAULT uuid_generate_v4(),
    "tenant_id" UUID NOT NULL,
    "employee_id" UUID NOT NULL,
    "work_date" DATE NOT NULL,
    "origin_summary_id" UUID,
    "proposed_json" JSONB NOT NULL,
    "reason" TEXT NOT NULL,
    "status" VARCHAR(32) NOT NULL DEFAULT 'PENDING',
    "approval_workflow_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "attendance_adjustments_pkey" PRIMARY KEY ("adjustment_id")
);

-- CreateTable
CREATE TABLE "attendance_exceptions" (
    "exception_id" UUID NOT NULL DEFAULT uuid_generate_v4(),
    "tenant_id" UUID NOT NULL,
    "employee_id" UUID,
    "raw_log_id" UUID,
    "work_date" DATE NOT NULL,
    "exception_type" VARCHAR(64) NOT NULL,
    "details_json" JSONB NOT NULL,
    "status" VARCHAR(32) NOT NULL DEFAULT 'OPEN',
    "approval_workflow_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "attendance_exceptions_pkey" PRIMARY KEY ("exception_id")
);

-- CreateTable
CREATE TABLE "pay_groups" (
    "pay_group_id" UUID NOT NULL DEFAULT uuid_generate_v4(),
    "tenant_id" UUID NOT NULL,
    "code" VARCHAR(32) NOT NULL,
    "name_en" VARCHAR(128) NOT NULL,
    "name_kh" VARCHAR(128) NOT NULL,
    "cycle_type" "PayrollCycleType" NOT NULL DEFAULT 'MONTHLY',
    "divisor_mode" "DivisorMode" NOT NULL DEFAULT 'FIXED_26',
    "default_currency" VARCHAR(8) NOT NULL DEFAULT 'USD',
    "mtd_tax_true_up" BOOLEAN NOT NULL DEFAULT true,
    "min_net_pay_khr" DECIMAL(14,0) NOT NULL DEFAULT 0,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "pay_groups_pkey" PRIMARY KEY ("pay_group_id")
);

-- CreateTable
CREATE TABLE "countable_metric_definitions" (
    "metric_def_id" UUID NOT NULL DEFAULT uuid_generate_v4(),
    "tenant_id" UUID NOT NULL,
    "metric_key" VARCHAR(64) NOT NULL,
    "label_en" VARCHAR(128) NOT NULL,
    "label_kh" VARCHAR(128) NOT NULL,
    "unit_label" VARCHAR(32) NOT NULL,
    "aggregation" "MetricAggregation" NOT NULL DEFAULT 'SUM',
    "source" "MetricSource" NOT NULL DEFAULT 'MANUAL_ENTRY',
    "approval_threshold" DECIMAL(14,4),
    "is_system" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "countable_metric_definitions_pkey" PRIMARY KEY ("metric_def_id")
);

-- CreateTable
CREATE TABLE "employee_metric_entries" (
    "entry_id" UUID NOT NULL DEFAULT uuid_generate_v4(),
    "tenant_id" UUID NOT NULL,
    "employee_id" UUID NOT NULL,
    "metric_def_id" UUID NOT NULL,
    "cycle_id" UUID,
    "metric_date" DATE NOT NULL,
    "value" DECIMAL(14,4) NOT NULL,
    "source" "MetricSource" NOT NULL,
    "external_ref" VARCHAR(128),
    "status" VARCHAR(32) NOT NULL DEFAULT 'APPROVED',
    "approval_workflow_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "employee_metric_entries_pkey" PRIMARY KEY ("entry_id")
);

-- CreateTable
CREATE TABLE "payroll_component_definitions" (
    "component_id" UUID NOT NULL DEFAULT uuid_generate_v4(),
    "tenant_id" UUID NOT NULL,
    "code" VARCHAR(64) NOT NULL,
    "name_en" VARCHAR(128) NOT NULL,
    "name_kh" VARCHAR(128) NOT NULL,
    "phase" "ComponentPhase" NOT NULL,
    "calc_mode" "ComponentCalcMode" NOT NULL,
    "formula_ast" TEXT,
    "depends_on_codes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "currency" VARCHAR(8) NOT NULL DEFAULT 'KHR',
    "tax_treatment" "TaxTreatment" NOT NULL DEFAULT 'TAXABLE_TOS',
    "nssf_includable" BOOLEAN NOT NULL DEFAULT false,
    "seniority_base_includable" BOOLEAN NOT NULL DEFAULT false,
    "shortfall_policy" "ShortfallPolicy" NOT NULL DEFAULT 'CARRY_FORWARD',
    "priority_order" INTEGER NOT NULL DEFAULT 100,
    "is_system_locked" BOOLEAN NOT NULL DEFAULT false,
    "is_enabled" BOOLEAN NOT NULL DEFAULT true,
    "visible_on_payslip" BOOLEAN NOT NULL DEFAULT true,
    "version" INTEGER NOT NULL DEFAULT 1,
    "status" VARCHAR(32) NOT NULL DEFAULT 'PUBLISHED',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "payroll_component_definitions_pkey" PRIMARY KEY ("component_id")
);

-- CreateTable
CREATE TABLE "contract_component_assignments" (
    "assignment_id" UUID NOT NULL DEFAULT uuid_generate_v4(),
    "tenant_id" UUID NOT NULL,
    "contract_id" UUID NOT NULL,
    "component_code" VARCHAR(64) NOT NULL,
    "rate_or_amount" DECIMAL(14,4) NOT NULL,
    "currency" VARCHAR(8) NOT NULL DEFAULT 'USD',
    "valid_from" DATE NOT NULL,
    "valid_to" DATE,

    CONSTRAINT "contract_component_assignments_pkey" PRIMARY KEY ("assignment_id")
);

-- CreateTable
CREATE TABLE "payslip_line_items" (
    "line_id" UUID NOT NULL DEFAULT uuid_generate_v4(),
    "tenant_id" UUID NOT NULL,
    "cycle_id" UUID NOT NULL,
    "payslip_seq" INTEGER NOT NULL,
    "line_seq" INTEGER NOT NULL,
    "component_code" VARCHAR(64) NOT NULL,
    "component_ver" INTEGER NOT NULL,
    "phase" "ComponentPhase" NOT NULL,
    "qty" DECIMAL(14,4) NOT NULL DEFAULT 1,
    "rate" DECIMAL(14,4) NOT NULL DEFAULT 0,
    "currency" VARCHAR(8) NOT NULL,
    "amount_native" DECIMAL(14,2) NOT NULL,
    "amount_khr" DECIMAL(14,0) NOT NULL,
    "fx_rate" DECIMAL(10,2) NOT NULL,
    "explain_text" TEXT,
    "adjustment_id" UUID,

    CONSTRAINT "payslip_line_items_pkey" PRIMARY KEY ("line_id")
);

-- CreateTable
CREATE TABLE "payroll_adjustments" (
    "adjustment_id" UUID NOT NULL DEFAULT uuid_generate_v4(),
    "tenant_id" UUID NOT NULL,
    "employee_id" UUID NOT NULL,
    "origin_cycle_id" UUID NOT NULL,
    "target_cycle_id" UUID,
    "component_code" VARCHAR(64) NOT NULL,
    "delta_amount_khr" DECIMAL(14,0) NOT NULL,
    "source_type" VARCHAR(32) NOT NULL,
    "diff_json" JSONB NOT NULL,
    "status" VARCHAR(32) NOT NULL DEFAULT 'PENDING',
    "approval_workflow_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "payroll_adjustments_pkey" PRIMARY KEY ("adjustment_id")
);

-- CreateTable
CREATE TABLE "deduction_carry_forwards" (
    "carry_id" UUID NOT NULL DEFAULT uuid_generate_v4(),
    "tenant_id" UUID NOT NULL,
    "employee_id" UUID NOT NULL,
    "origin_cycle_id" UUID NOT NULL,
    "component_code" VARCHAR(64) NOT NULL,
    "amount_khr" DECIMAL(14,0) NOT NULL,
    "remaining_khr" DECIMAL(14,0) NOT NULL,
    "status" VARCHAR(32) NOT NULL DEFAULT 'OPEN',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "deduction_carry_forwards_pkey" PRIMARY KEY ("carry_id")
);

-- CreateTable
CREATE TABLE "statutory_parameter_tables" (
    "param_id" UUID NOT NULL DEFAULT uuid_generate_v4(),
    "tenant_id" UUID NOT NULL,
    "param_key" VARCHAR(64) NOT NULL,
    "value_json" JSONB NOT NULL,
    "valid_from" TIMESTAMPTZ(6) NOT NULL,
    "valid_to" TIMESTAMPTZ(6),
    "status" VARCHAR(32) NOT NULL DEFAULT 'PUBLISHED',
    "version" INTEGER NOT NULL DEFAULT 1,
    "supersedes_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "statutory_parameter_tables_pkey" PRIMARY KEY ("param_id")
);

-- CreateTable
CREATE TABLE "gl_account_mappings" (
    "mapping_id" UUID NOT NULL DEFAULT uuid_generate_v4(),
    "tenant_id" UUID NOT NULL,
    "component_code" VARCHAR(64) NOT NULL,
    "debit_account" VARCHAR(64) NOT NULL,
    "credit_account" VARCHAR(64) NOT NULL,
    "cost_center" VARCHAR(64),

    CONSTRAINT "gl_account_mappings_pkey" PRIMARY KEY ("mapping_id")
);

-- CreateTable
CREATE TABLE "gl_export_batches" (
    "batch_id" UUID NOT NULL DEFAULT uuid_generate_v4(),
    "tenant_id" UUID NOT NULL,
    "cycle_id" UUID NOT NULL,
    "batch_code" VARCHAR(64) NOT NULL,
    "is_reversal" BOOLEAN NOT NULL DEFAULT false,
    "journal_json" JSONB NOT NULL,
    "exported_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "gl_export_batches_pkey" PRIMARY KEY ("batch_id")
);

-- CreateTable
CREATE TABLE "custom_field_definitions" (
    "field_def_id" UUID NOT NULL DEFAULT uuid_generate_v4(),
    "tenant_id" UUID NOT NULL,
    "entity_type" VARCHAR(64) NOT NULL,
    "field_key" VARCHAR(64) NOT NULL,
    "label_en" VARCHAR(128) NOT NULL,
    "label_kh" VARCHAR(128) NOT NULL,
    "data_type" VARCHAR(32) NOT NULL,
    "validation_json" JSONB,
    "sensitivity" VARCHAR(16) NOT NULL DEFAULT 'Personal',
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "custom_field_definitions_pkey" PRIMARY KEY ("field_def_id")
);

-- CreateTable
CREATE TABLE "change_requests" (
    "change_request_id" UUID NOT NULL DEFAULT uuid_generate_v4(),
    "tenant_id" UUID NOT NULL,
    "entity_type" VARCHAR(64) NOT NULL,
    "entity_id" VARCHAR(128),
    "base_version" INTEGER NOT NULL DEFAULT 1,
    "proposed_json" JSONB NOT NULL,
    "diff_json" JSONB NOT NULL,
    "impact_json" JSONB,
    "summary_en" VARCHAR(500) NOT NULL,
    "summary_kh" VARCHAR(500) NOT NULL,
    "effective_from" TIMESTAMPTZ(6) NOT NULL,
    "revert_of_id" UUID,
    "status" "ChangeRequestStatus" NOT NULL DEFAULT 'DRAFT',
    "workflow_id" UUID,
    "requested_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "change_requests_pkey" PRIMARY KEY ("change_request_id")
);

-- CreateTable
CREATE TABLE "approval_policies" (
    "policy_id" UUID NOT NULL DEFAULT uuid_generate_v4(),
    "tenant_id" UUID NOT NULL,
    "action_key" VARCHAR(64) NOT NULL,
    "require_approval" BOOLEAN NOT NULL DEFAULT true,
    "allow_telegram_tap" BOOLEAN NOT NULL DEFAULT false,
    "require_step_up_mfa" BOOLEAN NOT NULL DEFAULT false,
    "conditions_json" JSONB,
    "priority" INTEGER NOT NULL DEFAULT 100,
    "valid_from" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "valid_to" TIMESTAMPTZ(6),
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "approval_policies_pkey" PRIMARY KEY ("policy_id")
);

-- CreateTable
CREATE TABLE "approval_stages" (
    "stage_id" UUID NOT NULL DEFAULT uuid_generate_v4(),
    "tenant_id" UUID NOT NULL,
    "policy_id" UUID NOT NULL,
    "stage_order" INTEGER NOT NULL,
    "mode" "StageMode" NOT NULL DEFAULT 'SEQ',
    "quorum" INTEGER NOT NULL DEFAULT 1,
    "approver_type" VARCHAR(32) NOT NULL,
    "approver_ref" VARCHAR(128) NOT NULL,
    "sla_hours" INTEGER NOT NULL DEFAULT 24,
    "escalate_to_ref" VARCHAR(128),
    "allow_inline_edit" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "approval_stages_pkey" PRIMARY KEY ("stage_id")
);

-- CreateTable
CREATE TABLE "approval_delegations" (
    "delegation_id" UUID NOT NULL DEFAULT uuid_generate_v4(),
    "tenant_id" UUID NOT NULL,
    "from_user_id" UUID NOT NULL,
    "to_user_id" UUID NOT NULL,
    "action_keys" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "valid_from" TIMESTAMPTZ(6) NOT NULL,
    "valid_to" TIMESTAMPTZ(6) NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "approval_delegations_pkey" PRIMARY KEY ("delegation_id")
);

-- CreateTable
CREATE TABLE "approval_action_logs" (
    "action_log_id" UUID NOT NULL DEFAULT uuid_generate_v4(),
    "tenant_id" UUID NOT NULL,
    "workflow_id" UUID NOT NULL,
    "stage_order" INTEGER NOT NULL,
    "actor_user_id" UUID NOT NULL,
    "on_behalf_of_id" UUID,
    "decision" "ApprovalDecision" NOT NULL,
    "channel" VARCHAR(16) NOT NULL DEFAULT 'WEB',
    "comment" TEXT,
    "worm_audit_id" UUID,
    "decided_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "approval_action_logs_pkey" PRIMARY KEY ("action_log_id")
);

-- CreateTable
CREATE TABLE "device_number_ranges" (
    "range_id" UUID NOT NULL DEFAULT uuid_generate_v4(),
    "tenant_id" UUID NOT NULL,
    "scope" "EnrollRangeScope" NOT NULL DEFAULT 'BRANCH',
    "branch_id" UUID,
    "device_id" UUID,
    "label" VARCHAR(128) NOT NULL,
    "min_id" INTEGER NOT NULL,
    "max_id" INTEGER NOT NULL,
    "next_candidate" INTEGER NOT NULL,
    "recycle_policy" "EnrollRecyclePolicy" NOT NULL DEFAULT 'NEVER',
    "cooldown_days" INTEGER,
    "status" VARCHAR(32) NOT NULL DEFAULT 'ACTIVE',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "device_number_ranges_pkey" PRIMARY KEY ("range_id")
);

-- CreateTable
CREATE TABLE "enroll_id_ledger" (
    "ledger_id" UUID NOT NULL DEFAULT uuid_generate_v4(),
    "tenant_id" UUID NOT NULL,
    "namespace" VARCHAR(64) NOT NULL,
    "enroll_id" INTEGER NOT NULL,
    "employee_id" UUID,
    "kind" "EnrollLedgerKind" NOT NULL DEFAULT 'ASSIGNED',
    "held_from" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "held_to" TIMESTAMPTZ(6),
    "reusable_after" TIMESTAMPTZ(6),

    CONSTRAINT "enroll_id_ledger_pkey" PRIMARY KEY ("ledger_id")
);

-- CreateTable
CREATE TABLE "employee_biometric_credentials" (
    "credential_id" UUID NOT NULL DEFAULT uuid_generate_v4(),
    "tenant_id" UUID NOT NULL,
    "employee_id" UUID NOT NULL,
    "credential_type" "BiometricCredentialType" NOT NULL,
    "backup_num" INTEGER NOT NULL,
    "secret_enc" BYTEA,
    "object_key" VARCHAR(512),
    "content_sha256" CHAR(64) NOT NULL,
    "card_hmac" CHAR(64),
    "vendor_format" VARCHAR(64),
    "source_device_id" UUID,
    "consent_at" TIMESTAMPTZ(6),
    "revoked_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "employee_biometric_credentials_pkey" PRIMARY KEY ("credential_id")
);

-- CreateTable
CREATE TABLE "device_sync_groups" (
    "group_id" UUID NOT NULL DEFAULT uuid_generate_v4(),
    "tenant_id" UUID NOT NULL,
    "name" VARCHAR(128) NOT NULL,
    "default_sync_mode" "DeviceSyncMode" NOT NULL DEFAULT 'MANUAL_ON_DEMAND',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "device_sync_groups_pkey" PRIMARY KEY ("group_id")
);

-- CreateTable
CREATE TABLE "device_sync_group_devices" (
    "id" UUID NOT NULL DEFAULT uuid_generate_v4(),
    "tenant_id" UUID NOT NULL,
    "group_id" UUID NOT NULL,
    "device_id" UUID NOT NULL,

    CONSTRAINT "device_sync_group_devices_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "device_sync_rules" (
    "rule_id" UUID NOT NULL DEFAULT uuid_generate_v4(),
    "tenant_id" UUID NOT NULL,
    "group_id" UUID,
    "device_id" UUID,
    "scope_type" VARCHAR(32) NOT NULL,
    "scope_ref_id" VARCHAR(128) NOT NULL,
    "effect" "SyncRuleEffect" NOT NULL DEFAULT 'INCLUDE',
    "valid_from" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "valid_to" TIMESTAMPTZ(6),

    CONSTRAINT "device_sync_rules_pkey" PRIMARY KEY ("rule_id")
);

-- CreateTable
CREATE TABLE "device_sync_jobs" (
    "job_id" UUID NOT NULL DEFAULT uuid_generate_v4(),
    "tenant_id" UUID NOT NULL,
    "plan_json" JSONB NOT NULL,
    "plan_hash" CHAR(64) NOT NULL,
    "status" "SyncJobStatus" NOT NULL DEFAULT 'DRAFT_PLAN',
    "approval_instance_id" UUID,
    "created_by_user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "device_sync_jobs_pkey" PRIMARY KEY ("job_id")
);

-- CreateTable
CREATE TABLE "device_user_inventory" (
    "inventory_id" UUID NOT NULL DEFAULT uuid_generate_v4(),
    "tenant_id" UUID NOT NULL,
    "device_id" UUID NOT NULL,
    "enroll_id" INTEGER NOT NULL,
    "backup_nums" INTEGER[] DEFAULT ARRAY[]::INTEGER[],
    "device_name" VARCHAR(128),
    "seen_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "device_user_inventory_pkey" PRIMARY KEY ("inventory_id")
);

-- CreateIndex
CREATE UNIQUE INDEX "tenants_tax_id_key" ON "tenants"("tax_id");

-- CreateIndex
CREATE UNIQUE INDEX "tenants_domain_slug_key" ON "tenants"("domain_slug");

-- CreateIndex
CREATE INDEX "tenants_status_idx" ON "tenants"("status");

-- CreateIndex
CREATE INDEX "branches_tenant_id_idx" ON "branches"("tenant_id");

-- CreateIndex
CREATE INDEX "branches_tenant_id_is_pilot_idx" ON "branches"("tenant_id", "is_pilot");

-- CreateIndex
CREATE INDEX "departments_tenant_id_idx" ON "departments"("tenant_id");

-- CreateIndex
CREATE INDEX "departments_tenant_id_branch_id_idx" ON "departments"("tenant_id", "branch_id");

-- CreateIndex
CREATE INDEX "departments_tenant_id_parent_dept_id_idx" ON "departments"("tenant_id", "parent_dept_id");

-- CreateIndex
CREATE UNIQUE INDEX "user_accounts_email_key" ON "user_accounts"("email");

-- CreateIndex
CREATE UNIQUE INDEX "user_accounts_telegram_chat_id_key" ON "user_accounts"("telegram_chat_id");

-- CreateIndex
CREATE INDEX "user_accounts_status_idx" ON "user_accounts"("status");

-- CreateIndex
CREATE INDEX "user_accounts_telegram_chat_id_idx" ON "user_accounts"("telegram_chat_id");

-- CreateIndex
CREATE INDEX "roles_tenant_id_idx" ON "roles"("tenant_id");

-- CreateIndex
CREATE UNIQUE INDEX "roles_tenant_id_role_name_key" ON "roles"("tenant_id", "role_name");

-- CreateIndex
CREATE INDEX "role_grants_tenant_id_role_id_idx" ON "role_grants"("tenant_id", "role_id");

-- CreateIndex
CREATE INDEX "role_grants_tenant_id_permission_target_idx" ON "role_grants"("tenant_id", "permission_target");

-- CreateIndex
CREATE INDEX "employees_tenant_id_branch_id_idx" ON "employees"("tenant_id", "branch_id");

-- CreateIndex
CREATE INDEX "employees_tenant_id_department_id_idx" ON "employees"("tenant_id", "department_id");

-- CreateIndex
CREATE INDEX "employees_tenant_id_manager_id_idx" ON "employees"("tenant_id", "manager_id");

-- CreateIndex
CREATE INDEX "employees_tenant_id_status_idx" ON "employees"("tenant_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "employees_tenant_id_employee_code_key" ON "employees"("tenant_id", "employee_code");

-- CreateIndex
CREATE INDEX "employment_contracts_tenant_id_employee_id_idx" ON "employment_contracts"("tenant_id", "employee_id");

-- CreateIndex
CREATE INDEX "employment_contracts_tenant_id_contract_type_status_idx" ON "employment_contracts"("tenant_id", "contract_type", "status");

-- CreateIndex
CREATE INDEX "shift_schedules_tenant_id_branch_id_idx" ON "shift_schedules"("tenant_id", "branch_id");

-- CreateIndex
CREATE INDEX "saved_daily_schedules_tenant_id_work_date_idx" ON "saved_daily_schedules"("tenant_id", "work_date");

-- CreateIndex
CREATE UNIQUE INDEX "saved_daily_schedules_tenant_id_employee_id_work_date_key" ON "saved_daily_schedules"("tenant_id", "employee_id", "work_date");

-- CreateIndex
CREATE INDEX "holiday_calendars_tenant_id_year_idx" ON "holiday_calendars"("tenant_id", "year");

-- CreateIndex
CREATE INDEX "holiday_calendars_tenant_id_observed_date_idx" ON "holiday_calendars"("tenant_id", "observed_date");

-- CreateIndex
CREATE INDEX "policy_overrides_tenant_id_layer_scope_idx" ON "policy_overrides"("tenant_id", "layer_scope");

-- CreateIndex
CREATE INDEX "policy_overrides_tenant_id_valid_from_valid_to_idx" ON "policy_overrides"("tenant_id", "valid_from", "valid_to");

-- CreateIndex
CREATE INDEX "attendance_punches_tenant_id_employee_id_punched_at_idx" ON "attendance_punches"("tenant_id", "employee_id", "punched_at");

-- CreateIndex
CREATE INDEX "attendance_punches_tenant_id_branch_id_punched_at_idx" ON "attendance_punches"("tenant_id", "branch_id", "punched_at");

-- CreateIndex
CREATE UNIQUE INDEX "attendance_punches_tenant_id_idempotency_key_key" ON "attendance_punches"("tenant_id", "idempotency_key");

-- CreateIndex
CREATE UNIQUE INDEX "attendance_punches_tenant_id_raw_log_id_key" ON "attendance_punches"("tenant_id", "raw_log_id");

-- CreateIndex
CREATE INDEX "leave_requests_tenant_id_employee_id_status_idx" ON "leave_requests"("tenant_id", "employee_id", "status");

-- CreateIndex
CREATE INDEX "approval_workflow_instances_tenant_id_target_entity_type_ta_idx" ON "approval_workflow_instances"("tenant_id", "target_entity_type", "target_entity_id");

-- CreateIndex
CREATE INDEX "approval_workflow_instances_tenant_id_approver_id_decision_idx" ON "approval_workflow_instances"("tenant_id", "approver_id", "decision");

-- CreateIndex
CREATE UNIQUE INDEX "payroll_cycles_gl_export_batch_id_key" ON "payroll_cycles"("gl_export_batch_id");

-- CreateIndex
CREATE INDEX "payroll_cycles_tenant_id_cycle_status_idx" ON "payroll_cycles"("tenant_id", "cycle_status");

-- CreateIndex
CREATE INDEX "payroll_cycles_tenant_id_branch_id_idx" ON "payroll_cycles"("tenant_id", "branch_id");

-- CreateIndex
CREATE UNIQUE INDEX "payroll_cycles_tenant_id_period_month_cycle_code_key" ON "payroll_cycles"("tenant_id", "period_month", "cycle_code");

-- CreateIndex
CREATE INDEX "payslips_tenant_id_employee_id_idx" ON "payslips"("tenant_id", "employee_id");

-- CreateIndex
CREATE INDEX "job_requisitions_tenant_id_status_idx" ON "job_requisitions"("tenant_id", "status");

-- CreateIndex
CREATE INDEX "job_requisitions_tenant_id_department_id_idx" ON "job_requisitions"("tenant_id", "department_id");

-- CreateIndex
CREATE INDEX "candidate_applications_tenant_id_job_id_rank_tier_idx" ON "candidate_applications"("tenant_id", "job_id", "rank_tier");

-- CreateIndex
CREATE INDEX "candidate_applications_tenant_id_stage_idx" ON "candidate_applications"("tenant_id", "stage");

-- CreateIndex
CREATE INDEX "knowledge_rule_snapshots_tenant_id_module_key_valid_from_va_idx" ON "knowledge_rule_snapshots"("tenant_id", "module_key", "valid_from", "valid_to");

-- CreateIndex
CREATE UNIQUE INDEX "knowledge_rule_snapshots_tenant_id_module_key_version_tag_key" ON "knowledge_rule_snapshots"("tenant_id", "module_key", "version_tag");

-- CreateIndex
CREATE INDEX "rule_execution_traces_tenant_id_module_key_executed_at_idx" ON "rule_execution_traces"("tenant_id", "module_key", "executed_at");

-- CreateIndex
CREATE INDEX "rule_execution_traces_tenant_id_target_record_id_idx" ON "rule_execution_traces"("tenant_id", "target_record_id");

-- CreateIndex
CREATE INDEX "worm_audit_logs_tenant_id_created_at_idx" ON "worm_audit_logs"("tenant_id", "created_at");

-- CreateIndex
CREATE INDEX "worm_audit_logs_tenant_id_entity_type_entity_id_idx" ON "worm_audit_logs"("tenant_id", "entity_type", "entity_id");

-- CreateIndex
CREATE INDEX "worm_audit_logs_tenant_id_row_hash_idx" ON "worm_audit_logs"("tenant_id", "row_hash");

-- CreateIndex
CREATE UNIQUE INDEX "worm_audit_logs_tenant_id_tenant_seq_key" ON "worm_audit_logs"("tenant_id", "tenant_seq");

-- CreateIndex
CREATE INDEX "tenant_memberships_user_id_idx" ON "tenant_memberships"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "tenant_memberships_tenant_id_user_id_key" ON "tenant_memberships"("tenant_id", "user_id");

-- CreateIndex
CREATE INDEX "user_roles_tenant_id_role_id_idx" ON "user_roles"("tenant_id", "role_id");

-- CreateIndex
CREATE UNIQUE INDEX "user_roles_tenant_id_membership_id_role_id_key" ON "user_roles"("tenant_id", "membership_id", "role_id");

-- CreateIndex
CREATE UNIQUE INDEX "user_sessions_refresh_token_hash_key" ON "user_sessions"("refresh_token_hash");

-- CreateIndex
CREATE INDEX "user_sessions_user_id_revoked_at_idx" ON "user_sessions"("user_id", "revoked_at");

-- CreateIndex
CREATE INDEX "user_sessions_expires_at_idx" ON "user_sessions"("expires_at");

-- CreateIndex
CREATE INDEX "idempotency_records_expires_at_idx" ON "idempotency_records"("expires_at");

-- CreateIndex
CREATE UNIQUE INDEX "idempotency_records_tenant_id_idempotency_key_key" ON "idempotency_records"("tenant_id", "idempotency_key");

-- CreateIndex
CREATE UNIQUE INDEX "biometric_devices_serial_number_key" ON "biometric_devices"("serial_number");

-- CreateIndex
CREATE INDEX "biometric_devices_tenant_id_branch_id_idx" ON "biometric_devices"("tenant_id", "branch_id");

-- CreateIndex
CREATE UNIQUE INDEX "leave_types_tenant_id_code_key" ON "leave_types"("tenant_id", "code");

-- CreateIndex
CREATE UNIQUE INDEX "leave_balances_tenant_id_employee_id_leave_type_id_year_key" ON "leave_balances"("tenant_id", "employee_id", "leave_type_id", "year");

-- CreateIndex
CREATE INDEX "staff_advances_tenant_id_employee_id_status_issued_date_idx" ON "staff_advances"("tenant_id", "employee_id", "status", "issued_date");

-- CreateIndex
CREATE INDEX "staff_advance_deductions_tenant_id_cycle_id_idx" ON "staff_advance_deductions"("tenant_id", "cycle_id");

-- CreateIndex
CREATE UNIQUE INDEX "telegram_bot_configs_tenant_id_key" ON "telegram_bot_configs"("tenant_id");

-- CreateIndex
CREATE INDEX "telegram_outbox_status_next_attempt_at_idx" ON "telegram_outbox"("status", "next_attempt_at");

-- CreateIndex
CREATE UNIQUE INDEX "telegram_outbox_tenant_id_dedupe_key_key" ON "telegram_outbox"("tenant_id", "dedupe_key");

-- CreateIndex
CREATE INDEX "web_push_subscriptions_tenant_id_user_id_idx" ON "web_push_subscriptions"("tenant_id", "user_id");

-- CreateIndex
CREATE UNIQUE INDEX "web_push_subscriptions_tenant_id_endpoint_key" ON "web_push_subscriptions"("tenant_id", "endpoint");

-- CreateIndex
CREATE UNIQUE INDEX "feature_flags_tenant_id_flag_key_key" ON "feature_flags"("tenant_id", "flag_key");

-- CreateIndex
CREATE INDEX "biometric_raw_logs_tenant_id_map_status_idx" ON "biometric_raw_logs"("tenant_id", "map_status");

-- CreateIndex
CREATE UNIQUE INDEX "biometric_raw_logs_tenant_id_dedup_key_key" ON "biometric_raw_logs"("tenant_id", "dedup_key");

-- CreateIndex
CREATE INDEX "device_command_queue_tenant_id_device_id_status_next_retry__idx" ON "device_command_queue"("tenant_id", "device_id", "status", "next_retry_at");

-- CreateIndex
CREATE UNIQUE INDEX "device_command_queue_tenant_id_dedupe_key_key" ON "device_command_queue"("tenant_id", "dedupe_key");

-- CreateIndex
CREATE INDEX "employee_device_enrollments_tenant_id_employee_id_idx" ON "employee_device_enrollments"("tenant_id", "employee_id");

-- CreateIndex
CREATE INDEX "employee_device_enrollments_tenant_id_device_id_enroll_id_idx" ON "employee_device_enrollments"("tenant_id", "device_id", "enroll_id");

-- CreateIndex
CREATE INDEX "duty_instances_tenant_id_employee_id_status_idx" ON "duty_instances"("tenant_id", "employee_id", "status");

-- CreateIndex
CREATE INDEX "daily_attendance_summaries_tenant_id_work_date_status_idx" ON "daily_attendance_summaries"("tenant_id", "work_date", "status");

-- CreateIndex
CREATE UNIQUE INDEX "daily_attendance_summaries_tenant_id_employee_id_work_date__key" ON "daily_attendance_summaries"("tenant_id", "employee_id", "work_date", "version");

-- CreateIndex
CREATE INDEX "attendance_adjustments_tenant_id_employee_id_work_date_idx" ON "attendance_adjustments"("tenant_id", "employee_id", "work_date");

-- CreateIndex
CREATE INDEX "attendance_exceptions_tenant_id_status_exception_type_idx" ON "attendance_exceptions"("tenant_id", "status", "exception_type");

-- CreateIndex
CREATE UNIQUE INDEX "pay_groups_tenant_id_code_key" ON "pay_groups"("tenant_id", "code");

-- CreateIndex
CREATE UNIQUE INDEX "countable_metric_definitions_tenant_id_metric_key_key" ON "countable_metric_definitions"("tenant_id", "metric_key");

-- CreateIndex
CREATE INDEX "employee_metric_entries_tenant_id_employee_id_metric_date_idx" ON "employee_metric_entries"("tenant_id", "employee_id", "metric_date");

-- CreateIndex
CREATE UNIQUE INDEX "employee_metric_entries_tenant_id_source_external_ref_key" ON "employee_metric_entries"("tenant_id", "source", "external_ref");

-- CreateIndex
CREATE UNIQUE INDEX "payroll_component_definitions_tenant_id_code_version_key" ON "payroll_component_definitions"("tenant_id", "code", "version");

-- CreateIndex
CREATE INDEX "contract_component_assignments_tenant_id_contract_id_idx" ON "contract_component_assignments"("tenant_id", "contract_id");

-- CreateIndex
CREATE INDEX "payslip_line_items_tenant_id_cycle_id_idx" ON "payslip_line_items"("tenant_id", "cycle_id");

-- CreateIndex
CREATE UNIQUE INDEX "payslip_line_items_cycle_id_payslip_seq_line_seq_key" ON "payslip_line_items"("cycle_id", "payslip_seq", "line_seq");

-- CreateIndex
CREATE INDEX "payroll_adjustments_tenant_id_target_cycle_id_status_idx" ON "payroll_adjustments"("tenant_id", "target_cycle_id", "status");

-- CreateIndex
CREATE INDEX "deduction_carry_forwards_tenant_id_employee_id_status_idx" ON "deduction_carry_forwards"("tenant_id", "employee_id", "status");

-- CreateIndex
CREATE INDEX "statutory_parameter_tables_tenant_id_param_key_status_idx" ON "statutory_parameter_tables"("tenant_id", "param_key", "status");

-- CreateIndex
CREATE UNIQUE INDEX "gl_account_mappings_tenant_id_component_code_key" ON "gl_account_mappings"("tenant_id", "component_code");

-- CreateIndex
CREATE UNIQUE INDEX "gl_export_batches_batch_code_key" ON "gl_export_batches"("batch_code");

-- CreateIndex
CREATE INDEX "gl_export_batches_tenant_id_cycle_id_idx" ON "gl_export_batches"("tenant_id", "cycle_id");

-- CreateIndex
CREATE UNIQUE INDEX "custom_field_definitions_tenant_id_entity_type_field_key_key" ON "custom_field_definitions"("tenant_id", "entity_type", "field_key");

-- CreateIndex
CREATE INDEX "change_requests_tenant_id_entity_type_status_idx" ON "change_requests"("tenant_id", "entity_type", "status");

-- CreateIndex
CREATE INDEX "approval_policies_tenant_id_action_key_priority_idx" ON "approval_policies"("tenant_id", "action_key", "priority");

-- CreateIndex
CREATE INDEX "approval_stages_tenant_id_policy_id_stage_order_idx" ON "approval_stages"("tenant_id", "policy_id", "stage_order");

-- CreateIndex
CREATE INDEX "approval_delegations_tenant_id_from_user_id_is_active_idx" ON "approval_delegations"("tenant_id", "from_user_id", "is_active");

-- CreateIndex
CREATE INDEX "approval_action_logs_tenant_id_workflow_id_stage_order_idx" ON "approval_action_logs"("tenant_id", "workflow_id", "stage_order");

-- CreateIndex
CREATE INDEX "device_number_ranges_tenant_id_scope_branch_id_idx" ON "device_number_ranges"("tenant_id", "scope", "branch_id");

-- CreateIndex
CREATE INDEX "enroll_id_ledger_tenant_id_namespace_enroll_id_idx" ON "enroll_id_ledger"("tenant_id", "namespace", "enroll_id");

-- CreateIndex
CREATE INDEX "employee_biometric_credentials_tenant_id_employee_id_backup_idx" ON "employee_biometric_credentials"("tenant_id", "employee_id", "backup_num");

-- CreateIndex
CREATE UNIQUE INDEX "device_sync_groups_tenant_id_name_key" ON "device_sync_groups"("tenant_id", "name");

-- CreateIndex
CREATE UNIQUE INDEX "device_sync_group_devices_tenant_id_group_id_device_id_key" ON "device_sync_group_devices"("tenant_id", "group_id", "device_id");

-- CreateIndex
CREATE INDEX "device_sync_rules_tenant_id_device_id_effect_idx" ON "device_sync_rules"("tenant_id", "device_id", "effect");

-- CreateIndex
CREATE INDEX "device_sync_jobs_tenant_id_status_idx" ON "device_sync_jobs"("tenant_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "device_user_inventory_tenant_id_device_id_enroll_id_key" ON "device_user_inventory"("tenant_id", "device_id", "enroll_id");

-- AddForeignKey
ALTER TABLE "branches" ADD CONSTRAINT "branches_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("tenant_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "departments" ADD CONSTRAINT "departments_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("tenant_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "departments" ADD CONSTRAINT "departments_branch_id_fkey" FOREIGN KEY ("branch_id") REFERENCES "branches"("branch_id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "departments" ADD CONSTRAINT "departments_parent_dept_id_fkey" FOREIGN KEY ("parent_dept_id") REFERENCES "departments"("department_id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "roles" ADD CONSTRAINT "roles_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("tenant_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "role_grants" ADD CONSTRAINT "role_grants_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("tenant_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "role_grants" ADD CONSTRAINT "role_grants_role_id_fkey" FOREIGN KEY ("role_id") REFERENCES "roles"("role_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "employees" ADD CONSTRAINT "employees_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("tenant_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "employees" ADD CONSTRAINT "employees_branch_id_fkey" FOREIGN KEY ("branch_id") REFERENCES "branches"("branch_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "employees" ADD CONSTRAINT "employees_department_id_fkey" FOREIGN KEY ("department_id") REFERENCES "departments"("department_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "employees" ADD CONSTRAINT "employees_manager_id_fkey" FOREIGN KEY ("manager_id") REFERENCES "employees"("employee_id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "employees" ADD CONSTRAINT "employees_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user_accounts"("user_id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "employment_contracts" ADD CONSTRAINT "employment_contracts_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("tenant_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "employment_contracts" ADD CONSTRAINT "employment_contracts_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employees"("employee_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shift_schedules" ADD CONSTRAINT "shift_schedules_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("tenant_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shift_schedules" ADD CONSTRAINT "shift_schedules_branch_id_fkey" FOREIGN KEY ("branch_id") REFERENCES "branches"("branch_id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "saved_daily_schedules" ADD CONSTRAINT "saved_daily_schedules_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("tenant_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "saved_daily_schedules" ADD CONSTRAINT "saved_daily_schedules_shift_id_fkey" FOREIGN KEY ("shift_id") REFERENCES "shift_schedules"("shift_id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "saved_daily_schedules" ADD CONSTRAINT "saved_daily_schedules_holiday_id_fkey" FOREIGN KEY ("holiday_id") REFERENCES "holiday_calendars"("holiday_id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "saved_daily_schedules" ADD CONSTRAINT "saved_daily_schedules_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employees"("employee_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "holiday_calendars" ADD CONSTRAINT "holiday_calendars_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("tenant_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "policy_overrides" ADD CONSTRAINT "policy_overrides_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("tenant_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "policy_overrides" ADD CONSTRAINT "policy_overrides_snapshot_id_fkey" FOREIGN KEY ("snapshot_id") REFERENCES "knowledge_rule_snapshots"("snapshot_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "policy_overrides" ADD CONSTRAINT "policy_overrides_branch_id_fkey" FOREIGN KEY ("branch_id") REFERENCES "branches"("branch_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "policy_overrides" ADD CONSTRAINT "policy_overrides_department_id_fkey" FOREIGN KEY ("department_id") REFERENCES "departments"("department_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "policy_overrides" ADD CONSTRAINT "policy_overrides_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employees"("employee_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_punches" ADD CONSTRAINT "attendance_punches_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("tenant_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_punches" ADD CONSTRAINT "attendance_punches_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employees"("employee_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_punches" ADD CONSTRAINT "attendance_punches_shift_id_fkey" FOREIGN KEY ("shift_id") REFERENCES "shift_schedules"("shift_id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_punches" ADD CONSTRAINT "attendance_punches_daily_sched_id_fkey" FOREIGN KEY ("daily_sched_id") REFERENCES "saved_daily_schedules"("daily_sched_id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_punches" ADD CONSTRAINT "attendance_punches_branch_id_fkey" FOREIGN KEY ("branch_id") REFERENCES "branches"("branch_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_punches" ADD CONSTRAINT "attendance_punches_device_id_fkey" FOREIGN KEY ("device_id") REFERENCES "biometric_devices"("device_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "leave_requests" ADD CONSTRAINT "leave_requests_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("tenant_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "leave_requests" ADD CONSTRAINT "leave_requests_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employees"("employee_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "leave_requests" ADD CONSTRAINT "leave_requests_leave_type_id_fkey" FOREIGN KEY ("leave_type_id") REFERENCES "leave_types"("leave_type_id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "approval_workflow_instances" ADD CONSTRAINT "approval_workflow_instances_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("tenant_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "approval_workflow_instances" ADD CONSTRAINT "approval_workflow_instances_snapshot_id_fkey" FOREIGN KEY ("snapshot_id") REFERENCES "knowledge_rule_snapshots"("snapshot_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "approval_workflow_instances" ADD CONSTRAINT "approval_workflow_instances_approver_id_fkey" FOREIGN KEY ("approver_id") REFERENCES "user_accounts"("user_id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payroll_cycles" ADD CONSTRAINT "payroll_cycles_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("tenant_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payroll_cycles" ADD CONSTRAINT "payroll_cycles_branch_id_fkey" FOREIGN KEY ("branch_id") REFERENCES "branches"("branch_id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payroll_cycles" ADD CONSTRAINT "payroll_cycles_snapshot_id_fkey" FOREIGN KEY ("snapshot_id") REFERENCES "knowledge_rule_snapshots"("snapshot_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payslips" ADD CONSTRAINT "payslips_cycle_id_fkey" FOREIGN KEY ("cycle_id") REFERENCES "payroll_cycles"("cycle_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payslips" ADD CONSTRAINT "payslips_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("tenant_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payslips" ADD CONSTRAINT "payslips_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employees"("employee_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_requisitions" ADD CONSTRAINT "job_requisitions_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("tenant_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_requisitions" ADD CONSTRAINT "job_requisitions_department_id_fkey" FOREIGN KEY ("department_id") REFERENCES "departments"("department_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_requisitions" ADD CONSTRAINT "job_requisitions_snapshot_id_fkey" FOREIGN KEY ("snapshot_id") REFERENCES "knowledge_rule_snapshots"("snapshot_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "candidate_applications" ADD CONSTRAINT "candidate_applications_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("tenant_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "candidate_applications" ADD CONSTRAINT "candidate_applications_job_id_fkey" FOREIGN KEY ("job_id") REFERENCES "job_requisitions"("job_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "knowledge_rule_snapshots" ADD CONSTRAINT "knowledge_rule_snapshots_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("tenant_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rule_execution_traces" ADD CONSTRAINT "rule_execution_traces_snapshot_id_fkey" FOREIGN KEY ("snapshot_id") REFERENCES "knowledge_rule_snapshots"("snapshot_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rule_execution_traces" ADD CONSTRAINT "rule_execution_traces_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("tenant_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "worm_audit_logs" ADD CONSTRAINT "worm_audit_logs_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("tenant_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "worm_audit_logs" ADD CONSTRAINT "worm_audit_logs_actor_user_id_fkey" FOREIGN KEY ("actor_user_id") REFERENCES "user_accounts"("user_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "worm_audit_logs" ADD CONSTRAINT "worm_audit_logs_snapshot_id_fkey" FOREIGN KEY ("snapshot_id") REFERENCES "knowledge_rule_snapshots"("snapshot_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tenant_memberships" ADD CONSTRAINT "tenant_memberships_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("tenant_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tenant_memberships" ADD CONSTRAINT "tenant_memberships_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user_accounts"("user_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "user_roles" ADD CONSTRAINT "user_roles_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("tenant_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "user_roles" ADD CONSTRAINT "user_roles_membership_id_fkey" FOREIGN KEY ("membership_id") REFERENCES "tenant_memberships"("membership_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "user_roles" ADD CONSTRAINT "user_roles_role_id_fkey" FOREIGN KEY ("role_id") REFERENCES "roles"("role_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "user_sessions" ADD CONSTRAINT "user_sessions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user_accounts"("user_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "idempotency_records" ADD CONSTRAINT "idempotency_records_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("tenant_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "biometric_devices" ADD CONSTRAINT "biometric_devices_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("tenant_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "biometric_devices" ADD CONSTRAINT "biometric_devices_branch_id_fkey" FOREIGN KEY ("branch_id") REFERENCES "branches"("branch_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "leave_types" ADD CONSTRAINT "leave_types_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("tenant_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "leave_balances" ADD CONSTRAINT "leave_balances_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("tenant_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "leave_balances" ADD CONSTRAINT "leave_balances_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employees"("employee_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "leave_balances" ADD CONSTRAINT "leave_balances_leave_type_id_fkey" FOREIGN KEY ("leave_type_id") REFERENCES "leave_types"("leave_type_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "staff_advances" ADD CONSTRAINT "staff_advances_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("tenant_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "staff_advances" ADD CONSTRAINT "staff_advances_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employees"("employee_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "staff_advance_deductions" ADD CONSTRAINT "staff_advance_deductions_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("tenant_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "staff_advance_deductions" ADD CONSTRAINT "staff_advance_deductions_advance_id_fkey" FOREIGN KEY ("advance_id") REFERENCES "staff_advances"("advance_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "staff_advance_deductions" ADD CONSTRAINT "staff_advance_deductions_cycle_id_fkey" FOREIGN KEY ("cycle_id") REFERENCES "payroll_cycles"("cycle_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "telegram_bot_configs" ADD CONSTRAINT "telegram_bot_configs_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("tenant_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "telegram_outbox" ADD CONSTRAINT "telegram_outbox_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("tenant_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "web_push_subscriptions" ADD CONSTRAINT "web_push_subscriptions_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("tenant_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "web_push_subscriptions" ADD CONSTRAINT "web_push_subscriptions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user_accounts"("user_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "feature_flags" ADD CONSTRAINT "feature_flags_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("tenant_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "biometric_raw_logs" ADD CONSTRAINT "biometric_raw_logs_device_id_fkey" FOREIGN KEY ("device_id") REFERENCES "biometric_devices"("device_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "device_command_queue" ADD CONSTRAINT "device_command_queue_device_id_fkey" FOREIGN KEY ("device_id") REFERENCES "biometric_devices"("device_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "employee_device_enrollments" ADD CONSTRAINT "employee_device_enrollments_device_id_fkey" FOREIGN KEY ("device_id") REFERENCES "biometric_devices"("device_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "device_user_inventory" ADD CONSTRAINT "device_user_inventory_device_id_fkey" FOREIGN KEY ("device_id") REFERENCES "biometric_devices"("device_id") ON DELETE RESTRICT ON UPDATE CASCADE;

