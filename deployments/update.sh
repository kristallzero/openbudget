#!/usr/bin/env bash
set -euo pipefail

cd -P -- "$(dirname -- "$0")/.."
source deployments/vps-common.sh

verify_backup() {
  # Read the complete archive, including table data. Do not execute the SQL.
  compose exec -T postgres pg_restore --exit-on-error --file=/dev/null < "$1"
}

backup_database() {
  local revision=$1 target=$2 stamp name
  mkdir -p "$backups"
  chmod 700 "$backups"
  stamp=$(date -u +%Y%m%dT%H%M%SZ)
  name="openbudget-$stamp-$revision.dump"
  tmp=$(mktemp "$backups/.dump.XXXXXXXX")
  # Quiesce writers. It is safe to restart the old API only before migrations.
  trap 'rm -f -- "$tmp"; compose start backend' EXIT
  compose stop backend
  compose exec -T postgres pg_dump -U postgres -Fc openbudget > "$tmp"
  verify_backup "$tmp"
  ln "$tmp" "$backups/$name"
  rm -f -- "$tmp"
  save_deployment "$revision" "$target" "$name"
  trap - EXIT
  printf 'Verified backup: %s/%s\n' "$backups" "$name"
}

prune_backups() {
  local file
  local -a copies=()
  # The UTC timestamp sorts oldest first in the C locale.
  for file in "$backups"/openbudget-*.dump; do
    [[ -f $file && ! -L $file ]] || continue
    [[ ${file##*/} =~ ^openbudget-[0-9]{8}T[0-9]{6}Z-[0-9a-f]{40}\.dump$ ]] || continue
    copies+=("$file")
  done
  if (( ${#copies[@]} > 5 )); then
    rm -- "${copies[@]:0:${#copies[@]}-5}"
  fi
}

update() {
  local deployed target pending archive head
  [[ $# == 0 ]] || fail "Usage: $0"
  prepare
  backups="$state/backups"
  [[ -s $state/deployed ]] || fail "No completed installation. Run deployments/install.sh first."
  read -r deployed pending archive < "$state/deployed"
  [[ $deployed =~ ^[0-9a-f]{40}$ ]] || fail "Invalid deployed revision."
  [[ ! -L $backups ]] || fail "The backup directory must not be a symlink."
  check_config
  docker volume inspect openbudget-vps_postgres-data >/dev/null ||
    fail "Missing database volume. Restore it before updating."
  head=$(git rev-parse HEAD)
  if [[ -n $pending ]]; then
    # Finish the same release before accepting another migration from main.
    [[ $head == "$pending" && $archive =~ ^openbudget-[0-9]{8}T[0-9]{6}Z-$deployed\.dump$ ]] ||
      fail "Pending release does not match the checkout or backup. Check $state/deployed."
    target=$pending
    verify_backup "$backups/$archive"
    printf 'Resuming %s with verified backup %s\n' "$target" "$archive"
  else
    git fetch origin +refs/heads/main:refs/remotes/origin/main
    target=$(git rev-parse --verify refs/remotes/origin/main)
    if ! git merge-base --is-ancestor "$deployed" "$head" || ! git merge-base --is-ancestor "$head" "$target"; then
      fail "Git history diverged. A fast-forward to origin/main is required."
    fi
    if [[ $target == "$deployed" ]]; then
      printf 'Already deployed %s.\n' "$target"
      return
    fi
    git merge --ff-only "$target"
  fi

  # This function is parsed before the checkout changes. Reload the deployment
  # functions afterwards so they match the new Compose file.
  source deployments/vps-common.sh
  check_checkout
  check_config
  build_app
  if [[ -n $pending ]]; then
    compose stop backend
  else
    backup_database "$deployed" "$target"
  fi
  start_app "$target"
  prune_backups
}

update "$@"
