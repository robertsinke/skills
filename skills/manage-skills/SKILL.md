---
name: manage-skills
description: Use the Inhouse skills library through its MCP. Suggest, list, load, and read skills, and open a review pull request to add, change, or remove one. Use when the user asks how to trigger, load, suggest, or read a skill, how the skills plugin works, or how to change the shared skill library.
---

# Manage skills

The shared library is the Inhouse skills MCP at `https://skills.inhouse.works/mcp`. Do not look for `skills-manager-cli` or `~/.skills-manager`. Those are retired.

The Cursor plugin `inhouse-skills` only connects that MCP and adds one rule. It does not register slash commands. Cursor, Claude Code, and Codex list commands from files on disk. A skill that exists only on this MCP does not appear in those menus.

From a clone of this repo, `./scripts/link-skills.sh` writes one command stub per served skill into `~/.claude/skills`, `~/.codex/skills`, `~/.cursor/skills`, and `~/.agents/skills`. The stub is not the skill. `disable-model-invocation: true`, and Codex `agents/openai.yaml` with `allow_implicit_invocation: false`, keep the name and description out of the model context until that command is invoked. On invoke, call `load_skill` for that id and follow the returned text. A directory that is not one of these stubs is left alone.

The script keeps that menu current from the live server: it calls `list_skills` on `https://skills.inhouse.works/mcp` and rewrites a stub only when the entry changed. A failed or empty response leaves the previous menu in place. A session-start hook (`inhouse-skill-commands`) runs `./scripts/refresh-skill-commands.sh` when Claude Code, Codex, Cursor, pi, or Antigravity starts a session. hooks-use compiles it for Claude Code, Codex, and Cursor, and pi reads it from the manifest. Antigravity uses `SessionStart` in `~/.gemini/config/hooks.json`. Claude Code is passed `--reload-skills`, which asks that session to rescan the skill directories. Pi and Antigravity already read `~/.agents/skills`, where the stubs are written. There is no timer. `--local` reads this clone instead. `--quiet` prints nothing on success, so the hook does not put the catalog into the prompt.

## Find and read

1. Call `suggest_skills` with the user's request and the names already loaded. It returns at most one skill. An empty result means none applies. Do not invent a name.
2. `suggest_skills` does not load anything. Load with `load_skill` when the request needs that procedure. On a client that speaks the skills extension, `skills/get` or `resources/read` of the returned `uri` is the same read.
3. A supporting file is `read_skill_file(skill_id, relative_path)`.
4. `list_skills` is the fallback when suggestion is unavailable. It returns id, category, tags, uri, description, and file paths.

The plugin rule `suggest-skills-first` is what makes suggestion and loading the default. It is optional: `alwaysApply` can be turned off, and the "load only the returned skill" line can be edited or removed. Cursor still loads its own on-disk skills either way.

Omit `disable-model-invocation` to leave model invocation on, which is how this skill is set. Set `disable-model-invocation: true` on a Cursor skill so it loads only when the person names it with `/`.

## Change the library

`create_skill`, `update_skill`, and `delete_skill` open a review pull request. They do not write `main` or the server disk. Read the current text with `load_skill` and `read_skill_file` before an update. `delete_skill` requires `confirm` equal to the skill id. Merging the pull request is what publishes the skill.
