#!/usr/bin/env bash
set -euo pipefail

# Structural audit of a skill folder. Deterministic, no model calls.
#
# Usage: audit-skill.sh <skill-dir> [more dirs...]
#
# Reports what is always loaded, which cited paths do not exist, which files are
# never mentioned, where the same command appears twice, and how much prose a
# step is carrying. It does not decide what is judgement and what is not - that
# is the model's job in SKILL.md Mode A.

[ $# -ge 1 ] || { echo "usage: audit-skill.sh <skill-dir> [more dirs...]" >&2; exit 2; }

approx_tokens() {
  # Rough planning estimate only: ~4 bytes per token for English prose.
  python3 -c 'import os,sys
p=sys.argv[1]
n=os.path.getsize(p)
print(f"~{n//4} tokens ({n} bytes)")' "$1"
}

audit_dir() {
  local dir="$1"
  local skill_md="$dir/SKILL.md"

  echo "## $dir"
  echo

  if [ ! -f "$skill_md" ]; then
    echo "- no SKILL.md here"
    echo
    return
  fi

  echo "always loaded"
  echo
  echo "- SKILL.md: $(approx_tokens "$skill_md")"
  local desc
  desc=$(awk '/^description:/{f=1} f{print} f&&/^---$/&&NR>1{exit}' "$skill_md" | head -20)
  if [ -n "$desc" ]; then
    echo "- description: $(printf '%s' "$desc" | wc -c | tr -d ' ') bytes, loaded before any decision to use the skill"
  fi
  echo

  echo "on demand"
  echo
  local found=0
  while IFS= read -r f; do
    found=1
    local rel="${f#"$dir"/}"
    local citer
    citer=$(grep -rlF "$rel" "$dir" --include='*.md' --include='*.sh' --include='*.py' 2>/dev/null | grep -vF "$f" | head -1 || true)
    if [ -n "$citer" ]; then
      echo "- $rel: $(approx_tokens "$f"), cited from ${citer#"$dir"/}"
    else
      echo "- $rel: $(approx_tokens "$f"), NEVER cited anywhere in the skill (dead weight)"
    fi
  done < <(find "$dir" -type f ! -name SKILL.md ! -path '*/.git/*' | sort)
  [ "$found" -eq 1 ] || echo "- nothing: every instruction and every asset sits in SKILL.md"
  echo

  echo "cited paths that do not exist"
  echo
  local dead=0
  while IFS= read -r ref; do
    [ -n "$ref" ] || continue
    if [ ! -e "$dir/$ref" ]; then
      echo "- $ref (missing)"
      dead=1
    fi
  done < <(grep -oE '(scripts|reference|references|assets|templates)/[A-Za-z0-9._/-]+' "$skill_md" 2>/dev/null | sort -u)
  [ "$dead" -eq 1 ] || echo "- none"
  echo

  echo "paths described in more than one file"
  echo
  local dupes
  dupes=$(grep -roE '(scripts|reference|templates)/[A-Za-z0-9._/-]+' "$dir" --include='*.md' 2>/dev/null \
    | awk -F: '{print $1"\t"$2}' | sort -u \
    | awk -F'\t' '{count[$2]=count[$2]" "$1} END {for (p in count) if (split(count[p], a, " ") > 1) print "- " p " described in:" count[p]}' | sort)
  if [ -n "$dupes" ]; then
    printf '%s\n' "$dupes"
    echo "  (two descriptions of one command drift apart; keep the instruction and let the script document itself)"
  else
    echo "- none"
  fi
  echo

  echo "prose steps in SKILL.md"
  echo
  local steps
  steps=$(grep -cE '^[0-9]+\. |^###? ' "$skill_md" 2>/dev/null || true)
  echo "- $steps numbered items and headings: each one is a decision the model re-derives every run unless a script or rule owns it"
  echo

  echo "scripts"
  echo
  local nscript=0
  while IFS= read -r s; do
    nscript=$((nscript + 1))
    local exec_flag="not executable"
    [ -x "$s" ] && exec_flag="executable"
    local deps
    deps=$(sed -n '1,3p' "$s" | grep -oE '(python3|sqlite3|jq|curl|node|perl|awk|sed|sh|bash)' | sort -u | tr '\n' ' ')
    echo "- ${s#"$dir"/}: $exec_flag; mentions: ${deps:-none}"
  done < <(find "$dir" -type f -perm -u+x ! -name '*.md' 2>/dev/null | sort)
  [ "$nscript" -gt 0 ] || echo "- none: every step is prose"
  echo
}

for d in "$@"; do
  audit_dir "$d"
done

cat <<'NOTE'
## reading this

Bytes are not tokens; the ~4:1 estimate is for planning, not for accounting.
Trust `scripts/bench.sh` and the harness's own JSON for real numbers.

The audit gives you the material for Mode A's table: prose steps are candidates
for JUDGEMENT or NO JUDGEMENT, uncited files are dead weight, and a command
described in two files is a command with two versions of itself. It deliberately does not mark the steps -
that call needs the task, not the file listing.
NOTE
