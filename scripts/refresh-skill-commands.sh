#!/usr/bin/env bash
# SessionStart hook. Drain the hook payload so the agent is not left waiting on the pipe.
if [[ ! -t 0 ]]; then
  cat >/dev/null
fi
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
"$ROOT/scripts/link-skills.sh" --quiet || true
# Claude Code reads this and rescans skill directories after the hook. Other agents ignore it.
if [[ "${1:-}" == "--reload-skills" ]]; then
  printf '%s\n' '{"hookSpecificOutput":{"hookEventName":"SessionStart","reloadSkills":true}}'
fi
