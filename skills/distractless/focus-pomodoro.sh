#!/bin/bash
# Distractless Pomodoro runner for macOS.
# Runs focus rounds and breaks itself, and calls ~/.focus-block.sh during each round.
# Pass the round count, lengths, apps, and sites on the command line.
# usage: ~/.focus-pomodoro.sh <rounds> <focus-min> <break-min> --apps ... --sites ...
usage() { echo "usage: ~/.focus-pomodoro.sh <rounds> <focus-min> <break-min> --apps ... --sites ..." >&2; exit 2; }
is_uint() { case "$1" in ''|*[!0-9]*) return 1;; esac; return 0; }
is_uint "${1-}" && is_uint "${2-}" && is_uint "${3-}" || usage
[ "$1" -ge 1 ] || usage
R="$1"; ON="$2"; OFF="$3"; shift 3
echo $$ > "$HOME/.focus-pomodoro.pid"; rm -f "$HOME/.focus-block.stop"
for (( i = 1; i <= R; i++ )); do
  [ -f "$HOME/.focus-block.stop" ] && break
  RAN=1
  osascript -e 'on run argv' -e 'display notification (item 1 of argv) with title "Pomodoro"' -e 'end run' "Round $i of $R: focus for $ON minutes" >/dev/null 2>&1
  END=$(( $(date +%s) + ON*60 )); "$HOME/.focus-block.sh" "$END" "$@"
  [ "$(date +%s)" -lt $(( END - 5 )) ] && break   # round was stopped early, end the session
  if [ "$i" -lt "$R" ] && [ "$OFF" -gt 0 ]; then
    osascript -e 'on run argv' -e 'display notification (item 1 of argv) with title "Pomodoro"' -e 'end run' "Break: $OFF minutes. Stand up, water, no feeds." >/dev/null 2>&1
    # sleep in short steps so a stop during the break is noticed within a few seconds
    BREAK_END=$(( $(date +%s) + OFF*60 ))
    while [ "$(date +%s)" -lt "$BREAK_END" ] && [ ! -f "$HOME/.focus-block.stop" ]; do
      sleep 2
    done
    [ -f "$HOME/.focus-block.stop" ] && break   # stopped during the break, end the session
  fi
done
rm -f "$HOME/.focus-pomodoro.pid"
[ "${RAN:-0}" = 1 ] && osascript -e 'display notification "Pomodoro session done. Take a long break." with title "Pomodoro"' >/dev/null 2>&1
exit 0
