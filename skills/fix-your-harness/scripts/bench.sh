#!/usr/bin/env bash
set -euo pipefail

# Run the same command N times and keep the numbers. Deterministic, no model calls.
#
#   bench.sh [-n RUNS] [-o DIR] [--label NAME] -- COMMAND [ARGS...]
#   bench.sh --compare DIR_BEFORE DIR_AFTER
#   bench.sh --show DIR
#
# Each run's stdout, stderr, exit code, wall time, output hash and token/cost
# extraction land in DIR. Default DIR is .bench/<timestamp>, so back-to-back
# runs never overwrite each other; pass -o to name the baseline yourself.
#
# The five yes/no questions from SKILL.md are not graded here. Put the answers in
# DIR/checks.tsv as "question<TAB>yes|no" if you want them next to the numbers.

SELF="$(cd "$(dirname "$0")" && pwd)"
FORMAT_VERSION=1

usage() {
  sed -n '4,16p' "$0" | sed 's/^# \{0,1\}//'
  exit "${1:-2}"
}

sha_file() {
  python3 -c 'import hashlib,sys
print(hashlib.sha256(open(sys.argv[1],"rb").read()).hexdigest()[:12])' "$1"
}

now() {
  python3 -c 'import time;print(f"{time.time():.3f}")'
}

elapsed() {
  python3 -c 'import sys;print(f"{float(sys.argv[2])-float(sys.argv[1]):.1f}")' "$1" "$2"
}

size_of() {
  wc -c < "$1" | tr -d ' '
}

tokens_of() {
  python3 "$SELF/tokens.py" "$1" 2>/dev/null || printf '-\t-\t-\t-\n'
}

run_mode() {
  local runs=5 outdir="" label=""
  while [ $# -gt 0 ]; do
    case "$1" in
      -n) runs="$2"; shift 2 ;;
      -o) outdir="$2"; shift 2 ;;
      --label) label="$2"; shift 2 ;;
      --) shift; break ;;
      *) break ;;
    esac
  done
  [ $# -ge 1 ] || usage
  case "$runs" in
    ''|*[!0-9]*) echo "bench: -n needs a number" >&2; exit 2 ;;
  esac
  [ "$runs" -ge 1 ] || { echo "bench: -n must be at least 1" >&2; exit 2; }

  [ -n "$outdir" ] || outdir=".bench/$(date +%Y%m%d-%H%M%S)"
  mkdir -p "$outdir"

  printf '%s\n' "$*" > "$outdir/command.txt"
  {
    echo "label: ${label:-$outdir}"
    echo "command: $*"
    echo "runs: $runs"
    echo "format: $FORMAT_VERSION"
  } > "$outdir/meta.txt"

  printf 'run\texit\tseconds\tout_bytes\ttokens_in\ttokens_out\tcost\tturns\tout_sha\n' > "$outdir/runs.tsv"

  local i=1
  while [ "$i" -le "$runs" ]; do
    local out="$outdir/run$i.out" err="$outdir/run$i.err" start end secs code size toks
    start="$(now)"
    set +e
    "$@" > "$out" 2> "$err"
    code=$?
    set -e
    end="$(now)"
    secs="$(elapsed "$start" "$end")"
    size="$(size_of "$out")"
    toks="$(tokens_of "$out")"
    printf '%s\t%s\t%s\t%s\t%s\t%s\n' \
      "$i" "$code" "$secs" "$size" "$toks" "$(sha_file "$out")" >> "$outdir/runs.tsv"
    printf 'run %s/%s  exit %s  %ss  %s bytes\n' "$i" "$runs" "$code" "$secs" "$size" >&2
    i=$((i + 1))
  done

  echo
  echo "### ${label:-$outdir}"
  echo
  show_table "$outdir"
  echo
  echo "raw: $outdir (runs.tsv, runN.out, runN.err)"
}

