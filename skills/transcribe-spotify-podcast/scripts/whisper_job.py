#!/usr/bin/env python3
"""Transcribe one audio file with mlx-whisper and write JSON."""

from __future__ import annotations

import argparse
import json
from pathlib import Path

WHISPER_MODEL = "mlx-community/whisper-large-v3-turbo"


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("audio")
    parser.add_argument("output")
    parser.add_argument("--language", default="en")
    args = parser.parse_args()

    import mlx_whisper

    language = None if args.language in {"", "auto"} else args.language
    result = mlx_whisper.transcribe(
        args.audio,
        path_or_hf_repo=WHISPER_MODEL,
        language=language,
        word_timestamps=False,
        condition_on_previous_text=False,
        hallucination_silence_threshold=2,
        verbose=False,
    )
    Path(args.output).write_text(json.dumps(result))


if __name__ == "__main__":
    main()
