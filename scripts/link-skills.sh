#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
if [[ ! -x node_modules/.bin/tsx ]]; then
  echo "run npm ci in $ROOT first" >&2
  exit 1
fi
exec node_modules/.bin/tsx scripts/link-skills.ts "$@"
