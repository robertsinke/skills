#!/usr/bin/env python3
"""Resolve a Spotify episode MP3, transcribe locally, write a labeled transcript."""

from __future__ import annotations

import argparse
import json
import re
import shutil
import urllib.parse
import urllib.request
import wave
from collections import Counter
from pathlib import Path

UA = "Mozilla/5.0 (compatible; transcribe-spotify-podcast/1.0)"


def http_json(url: str) -> dict:
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    last_error = None
    for _ in range(3):
        try:
            with urllib.request.urlopen(req, timeout=30) as resp:
                return json.loads(resp.read().decode("utf-8"))
        except Exception as exc:  # noqa: BLE001
            last_error = exc
    raise SystemExit(f"Request failed: {url} ({last_error})")


def http_download(url: str, dest: Path) -> None:
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=120) as resp, dest.open("wb") as out:
        shutil.copyfileobj(resp, out)


def spotify_episode_id(url: str) -> str:
    match = re.search(r"open\.spotify\.com/episode/([A-Za-z0-9]+)", url)
    if not match:
        raise SystemExit(f"Not a Spotify episode URL: {url}")
    return match.group(1)


def spotify_title(url: str) -> str:
    oembed = "https://open.spotify.com/oembed?url=" + urllib.parse.quote(url, safe="")
    data = http_json(oembed)
    title = data.get("title") or ""
    title = re.sub(r"^Spotify Embed:\s*", "", title).strip()
    if not title:
        raise SystemExit("Spotify oEmbed returned no title")
    return title


def itunes_episode(title: str) -> dict:
    query = urllib.parse.quote(title)
    url = (
        "https://itunes.apple.com/search?"
        f"term={query}&media=podcast&entity=podcastEpisode&limit=8"
    )
    results = http_json(url).get("results") or []
    if not results:
        raise SystemExit(f"iTunes found no episode for: {title}")
    title_l = title.lower()
    for row in results:
        if (row.get("trackName") or "").lower() == title_l and row.get("episodeUrl"):
            return row
    for row in results:
        if row.get("episodeUrl"):
            return row
    raise SystemExit("iTunes episode has no MP3 URL")


def guest_from_title(title: str) -> str | None:
    match = re.search(r"\bwith\s+(.+)$", title, re.I)
    if not match:
        return None
    guest = re.sub(r"\s+", " ", match.group(1)).strip(" -|")
    return guest or None


def host_from_show(show: str, artist: str | None) -> str | None:
    match = re.search(r"\bwith\s+(.+)$", show or "", re.I)
    if match:
        return match.group(1).strip()
    return artist


def load_segments(path: Path) -> list[dict]:
    data = json.loads(path.read_text())
    segs = []
    for raw in data.get("segments") or []:
        text = (raw.get("text") or "").strip()
        start = float(raw.get("start") or 0)
        end = float(raw.get("end") or start)
        segs.append(
            {
                "start": start,
                "end": end,
                "text": text,
                "compression_ratio": float(raw.get("compression_ratio") or 0),
            }
        )
    return segs


def is_hallucination(seg: dict) -> bool:
    text = seg["text"]
    if not text:
        return True
    if seg.get("compression_ratio", 0) >= 2.4:
        return True
    if re.search(r"!{4,}", text):
        return True
    words = text.split()
    if len(words) >= 12:
        pairs = Counter(zip(words, words[1:]))
        if pairs and pairs.most_common(1)[0][1] >= 6:
            return True
        uniq = len({w.lower() for w in words}) / len(words)
        if uniq < 0.25:
            return True
    if text in {"Dr.", "Dr", "!", "!!", "!!!"}:
        return True
    if re.search(r"\b(\w+(?:\s+\w+){0,4})\s+is the \1\b", text, re.I):
        return True
    if re.search(r"\b(.{8,40}?)\1{2,}", text):
        return True
    return False


