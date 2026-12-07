#!/bin/bash
# Distractless Pomodoro runner for macOS.
# Runs focus rounds and breaks itself, and calls ~/.focus-block.sh during each round.
# Pass the round count, lengths, apps, and sites on the command line.
# usage: ~/.focus-pomodoro.sh <rounds> <focus-min> <break-min> --apps ... --sites ...
R="$1"; ON="$2"; OFF="$3"; shift 3
echo $$ > "$HOME/.focus-pomodoro.pid"; rm -f "$HOME/.focus-block.stop"
for i in $(seq 1 "$R"); do
  [ -f "$HOME/.focus-block.stop" ] && break
  osascript -e 'on run argv' -e 'display notification (item 1 of argv) with title "Pomodoro"' -e 'end run' "Round $i of $R: focus for $ON minutes" >/dev/null 2>&1
  END=$(( $(date +%s) + ON*60 )); "$HOME/.focus-block.sh" "$END" "$@"
  [ "$(date +%s)" -lt $(( END - 5 )) ] && break   # round was stopped early, end the session
  [ "$i" -lt "$R" ] && { osascript -e 'on run argv' -e 'display notification (item 1 of argv) with title "Pomodoro"' -e 'end run' "Break: $OFF minutes. Stand up, water, no feeds." >/dev/null 2>&1; sleep $(( OFF*60 )); }
done
rm -f "$HOME/.focus-pomodoro.pid"
osascript -e 'display notification "Pomodoro session done. Take a long break." with title "Pomodoro"' >/dev/null 2>&1
