#!/usr/bin/env bash
# NEXHR PostgreSQL 16 InitDB Role Hardening
# Creates least-privilege runtime role `nexhr_app` (NOSUPERUSER NOBYPASSRLS)
# with DML-only default privileges and safe statement/idle timeouts.
# Set POSTGRES_APP_PASSWORD in Railway service env vars before first boot.
set -euo pipefail

if [ -z "${POSTGRES_APP_PASSWORD:-}" ]; then
  echo "ERROR: POSTGRES_APP_PASSWORD is not set or empty; refusing to initialize nexhr_app role." >&2
  exit 1
fi

psql -v ON_ERROR_STOP=1 \
     -v app_pass="$POSTGRES_APP_PASSWORD" \
     -v db_name="$POSTGRES_DB" \
     -v db_owner="$POSTGRES_USER" \
     --username "$POSTGRES_USER" \
     --dbname "$POSTGRES_DB" <<-'EOSQL'
  SELECT format(
    'CREATE ROLE nexhr_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOREPLICATION PASSWORD %L',
    :'app_pass'
  )
  WHERE NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'nexhr_app'
  ) \gexec

  ALTER ROLE nexhr_app SET statement_timeout = '30s';
  ALTER ROLE nexhr_app SET idle_in_transaction_session_timeout = '15s';
  ALTER ROLE nexhr_app SET lock_timeout = '5s';

  SELECT format('GRANT CONNECT ON DATABASE %I TO nexhr_app', :'db_name') \gexec
  GRANT USAGE ON SCHEMA public TO nexhr_app;
  GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO nexhr_app;
  GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO nexhr_app;
  GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO nexhr_app;
  SELECT format(
    'ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO nexhr_app',
    :'db_owner'
  ) \gexec
  SELECT format(
    'ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO nexhr_app',
    :'db_owner'
  ) \gexec
  SELECT format(
    'ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO nexhr_app',
    :'db_owner'
  ) \gexec
EOSQL
