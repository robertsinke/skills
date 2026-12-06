#!/usr/bin/env bash
# One-time setup for transcribe-instagram-reels.
# Run once: bash ~/.claude/skills/transcribe-instagram-reels/setup.sh
#
# Installs tools to persistent Homebrew paths so they survive /private/tmp wipes.
# Also pre-warms the faster-whisper model cache (CPU fallback).
set -euo pipefail

# ── Homebrew ──────────────────────────────────────────────────────────────────
if ! BREW=$(command -v brew 2>/dev/null); then
  echo "ERROR: Homebrew not found. Install it first: https://brew.sh"
  exit 1
fi
BREW_PREFIX=$("$BREW" --prefix)
export PATH="$BREW_PREFIX/bin:$PATH"

echo "=== Homebrew prefix: $BREW_PREFIX ==="

# ── System tools ──────────────────────────────────────────────────────────────
echo ""
echo "=== Installing system tools ==="
for pkg in yt-dlp ffmpeg tesseract uv; do
  if "$BREW" list --formula "$pkg" &>/dev/null; then
    printf '  %-12s already installed (%s)\n' "$pkg" "$("$BREW_PREFIX/bin/$pkg" --version 2>&1 | head -1)"
  else
    echo "  Installing $pkg..."
    # brew link errors (e.g. certifi symlink conflict) are non-fatal — the package itself installs fine
    "$BREW" install "$pkg" || true
  fi
done

# ── Python fallback: faster-whisper ──────────────────────────────────────────
echo ""
echo "=== Python fallback: faster-whisper ==="
if python3 -c "import faster_whisper" 2>/dev/null; then
  echo "  faster-whisper already installed"
else
  echo "  Installing faster-whisper..."
  pip3 install faster-whisper
fi

# ── Pre-warm faster-whisper model (small.en — CPU fallback) ──────────────────
echo ""
echo "=== Pre-warming faster-whisper small.en model ==="
python3 - <<'PYEOF'
from faster_whisper import WhisperModel
import os
print("  Loading small.en (downloads weights if not cached)...")
WhisperModel("small.en", device="cpu", compute_type="int8")
print("  Cached at:", os.path.expanduser("~/.cache/huggingface"))
PYEOF

# ── Pre-warm mlx-whisper model (fast path on Apple Silicon) ──────────────────
UVX="$BREW_PREFIX/bin/uvx"
if [[ -x "$UVX" ]]; then
  echo ""
  echo "=== Pre-warming mlx-whisper large-v3-turbo (Metal fast path) ==="
  echo "  This downloads ~800MB on first run."
  UV_CACHE_DIR=/private/tmp/uv-cache \
  UV_TOOL_DIR=/private/tmp/uv-tools \
  UV_PYTHON_INSTALL_DIR=/private/tmp/uv-python \
  "$UVX" --from mlx-whisper==0.4.3 mlx_whisper \
    /dev/null \
    --model mlx-community/whisper-large-v3-turbo \
    --output-dir /tmp/mlx-warmup \
    --output-format txt 2>&1 | tail -3 || true
  echo "  Done."
else
  echo ""
  echo "  uv not found; skipping mlx pre-warm (brew install uv to enable)."
fi

# ── Final report ─────────────────────────────────────────────────────────────
echo ""
echo "=== Tool versions ==="
for t in yt-dlp ffmpeg ffprobe tesseract uv; do
  bin="$BREW_PREFIX/bin/$t"
  if [[ -x "$bin" ]]; then
    ver=$("$bin" --version 2>&1 | head -1)
    printf '  %-12s %s\n' "$t" "$ver"
  else
    printf '  %-12s MISSING\n' "$t"
  fi
done

echo ""
echo "Setup complete. Homebrew tools are at $BREW_PREFIX/bin — no PATH changes needed."
