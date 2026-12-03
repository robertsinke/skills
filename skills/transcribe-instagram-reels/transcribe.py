#!/usr/bin/env python3
"""
Transcription helper for transcribe-instagram-reels.

Usage:
  python3 transcribe.py <media_file>

Detects the fastest available backend, chunks long files to avoid ctx_execute
timeouts, and prints one JSON object per line:
  {"start": 0.0, "end": 1.3, "text": "..."}

Backend selection (in order of preference):
  1. mlx-whisper via uvx  — Metal-accelerated; fast on Apple Silicon (~10x realtime)
  2. faster-whisper small.en — CPU int8; ~0.3x realtime; chunks file to stay under timeout

Chunking: files longer than CHUNK_SECONDS are split with ffmpeg and transcribed
sequentially. Each chunk's timestamps are offset so the output is continuous.
Never use faster_whisper's clip_timestamps= — it silently produces no output.
"""

import json
import os
import shutil
import subprocess
import sys
import tempfile

CHUNK_SECONDS = 75          # each chunk stays well under 300s ctx_execute timeout on CPU
MLX_MODEL    = "mlx-community/whisper-large-v3-turbo"
CPU_MODEL    = "small.en"   # reliable within timeout for ~75s chunks


# ── Tool resolution ──────────────────────────────────────────────────────────

def brew_prefix():
    """Return the Homebrew prefix, probing known locations if `brew` isn't on PATH."""
    try:
        return subprocess.check_output(["brew", "--prefix"], text=True).strip()
    except Exception:
        for p in ("/opt/homebrew", "/usr/local"):
            if os.path.isdir(os.path.join(p, "bin")):
                return p
        return "/opt/homebrew"


def resolve(name):
    """Find a binary on PATH or under the Homebrew prefix."""
    path = shutil.which(name)
    if path:
        return path
    candidate = os.path.join(brew_prefix(), "bin", name)
    if os.path.isfile(candidate) and os.access(candidate, os.X_OK):
        return candidate
    return None


# ── Duration ─────────────────────────────────────────────────────────────────

def get_duration(media):
    ffprobe = resolve("ffprobe")
    if not ffprobe:
        return None
    try:
        out = subprocess.check_output(
            [ffprobe, "-v", "error",
             "-show_entries", "format=duration",
             "-of", "default=noprint_wrappers=1:nokey=1",
             media],
            text=True, stderr=subprocess.DEVNULL
        ).strip()
        return float(out)
    except Exception:
        return None


# ── Chunking ─────────────────────────────────────────────────────────────────

def extract_chunk(media, start, duration, outfile):
    ffmpeg = resolve("ffmpeg")
    if not ffmpeg:
        raise RuntimeError("ffmpeg not found — run setup.sh")
    subprocess.check_call(
        [ffmpeg, "-y", "-v", "error",
         "-ss", str(start), "-t", str(duration),
         "-i", media, "-c", "copy", outfile],
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL
    )


# ── mlx-whisper backend ───────────────────────────────────────────────────────

def transcribe_mlx(uvx, media, offset=0.0):
    workdir = tempfile.mkdtemp(prefix="mlx-")
    env = os.environ.copy()
    env["UV_CACHE_DIR"]             = "/private/tmp/uv-cache"
    env["UV_TOOL_DIR"]              = "/private/tmp/uv-tools"
    env["UV_PYTHON_INSTALL_DIR"]    = "/private/tmp/uv-python"
    subprocess.check_call(
        [uvx, "--from", "mlx-whisper==0.4.3", "mlx_whisper",
         media,
         "--model", MLX_MODEL,
         "--language", "en",
         "--output-dir", workdir,
         "--output-name", "out",
         "--output-format", "json",
         "--word-timestamps", "True",
         "--verbose", "False"],
        env=env, stderr=subprocess.DEVNULL
    )
    with open(os.path.join(workdir, "out.json")) as f:
        data = json.load(f)
    for seg in data["segments"]:
        print(json.dumps({
            "start": round(seg["start"] + offset, 2),
            "end":   round(seg["end"]   + offset, 2),
            "text":  seg["text"].strip(),
        }))
    shutil.rmtree(workdir, ignore_errors=True)


# ── faster-whisper backend ────────────────────────────────────────────────────

def transcribe_faster(media, offset=0.0, model_name=CPU_MODEL):
    from faster_whisper import WhisperModel
    model = WhisperModel(model_name, device="cpu", compute_type="int8")
    segments, _ = model.transcribe(media, language="en", beam_size=3, vad_filter=True)
    for seg in segments:
        print(json.dumps({
            "start": round(seg.start + offset, 2),
            "end":   round(seg.end   + offset, 2),
            "text":  seg.text.strip(),
        }))


# ── Dispatch ──────────────────────────────────────────────────────────────────

def run(media, backend, uvx=None):
    duration = get_duration(media) or 0.0
    log(f"duration: {duration:.1f}s  backend: {backend}")

    if backend == "mlx":
        transcribe_mlx(uvx, media)
        return

    # CPU path: chunk if needed
    if duration > CHUNK_SECONDS:
        log(f"chunking into {CHUNK_SECONDS}s segments to avoid timeout")
        start = 0.0
        n = 0
        while start < duration:
            chunk_dur = min(CHUNK_SECONDS, duration - start)
            with tempfile.NamedTemporaryFile(suffix=".mp4", delete=False) as tf:
                chunk_file = tf.name
            try:
                extract_chunk(media, start, chunk_dur, chunk_file)
                log(f"chunk {n}: {start:.0f}–{start+chunk_dur:.0f}s")
                transcribe_faster(chunk_file, offset=start)
            finally:
                os.unlink(chunk_file)
            start += chunk_dur
            n += 1
    else:
        transcribe_faster(media)


def log(msg):
    print(f"# {msg}", file=sys.stderr)


# ── Entry point ───────────────────────────────────────────────────────────────

def main():
    if len(sys.argv) < 2:
        print("Usage: python3 transcribe.py <media_file>", file=sys.stderr)
        sys.exit(1)

    media = sys.argv[1]
    if not os.path.isfile(media):
        print(f"ERROR: file not found: {media}", file=sys.stderr)
        sys.exit(1)

    uvx = resolve("uvx")
    backend = "mlx" if uvx else "faster"
    log(f"uvx={'found at '+uvx if uvx else 'not found'}  →  using {backend} backend")

    run(media, backend, uvx=uvx)


if __name__ == "__main__":
    main()
