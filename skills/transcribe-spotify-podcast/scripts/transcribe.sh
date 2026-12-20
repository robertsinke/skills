#!/bin/sh
# Resolve a Spotify episode, transcribe locally, write a labeled draft.
set -eu

ROOT=$(CDPATH= cd -- "$(dirname "$0")/.." && pwd)
URL=${1:-}
if [ -z "$URL" ]; then
  echo "Usage: transcribe.sh SPOTIFY_EPISODE_URL [--out DIR] [--language CODE]" >&2
  exit 1
fi
shift

OUT=""
LANGUAGE="en"
while [ $# -gt 0 ]; do
  case "$1" in
    --out)
      OUT=${2:-}
      shift 2
      ;;
    --language)
      LANGUAGE=${2:-}
      shift 2
      ;;
    *)
      echo "Unknown argument: $1" >&2
      exit 1
      ;;
  esac
done

resolve_bin() {
  name=$1
  if command -v "$name" >/dev/null 2>&1; then
    command -v "$name"
    return
  fi
  for prefix in /opt/homebrew/bin /usr/local/bin "$HOME/.local/bin"; do
    if [ -x "$prefix/$name" ]; then
      printf '%s\n' "$prefix/$name"
      return
    fi
  done
  return 1
}

FFMPEG=$(resolve_bin ffmpeg) || {
  echo "ffmpeg is required" >&2
  exit 1
}
UVX=$(resolve_bin uvx) || {
  echo "Missing uvx. Install uv first." >&2
  exit 1
}

if [ -n "$OUT" ]; then
  WORK=$(python3 "$ROOT/scripts/transcribe.py" prepare "$URL" --out "$OUT")
else
  WORK=$(python3 "$ROOT/scripts/transcribe.py" prepare "$URL")
fi

UV_CACHE_DIR=${UV_CACHE_DIR:-/tmp/uv-cache}
UV_TOOL_DIR=${UV_TOOL_DIR:-/tmp/uv-tools}
UV_PYTHON_INSTALL_DIR=${UV_PYTHON_INSTALL_DIR:-/tmp/uv-python}
export UV_CACHE_DIR UV_TOOL_DIR UV_PYTHON_INSTALL_DIR

whisper() {
  audio=$1
  output=$2
  "$UVX" --from mlx-whisper==0.4.3 python "$ROOT/scripts/whisper_job.py" \
    "$audio" "$output" --language "$LANGUAGE"
}

if [ ! -f "$WORK/transcript.json" ]; then
  whisper "$WORK/episode.mp3" "$WORK/transcript.json"
fi

if [ -n "$OUT" ]; then
  python3 "$ROOT/scripts/transcribe.py" plan-repairs "$URL" --out "$OUT" > "$WORK/repair-jobs.tsv"
else
  python3 "$ROOT/scripts/transcribe.py" plan-repairs "$URL" > "$WORK/repair-jobs.tsv"
fi
while IFS="$(printf '\t')" read -r index start end clip; do
  [ -n "$index" ] || continue
  duration=$(python3 -c "print(max(0.4, float('$end') - float('$start')))")
  "$FFMPEG" -y -v error -ss "$start" -t "$duration" -i "$WORK/episode.mp3" \
    -ac 1 -ar 16000 "$clip"
  whisper "$clip" "$WORK/repair-${index}.json"
done < "$WORK/repair-jobs.tsv"

if [ ! -f "$WORK/episode.wav" ]; then
  "$FFMPEG" -y -v error -i "$WORK/episode.mp3" -ac 1 -ar 16000 "$WORK/episode.wav"
fi

if [ -n "$OUT" ]; then
  python3 "$ROOT/scripts/transcribe.py" finish "$URL" --out "$OUT"
else
  python3 "$ROOT/scripts/transcribe.py" finish "$URL"
fi
