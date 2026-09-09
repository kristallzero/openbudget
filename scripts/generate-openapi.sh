#!/usr/bin/env sh
set -eu

# The parser is a development dependency of the web workspace.
node web/scripts/generate-openapi.mjs
