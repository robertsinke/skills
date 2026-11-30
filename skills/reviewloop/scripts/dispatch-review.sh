#!/usr/bin/env bash
# Open a reviewer terminal on the author task and start sol there.
# The reviewer model provider is never the author's provider.
#
# Usage: dispatch-review.sh [--project <name|id>] [--author-task <id>] [--author-provider <name>] [--again] <pr-number-or-url>
# One reviewer terminal per author task. A later head reuses it. --again
# resubmits in that terminal; it does not open another one. This does not
# create a review task.
#        dispatch-review.sh --self-test
set -euo pipefail

DB="${HOME}/Library/Application Support/slayzone/slayzone.sqlite"

provider_of_flags() {
  local blob
  blob=$(printf '%s' "$*" | tr '[:upper:]' '[:lower:]')
  case "$blob" in
    *openai/*|*gpt-*) echo openai ;;
    *grok*) echo xai ;;
    *composer*) echo cursor ;;
    *glm*) echo zhipu ;;
    *deepseek*) echo deepseek ;;
    *claude*|*anthropic*) echo anthropic ;;
    *gemini*) echo google ;;
    *) echo "" ;;
  esac
}

# The reviewer is always sol (gpt-6.1). It is the stronger model. OpenAI workers
# are luna (gpt-6, high), so a sol reviewer is more capable than the worker even
# when both are OpenAI. $1 is the author provider, kept so callers stay stable.
pick_reviewer() {
  echo "sol engineering-hard openai"
}

known_provider() {
  case "$1" in
    openai|xai|cursor|zhipu|deepseek|anthropic|google) return 0 ;;
    *) return 1 ;;
  esac
}

# Stable across heads. The commit belongs in the title, not the id.
review_external_id() {
  echo "reviewloop-$1"
}

# The main terminal's session id is taskId:taskId. A reviewer tab on the same
# task also starts with the task id, so submitting the bare task id is ambiguous
# and slay exits. The author wake must name this session.
author_main_session() {
  printf '%s:%s' "$1" "$1"
}

# The project opts in by shipping an executable .slayzone/verify-on-boxd.sh.
# Reviewers then run the full lint, build, and test gate on that machine.
verify_script() {
  local root common main
  root=$(git rev-parse --show-toplevel 2>/dev/null || true)
  [ -n "$root" ] || return 0
  common=$(git -C "$root" rev-parse --git-common-dir 2>/dev/null || true)
  [ -n "$common" ] || return 0
  common=$(cd "$root" && cd "$common" && pwd)
  main=$(dirname "$common")
  if [ -x "$main/.slayzone/verify-on-boxd.sh" ]; then
    printf '%s\n' "$main/.slayzone/verify-on-boxd.sh"
  elif [ -x "$root/.slayzone/verify-on-boxd.sh" ]; then
    printf '%s\n' "$root/.slayzone/verify-on-boxd.sh"
  fi
}

# Drop the review-task finish step and the artifact attach. The post still
# wakes the author session. The author's execution report stays the author's.
rewrite_author_terminal_packet() {
  python3 - "$1" "$2" << 'PY'
import re, sys
path, task = sys.argv[1:]
text = open(path).read()
old = (
    f"Then run the project's .slayzone/finish-task.sh with {task} if that file exists. "
    "You do not mark the task done."
)
new = (
    "Do not run finish-task.sh. This review is a terminal on the author task, "
    "not a task of its own. You do not mark any task done."
)
if old not in text:
    sys.exit("packet has no finish-task line to replace")
text = text.replace(old, new, 1)
text2, n = re.subn(r" --task " + re.escape(task) + r"(?= )", "", text, count=1)
if n != 1:
    sys.exit("packet post command has no review-task attach to remove")
open(path, "w").write(text2)
PY
}

# Open sol in a terminal on the author task. Never retarget the author's model,
# and never create a review task. Later heads reuse the same terminal.
dispatch_on_author_terminal() {
  [ -n "$AUTHOR_ID" ] || { echo "error: a reviewer terminal needs the author task" >&2; exit 2; }
  local dir file session stored_sha live kickoff cmd launch bin medium
  dir="$HOME/.slayzone/review-terminals"
  mkdir -p "$dir"
  file="$dir/$AUTHOR_ID"
  session=""
  stored_sha=""
  if [ -f "$file" ]; then
    session=$(sed -n '1p' "$file")
    stored_sha=$(sed -n '2p' "$file")
  fi
  live=0
  if [ -n "$session" ] && slay pty list --json | python3 -c 'import json,sys; want=sys.argv[1]; sys.exit(0 if any(s.get("sessionId")==want for s in json.load(sys.stdin)) else 1)' "$session"; then
    live=1
  fi
  if [ "$live" -eq 1 ] && [ "$AGAIN" -eq 0 ] && [ "$stored_sha" = "$SHA" ]; then
    echo "IN_PROGRESS $session"
    exit 0
  fi
  if [ "$live" -eq 0 ]; then
    session=$(slay pty create "$AUTHOR_ID" --mode terminal --label review --timeout 30000)
    session=$(printf '%s' "$session" | tr -d '[:space:]')
    case "$session" in
      "$AUTHOR_ID:"*) ;;
      *) echo "error: reviewer terminal id '$session' is not on the author task" >&2; exit 1 ;;
    esac
  fi
  printf '%s\n%s\n' "$session" "$SHA" > "$file"

  local packet author_session verify_args
  author_session=$(author_main_session "$AUTHOR_ID")
  packet="/tmp/reviewloop-assignment-${SHA}.txt"
  verify_args=()
  if [ -n "$(verify_script)" ]; then
    verify_args=(--verify "$(verify_script)")
  fi
  if [ "${#verify_args[@]}" -gt 0 ]; then
    node "${SKILL_DIR}/scripts/assignment-packet.mjs" \
      --repo "$REPO" --number "$NUMBER" --sha "$SHA" --url "$URL" --pass "$PASS" \
      --task "$AUTHOR_ID" --author-task "$author_session" --out "$packet" \
      "${verify_args[@]}" >/dev/null
  else
    node "${SKILL_DIR}/scripts/assignment-packet.mjs" \
      --repo "$REPO" --number "$NUMBER" --sha "$SHA" --url "$URL" --pass "$PASS" \
      --task "$AUTHOR_ID" --author-task "$author_session" --out "$packet" >/dev/null
  fi
  rewrite_author_terminal_packet "$packet" "$AUTHOR_ID"

  bin="${PI_BIN:-$HOME/.local/bin/pi}"
  [ -x "$bin" ] || { echo "error: pi is not executable at $bin" >&2; exit 1; }
  if [ "$live" -eq 1 ]; then
    kickoff="Follow-up for ${URL} at ${SHA}. The assignment file ${packet} is the whole assignment. Do not fetch the pull request, its comments, its threads, or its diff. Do not apply fixes. Do not edit, commit, or push any git checkout. You do not merge and you do not fix the code. When the assignment names a verify machine, a full lint, build, and test runs only there."
  else
    kickoff="You are the reviewloop reviewer for ${URL}. The code was written by a ${AUTHOR_PROVIDER} model. You are gpt-6.1-sol, the stronger reviewer model, at medium reasoning. Do not hand this review to the worker model or to a weaker model. The assignment file ${packet} is the whole assignment. Do not fetch the pull request, its comments, its threads, or its diff. Do not apply fixes. Do not edit, commit, or push any git checkout. You do not merge and you do not fix the code. When the assignment names a verify machine, a full lint, build, and test runs only there."
  fi
  launch="$bin --approve --thinking medium --model openai-codex/gpt-6.1-sol --"
  printf -v cmd '%s %q' "$launch" "$kickoff"
  slay pty submit --no-wait "$session" "$cmd"
  sleep 1
  slay pty type "$session" $'\r'
  echo "DISPATCHED $session"
  exit 0
}

# A full-screen agent owns the terminal when the buffer does not end on a shell prompt.
agent_is_live() {
  local id="$1" last
  last=$(slay pty buffer "$id" 2>/dev/null | python3 -c '
import sys, re
t = sys.stdin.read()
t = re.sub(r"\x1b\[[0-9;?]*[ -/]*[@-~]", "", t)
lines = [ln.strip() for ln in t.replace("\r", "\n").splitlines() if ln.strip()]
lines = [ln for ln in lines if "Capabilities" not in ln and not ln.startswith(">0q")]
print(lines[-1] if lines else "")
' || true)
  [ -n "$last" ] || return 1
  case "$last" in
    *"@"*"%"|*"@"*"$") return 1 ;;
  esac
  return 0
}

if [ "${1:-}" = "--self-test" ]; then
  [ "$(provider_of_flags '--auto -m openai/gpt-6.1-sol')" = openai ]
  [ "$(provider_of_flags '--force --model grok-4.7-medium')" = xai ]
  [ "$(provider_of_flags '--force --model composer-2.5')" = cursor ]
  [ "$(provider_of_flags '--auto -m ollama/glm-5.3:cloud')" = zhipu ]
  [ "$(provider_of_flags '--approve --model ollama/deepseek-v4.1-flash:cloud')" = deepseek ]
  [ "$(provider_of_flags '')" = "" ]
  [ "$(pick_reviewer openai)" = "sol engineering-hard openai" ]
  [ "$(pick_reviewer xai)" = "sol engineering-hard openai" ]
  [ "$(pick_reviewer cursor)" = "sol engineering-hard openai" ]
  [ "$(pick_reviewer zhipu)" = "sol engineering-hard openai" ]
  [ "$(pick_reviewer deepseek)" = "sol engineering-hard openai" ]
  [ "$(pick_reviewer anthropic)" = "sol engineering-hard openai" ]
  got=$(pick_reviewer openai)
  [ "${got%% *}" = sol ]
  [ "$(review_external_id 4242)" = "reviewloop-4242" ]
  [ "$(author_main_session abc)" = "abc:abc" ]
  packet=$(mktemp)
  printf '%s\n' "Then run: node post-review.mjs --pr https://github.com/acme/repo/pull/4 --review /tmp/x.json --task abc --author-task abc:abc" > "$packet"
  printf '%s\n' "Then run the project's .slayzone/finish-task.sh with abc if that file exists. You do not mark the task done." >> "$packet"
  rewrite_author_terminal_packet "$packet" abc
  grep -q 'author-task abc:abc' "$packet"
  grep -q 'not a task of its own' "$packet"
  if grep -q 'if that file exists' "$packet"; then
    echo "packet still tells the reviewer to finish a task" >&2
    exit 1
  fi
  if grep -q -- '--task abc' "$packet"; then
    echo "packet still attaches the review to a task" >&2
    exit 1
  fi
  rm -f "$packet"
  echo "dispatch-review self-test ok"
  exit 0
fi

PROJECT="${SLAYZONE_PROJECT_ID:-}"
AGAIN=0
PR=""
AUTHOR_TASK=""
AUTHOR_ID=""
AUTHOR_PROVIDER=""
while [ $# -gt 0 ]; do
  case "$1" in
    --project) PROJECT="${2:-}"; shift 2 ;;
    --again) AGAIN=1; shift ;;
    --author-task) AUTHOR_TASK="${2:-}"; shift 2 ;;
    --author-provider) AUTHOR_PROVIDER=$(printf '%s' "${2:-}" | tr '[:upper:]' '[:lower:]'); shift 2 ;;
    *) PR="$1"; shift ;;
  esac
done

[ -n "$PR" ] || { echo "usage: dispatch-review.sh [--project <name|id>] [--author-task <id>] [--author-provider <name>] [--again] <pr-number-or-url>" >&2; exit 2; }
[ -n "$PROJECT" ] || { echo "error: pass --project or set SLAYZONE_PROJECT_ID" >&2; exit 2; }
if [ -n "$AUTHOR_PROVIDER" ] && ! known_provider "$AUTHOR_PROVIDER"; then
  echo "error: unknown author provider '$AUTHOR_PROVIDER'" >&2
  exit 2
fi

SKILL_DIR=$(cd "$(dirname "$0")/.." && pwd)
META=$(gh pr view "$PR" --json number,url,headRefOid,headRefName)
NUMBER=$(printf '%s' "$META" | python3 -c 'import json,sys; print(json.load(sys.stdin)["number"])')
URL=$(printf '%s' "$META" | python3 -c 'import json,sys; print(json.load(sys.stdin)["url"])')
SHA=$(printf '%s' "$META" | python3 -c 'import json,sys; print(json.load(sys.stdin)["headRefOid"])')
HEAD_REF=$(printf '%s' "$META" | python3 -c 'import json,sys; print(json.load(sys.stdin)["headRefName"])')

LOOKUP="$AUTHOR_TASK"
if [ -z "$LOOKUP" ]; then
  LOOKUP=$(printf '%s' "$HEAD_REF" | sed -n 's|^task/\([0-9a-f]\{8\}\)-.*|\1|p')
fi
if [ -n "$LOOKUP" ]; then
  case "$LOOKUP" in
    *[!0-9a-f-]*) echo "error: author task id must be hex" >&2; exit 2 ;;
  esac
  COUNT=$(sqlite3 "$DB" "SELECT count(*) FROM tasks WHERE id LIKE '${LOOKUP}%';")
  if [ "$COUNT" != "1" ]; then
    echo "error: author task prefix '$LOOKUP' matched $COUNT tasks" >&2
    exit 2
  fi
  FLAGS=$(sqlite3 "$DB" "SELECT coalesce(opencode_flags,'') || ' ' || coalesce(cursor_flags,'') || ' ' || coalesce(codex_flags,'') || ' ' || coalesce(claude_flags,'') || ' ' || coalesce(gemini_flags,'') FROM tasks WHERE id LIKE '${LOOKUP}%';")
  AUTHOR_ID=$(sqlite3 "$DB" "SELECT id FROM tasks WHERE id LIKE '${LOOKUP}%';")
  if [ -z "$AUTHOR_PROVIDER" ]; then
    AUTHOR_PROVIDER=$(provider_of_flags "$FLAGS")
  fi
fi

if [ -z "$AUTHOR_ID" ]; then
  echo "error: a reviewer terminal needs the author task. Pass --author-task, or use a branch named task/<id>-." >&2
  exit 2
fi
if [ -z "$AUTHOR_PROVIDER" ]; then
  echo "error: cannot tell which provider wrote this pull request. Pass --author-provider. Refusing to guess." >&2
  exit 2
fi

REVIEWER=$(pick_reviewer "$AUTHOR_PROVIDER") || { echo "error: no reviewer key" >&2; exit 2; }
REVIEWER_KEY=${REVIEWER%% *}
rest=${REVIEWER#* }
REVIEWER_LANE=${rest%% *}
REVIEWER_PROVIDER=${rest##* }
echo "AUTHOR $AUTHOR_PROVIDER ${AUTHOR_ID:-none}"
echo "REVIEWER $REVIEWER_KEY $REVIEWER_PROVIDER $REVIEWER_LANE"

REPO=$(printf '%s' "$URL" | sed -n 's|https://github.com/\([^/]*/[^/]*\)/pull/.*|\1|p')
COMPLETE=0
if [ -n "$REPO" ]; then
  COMPLETE=$(gh api "repos/${REPO}/issues/${NUMBER}/comments" --jq '[.[] | select(.body | contains("<!-- reviewloop -->") and contains("Review status: complete") and (contains("Confidence: 0/5") | not))] | length' 2>/dev/null || echo 0)
fi
case "$COMPLETE" in
  ''|*[!0-9]*) COMPLETE=0 ;;
esac
PASS=first
if [ "$COMPLETE" -ge 1 ]; then
  PASS=follow-up
fi
echo "PASS $PASS"
dispatch_on_author_terminal
