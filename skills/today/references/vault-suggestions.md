# Vault suggestions during /today

Renamed intent: **`/today` suggests; Robert approves; a follow-up turn executes.**

Do not stamp, append timelines, or prepend `entity-vault/log.md` during the `/today` run itself.

## When to suggest

After assembling `## Today`, review sources you actually opened:

1. **Unstamped checkboxes** from Phase 3 `scan_unstamped.py` output
2. Unhandled SQLite threads (sender, subject, snippet from thread cache; bodies when fetched)
3. Open action dossiers you read for the focus list
4. Yesterday's last `## Session` block (optional context)

## Unstamped → action graduation

Actions can originate from **any channel** (meeting notes, email-driven company/person updates, Slack pasted on a dossier, project timelines). The pattern is always:

1. Scratch at source (`- [ ]` on the dossier that holds context)
2. Owner becomes clear (Robert assigns or confirms inference)
3. Stamp `entity-vault/actions/<slug>.md` with `owner:` (+ optional `due:`)
4. Link checkbox or source timeline → action dossier; open/done lives on the action

During `/today`, for each unstamped row:

| Situation | Chat suggestion |
| --- | --- |
| Owner clear, no dossier | **Stamp action** `actions/<proposed-slug>.md` with `owner: <slug>`, link from `[source]` |
| Owner unclear (`Both:`, no prefix) | **Assign owner** — ask Robert who owns it before stamp |
| Matches existing open action | **Link source** to `[existing action](../actions/…)` — do not duplicate |
| Email-only follow-up | **Stamp action** or **append checkbox** on company/person first, then stamp |

Phrase ownership questions directly: "Who owns 'lock webinar content' — you, Alexander, or shared?"

## Suggestion format (chat)

```markdown
## Vault suggestions

1. **Stamp action** `entity-vault/actions/robert-fsn-maja-outreach.md` — owner `robert`; from [FSN dossier](../entity-vault/companies/fsn-capital-partners.md) checkbox (email thread).
2. **Assign owner** — `entity-vault/meetings/2026-08-18-heliad-call.md`: "Both: lock webinar content over email" — who owns?
3. **Link scratch** — meeting checkbox duplicates [send template](../entity-vault/actions/send-heliad-template.md); tick source or link line.
4. **Skip** — Quantic marketing; not CRM material.
```

Number each item. Include **Skip** rows when you considered and rejected a stamp (shows you did not miss it).

## Person stamp gate (suggest only if all pass)

- Named in a first-hand source you opened
- Ongoing business relevance (client, prospect, partner, operator contact)
- No existing dossier (`search` + grep slug/display name)
- Not a newsletter author, bulk recruiter, or unknown research author

## Company / decision / action

Same gates as [`entity-vault/CONTEXT.md`](../../../entity-vault/CONTEXT.md), but phrase as questions:

- "Stamp `decisions/heliad-webinar-lock.md` with `decided: alexander`, `raised_in: 2026-08-18-heliad-call`?"
- "Stamp `actions/robert-fsn-outreach.md` with `owner: robert`, link from FSN company checkbox?"

## After approval

Robert says "do 1", "stamp those", or "skip 2, do 3":

1. Load personal-crm skill
2. Stamp or edit through OpenKnowledge
3. Prepend `entity-vault/log.md` only for **new** entity files
4. Re-run graph compile if decision/action edges changed:

```bash
python3 extensions/graph/compile.py --root .
```

5. Optionally re-run `/today` to refresh `## Today` with new links

## Anti-patterns

| Don't | Do |
| --- | --- |
| Auto-stamp during `/today` | List numbered suggestions |
| Omit unstamped section when grep finds hits | Always surface in daily note + chat |
| Read Executor Gmail | gws + SQLite |
| Mirror tasks to a root hub file | Actions live in entity-vault |
| Rewrite session digest blocks | Only refresh `## Today` |
