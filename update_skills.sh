#!/usr/bin/env bash
# Pull upstream updates for vendored skills. Safe to run when there is nothing
# to update: no submodules, no skills.sh lockfile, or no new versions -> exit 0.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")" && pwd)"
cd "$ROOT"

# 1. Git submodules (no-op when .gitmodules is absent).
if [ -f .gitmodules ]; then
  echo "Updating git submodules..."
  git submodule update --init --remote --merge || echo "WARN: submodule update failed; continuing" >&2
else
  echo "No submodules; skipping."
fi

# 2. skills.sh-managed skills (lockfile: skills-lock.json, from `npx skills`).
if [ -f skills/skills-lock.json ]; then
  echo "Updating skills.sh skills in ./skills..."
  (cd skills && npx -y skills update --project --yes) || echo "WARN: skills.sh update failed; continuing" >&2
else
  echo "No skills/skills-lock.json; skipping skills.sh update."
fi

echo "Done."
