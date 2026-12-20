---
name: transcribe-spotify-podcast
description: Transcribe a Spotify podcast episode into a speaker-labeled, timestamped Markdown transcript. Use when the user asks to transcribe, caption, or get the spoken text of a Spotify episode, open.spotify.com/episode URL, or a podcast episode they identified from Spotify.
---

# Transcribe Spotify Podcast

Spotify pages do not expose the audio. Resolve the public MP3, transcribe locally, then repair only the broken windows. Do not scrape Spotify for the audio file. Do not treat a show-notes blurb as the transcript.

## Quick start

```bash
python3 SKILL_DIR/scripts/transcribe.py 'SPOTIFY_EPISODE_URL'
```

Replace `SKILL_DIR` with this skill's folder. Output lands in `/tmp/transcribe-spotify-podcast/<episode-id>/transcript.md`.

The script prints one JSON summary: title, duration, transcript path, repaired windows, and whether speaker labels need review.

## What the script does

1. Read the episode title from Spotify oEmbed.
2. Find the matching episode on iTunes Search and take `episodeUrl` (the MP3).
3. Download the MP3. Skip WAV conversion. Skip word timestamps.
4. Transcribe with `mlx-whisper` `large-v3-turbo`, `--condition-on-previous-text False`.
5. Flag hallucination loops (`compression_ratio >= 2.4`, repeated n-grams, `!!!!` spam) and re-transcribe only those windows.
6. Cluster two speakers from pitch and spectral features, map names from host/guest cues, and write Markdown with timestamps.

## Agent steps

1. Run the script. Do not search the web for a third-party transcript first.
2. Read the summary JSON and `transcript.md`.
3. Review speaker labels. Clustering is a draft. Fix any turn that the conversation clearly assigns to the other person. Keep host and guest names from the metadata.
4. Correct verified proper nouns only (`Hinds`, book titles, URLs). Mark remaining doubts `[unclear]`.
5. Return the transcript path and the full transcript. Do not summarize unless asked.

## Accuracy rules

- The MP3 is the source of truth.
- Keep timestamps on every speaker turn.
- Keep speaker labels. Use `Speaker 1` / `Speaker 2` only when names cannot be verified.
- Do not invent missing speech. If a window still fails after repair, mark it `[inaudible START-END]`.
- Light punctuation edits only. Do not rewrite the speakers' wording.

## Failure

If the MP3 cannot be resolved or transcribed, say what failed and stop. Do not substitute the episode description.
