---
name: skill-usage-feedback
description: "Use when the user says a skill should not have been injected or loaded, asks to label or correct a specific turn's skill-gate/load decision, or wants a short explanation recorded. Trigger on phrases like ‘shouldn't have injected’, ‘shouldn't have loaded’, or ‘log this unwanted skill use’. Not for generic answer feedback unrelated to a recorded skill injection or load."
---

# Skill usage feedback

Use this workflow when the user explicitly corrects a skill-injection or skill-load decision.

## Find and verify the turn

1. Prefer `usage_feedback_search_turns` when that MCP tool is available. If it is not, run the local CLI:
   ```sh
   node ~/.local/share/skill-gateway/dist/skill-usage-feedback-cli.js search - <<'JSON'
   {"query":"a short distinctive phrase or skill name"}
   JSON
   ```
   Use exact `session_id` and `turn_id` filters when available; omit filters only when the user clearly means the most recent recorded turn.
2. The search reads local usage/query JSONL and joins only exact user/session/turn identities. Results intentionally omit stored prompt text and comment text. Use timestamp, platform, injected names, verified loaded names, and query-match status to identify the turn.
3. If more than one result could match, no result matches, or the user’s reference is unclear, ask them to choose or provide a distinguishing detail. Never infer a turn from `session_id` alone. Treat `ambiguous` or `hash_mismatch` query status as unverified context; rely only on exact IDs and recorded skill metadata.

## Record only what the user said

- `should_not_inject_skill_names` contains exact names from that turn’s `injected_skill_names`. If the user says no skill should have been injected, include every observed injected name; if they name one unwanted injection, include only that name. Ask if it is unclear whether feedback applies to the whole shortlist or particular skills. Never label a candidate that was not injected.
- `should_not_load_skill_names` contains exact names from the turn’s verified `loaded_skill_names`. If the alleged load is not recorded, explain that the trace does not show it and do not create a load label.
- Update with the exact `user_id` (including `null`), `session_id`, and `turn_id`, plus the complete current arrays. When updating existing feedback, preserve labels the user did not retract. Empty arrays can clear prior labels only when a feedback record already exists.
- Record a short `comment` when the user gives a reason. Use `user_verbatim` for a short direct quote and `assistant_paraphrase` for a faithful concise paraphrase. If they give only the correction, paraphrase that fact without inventing a reason. Omit the comment only if the user asks not to record one; when omitted during an update, the tool preserves the prior comment.

Use `usage_feedback_update_turn` when available. Otherwise pass a JSON object on stdin to the local CLI:

```sh
node ~/.local/share/skill-gateway/dist/skill-usage-feedback-cli.js update - <<'JSON'
{
  "user_id": "exact user_id or null",
  "session_id": "exact session_id",
  "turn_id": "exact turn_id",
  "should_not_inject_skill_names": ["exact injected skill names"],
  "should_not_load_skill_names": ["exact verified loaded skill names"],
  "comment": "faithful short comment or paraphrase",
  "comment_source": "assistant_paraphrase"
}
JSON
```

## Keep the record safe

- Never open or edit the raw JSONL files directly. Search reads local usage/query logs; update appends a current feedback snapshot to `~/.local/share/skill-gateway/skill-usage-feedback.jsonl` with mode `0600`. Raw usage and query logs remain unchanged.
- The feedback file stores labels and the optional comment, not the prompt or transcript. Search/update responses omit prompt and comment text. Do not send stored history, comments, or labels to Jev/TypeSafe or another external service.
- If neither MCP tool nor local CLI is available, stop and report that Skill Gateway needs rebuilding/restarting. Do not fall back to guessed joins or direct file edits.

After a successful update, report the selected turn and exact skill names labeled; say whether a comment was saved, but do not repeat its text unless asked.
