#!/bin/sh
# Transcribe Instagram media. Prints one JSON object per line.
set -eu

ROOT=$(CDPATH= cd -- "$(dirname "$0")" && pwd)
MEDIA=${1:-}
LANGUAGE=${2:-en}
if [ -z "$MEDIA" ]; then
  echo "Usage: transcribe.sh MEDIA_FILE [LANGUAGE]" >&2
  exit 1
fi
if [ ! -f "$MEDIA" ]; then
  echo "ERROR: file not found: $MEDIA" >&2
  exit 1
fi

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
  echo "ffmpeg not found. Run setup.sh" >&2
  exit 1
}
FFPROBE=$(resolve_bin ffprobe) || FFPROBE=""
UVX=$(resolve_bin uvx) || UVX=""

CHUNK_SECONDS=75
MLX_MODEL="mlx-community/whisper-large-v3-turbo"

duration() {
  if [ -z "$FFPROBE" ]; then
    printf '0\n'
    return
  fi
  "$FFPROBE" -v error -show_entries format=duration \
    -of default=noprint_wrappers=1:nokey=1 "$1" 2>/dev/null || printf '0\n'
}

emit_mlx() {
  media=$1
  offset=$2
  workdir=$(mktemp -d /tmp/mlx-XXXXXX)
  UV_CACHE_DIR=${UV_CACHE_DIR:-/private/tmp/uv-cache}
  UV_TOOL_DIR=${UV_TOOL_DIR:-/private/tmp/uv-tools}
  UV_PYTHON_INSTALL_DIR=${UV_PYTHON_INSTALL_DIR:-/private/tmp/uv-python}
  export UV_CACHE_DIR UV_TOOL_DIR UV_PYTHON_INSTALL_DIR
  if [ "$LANGUAGE" = "auto" ]; then
    "$UVX" --from mlx-whisper==0.4.3 mlx_whisper \
      "$media" \
      --model "$MLX_MODEL" \
      --output-dir "$workdir" \
      --output-name out \
      --output-format json \
      --word-timestamps True \
      --verbose False
  else
    "$UVX" --from mlx-whisper==0.4.3 mlx_whisper \
      "$media" \
      --model "$MLX_MODEL" \
      --language "$LANGUAGE" \
      --output-dir "$workdir" \
      --output-name out \
      --output-format json \
      --word-timestamps True \
      --verbose False
  fi
  python3 "$ROOT/transcribe.py" emit "$workdir/out.json" "$offset"
  rm -rf "$workdir"
}

DUR=$(duration "$MEDIA")
echo "# duration: ${DUR}s" >&2

if [ -n "$UVX" ]; then
  echo "# backend: mlx" >&2
  emit_mlx "$MEDIA" 0
  exit 0
fi

echo "# backend: faster" >&2
NEED_CHUNK=$(python3 - "$DUR" "$CHUNK_SECONDS" <<'PY'
import sys
duration = float(sys.argv[1] or 0)
chunk = float(sys.argv[2])
print("1" if duration > chunk else "0")
PY
)

if [ "$NEED_CHUNK" != "1" ]; then
  python3 "$ROOT/transcribe.py" faster "$MEDIA" 0 --language "$LANGUAGE"
  exit 0
fi

echo "# chunking into ${CHUNK_SECONDS}s segments" >&2
START=0
N=0
while python3 - "$START" "$DUR" <<'PY'
import sys
start = float(sys.argv[1])
duration = float(sys.argv[2])
raise SystemExit(0 if start < duration else 1)
PY
do
  CHUNK_DUR=$(python3 - "$START" "$DUR" "$CHUNK_SECONDS" <<'PY'
import sys
start = float(sys.argv[1])
duration = float(sys.argv[2])
chunk = float(sys.argv[3])
print(min(chunk, duration - start))
PY
)
  CHUNK_FILE=$(mktemp /tmp/ig-chunk-XXXXXX.mp4)
  "$FFMPEG" -y -v error -ss "$START" -t "$CHUNK_DUR" -i "$MEDIA" -c copy "$CHUNK_FILE"
  echo "# chunk $N: ${START}s" >&2
  python3 "$ROOT/transcribe.py" faster "$CHUNK_FILE" "$START" --language "$LANGUAGE"
  rm -f "$CHUNK_FILE"
  START=$(python3 - "$START" "$CHUNK_DUR" <<'PY'
import sys
print(float(sys.argv[1]) + float(sys.argv[2]))
PY
)
  N=$((N + 1))
done
