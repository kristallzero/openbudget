#!/bin/sh
set -eu

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" \
  -v migration_password="$OPENBUDGET_MIGRATION_PASSWORD" \
  -v api_password="$OPENBUDGET_API_PASSWORD" <<'SQL'
CREATE ROLE openbudget_owner LOGIN PASSWORD :'migration_password';
CREATE ROLE openbudget_api LOGIN PASSWORD :'api_password';
ALTER DATABASE openbudget OWNER TO openbudget_owner;
REVOKE CONNECT ON DATABASE openbudget FROM PUBLIC;
GRANT CONNECT ON DATABASE openbudget TO openbudget_api;
GRANT USAGE ON SCHEMA public TO openbudget_api;
ALTER DEFAULT PRIVILEGES FOR ROLE openbudget_owner IN SCHEMA public
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO openbudget_api;
ALTER DEFAULT PRIVILEGES FOR ROLE openbudget_owner IN SCHEMA public
    GRANT USAGE ON SEQUENCES TO openbudget_api;
SQL
