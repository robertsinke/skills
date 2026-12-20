---
name: transcribe-instagram-reels
description: Download, transcribe, verify, and save the actual media content from public Instagram reels or video posts. Use when a user asks to add, clip, capture, transcribe, summarize, or archive an Instagram `/reel/`, `/reels/`, or `/p/` URL that may contain video or audio. Handles metadata inspection, shortcode deduplication, yt-dlp downloads, local Whisper transcription, frame extraction, OCR, speaker attribution, clipping creation, and incomplete-source reporting.
allowed-tools:
  - Bash(sh:*)
  - Bash(bash:*)
  - Bash(python3:*)
  - Bash(ffmpeg:*)
  - Bash(ffprobe:*)
  - Bash(yt-dlp:*)
  - Bash(tesseract:*)
  - Bash(uvx:*)
  - Read
  - Write
---

# Transcribe Instagram Reels

Capture the media, not its wrapper. The Instagram caption is metadata and promotional context; it is not a substitute for the spoken or on-screen content of the reel. Do not create a substantive clipping from the caption alone. If the media cannot be downloaded or transcribed, report the clipping as incomplete.

## Workflow

1. Read repository instructions and clipping conventions.
2. Extract the Instagram shortcode and check for duplicates.
3. Inspect metadata without dumping huge JSON into the conversation.
4. Download the original media and metadata to a temporary directory.
5. Transcribe the audio locally.
6. Verify transcript wording and speaker identity as separate claims.
7. Identify the publisher and speaker separately.
8. Save the clipping using repository conventions.
9. Verify source coverage and completeness.

## 1. Read Local Instructions

Before touching files, read only the files needed for this task. Do not enumerate the entire clipping archive; large `rg --files` output wastes context and does not help identify the relevant format.

- Read the nearest `AGENTS.md` or equivalent instructions.
- Read the repository's clipping conventions.
- Check any lessons log for prior corrections.
- Inspect two Instagram video clippings for frontmatter and transcript style. Do not use unrelated LinkedIn or article clippings as the primary examples.
- Use the source's publication date in the filename when available, not today's date.
- Follow automatic timestamp rules. Do not manually add fields such as `updated` when the repository manages them.

A focused discovery sequence is:

```bash
sed -n '1,220p' AGENTS.md
sed -n '1,220p' Research/AGENTS.md
sed -n '1,160p' Context/Agent/lessons.md

rg -l '^source: https://www\.instagram\.com' Research/clippings \
  | sort -r \
  | head -2
```

Read the two paths returned by the final command. If a listed instruction file does not exist, continue with the files that do.

## 2. Extract the Shortcode and Deduplicate

Instagram commonly exposes the same media through multiple URL forms:

```text
https://www.instagram.com/reel/SHORTCODE/
https://www.instagram.com/reels/SHORTCODE/
https://www.instagram.com/p/SHORTCODE/
```

The path does not reliably tell you whether `/p/` is a static post or a video. Inspect the media before deciding.

Treat the shortcode as the stable source identity. Before downloading, search existing clippings. A no-match exit code from `rg` is expected and means no duplicate; do not describe it as a tool failure.

```bash
if matches=$(rg -n 'SHORTCODE' Research/clippings); then
  printf '%s\n' "$matches"
else
  printf 'No existing clipping for SHORTCODE\n'
fi
```

If the shortcode already exists:

- Do not create a duplicate clipping.
- Add the newly supplied URL as an alternate source only when the repository supports that field.
- Confirm that the existing clipping contains a media transcript, not merely a caption summary.
- If the existing clipping is incomplete, repair it by downloading and transcribing the media.

## 3. Locate or Obtain yt-dlp

### Environment constraints

**ctx_execute does not inherit the user's PATH.** `command -v yt-dlp` will report MISSING even when Homebrew has it. Use absolute paths or the Python `resolve()` pattern from this section — do not rely on `export PATH=...` in ctx_execute shell scripts.