show_table() {
  local dir="$1"
  printf '| measure | value |\n| --- | --- |\n'
  python3 - "$dir/runs.tsv" <<'PY'
import statistics, sys

rows = []
with open(sys.argv[1]) as handle:
    header = handle.readline().rstrip("\n").split("\t")
    for line in handle:
        if line.strip():
            rows.append(dict(zip(header, line.rstrip("\n").split("\t"))))
if not rows:
    print("| runs | 0 |")
    sys.exit()


def numbers(key):
    out = []
    for row in rows:
        try:
            out.append(float(row[key]))
        except (KeyError, ValueError):
            pass
    return out


def show(label, values, unit=""):
    if not values:
        print(f"| {label} | - |")
        return
    med = statistics.median(values)
    text = f"{med:g}{unit}"
    if len(set(values)) > 1:
        text += f" (min {min(values):g}, max {max(values):g})"
    print(f"| {label} | {text} |")


secs = numbers("seconds")
show("runs", [float(len(rows))])
show("seconds per run, median", secs, "s")
show("failed runs", [sum(1 for r in rows if r.get("exit") != "0")])
for key, label in (("tokens_in", "tokens in, median"), ("tokens_out", "tokens out, median"),
                   ("cost", "cost per run, median"), ("turns", "turns, median")):
    show(label, numbers(key))
show("distinct outputs", [float(len({r.get("out_sha") for r in rows}))])
PY
}

compare_mode() {
  local before="$1" after="$2"
  [ -f "$before/runs.tsv" ] || { echo "bench: no runs.tsv in $before" >&2; exit 2; }
  [ -f "$after/runs.tsv" ] || { echo "bench: no runs.tsv in $after" >&2; exit 2; }

  echo "### before: $before"
  echo "### after:  $after"
  echo
  python3 - "$before/runs.tsv" "$after/runs.tsv" <<'PY'
import statistics, sys


def load(path):
    rows = []
    with open(path) as handle:
        header = handle.readline().rstrip("\n").split("\t")
        for line in handle:
            if line.strip():
                rows.append(dict(zip(header, line.rstrip("\n").split("\t"))))
    return rows


def numbers(rows, key):
    out = []
    for row in rows:
        try:
            out.append(float(row[key]))
        except (KeyError, ValueError):
            pass
    return out


before, after = load(sys.argv[1]), load(sys.argv[2])
print("| measure | before | after | change |")
print("| --- | --- | --- | --- |")

regressions = []


def row(label, key, unit="", lower_is_better=True):
    b, a = numbers(before, key), numbers(after, key)
    if not b or not a:
        print(f"| {label} | - | - | - |")
        return
    bm, am = statistics.median(b), statistics.median(a)
    if bm == 0:
        change = "n/a"
    else:
        pct = (am - bm) / bm * 100
        if abs(pct) < 0.5:
            change = "unchanged"
        else:
            better = (pct < 0) if lower_is_better else (pct > 0)
            change = f"{pct:+.0f}% {'better' if better else 'worse'}"
    print(f"| {label} | {bm:g}{unit} | {am:g}{unit} | {change} |")
    return bm, am


row("seconds per run, median", "seconds", "s")
row("tokens in, median", "tokens_in")
row("tokens out, median", "tokens_out")
row("cost per run, median", "cost")
row("turns, median", "turns")


def failures(rows):
    return sum(1 for r in rows if r.get("exit") != "0")


bf, af = failures(before), failures(after)
if af > bf:
    regressions.append(f"failed runs went {bf} -> {af}")
print(f"| failed runs | {bf} | {af} | {'worse' if af > bf else 'ok'} |")

bd = len({r.get("out_sha") for r in before})
ad = len({r.get("out_sha") for r in after})
print(f"| distinct outputs | {bd} | {ad} | {'more drift' if ad > bd else ('less drift' if ad < bd else 'same')} |")

print()
if regressions:
    print("**regression - put it back unless the pass checks say otherwise:**")
    for item in regressions:
        print(f"- {item}")
else:
    print("No mechanical regression: every run still exits cleanly.")
print()
print("The numbers moving is necessary, not sufficient. Grade the five yes/no")
print("questions before you keep the change; a faster run that fails them is worse.")
PY
}

case "${1:-}" in
  ""|-h|--help) usage 1 ;;
  --compare)
    shift
    [ $# -eq 2 ] || usage
    compare_mode "$1" "$2"
    ;;
  --show)
    shift
    [ $# -eq 1 ] || usage
    echo "### $1"
    echo
    show_table "$1"
    ;;
  *) run_mode "$@" ;;
esac