def merge_windows(windows: list[tuple[float, float]], pad: float = 1.2) -> list[tuple[float, float]]:
    if not windows:
        return []
    windows = sorted(windows)
    merged = [[max(0.0, windows[0][0] - pad), windows[0][1] + pad]]
    for start, end in windows[1:]:
        start = max(0.0, start - pad)
        end = end + pad
        if start <= merged[-1][1] + 30.0:
            merged[-1][1] = max(merged[-1][1], end)
        else:
            merged.append([start, end])
    return [(a, b) for a, b in merged]


def overlaps(seg: dict, start: float, end: float) -> bool:
    return seg["start"] < end and seg["end"] > start


def plan_repairs(work: Path, segments: list[dict]) -> list[tuple[float, float]]:
    bad = [s for s in segments if is_hallucination(s)]
    windows = merge_windows([(s["start"], s["end"]) for s in bad])
    plan = [{"index": i, "start": start, "end": end} for i, (start, end) in enumerate(windows, 1)]
    (work / "repair-plan.json").write_text(json.dumps(plan, indent=2) + "\n")
    return windows


def repair_hallucinations(work: Path, segments: list[dict]) -> tuple[list[dict], list[dict]]:
    plan_path = work / "repair-plan.json"
    if plan_path.exists():
        windows = [(float(row["start"]), float(row["end"])) for row in json.loads(plan_path.read_text())]
    else:
        windows = plan_repairs(work, segments)
    repaired = []
    keep = [
        s
        for s in segments
        if not is_hallucination(s) and not any(overlaps(s, a, b) for a, b in windows)
    ]
    for i, (start, end) in enumerate(windows, 1):
        repair_json = work / f"repair-{i}.json"
        if not repair_json.exists():
            raise SystemExit(f"Missing repair transcript: {repair_json}")
        piece = []
        for seg in load_segments(repair_json):
            if is_hallucination(seg):
                continue
            piece.append(
                {
                    "start": seg["start"] + start,
                    "end": seg["end"] + start,
                    "text": seg["text"],
                    "compression_ratio": seg["compression_ratio"],
                }
            )
        if not piece:
            repaired.append({"start": start, "end": end, "ok": False})
            keep.append(
                {
                    "start": start,
                    "end": end,
                    "text": f"[inaudible {fmt_ts(start)}-{fmt_ts(end)}]",
                    "compression_ratio": 0,
                }
            )
        else:
            repaired.append({"start": start, "end": end, "ok": True})
            keep.extend(piece)
    keep.sort(key=lambda s: (s["start"], s["end"]))
    return keep, repaired


def read_wav(path: Path):
    import numpy as np

    with wave.open(str(path), "rb") as handle:
        sr = handle.getframerate()
        channels = handle.getnchannels()
        audio = np.frombuffer(handle.readframes(handle.getnframes()), dtype=np.int16).astype(
            np.float32
        )
    if channels > 1:
        audio = audio.reshape(-1, channels).mean(axis=1)
    audio /= 32768.0
    return audio, sr


def segment_features(audio, sr: int, start: float, end: float):
    import numpy as np

    a = max(0, int(start * sr))
    b = min(len(audio), int(end * sr))
    x = audio[a:b]
    if len(x) < sr // 10:
        return None
    pitches = []
    frame = int(0.04 * sr)
    hop = int(0.02 * sr)
    for i in range(0, len(x) - frame, hop):
        f = x[i : i + frame]
        f = f - f.mean()
        if np.max(np.abs(f)) < 0.02:
            continue
        corr = np.correlate(f, f, mode="full")[frame - 1 :]
        minlag = int(sr / 400)
        maxlag = int(sr / 70)
        if maxlag >= len(corr):
            continue
        lag = minlag + int(np.argmax(corr[minlag:maxlag]))
        if corr[lag] > 0.3 * corr[0]:
            pitches.append(sr / lag)
    n = min(len(x), sr)
    spec = np.abs(np.fft.rfft(x[:n]))
    freqs = np.fft.rfftfreq(n, 1 / sr)
    centroid = float((freqs * spec).sum() / (spec.sum() + 1e-9))
    zcr = float(np.mean(np.abs(np.diff(np.sign(x)))) / 2)
    pitch = float(np.median(pitches)) if pitches else 0.0
    rms = float(np.sqrt(np.mean(x * x)))
    return np.array([pitch, centroid, zcr, rms], dtype=np.float64)