**curl is redirected in Bash by the context-mode hook.** Do not use `curl` to download yt-dlp in a Bash tool call. Use the setup script (which uses brew) or `ctx_execute` for any raw download.

### Persistent install (preferred)

Run the setup script once. It installs all tools to Homebrew and pre-warms model caches — no re-download next session:

```bash
bash ~/.claude/skills/transcribe-instagram-reels/setup.sh
```

This installs: `yt-dlp`, `ffmpeg`, `tesseract`, `uv`, `faster-whisper` (Python), and pre-warms the `small.en` CPU model and (if `uv` present) the `mlx-whisper large-v3-turbo` weights.

### Verify tools

Use Python for reliable tool discovery — shell `command -v` misses tools not on the minimal ctx_execute PATH (e.g. tools in `~/.local/bin` or `/opt/homebrew/bin`):

```python
import shutil, subprocess, os

def brew_prefix():
    try:
        return subprocess.check_output(["brew", "--prefix"], text=True).strip()
    except Exception:
        for p in ("/opt/homebrew", "/usr/local"):
            if os.path.isdir(os.path.join(p, "bin")):
                return p
        return "/opt/homebrew"

def resolve(name):
    path = shutil.which(name)
    if path:
        return path
    candidate = os.path.join(brew_prefix(), "bin", name)
    if os.path.isfile(candidate) and os.access(candidate, os.X_OK):
        return candidate
    return None

for t in ["yt-dlp", "ffmpeg", "ffprobe", "tesseract", "uv"]:
    print(f"{t:12} {resolve(t) or 'MISSING'}")
```

This is the same tool lookup used by `transcribe.sh`. What it finds is what transcription will use.

`ffmpeg` is needed because Instagram often serves separate DASH video and audio streams. `yt-dlp` will merge them automatically when `ffmpeg` is available.

`tesseract` is optional when the reel has no on-screen text and the speaker is otherwise verified.

If tools are still missing, run the setup script. On Linux, use the package manager instead of brew.

Network or model-download failures should be retried with network or sandbox approval. Do not fall back to using the Instagram caption as the transcript.

## 4. Inspect Metadata Without Flooding Context

Avoid `--dump-single-json` unless the output is redirected to a file. Instagram metadata can include every format URL and flood the conversation.

Print only the useful fields. Resolve yt-dlp via the brew prefix since ctx_execute may not have it on PATH:

```python
import subprocess, shutil, os

def brew_prefix():
    try:
        return subprocess.check_output(["brew", "--prefix"], text=True).strip()
    except Exception:
        return "/opt/homebrew"

def resolve(name):
    p = shutil.which(name)
    if p: return p
    c = os.path.join(brew_prefix(), "bin", name)
    return c if os.path.isfile(c) and os.access(c, os.X_OK) else None

YTDLP = resolve("yt-dlp")
result = subprocess.check_output([
    YTDLP, "--skip-download",
    "--print", "%(id)s|%(uploader)s|%(channel)s|%(upload_date)s|%(duration)s|%(ext)s|%(format_id)s|%(title)s",
    "INSTAGRAM_URL"
], text=True)
print(result.strip())
```

Use this to confirm:

- shortcode
- uploader or publisher
- publication date
- duration
- selected media extension and format

The uploader is not necessarily the speaker. Preserve that distinction for frontmatter.

The caption may help identify a guest, episode, or topic, but remains metadata. Comments are weak evidence and should not be used as the sole source for speaker identity or transcript wording.

## 5. Download the Media

Create a unique temporary workspace. Do not save large media files into the repository unless the user explicitly asks for them.

```bash
SHORTCODE='SHORTCODE'
WORKDIR="/private/tmp/instagram-$SHORTCODE"
mkdir -p "$WORKDIR"
```

Verify that the workspace is outside the repository:

```bash
case "$WORKDIR" in
  "$PWD"/*) printf 'ERROR: workdir is inside repository\n'; exit 1 ;;
  *) printf 'Temporary workdir: %s\n' "$WORKDIR" ;;
esac
```

