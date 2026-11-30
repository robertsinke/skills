---
name: hooks-use
description: Discover, inspect, and change agent lifecycle hooks through the hooks-use CLI and ~/.hooks/manifest.json. Use when adding, editing, enabling, disabling, listing, or applying hooks for Claude Code, Codex, Cursor, OpenCode, or Gemini; when the user mentions hooks-use, PostToolUse, UserPromptSubmit, PreToolUse, sessionStart, hook manifests, or compiling hooks to agent configs. Prefer this over editing ~/.claude/settings.json, ~/.codex/hooks.json, or ~/.cursor/hooks.json by hand.
---

# hooks-use

One CLI. One manifest. Native configs are compiled output.

```bash
command -v hooks-use   # ~/.local/bin/hooks-use
hooks-use help
```

If the binary is missing, this skill does not apply.

## Source of truth

| Path | Role |
| --- | --- |
| `~/.hooks/manifest.json` | Canonical hooks. Edit this. |
| `~/.hooks/state.json` | Which commands hooks-use owns per agent. Hand-added hooks are left alone. |
| Agent configs | Compiled. Never the place to add a managed hook. |

There is no runtime dispatcher. `apply` writes **direct commands** into each agent so PreToolUse stays cheap. Changing the manifest does nothing until `hooks-use apply`.

## Commands

```bash
hooks-use                 # status (default)
hooks-use list            # manifest entries
hooks-use diff            # what apply would change
hooks-use apply -n        # dry run (also --dry-run)
hooks-use apply           # compile → agent configs (writes *.bak-TIMESTAMP)
hooks-use doctor          # command scripts exist on disk
hooks-use enable <id>     # sets enabled; still need apply
hooks-use disable <id>    # sets enabled; still need apply
hooks-use ui [--port N]   # local UI, default 127.0.0.1:4790
```

`adopt` **rewrites the whole manifest** from whatever is already in agent configs. Do not run it unless the user explicitly wants a fresh import.

## Workflow: add or change a hook

1. `hooks-use` — confirm CLI and agent coverage.
2. Edit `~/.hooks/manifest.json` only. One hook id = one behavior. Split stamp vs lint vs timestamp, etc.
3. `hooks-use doctor` if the `command` points at a script.
4. `hooks-use apply -n` then `hooks-use apply`.
5. Quote the apply summary (agent, +/− counts). Gemini is not written here — after Claude Code is applied, tell the user to run `gemini hooks migrate` if they use Gemini CLI.

### Manifest entry

```json
{
  "id": "my-hook-id",
  "event": "postToolUse",
  "command": "python3 /absolute/path/to/hook.py",
  "agents": ["claude", "codex"],
  "enabled": true,
  "matcher": "Write|Edit",
  "timeout": 10
}
```

- `id` — stable kebab. `enable`/`disable` use this.
- `event` — canonical names below. Unknown-to-that-agent events are skipped, not an error.
- `command` — the process the agent spawns. Absolute paths.
- `agents` — subset of `claude`, `codex`, `cursor`, `opencode`, `pi`. `gemini` is delegate-only. For `pi`, add `"pi"` to `agents` — the bridge at `~/.pi/agent/extensions/hooks-use-bridge.ts` reads the manifest at runtime (no `apply`).
- `matcher` — Claude/Codex tool filter (e.g. `Write`, `Write|Edit`). Cursor has no matcher.
- `timeout` — optional seconds.
- `projects` — optional repo roots; compile wraps the command (Claude/Codex/Cursor/OpenCode) and pi bridge skips unless `cwd` is inside one (case-insensitive). Omit for global hooks.
- `requiresDir` — optional directory at the **git repo root**; compile wraps the command and pi bridge skips unless it exists (e.g. `.slayzone`). Slayzone hooks infer `.slayzone` automatically.

`enabled: false` keeps the entry in the manifest but compile skips it.

Compiled agents wrap gated hooks with `~/.hooks/bin/hooks-use-gate.py` — one extra process, same gate logic as the pi bridge. Manifest `command` stays the inner script path.

## Events

Canonical: `sessionStart`, `sessionEnd`, `userPromptSubmit`, `preToolUse`, `postToolUse`, `stop`, `subagentStop`, `notification`, `preCompact`.

| Agent | Compiles |
| --- | --- |
| Claude Code, Codex | All canonical events |
| Cursor | `sessionStart`, `sessionEnd`, `stop`, `preToolUse`, `postToolUse` only. Has `beforeSubmitPrompt` but it cannot inject context (`continue` / `user_message` only). Per-prompt inject cannot ship here. |
| OpenCode | Bridged via generated JS plugin. `userPromptSubmit` injects via `chat.message` → `output.parts` (Claude-shaped `additionalContext` from hook stdout). Other events still have no context channel — injectors on those events are refused. `notification` has no counterpart. |
| Gemini CLI | Not compiled. Apply Claude Code first, then `gemini hooks migrate`. |
| pi.dev | Runtime bridge — `~/.pi/agent/extensions/hooks-use-bridge.ts` reads manifest entries with `"pi"` in `agents`. No `apply`. |

## Pitfalls

- Edited the manifest and the agent still has the old hook → forgot `apply`.
- Edited `~/.claude/settings.json` (or Codex/Cursor hooks) → unmanaged or clobbered on next apply. Put it in the manifest.
- `enable`/`disable` printed success but configs unchanged → those only flip the manifest flag.
- `adopt` after careful manifest work → wipes custom ids/grouping. Recover from `*.bak-*` next to agent configs if needed.
- Cursor “didn’t get UserPromptSubmit” → not a bug; Cursor has no per-prompt inject channel (`beforeSubmitPrompt` cannot return context).
- OpenCode “didn’t get context” after adding `opencode` to a injector → forgot `hooks-use apply` (regenerates the plugin), or the hook event isn’t `userPromptSubmit`.
- Combining two jobs in one `command` → split into two manifest ids (separate matchers/timeouts).
