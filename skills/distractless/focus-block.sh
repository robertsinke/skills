#!/bin/bash
# Distractless focus blocker for macOS.
# Quits the apps you name, and closes matching browser tabs, until the end time.
# Pass every app and site on the command line. Nothing here is tied to a person or an account.
# usage: ~/.focus-block.sh <end-epoch-seconds> --apps "App One" "App Two" --sites "x.com" "instagram.com"
# --- hostname matching (exact host or dot-boundary subdomain) ---

# host_of URL -> lowercase hostname (no scheme, userinfo, port, path, query, fragment, trailing dot)
host_of() {
  local u="$1"
  case "$u" in *://*) ;; *) return 1;; esac
  u="${u#*://}"
  u="${u%%[/?#]*}"
  u="${u##*@}"
  case "$u" in \[*) return 1;; esac
  u="${u%%:*}"
  u="${u%.}"
  printf '%s' "$u" | tr 'A-Z' 'a-z'
}

# site_of INPUT -> lowercase bare domain from "x.com", "https://x.com/path", ".x.com"
site_of() {
  local s="$1"
  s="${s#*://}"; s="${s%%[/?#]*}"; s="${s##*@}"; s="${s%%:*}"; s="${s#.}"; s="${s%.}"
  printf '%s' "$s" | tr 'A-Z' 'a-z'
}

# url_matches URL SITE -> 0 only if the URL's host is SITE or a subdomain of it (dot boundary)
url_matches() {
  local host site
  host=$(host_of "$1") || return 1
  site=$(site_of "$2")
  [ -n "$host" ] && [ -n "$site" ] || return 1
  [ "$host" = "$site" ] && return 0
  case "$host" in *".$site") return 0;; esac
  return 1
}

# Every value reaches AppleScript as an argument (argv), never spliced into script text.
notify() { osascript -e 'on run argv' -e 'display notification ((item 1 of argv) & " is blocked until your focus block ends") with title "Focus mode"' -e 'end run' "$1" >/dev/null 2>&1; }
running() { [ "$(osascript -e 'on run argv' -e 'tell application "System Events" to return (name of processes) contains (item 1 of argv)' -e 'end run' "$1" 2>/dev/null)" = "true" ]; }
# tab_urls BROWSER -> lines "windowIndex<TAB>tabIndex<TAB>url"
tab_urls() {
  osascript -e 'on run argv' -e 'set out to ""' -e 'tell application (item 1 of argv)' \
    -e 'repeat with w from 1 to (count of windows)' -e 'repeat with t from 1 to (count of tabs of window w)' \
    -e 'set out to out & w & tab & t & tab & (URL of tab t of window w) & linefeed' \
    -e 'end repeat' -e 'end repeat' -e 'end tell' -e 'return out' -e 'end run' "$1" 2>/dev/null
}
close_tab() { osascript -e 'on run argv' -e 'tell application (item 1 of argv) to close tab (item 3 of argv as integer) of window (item 2 of argv as integer)' -e 'end run' "$1" "$2" "$3" >/dev/null 2>&1; }
[ -n "$FOCUS_LIB_ONLY" ] && return 0 2>/dev/null
usage() { echo "usage: ~/.focus-block.sh <end-epoch-seconds> --apps ... --sites ..." >&2; exit 2; }
case "${1-}" in ''|*[!0-9]*) usage;; esac
END="$1"; shift
APPS=(); SITES=(); MODE=""
for A in "$@"; do
  case "$A" in --apps) MODE=apps;; --sites) MODE=sites;; *) if [ "$MODE" = apps ]; then APPS+=("$A"); else SITES+=("$A"); fi;; esac
done
STOP="$HOME/.focus-block.stop"; rm -f "$STOP"
echo $$ > "$HOME/.focus-block.pid"
while [ "$(date +%s)" -lt "$END" ] && [ ! -f "$STOP" ]; do
  for APP in "${APPS[@]}"; do
    if running "$APP"; then osascript -e 'on run argv' -e 'tell application (item 1 of argv) to quit' -e 'end run' "$APP" >/dev/null 2>&1; notify "$APP"; fi
  done
  for B in "Google Chrome" "Safari" "Arc" "Brave Browser" "Microsoft Edge"; do
    running "$B" || continue
    HITS=()
    while IFS=$'\t' read -r W T U; do
      [ -n "$U" ] || continue
      for S in "${SITES[@]}"; do
        if url_matches "$U" "$S"; then HITS+=("$W $T $S"); break; fi
      done
    done < <(tab_urls "$B")
    # close highest indexes first so earlier indexes stay valid
    while read -r W T S; do
      [ -n "$W" ] || continue
      close_tab "$B" "$W" "$T"; notify "$S"
    done < <(printf '%s\n' "${HITS[@]}" | sort -k1,1nr -k2,2nr)
  done
  sleep 3
done
rm -f "$STOP" "$HOME/.focus-block.pid"
osascript -e 'display notification "Focus block is over. Apps and sites are unblocked." with title "Focus mode"' >/dev/null 2>&1