def kmeans2(features):
    import numpy as np

    z = (features - features.mean(0)) / (features.std(0) + 1e-6)
    rng = np.random.default_rng(0)
    cent = z[rng.choice(len(z), 2, replace=False)]
    labels = np.zeros(len(z), dtype=int)
    for _ in range(30):
        dist = ((z[:, None, :] - cent[None, :, :]) ** 2).sum(-1)
        labels = dist.argmin(1)
        for k in range(2):
            if np.any(labels == k):
                cent[k] = z[labels == k].mean(0)
    smooth = labels.copy()
    for i in range(len(labels)):
        window = labels[max(0, i - 2) : i + 3]
        smooth[i] = int(np.bincount(window).argmax())
    return smooth


def assign_speakers(segments: list[dict], wav: Path, host: str | None, guest: str | None) -> list[dict]:
    usable = [s for s in segments if s["text"] and not s["text"].startswith("[inaudible")]
    if len(usable) < 4:
        for seg in segments:
            seg["speaker"] = host or "Speaker 1"
        return segments
    try:
        audio, sr = read_wav(wav)
        feats = []
        kept = []
        for seg in usable:
            feat = segment_features(audio, sr, seg["start"], seg["end"])
            if feat is None:
                continue
            feats.append(feat)
            kept.append(seg)
        if len(kept) < 4:
            raise RuntimeError("too few voiced segments")
        import numpy as np

        labels = kmeans2(np.vstack(feats))
        votes = [0, 0]
        for seg, lab in zip(kept, labels):
            text = seg["text"].lower()
            if "my name is" in text or "welcome to another episode" in text:
                votes[int(lab)] += 3
            if "thank you so much for having me" in text or "privilege to be on" in text:
                votes[int(lab)] -= 3
            if "?" in text:
                votes[int(lab)] += 1
        host_cluster = int(np.argmax(votes)) if votes[0] != votes[1] else 0
        names = {
            host_cluster: host or "Speaker 1",
            1 - host_cluster: guest or "Speaker 2",
        }
        labeled = {id(seg): names[int(lab)] for seg, lab in zip(kept, labels)}
        last = names[host_cluster]
        for seg in segments:
            seg["speaker"] = labeled.get(id(seg), last)
            last = seg["speaker"]
    except Exception:
        for seg in segments:
            seg["speaker"] = seg.get("speaker") or (host or "Speaker 1")
    return segments


def fmt_ts(seconds: float) -> str:
    seconds = max(0, int(seconds))
    return f"{seconds // 60:02d}:{seconds % 60:02d}"


def write_markdown(path: Path, meta: dict, segments: list[dict], note: str) -> None:
    lines = [
        f"# {meta['title']}",
        "",
        f"- Podcast: {meta.get('show') or 'Unknown'}",
        f"- Host: {meta.get('host') or 'Unknown'}",
        f"- Guest: {meta.get('guest') or 'Unknown'}",
        f"- Published: {meta.get('published') or 'Unknown'}",
        f"- Duration: {meta.get('duration') or 'Unknown'}",
        f"- Source: {meta['spotify']}",
        f"- Audio: {meta['audio']}",
        "",
        note,
        "",
        "---",
        "",
    ]
    current = None
    buf: list[str] = []
    start = 0.0

    def flush() -> None:
        if current is None:
            return
        text = re.sub(r"\s+", " ", " ".join(buf)).strip()
        if not text:
            return
        lines.append(f"**{current}** [{fmt_ts(start)}]")
        lines.append("")
        lines.append(text)
        lines.append("")

    for seg in segments:
        speaker = seg.get("speaker") or "Speaker"
        text = seg["text"].strip()
        if not text:
            continue
        if speaker != current:
            flush()
            current = speaker
            start = seg["start"]
            buf = [text]
        else:
            buf.append(text)
    flush()
    path.write_text("\n".join(lines).rstrip() + "\n")


