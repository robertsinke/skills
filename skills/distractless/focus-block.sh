#!/bin/bash
# Distractless focus blocker for macOS.
# Quits the apps you name, and closes matching browser tabs, until the end time.
# Pass every app and site on the command line. Nothing here is tied to a person or an account.
# usage: ~/.focus-block.sh <end-epoch-seconds> --apps "App One" "App Two" --sites "x.com" "instagram.com"
END="$1"; shift
APPS=(); SITES=(); MODE=""
for A in "$@"; do
  case "$A" in --apps) MODE=apps;; --sites) MODE=sites;; *) if [ "$MODE" = apps ]; then APPS+=("$A"); else SITES+=("$A"); fi;; esac
done
STOP="$HOME/.focus-block.stop"; rm -f "$STOP"
echo $$ > "$HOME/.focus-block.pid"
notify() { osascript -e "display notification \"$1 is blocked until your focus block ends\" with title \"Focus mode\"" >/dev/null 2>&1; }
running() { [ "$(osascript -e "application \"$1\" is running" 2>/dev/null)" = "true" ]; }
while [ "$(date +%s)" -lt "$END" ] && [ ! -f "$STOP" ]; do
  for APP in "${APPS[@]}"; do
    if running "$APP"; then osascript -e "tell application \"$APP\" to quit" >/dev/null 2>&1; notify "$APP"; fi
  done
  for B in "Google Chrome" "Safari" "Arc" "Brave Browser" "Microsoft Edge"; do
    running "$B" || continue
    for S in "${SITES[@]}"; do
      N=$(osascript -e "tell application \"$B\" to set n to count of (every tab of every window whose URL contains \"//$S\" or URL contains \".$S\")" -e "return n" 2>/dev/null | tr -cd '0-9,' | tr ',' '\n' | awk '{s+=$1} END {print s+0}')
      if [ "${N:-0}" -gt 0 ]; then
        osascript -e "tell application \"$B\" to close (every tab of every window whose URL contains \"//$S\" or URL contains \".$S\")" >/dev/null 2>&1
        notify "$S"
      fi
    done
  done
  sleep 3
done
rm -f "$STOP" "$HOME/.focus-block.pid"
osascript -e 'display notification "Focus block is over. Apps and sites are unblocked." with title "Focus mode"' >/dev/null 2>&1
