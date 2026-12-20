#!/usr/bin/env python3
"""
Transcription helper for transcribe-instagram-reels.

Usage:
  python3 transcribe.py emit <whisper.json> [offset]
  python3 transcribe.py faster <media_file> [offset] [--language CODE]

Prints one JSON object per line:
  {"start": 0.0, "end": 1.3, "text": "..."}

The shell wrapper runs ffprobe, ffmpeg, and pinned mlx-whisper.
This file only converts Whisper JSON or runs faster-whisper in process.
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

CPU_MODEL = "small.en"


def emit_segments(path: Path, offset: float) -> None:
    data = json.loads(path.read_text())
    for seg in data.get("segments") or []:
        print(
            json.dumps(
                {
                    "start": round(float(seg["start"]) + offset, 2),
                    "end": round(float(seg["end"]) + offset, 2),
                    "text": (seg.get("text") or "").strip(),
                }
            )
        )


def transcribe_faster(media: str, offset: float, language: str) -> None:
    from faster_whisper import WhisperModel

    model = WhisperModel(CPU_MODEL, device="cpu", compute_type="int8")
    lang = None if language in {"", "auto"} else language
    segments, _ = model.transcribe(media, language=lang, beam_size=3, vad_filter=True)
    for seg in segments:
        print(
            json.dumps(
                {
                    "start": round(seg.start + offset, 2),
                    "end": round(seg.end + offset, 2),
                    "text": seg.text.strip(),
                }
            )
        )


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("command", choices=("emit", "faster"))
    parser.add_argument("path")
    parser.add_argument("offset", nargs="?", type=float, default=0.0)
    parser.add_argument("--language", default="en")
    args = parser.parse_args()

    path = Path(args.path)
    if not path.is_file():
        print(f"ERROR: file not found: {path}", file=sys.stderr)
        sys.exit(1)

    if args.command == "emit":
        emit_segments(path, args.offset)
        return
    transcribe_faster(str(path), args.offset, args.language)


if __name__ == "__main__":
    main()
