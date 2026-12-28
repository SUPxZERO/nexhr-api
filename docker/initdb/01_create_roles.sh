#!/usr/bin/env bash
# NEXHR PostgreSQL 16 InitDB Role Hardening
# Provisions:
#   1. `nexhr_migrator` (NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS) DDL helper role
#   2. `nexhr_app` (LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS) DML-only runtime role
#      with safe statement/idle/lock timeouts and append-only WORM/raw-log/migration revocations.
# Set POSTGRES_APP_PASSWORD in Railway / CI service env vars before boot.
set -euo pipefail

if [ -z "${POSTGRES_APP_PASSWORD:-}" ]; then
  echo "ERROR: POSTGRES_APP_PASSWORD is not set or empty; refusing to initialize nexhr_app role." >&2
  exit 1
fi

psql -v ON_ERROR_STOP=1 \
     -v app_pass="$POSTGRES_APP_PASSWORD" \
     -v migrator_pass="${POSTGRES_MIGRATOR_PASSWORD:-}" \
     -v db_name="$POSTGRES_DB" \
     -v db_owner="$POSTGRES_USER" \
     --username "$POSTGRES_USER" \
     --dbname "$POSTGRES_DB" <<-'EOSQL'
  SELECT format(
    'CREATE ROLE nexhr_migrator NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOREPLICATION'
  )
  WHERE NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'nexhr_migrator'
  ) \gexec

  SELECT format(
    'ALTER ROLE nexhr_migrator WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOREPLICATION PASSWORD %L',
    :'migrator_pass'
  )
  WHERE length(:'migrator_pass') > 0 \gexec

  SELECT format('GRANT CONNECT, CREATE ON DATABASE %I TO nexhr_migrator', :'db_name') \gexec
  GRANT USAGE, CREATE ON SCHEMA public TO nexhr_migrator;

  SELECT format(
    'CREATE ROLE nexhr_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOREPLICATION PASSWORD %L',
    :'app_pass'
  )
  WHERE NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'nexhr_app'
  ) \gexec

  SELECT format(
    'ALTER ROLE nexhr_app WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOREPLICATION PASSWORD %L',
    :'app_pass'
  ) \gexec

  ALTER ROLE nexhr_app SET statement_timeout = '30s';
  ALTER ROLE nexhr_app SET idle_in_transaction_session_timeout = '15s';
  ALTER ROLE nexhr_app SET lock_timeout = '5s';

  SELECT format('GRANT CONNECT ON DATABASE %I TO nexhr_app', :'db_name') \gexec
  GRANT USAGE ON SCHEMA public TO nexhr_app;
  GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO nexhr_app;
  GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO nexhr_app;

  SELECT format(
    'ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO nexhr_app',
    :'db_owner'
  ) \gexec
  SELECT format(
    'ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO nexhr_app',
    :'db_owner'
  ) \gexec
  ALTER DEFAULT PRIVILEGES FOR ROLE nexhr_migrator IN SCHEMA public
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO nexhr_app;
  ALTER DEFAULT PRIVILEGES FOR ROLE nexhr_migrator IN SCHEMA public
    GRANT USAGE, SELECT ON SEQUENCES TO nexhr_app;

  DO $$
  BEGIN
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
  END
  $$;
EOSQL
