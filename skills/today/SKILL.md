---
name: today
description: Use when the user says /today, morning briefing, or start my day. Pulls Gmail threads into SQLite via gws, recovers undigested session-digest orphans, scans entity-vault actions plus unstamped source checkboxes (meetings, companies, people, projects), writes/refreshes daily/today.md (archives previous days to daily/archive/), and suggests vault stamps for human approval only.
---
# /today — assemble the day

Scans **commitments scattered through the vault** and writes a **single live daily note** at [`daily/today.md`](../daily/CONTEXT.md) (template `daily-note`). Past days roll to [`daily/archive/YYYY-MM-DD.md`](../daily/CONTEXT.md) on calendar rollover.

**Sources of commitments:** meetings, email threads, Slack (when captured on a dossier), company/person/project notes. Scratch checkboxes can live at the source first; they become [`entity-vault/actions/`](../entity-vault/actions/) dossiers once **owner is clear**. `/today` must surface unstamped checkboxes — never fail silently.

Two folders, two jobs:

| Folder | Job |
| --- | --- |
| [`daily/today.md`](../daily/CONTEXT.md) | **Assembled day** — `/today` refreshes the whole file |
| [`session-digest/`](../session-digest/CONTEXT.md) | **Agent session memory** — append `## Session HH:MM` after each closed chat |

Do not put session digests in `daily/` or `## Today` blocks in `session-digest/`.

## OK path rule

- **Write:** `daily/today.md` only (plus `daily/archive/YYYY-MM-DD.md` on rollover).
- **Never:** `daily/YYYY-MM-DD.md` — OK aliases that path to `session-digest/` after the 2026-09-01 split.

All markdown reads/writes through OpenKnowledge. Load [`personal-crm`](../personal-crm/SKILL.md) only when the user **approves** a vault suggestion.

## When this fires

`/today`, "morning briefing", "start my day", or equivalent.

## Phase 1 — Pull threads (gws, not Executor)

From repo root:

```bash
python3 extensions/extension_host.py --root . --allow-privileged run pull
```

`email-pull` uses `gws gmail users threads list/get` — inbox and sent conversations land in `.extensions/runtime/state/.emails.db` as **threads** (one row per thread; messages nested under it). Dismiss at thread level (`handled=1` on `threads`).

Read unhandled threads from SQLite:

```bash
sqlite3 .extensions/runtime/state/.emails.db \
  "SELECT latest_sender, subject, latest_date, thread_id, message_count FROM threads WHERE handled=0 ORDER BY latest_date DESC LIMIT 30"
```

Optional: `gws gmail +triage`. Never Executor `google_gmail`.

Unhandled threads go in the daily note under **`### Email — needs action`** — not in the unstamped table. Triage for outstanding human moves; read/unread labels alone do not drive inclusion.

## Phase 2 — Session-digest orphan pass

Recover sessions that closed without a filed digest. **SessionEnd** stages filtered transcripts and spawns a detached background worker; **SessionStart** is a no-op. `/today` is the recovery layer — not the next chat opening.

The pending queue lives under `.extensions/runtime/digest/pending/` (okignored — **not** in the OK file tree). Inspect and drain it from the terminal only:

```bash
ls -A .extensions/runtime/digest/pending/
python3 extensions/digest/background_run.py
```

`background_run.py` drains staged files into `session-digest/YYYY-MM-DD.md` via OpenKnowledge (`session-log` template, append `## Session HH:MM`, voice: [`extensions/digest/digest-prompt.md`](../../extensions/digest/digest-prompt.md)). Re-run until the pending folder is empty or the worker stops making progress.

When pi session search is available, check for substantive sessions that never staged — backfill gaps by appending to `session-digest/YYYY-MM-DD.md` through OpenKnowledge.

**Do not inject digest write-ups into the daily briefing chat.** Filing happens silently in this phase; Phase 6 reports only daily-note sync status.

## Phase 3 — Scan primary sources

Three separate reads — do not merge them:

| Source | What it is | Where it lands in the daily note |
| --- | --- | --- |
| **Action dossiers** | Stamped commitments in `entity-vault/actions/` | `### Focus` / `### Waiting on others` |
| **Vault checkboxes** | Open `- [ ]` on meeting/company/person/project dossiers | `### Unstamped follow-ups` (via script) |
| **SQLite thread cache** | Unhandled threads from gws thread pull | `### Email — needs action` |

