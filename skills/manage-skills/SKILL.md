---
name: manage-skills
description: Use the Inhouse skills library through its MCP. Suggest, list, load, and read skills, and open a review pull request to add, change, or remove one. Use when the user asks how to trigger, load, suggest, or read a skill, how the skills plugin works, or how to change the shared skill library.
---

# Manage skills

The shared library is the Inhouse skills MCP at `https://skills.inhouse.works/mcp`. Do not look for `skills-manager-cli` or `~/.skills-manager`. Those are retired.

The Cursor plugin `inhouse-skills` only connects that MCP and adds one rule. It does not register slash commands. Cursor slash commands and native skills are files on disk (`skills/<name>/SKILL.md`, `commands/*.md`). A skill that exists only on this MCP does not appear in the `/` menu.

## Find and read

1. Call `suggest_skills` with the user's request and the names already loaded. It returns at most one skill. An empty result means none applies. Do not invent a name.
2. `suggest_skills` does not load anything. Load with `load_skill` when the request needs that procedure. On a client that speaks the skills extension, `skills/get` or `resources/read` of the returned `uri` is the same read.
3. A supporting file is `read_skill_file(skill_id, relative_path)`.
4. `list_skills` is the fallback when suggestion is unavailable. It returns id, category, tags, uri, description, and file paths.

The plugin rule `suggest-skills-first` is what makes suggestion and loading the default. It is optional: `alwaysApply` can be turned off, and the "load only the returned skill" line can be edited or removed. Cursor still loads its own on-disk skills either way.

Omit `disable-model-invocation` to leave model invocation on, which is how this skill is set. Set `disable-model-invocation: true` on a Cursor skill so it loads only when the person names it with `/`.

## Change the library

`create_skill`, `update_skill`, and `delete_skill` open a review pull request. They do not write `main` or the server disk. Read the current text with `load_skill` and `read_skill_file` before an update. `delete_skill` requires `confirm` equal to the skill id. Merging the pull request is what publishes the skill.

The catalog entry for this skill no longer carries `requires:local`. Its old source record may still point at `xingkongliang/skills-manager`. Do not open an upstream update from that record; it would restore the CLI text.
