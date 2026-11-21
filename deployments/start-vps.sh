#!/bin/sh
set -eu

cd "$(dirname "$0")/.."
if [ "$#" -gt 1 ]; then
  printf 'Usage: %s [domain]\n' "$0" >&2
  exit 2
fi
if [ "$#" -eq 1 ]; then
  export OPENBUDGET_DOMAIN="$1"
  export WEB_ORIGIN="https://$OPENBUDGET_DOMAIN"
fi
umask 077
# PostgreSQL reads this bind mount as its unprivileged container user.
chmod 0755 deployments/init-postgres.sh
secret_file=.env.vps.local
if [ ! -e "$secret_file" ]; then
  new_secret_file=$(mktemp "${secret_file}.XXXXXX")
  trap 'rm -f "$new_secret_file"' EXIT
  for name in POSTGRES_ADMIN_PASSWORD POSTGRES_MIGRATION_PASSWORD POSTGRES_API_PASSWORD JWT_SECRET; do
    secret=$(openssl rand -hex 32)
    printf '%s=%s\n' "$name" "$secret"
  done > "$new_secret_file"
  # Avoid replacing an existing file if another invocation created it.
  ln "$new_secret_file" "$secret_file"
  rm -f "$new_secret_file"
  trap - EXIT
fi

compose() { docker compose --env-file "$secret_file" -f compose.vps.yml "$@"; }

compose build --pull backend
compose build --pull web
compose up -d --wait postgres
compose run --rm migrate
compose up -d --wait backend web
curl --fail --silent --show-error --retry 12 --retry-connrefused http://localhost:8088/health/ready
printf '\nOpenBudget listens on http://localhost:8088 on the server.\n'
if [ -n "${OPENBUDGET_DOMAIN:-}" ]; then
  compose --profile https up -d --no-deps tls
  printf 'HTTPS endpoint: https://%s\n' "$OPENBUDGET_DOMAIN"
fi