### Actions (stamped commitments)

```text
exec("ls -A entity-vault/actions/")
exec("cat entity-vault/actions/<slug>.md")
```

- `owner: robert` → Focus
- Other owners → Waiting on others
- Open/done from compiled truth; `due:` for date bucketing

Action dossiers **do not have checkboxes**. They are markdown files with `owner:` and compiled truth — read them directly. Do not expect the unstamped scanner to find them.

### Unstamped checkboxes (required — deterministic script)

Run the bundled scanner from repo root. Resolve `<today-skill>` to the deployed skill directory (e.g. `~/.cursor/skills/today`).

```bash
python3 <today-skill>/scripts/scan_unstamped.py --root .
```

**Default output is a markdown table** — paste it into `### Unstamped follow-ups` in the daily note. The daily note is markdown only; never put JSON there.

Optional `--json` prints machine-readable counts for the Phase 6 chat brief only.

The script scans **vault markdown only**: open `- [ ]` lines in `entity-vault/{meetings,companies,people,projects}`, parses owner prefixes, and cross-checks whether an action dossier already covers each checkbox. It does **not** read the SQLite thread cache — that is Phase 1.

**Classifications:**

| Status | Meaning |
| --- | --- |
| **Ready to stamp** | Clear owner, no dossier, no duplicate action |
| **Ownership unclear** | `Both:`, team prefix, or no owner prefix |
| **Already dossier** | Linked or matched action — omitted from the table |

**Never omit this section when the script finds unstamped rows.** If the table is empty, write `_None — all open follow-ups have action dossiers or no scratch checkboxes found._`

Do not substitute ad hoc `grep` for this step.

### Email (SQLite threads)

From the Phase 1 query, bucket today / this week / older. One line per thread; note `(N msgs)` when `message_count > 1`. Link: `[thread](https://mail.google.com/mail/u/0/#inbox/THREAD_ID)`.

When reviewing threads for vault suggestions (Phase 5), the agent reads subjects/senders and decides whether to suggest stamping an action or adding a checkbox on a company/person dossier. That judgment is **not** automated by the checkbox scanner.

## Phase 4 — Write today's daily note

Target: **`daily/today.md`**.

**Rollover (first step):** If `daily/today.md` exists, read frontmatter `assembled:` (or infer from `# YYYY-MM-DD` / assembly line). When that date is **before today**, `ok_move` it to `daily/archive/YYYY-MM-DD.md`, then continue.

1. `exec("cat daily/today.md")` or `write({ document: { path: "daily/today", template: "daily-note" } })`.
2. **`edit` with `position: replace`** on the body — refresh the assembled day (the daily file *is* the view).
3. Set frontmatter: `title: "Today"`, `assembled: "YYYY-MM-DD"`, `type: daily`.

```markdown
# YYYY-MM-DD

## Today

_Assembled YYYY-MM-DD HH:MM from entity-vault actions + unstamped source checkboxes + email triage._

### Focus (Robert)
…

### Waiting on others
…

### Email — needs action (N)
…

### Unstamped follow-ups (N)

(paste markdown table from scan_unstamped.py)

### Suggested first move
…
```

## Phase 5 — Vault suggestions (chat only)

Numbered list in chat — no auto-stamp. Rules: [`references/vault-suggestions.md`](references/vault-suggestions.md).

**Priority:** unstamped rows with clear owner → suggest **Stamp action** with proposed slug, `owner:`, and source link (`raised_in:` meeting id when applicable). Unclear owner → ask Robert to assign before stamp. Threads that look like real follow-ups → suggest stamp or scratch checkbox — agent judgment, not the scanner.

## Phase 6 — Brief in chat

Point at `daily/today.md`, report sync status, **call out unstamped count explicitly** (ready vs ownership unclear), list vault suggestions awaiting approval. Do not summarize session-digest filing from Phase 2.

## Reference

- Daily notes: [`daily/CONTEXT.md`](../daily/CONTEXT.md)
- Session digests: [`session-digest/CONTEXT.md`](../session-digest/CONTEXT.md)
- Digest worker: [`extensions/digest/background_run.py`](../../extensions/digest/background_run.py)
- Scanner: [`scripts/scan_unstamped.py`](scripts/scan_unstamped.py)
