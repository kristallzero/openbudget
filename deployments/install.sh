#!/usr/bin/env bash
set -euo pipefail

cd -P -- "$(dirname -- "$0")/.."
source deployments/vps-common.sh

[[ $# -le 1 ]] || fail "Usage: $0 [domain]"
prepare
[[ ! -e $state/deployed ]] || fail "Already installed. Run deployments/update.sh."
requested=${1:-}
if [[ -n $requested ]]; then
  label='[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?'
  [[ $requested =~ ^$label(\.$label)+$ && ${#requested} -le 253 ]] ||
    fail "Supply a DNS name without a scheme, port or path."
fi

if [[ ! -e $env_file ]]; then
  volumes=$(docker volume ls -q --filter label=com.docker.compose.project=openbudget-vps)
  [[ -z $volumes && ! -e .env.vps.local && ! -L $env_file ]] ||
    fail "Existing installation found. Do not generate replacement credentials."
  tmp=$(mktemp "$state/.env.XXXXXXXX")
  trap 'rm -f -- "$tmp"' EXIT
  for name in POSTGRES_ADMIN_PASSWORD POSTGRES_MIGRATION_PASSWORD POSTGRES_API_PASSWORD JWT_SECRET; do
    secret=$(openssl rand -hex 32)
    printf '%s=%s\n' "$name" "$secret" >> "$tmp"
  done
  printf 'OPENBUDGET_DOMAIN=%s\n' "$requested" >> "$tmp"
  if [[ -n $requested ]]; then
    printf 'WEB_ORIGIN=https://%s\n' "$requested" >> "$tmp"
  else
    printf 'WEB_ORIGIN=http://localhost:8088\n' >> "$tmp"
  fi
  mv "$tmp" "$env_file"
  trap - EXIT
fi
check_config
[[ $requested == "$domain" ]] || fail "Retry installation with the original access mode and domain."
revision=$(git rev-parse HEAD)
build_app
start_app "$revision"
