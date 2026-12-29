# shellcheck shell=bash
# Shared by install.sh and update.sh. Run from the checkout root.

fail() {
  printf 'OpenBudget: %s\n' "$*" >&2
  exit 1
}

check_checkout() {
  local changes
  [[ $(git rev-parse --show-toplevel) == "$PWD" ]] || fail "Run from an OpenBudget Git clone."
  [[ $(git branch --show-current) == main ]] || fail "Check out main first."
  changes=$(git status --porcelain --untracked-files=normal)
  [[ -z $changes ]] || fail "Local changes found. Resolve them before deploying."
}

prepare() {
  local tool
  for tool in git docker openssl curl flock; do
    command -v "$tool" >/dev/null || fail "Missing dependency: $tool"
  done
  umask 077
  export LC_ALL=C
  state="$PWD.vps"
  env_file="$state/.env.vps.local"
  [[ ! -L $state ]] || fail "The state directory must not be a symlink."
  mkdir -p "$state"
  chmod 700 "$state"
  exec 9>"$state/lock"
  flock -n 9 || fail "Another deployment is in progress."
  check_checkout
  docker compose version >/dev/null
  docker buildx version >/dev/null
  docker info >/dev/null
  # The saved configuration takes precedence over an operator's shell.
  unset POSTGRES_ADMIN_PASSWORD POSTGRES_MIGRATION_PASSWORD POSTGRES_API_PASSWORD JWT_SECRET
  unset OPENBUDGET_DOMAIN WEB_ORIGIN COMPOSE_PROFILES COMPOSE_PROJECT_NAME
}

compose() {
  docker compose --env-file "$env_file" -f compose.vps.yml "$@"
}

check_config() {
  [[ -f $env_file && ! -L $env_file ]] || fail "Restore the original $env_file before continuing."
  chmod 600 "$env_file"
  domain=$(sed -n 's/^OPENBUDGET_DOMAIN=//p' "$env_file")
  grep -q '^OPENBUDGET_DOMAIN=' "$env_file" || fail "Missing saved access mode."
  local origin=http://localhost:8088
  if [[ -n $domain ]]; then
    origin="https://$domain"
  fi
  grep -Fxq "WEB_ORIGIN=$origin" "$env_file" || fail "Saved domain and WEB_ORIGIN disagree."
  compose --profile https --profile tools config --quiet
}

check_ready() {
  local url=$1 status
  # The first TLS handshake may precede certificate issuance.
  status=$(curl --silent --show-error --fail --retry 30 --retry-delay 3 \
    --retry-all-errors --retry-max-time 120 --connect-timeout 5 --max-time 10 --output /dev/null \
    --write-out '%{http_code}' "$url/health/ready")
  [[ $status == 200 ]] || fail "Readiness check failed at $url (HTTP $status)."
  printf 'Ready at %s\n' "$url"
}

build_app() {
  local image
  compose build --pull backend
  compose build --pull web
  if [[ -n $domain ]]; then
    # Validate outside the Compose network. The live proxy owns a fixed IP.
    image=$(compose --profile https config --images tls | grep '^caddy:')
    docker run --rm -i --network none -e OPENBUDGET_DOMAIN="$domain" "$image" \
      caddy validate --config - --adapter caddyfile < deployments/Caddyfile
  fi
}

save_deployment() {
  printf '%s\n' "$*" > "$state/deployed.tmp"
  mv "$state/deployed.tmp" "$state/deployed"
}

start_app() {
  # PostgreSQL executes this bind mount as its unprivileged user.
  chmod 0755 deployments/init-postgres.sh
  compose up -d --wait postgres
  compose --profile tools run --rm -T migrate
  # Git may have replaced bind-mounted files, even if an image did not change.
  compose up -d --no-deps --force-recreate --wait backend web
  check_ready http://127.0.0.1:8088
  if [[ -n $domain ]]; then
    compose --profile https up -d --no-deps --force-recreate --wait tls
    check_ready "https://$domain"
  fi
  save_deployment "$1"
}