Download the merged video, metadata, and thumbnail:

```bash
"$YTDLP" \
  --no-playlist \
  --write-info-json \
  --write-thumbnail \
  --output "$WORKDIR/media.%(ext)s" \
  'INSTAGRAM_URL'
```

Expected outputs include `media.mp4`, `media.info.json`, and usually `media.jpg`.

Instagram may first download a video-only MP4 and an audio-only M4A, then merge them. Wait for the final merged file before transcribing.

Confirm what was downloaded before choosing a transcription path:

```bash
ffprobe -v error \
  -show_entries stream=codec_type,codec_name:format=duration \
  -of default=noprint_wrappers=1 \
  "$WORKDIR/media.mp4"
```

Choose the path based on the source:

- **Speech audio present:** run Whisper, then inspect frames for identity and caption corroboration.
- **Music or silence with meaningful on-screen text:** OCR the frames and save an `## On-screen text` transcription. Do not invent spoken content.
- **Static image or carousel:** download the images, preserve slide order, and OCR/transcribe each slide. Do not run Whisper.
- **Neither recoverable speech nor meaningful text:** mark the clipping incomplete.

For batches:

- Metadata checks and downloads may run in parallel.
- Run large speech-recognition models sequentially by default. Parallel model inference can exhaust memory or become slower than sequential processing.
- Give every shortcode its own temporary directory to prevent filename collisions.

If Instagram requires authentication:

- Do not access browser cookies automatically.
- Ask for explicit permission before using `--cookies-from-browser`.
- Do not request or expose passwords, session tokens, or cookie contents.

## 6. Transcribe the Audio

### Use the transcription helper (all platforms)

The skill ships `transcribe.sh`, which auto-detects the fastest available backend and chunks long files to avoid `ctx_execute` timeouts:

```bash
sh ~/.claude/skills/transcribe-instagram-reels/transcribe.sh \
  "$WORKDIR/media.mp4"
```

Output is one JSON object per line: `{"start": 0.0, "end": 1.3, "text": "..."}`.

Capture and convert for review:

```bash
sh ~/.claude/skills/transcribe-instagram-reels/transcribe.sh \
  "$WORKDIR/media.mp4" \
  | python3 -c "
import sys, json
for line in sys.stdin:
    line = line.strip()
    if not line or line.startswith('#'): continue
    s = json.loads(line)
    print(f'[{s[\"start\"]:.1f}-{s[\"end\"]:.1f}] {s[\"text\"]}')
"
```

**Backend selection (automatic):**
- `uvx` present → `mlx-whisper large-v3-turbo` (Metal; ~10× realtime on Apple Silicon)
- `uvx` absent → `faster-whisper small.en` CPU int8 with automatic chunking

**Chunking:** files longer than 75 s are split with `ffmpeg` and transcribed sequentially, with timestamps offset so the output is continuous. Do not use `faster_whisper`'s `clip_timestamps=` parameter — it silently produces no output.

**ctx_execute timeout:** the default 300 s limit is tight for CPU transcription of videos longer than ~90 s. Set `timeout: 300000` in the `ctx_execute` call and rely on chunking for longer files rather than increasing timeout.

If the source language is not confidently English, pass the language as the second argument to `transcribe.sh`, or `auto`.

### Manual fallback (when the helper cannot be used)

**Apple Silicon with uv installed:**

```bash
UV_CACHE_DIR=/private/tmp/uv-cache \
UV_TOOL_DIR=/private/tmp/uv-tools \
UV_PYTHON_INSTALL_DIR=/private/tmp/uv-python \
uvx --from mlx-whisper==0.4.3 mlx_whisper \
  "$WORKDIR/media.mp4" \
  --model mlx-community/whisper-large-v3-turbo \
  --language en \
  --output-dir "$WORKDIR" \
  --output-name transcript \
  --output-format all \
  --word-timestamps True \
  --verbose False
```

**CPU fallback for a segment (extract with ffmpeg first, then transcribe):**

