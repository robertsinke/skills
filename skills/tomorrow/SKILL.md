---
name: tomorrow
description: Build an end-of-day handoff from Gmail, WhatsApp, Familiar, session digests, and current vault actions. Use when the user invokes /tomorrow, asks for an end-of-day closeout, or wants tomorrow's priorities prepared.
---

# Tomorrow

## Purpose

Refresh the live daily note, then replace its idempotent `## Tomorrow` block. Prepare a concise next-morning handoff. Do not create a separate handoff file.

## Workflow

1. **Refresh sources**
   - Run the existing `/today` source-preparation path for Gmail, WhatsApp, calendar, and unstamped vault follow-ups.
   - Drain pending session digests using the session-digest background procedure.
   - Use `/familiar` for a bounded recent window: since the previous successful closeout, falling back to the last 24 hours.
   - Record source health and partial failures.

2. **Read current context**
   - Read `daily/today.md`, current vault actions, refreshed Gmail/WhatsApp triage, Familiar results, and recent session-digest entries.
   - Treat vault actions and source records as truth.
   - Treat Familiar and session digests as evidence, not commitments.

3. **Normalize the Tomorrow block before writing**
   - Read the full live note first.
   - Recognize both the current sentinel pair `<!-- tomorrow:start -->` / `<!-- tomorrow:end -->` and legacy unmarked `## Tomorrow` headings.
   - Count top-level headings with the exact pattern `^## Tomorrow$`; `###` headings do not count.
   - Remove every existing Tomorrow block: from its `## Tomorrow` heading (or sentinel start) through the next top-level `## ` heading or end of document.
   - Preserve all other content and its order, including frontmatter and source-backed sections.
   - Insert exactly one new block before `### Referenced files` when that section exists; otherwise append one trailing block.
   - Render the new block with the sentinel pair. Never naïvely append a second block.
   - Use OpenKnowledge `edit` or `write`; never native filesystem writes for Markdown.

4. **Verify idempotence**
   - Re-read `daily/today.md` after the write.
   - Assert exactly one `## Tomorrow`, one `<!-- tomorrow:start -->`, and one `<!-- tomorrow:end -->`.
   - If any count is not one, rebuild from the reread content and replace the full document once.
   - Keep ranked first moves to three items.
   - Link back to source records when available.

## Required block format

```markdown
<!-- tomorrow:start -->
## Tomorrow

_Assembled YYYY-MM-DD HH:MM. Gmail=ok, WhatsApp=ok, Familiar=ok, sessions=ok._

### First three moves

1. [Action] — [reason/source]
2. [Action] — [reason/source]
3. [Action] — [reason/source]

### Communication follow-ups

| Channel | Thread | Next move |
| --- | --- | --- |
| Gmail/WhatsApp | Person or thread | Concrete next move |

### Carry-forward

- Active work or context needed tomorrow.

### Waiting on

- Person — expected response or next checkpoint.

### Decisions and context

- Decisions, commitments, or useful context from today.

### Source health

- Gmail: [status]
- WhatsApp: [status]
- Familiar: [status]
- Session digests: [status]
<!-- tomorrow:end -->
```

## Rules

- Include communication state: decisions, promises, requests, replies owed, and waiting-on items.
- Mark observations as inferred; do not promote them to commitments automatically.
- If a commitment is clear and approved, point to its existing `entity-vault/actions/` dossier.
- Do not add `## Session` blocks to `daily/today.md`; those belong in `session-digest/`.
- Preserve existing source-backed sections while updating the assembled note.
- Surface partial source failures clearly; continue with available sources.
- Make reruns deterministic: same inputs produce one current Tomorrow block.
- Keep prose short. Prefer concrete actions, names, dates, and links.
