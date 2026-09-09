#!/usr/bin/env sh
set -eu

: "${DATABASE_URL:?DATABASE_URL must be set}"
migrate -path migrations -database "$DATABASE_URL" "$@"
