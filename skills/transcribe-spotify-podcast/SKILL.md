---
name: transcribe-spotify-podcast
description: Transcribe a Spotify podcast episode into a speaker-labeled, timestamped Markdown transcript. Use when the user asks to transcribe, caption, or get the spoken text of a Spotify episode, open.spotify.com/episode URL, or a podcast episode they identified from Spotify. Looks up the public MP3 by sending the episode title to Spotify oEmbed and Apple iTunes Search.
allowed-tools:
  - Bash(sh:*)
  - Bash(python3:*)
  - Bash(ffmpeg:*)
  - Bash(uvx:*)
  - Read
  - Write
  - WebFetch
---

# Transcribe Spotify Podcast

Spotify pages do not expose the audio. Resolve the public MP3, transcribe locally, then repair only the broken windows. Do not scrape Spotify for the audio file. Do not treat a show-notes blurb as the transcript.

The episode URL goes to Spotify oEmbed. The episode title then goes to Apple iTunes Search to find the public MP3. Say that if the user asks where the lookup goes.

The script writes a draft. The review always runs after it. Do not return the draft as the finished transcript.

Default language is English. Pass `--language auto` or a Whisper language code for other languages.

## Quick start

```bash
sh SKILL_DIR/scripts/transcribe.sh 'SPOTIFY_EPISODE_URL'
```

Replace `SKILL_DIR` with this skill's folder. Output lands in `/tmp/transcribe-spotify-podcast/<episode-id>/transcript.md`.

The script prints one JSON summary: title, duration, transcript path, repaired windows, host, and guest.

## What the script does

1. Read the episode title from Spotify oEmbed.
2. Find the matching episode on iTunes Search and take `episodeUrl` (the MP3).
3. Download the MP3. Skip word timestamps.
4. Transcribe with `mlx-whisper` `large-v3-turbo` and `condition_on_previous_text=False`.
5. Flag hallucination loops (`compression_ratio >= 2.4`, repeated n-grams, `!!!!` spam) and re-transcribe only those windows.
6. Cluster two speakers from pitch and spectral features, map names from host/guest cues, and write Markdown with timestamps.

## Agent steps

1. Run the script. Do not search the web for a third-party transcript first.
2. Read the summary JSON and the full `transcript.md`.
3. Always review. Do not skip this because the draft looks fine.
4. Fix speaker labels. If the host intro is labeled as the guest, swap every label. Split a turn that contains two speakers. Keep host and guest names from the metadata.
5. Correct verified proper nouns only: guest and host names, book titles, product names, URLs. Mark remaining doubts `[unclear]`.
6. Write the reviewed transcript back to the same `transcript.md`.
7. Return the transcript path and the full reviewed transcript. Do not summarize unless asked.

## Accuracy rules

- The MP3 is the source of truth.
- Keep timestamps on every speaker turn.
- Keep speaker labels. Use `Speaker 1` / `Speaker 2` only when names cannot be verified.
- Do not invent missing speech. If a window still fails after repair, mark it `[inaudible START-END]`.
- Light punctuation edits only. Do not rewrite the speakers' wording.

## Failure

If the MP3 cannot be resolved or transcribed, say what failed and stop. Do not substitute the episode description.
If the review cannot finish, return the draft and say which turns or names are still unchecked.