def duration_label(ms: int | None, seconds: float | None) -> str:
    if ms:
        total = int(round(ms / 1000))
    elif seconds:
        total = int(round(seconds))
    else:
        return "Unknown"
    return f"{total // 60}:{total % 60:02d}"


def work_dir(url: str, out: str) -> Path:
    episode_id = spotify_episode_id(url)
    return Path(out) if out else Path("/tmp/transcribe-spotify-podcast") / episode_id


def prepare(url: str, out: str) -> Path:
    work = work_dir(url, out)
    work.mkdir(parents=True, exist_ok=True)

    meta_path = work / "meta.json"
    if meta_path.exists():
        cached = json.loads(meta_path.read_text())
        title = cached.get("title") or spotify_title(url)
    else:
        title = spotify_title(url)
    episode = itunes_episode(title)
    audio_url = episode["episodeUrl"]
    audio = work / "episode.mp3"
    if not audio.exists() or audio.stat().st_size < 1000:
        http_download(audio_url, audio)

    show = episode.get("collectionName") or ""
    host = host_from_show(show, episode.get("artistName"))
    guest = guest_from_title(episode.get("trackName") or title)
    published = (episode.get("releaseDate") or "")[:10]
    meta = {
        "title": episode.get("trackName") or title,
        "show": show,
        "host": host,
        "guest": guest,
        "published": published,
        "duration": duration_label(episode.get("trackTimeMillis"), None),
        "spotify": url.split("?")[0],
        "audio": audio_url,
    }
    meta_path.write_text(json.dumps(meta, indent=2) + "\n")
    print(work)
    return work


def finish(url: str, out: str) -> None:
    work = work_dir(url, out)
    meta = json.loads((work / "meta.json").read_text())
    transcript_json = work / "transcript.json"
    if not transcript_json.exists():
        raise SystemExit(f"Missing transcript JSON: {transcript_json}")
    wav = work / "episode.wav"
    if not wav.exists():
        raise SystemExit(f"Missing WAV for speaker clustering: {wav}")

    segments = load_segments(transcript_json)
    segments, repaired = repair_hallucinations(work, segments)
    segments = assign_speakers(segments, wav, meta.get("host"), meta.get("guest"))

    note = (
        "Draft transcript from the episode audio with Whisper large-v3-turbo. "
        "Hallucination windows were re-transcribed. Speaker labels are a draft from "
        "voice clustering. The skill review still has to run before this is final."
    )
    md = work / "transcript.md"
    write_markdown(md, meta, segments, note)
    summary = {
        "title": meta["title"],
        "show": meta.get("show"),
        "duration": meta["duration"],
        "transcript": str(md),
        "workdir": str(work),
        "repaired": repaired,
        "speaker_review_required": True,
        "review_always": True,
        "host": meta.get("host"),
        "guest": meta.get("guest"),
    }
    print(json.dumps(summary, indent=2))


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("command", choices=("prepare", "plan-repairs", "finish"))
    parser.add_argument("url")
    parser.add_argument("--out", default="")
    args = parser.parse_args()

    if args.command == "prepare":
        prepare(args.url, args.out)
        return
    work = work_dir(args.url, args.out)
    if args.command == "plan-repairs":
        transcript_json = work / "transcript.json"
        if not transcript_json.exists():
            raise SystemExit(f"Missing transcript JSON: {transcript_json}")
        windows = plan_repairs(work, load_segments(transcript_json))
        for i, (start, end) in enumerate(windows, 1):
            print(f"{i}\t{start:.3f}\t{end:.3f}\t{work / f'repair-{i}.wav'}")
        return
    finish(args.url, args.out)


if __name__ == "__main__":
    main()
