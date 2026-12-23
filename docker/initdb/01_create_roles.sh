#!/usr/bin/env bash
# NEXHR PostgreSQL 16 InitDB Role Hardening (Loophole #3)
# Creates least-privilege runtime role `nexhr_app` (NOSUPERUSER NOBYPASSRLS)
# with DML-only default privileges and safe statement/idle timeouts.
# Set POSTGRES_APP_PASSWORD in Railway service env vars before first boot.
set -euo pipefail

if [ -z "${POSTGRES_APP_PASSWORD:-}" ]; then
  echo "WARNING: POSTGRES_APP_PASSWORD is not set; skipping nexhr_app creation."
  exit 0
fi

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" <<-EOSQL
  DO \$\$
  BEGIN
    IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'nexhr_app') THEN
      EXECUTE format(
        'CREATE ROLE nexhr_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOREPLICATION PASSWORD %L',
        '${POSTGRES_APP_PASSWORD}'
      );
    END IF;
  END
  \$\$;

  ALTER ROLE nexhr_app SET statement_timeout = '30s';
  ALTER ROLE nexhr_app SET idle_in_transaction_session_timeout = '15s';
  ALTER ROLE nexhr_app SET lock_timeout = '5s';

  GRANT CONNECT ON DATABASE "${POSTGRES_DB}" TO nexhr_app;
  GRANT USAGE ON SCHEMA public TO nexhr_app;
  ALTER DEFAULT PRIVILEGES FOR ROLE "${POSTGRES_USER}" IN SCHEMA public
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO nexhr_app;
  ALTER DEFAULT PRIVILEGES FOR ROLE "${POSTGRES_USER}" IN SCHEMA public
    GRANT USAGE, SELECT ON SEQUENCES TO nexhr_app;
EOSQL