```bash
# Extract the segment — never use clip_timestamps= in faster-whisper
ffmpeg -y -v error -ss START -t DURATION -i "$WORKDIR/media.mp4" -c copy "$WORKDIR/chunk.mp4"

python3 - <<'EOF'
from faster_whisper import WhisperModel
m = WhisperModel("small.en", device="cpu", compute_type="int8")
for seg in m.transcribe("$WORKDIR/chunk.mp4", language="en", beam_size=3, vad_filter=True)[0]:
    print(f"[{seg.start:.1f}-{seg.end:.1f}] {seg.text.strip()}")
EOF
```

Prefer local transcription. Do not upload media to a third-party service without explicit user authorization.

## 7. Verify the Transcript

Whisper output is a draft, not ground truth. Verify names, unusual phrases, numbers, and the ending.

Keep two claims separate:

1. **Speaker identity verified** means a title card, lower third, caption, or authoritative source identifies the speaker.
2. **Transcript wording verified against on-screen captions** means visible captions were compared with the spoken transcript at multiple points.

A title card that says `Naval Ravikant: Escape Competition Through Authenticity` verifies identity and topic. It does not prove that the full transcript was checked against captions.

### Read the Full Transcript

Check for:

- repeated phrases at the end
- missing opening words
- invented words during music or silence
- incorrect proper nouns
- homophones that change the meaning
- absent speaker changes
- abrupt gaps

Whisper may hallucinate a sentence repeatedly during trailing silence. Do not include repetition merely because it appears in the transcript.

### Extract Frames for Identity and On-Screen Text

Sample a frame every three seconds:

```bash
mkdir -p "$WORKDIR/frames"

ffmpeg -v error \
  -i "$WORKDIR/media.mp4" \
  -vf 'fps=1/3' \
  "$WORKDIR/frames/frame-%03d.jpg"
```

Run OCR:

```bash
for frame in "$WORKDIR"/frames/*.jpg; do
  printf '%s: ' "$frame"
  tesseract "$frame" stdout 2>/dev/null | tr '\n' ' '
  printf '\n'
done
```

OCR is noisy. Use it to locate candidate frames, not as unquestioned transcript text.

At minimum, inspect:
- an opening frame for the title card or speaker identity
- a frame near the middle
- a frame near the end

If subtitles are present throughout, compare the transcript wording at those three positions. Only then claim that the transcript was checked against on-screen captions. If OCR returns only a repeated title/header, claim only that speaker identity was verified.

When a phrase remains ambiguous, extract a tighter time window at two frames per second:

```bash
mkdir -p "$WORKDIR/target-frames"

ffmpeg -v error \
  -ss START_SECONDS \
  -t 10 \
  -i "$WORKDIR/media.mp4" \
  -vf 'fps=2' \
  "$WORKDIR/target-frames/frame-%02d.jpg"
```

Inspect the clearest target frame visually. On-screen captions are useful corroboration but may themselves contain automatic-caption errors.

### Run a Second Transcription Pass When Needed

If important wording is still uncertain, use the timestamped JSON to identify the exact interval, inspect that interval's frames, and then run a second model if needed:

```bash
UV_CACHE_DIR=/private/tmp/uv-cache \
UV_TOOL_DIR=/private/tmp/uv-tools \
UV_PYTHON_INSTALL_DIR=/private/tmp/uv-python \
uvx --from mlx-whisper==0.4.3 mlx_whisper \
  "$WORKDIR/media.mp4" \
  --model mlx-community/whisper-small.en-mlx \
  --language en \
  --output-dir "$WORKDIR" \
  --output-name transcript-second-pass \
  --output-format all \
  --verbose False

diff -u "$WORKDIR/transcript.txt" "$WORKDIR/transcript-second-pass.txt"
```

Agreement between models increases confidence but does not override clear audio or visible captions.

### Editing Rules

Lightly edit only for readability:

- add punctuation and paragraphs
- remove verified hallucinations and duplicated trailing text
- correct proper nouns when corroborated
- preserve the speaker's meaning, tone, profanity, and substantive wording
- do not turn the transcript into a summary
- do not silently rewrite awkward grammar

Add a note such as:

```markdown
> Transcript generated from the video audio and lightly edited for punctuation.
```

Use the stronger note only when transcript wording, not merely identity, was compared with visible captions at multiple points:

```markdown
> Transcript generated from the video audio and checked against its on-screen captions. Lightly edited for punctuation.
```

If frames verified only identity, keep the ordinary audio note. Speaker identity is already represented by `featured`; do not overstate it in the transcript footer.

## 8. Identify Publisher and Speaker

Use separate fields:
- `author`: account that published the Instagram post
- `featured`: person speaking or appearing in the media
- `interviewer`: interviewer, when known and relevant

Verify speaker identity using, in order:
1. on-screen lower-third or title card
2. publisher caption or episode metadata
3. an authoritative linked source

Do not infer identity from appearance alone. If identity is not verified, use `Speaker` in the transcript and omit `featured`.

The post title or overlay can identify the speaker even when the account is a republisher. For example, `author` may be `Buysiders` while `featured` is `Naval Ravikant`.

## 9. Write the Clipping

Follow the repository's exact frontmatter conventions. A typical video clipping is:

```yaml
---
created: YYYY-MM-DDTHH:MM
source: https://www.instagram.com/p/SHORTCODE/
author: Publisher Name
featured: Speaker Name
published: YYYY-MM-DD
synthesis_status: not-synthesized
---
```

Use a descriptive title derived from the media's argument, not promotional caption copy.

Body structure:

```markdown
# Descriptive title

## Transcript

**Speaker Name:** Verbatim transcript...

> Transcript generated from the video audio and lightly edited for punctuation.
```

Do not paste the promotional Instagram caption into the body unless the user explicitly asks to preserve it. If useful, keep it in a clearly labeled metadata section separate from the transcript.

For the same shortcode supplied through multiple URL forms, keep one clipping and store the other URL as an alternate source when supported.

Capture the creation timestamp once and use that exact value:

```bash
date '+%Y-%m-%dT%H:%M'
```

Do not guess a timestamp when command output is missing. Rerun the command.

## 10. Handle Failure Honestly

If the reel cannot be downloaded, has no recoverable audio, or cannot be transcribed:

- State exactly what failed.
- Mark the clipping as incomplete if a file must still be created.
- Preserve the source URL and metadata.
- Do not present the caption as though it were the media transcript.
- Do not invent a visual description or infer the missing argument.

An incomplete note should say:

```markdown
## Transcription status

Incomplete. The media could not be downloaded or transcribed in the current environment. The post caption is metadata only and has not been substituted for the source content.
```

## 11. Final Verification

Before reporting completion:

```bash
rg -n 'SHORTCODE' Research/clippings
git status --short -- PATH_TO_CLIPPING
```

Confirm:

- exactly one clipping exists for the shortcode
- source URL is correct
- publication date came from metadata
- author is the publisher, not automatically the speaker
- transcript came from the media
- unclear wording was verified or marked uncertain
- trailing hallucinations were removed only after verification
- the note includes the required synthesis status
- no temporary media was added to the repository

Do not check a fake path such as `$PWD/private/tmp/...`; `/private/tmp` is rooted at `/`. The earlier workspace guard is the meaningful check.

If repository instructions require committing meaningful work:

```bash
git add -- PATH_TO_CLIPPING
git commit -m 'Add Instagram clipping for TOPIC'
```

Stage only the clipping created or repaired by this task. Do not include unrelated worktree changes.

Report the clipping path, commit hash when committed, and one precise verification label:
- `audio transcript; speaker identity verified by title card`
- `audio transcript; wording spot-checked against captions at opening/middle/end`
- `audio transcript; ambiguous phrases compared with a second model`
- `on-screen text transcription; no speech present`
- `incomplete; media or transcription unavailable`
