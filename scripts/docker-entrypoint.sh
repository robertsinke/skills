#!/bin/sh
set -e

if [ "$(id -u)" = 0 ]; then
  dir="${USAGE_DATA_DIR:-/data/usage}"
  mkdir -p "$dir"
  chown -R node:node "$dir"
  if command -v setpriv >/dev/null 2>&1; then
    exec setpriv --reuid=node --regid=node --init-groups "$@"
  elif command -v runuser >/dev/null 2>&1; then
    exec runuser -u node -- "$@"
  else
    exec su -s /bin/sh node -c 'exec "$0" "$@"' -- "$@"
  fi
fi

exec "$@"
