# skills

Personal agent skills, installed from a single repo into every agent harness that
reads `~/.claude/skills` or `~/.agents/skills`.

## Install

```sh
git clone https://github.com/robertsinke/skills.git ~/.local/share/robert-skills
~/.local/share/robert-skills/scripts/link-skills.sh
```

`git pull` in that clone keeps every installed skill up to date - each one is a symlink
into this repo, not a copy. The install script also symlinks each skill's CLI (`heartbeat`, `talk-to-me`) onto
PATH via `~/.agents/bin` (add that to your PATH if the script tells you to).

## Skills

### heartbeat (`skills/automations/heartbeat`)

Scheduled, local automations for a project - works with any coding agent CLI
that has a scriptable non-interactive mode, not just Claude Code, Codex, and
Cursor: those three plus OpenCode are built-in presets, and anything else
(pi, a future tool) plugs in via agent_command in .heartbeat.json. Not
literally filesystem-only: uses a local SQLite file for run history, cron for
scheduling, and a small global registry file for cross-project discovery. No
server, no cloud service, no account - no external dependencies beyond sh,
sqlite3, python3, and git (all present by default on macOS / most Linux dev
machines).

Set up in a project (init + register + schedule enable, composed):

```sh
cd /path/to/any/project
heartbeat automations create
```

This creates automations/heartbeat/ in that project (HEARTBEAT.md checklist,
validated against a small schema before every run, plus .heartbeat.db
history and auto-generated RUNS.md), registers a cron entry, points the
project AGENTS.md at it, and registers it in
~/.agents/heartbeat/registry.txt. Each of those three steps (init, register,
schedule enable) is also independently callable.

CLI commands (full reference: `skills/automations/heartbeat/reference/CLI.md`):

```sh
heartbeat init / register / unregister / schedule <enable|disable>   # primitives
heartbeat automations create / list / show / edit / pause / resume / delete
heartbeat runs list / show <id> / annotate <id> "note"
```

Runs are unattended, so heartbeat-run.sh enforces a fixed safety prefix (no
destructive commands, no unscoped git commits, no reading secrets) that
cannot be overridden from HEARTBEAT.md, takes a lock so a slow run is never
duplicated by the next cron tick, and runs the agent CLI under a portable
timeout (no external timeout binary assumed) so a hung agent cannot wedge
the schedule forever. See `skills/automations/heartbeat/SKILL.md` for the full safety model and failure
handling.

### fix-your-harness (`skills/agents/fix-your-harness`)

Turns a slow, costly, or inconsistent skill into deterministic code. Two modes:
audit a skill without changing it (every step marked JUDGEMENT or NO JUDGEMENT,
the costliest no-judgement step named, five yes/no pass checks, the headless
command to baseline it), then make exactly one change and prove it with a
before/after table. One decision per round, same five inputs, keep it only if the
numbers moved and nothing got worse.

```sh
scripts/audit-skill.sh path/to/skill          # structural report, no model calls
scripts/bench.sh -n 5 -o .bench/before -- <command>
scripts/bench.sh --compare .bench/before .bench/after
```

Method and the audit prompt are Kem's, from **Fix Your Harness** (Glitch Cat Club
field notes, 2 September 2026): <https://claude.ai/artifact/WwEhQDEVHT6NEWp7yzRF8M>.
This repo adds the packaging: an installable SKILL.md, the full method as a
reference, and two scripts for the mechanical half. Full detail in
`skills/agents/fix-your-harness/reference/method.md`.

### talk-to-me (`skills/voice/talk-to-me`)

Local, open-source voice I/O for an agent session - speak to the user and listen
for their spoken reply. Text-to-speech via [Piper](https://github.com/OHF-Voice/piper1-gpl)
(GPL-3.0), speech-to-text via [Vosk](https://alphacephei.com/vosk) (Apache-2.0).
No account, no API key, no cloud call, no browser dependency - both engines run
fully offline on the user's machine, installed into an isolated venv that never
touches system/global Python.

One-time setup (creates the venv, installs the 4 pip packages it needs, downloads
a small default voice/model, ~100MB total):

```sh
talk-to-me setup
talk-to-me status   # verify
```

Then, in a session:

```sh
talk-to-me say "Here's what I found. Want me to go ahead?"
talk-to-me listen   # records the mic, auto-stops on silence, prints the transcript
```

See `skills/voice/talk-to-me/SKILL.md` for voice/model customization and usage notes.

## Central Skills MCP server

`server.py` serves every skill in `skills/` to any MCP client over Streamable
HTTP at `/mcp`. Read-only: it returns file text and never runs skill scripts.

### Skill ids

A skill id is the skill folder path relative to `skills/`, POSIX style. Any
folder that contains `SKILL.md` is a skill:

| id | folder |
|---|---|
| `automations/heartbeat` | `skills/automations/heartbeat` |
| `agents/fix-your-harness` | `skills/agents/fix-your-harness` |
| `voice/talk-to-me` | `skills/voice/talk-to-me` |

`name` and `description` come from the `SKILL.md` YAML frontmatter
(`yaml.safe_load`); other frontmatter keys are returned as `metadata`. Without
frontmatter, `name` is the folder name.

### Tools and resources

| Tool | Returns |
|---|---|
| `list_skills()` | `[{id, name, description, files, metadata?}]` - `files` are relative to the skill folder |
| `load_skill(skill_id)` | full `SKILL.md` |
| `read_skill_file(skill_id, relative_path)` | text of one file in the skill folder |

| Resource | Mirrors |
|---|---|
| `skill://{skill_id}` e.g. `skill://automations/heartbeat` | `load_skill` |
| `skill://{skill_id}/{relative_path}` e.g. `skill://automations/heartbeat/reference/CLI.md` | `read_skill_file` |

Every path is checked with `Path.resolve()` + `is_relative_to()` before any
read. A `skill_id` must resolve to a folder inside `skills/` that has
`SKILL.md`; a `relative_path` must resolve to a file inside that skill folder.
Anything else (`../server.py`, `../../.env`, absolute paths) is an error.

### Run locally

```sh
python3 -m venv .venv && .venv/bin/pip install -r requirements.txt
MCP_API_KEY=$(openssl rand -hex 32) .venv/bin/python server.py   # 0.0.0.0:${PORT:-8000}/mcp
```

The server exits at startup if `MCP_API_KEY` is missing or empty. Every HTTP
request needs `Authorization: Bearer $MCP_API_KEY`; otherwise the response is
`401`. Acceptance tests (server must be running):

```sh
MCP_API_KEY=test-key .venv/bin/python tests/acceptance.py
```

### Deploy to Railway

1. Create a project from this GitHub repo: Railway dashboard -> **New Project** -> **Deploy from GitHub repo** -> `robertsinke/skills`. Railway builds the `Dockerfile`.
   CLI alternative:
   ```sh
   railway login
   railway init            # create a project
   railway up              # deploy from this folder
   ```
2. Set the API key (generate it locally; never commit it):
   ```sh
   railway variables --set "MCP_API_KEY=$(openssl rand -hex 32)"
   ```
   Railway sets `PORT` itself; do not set it.
3. Generate a public domain: service **Settings** -> **Networking** -> **Generate Domain**, or:
   ```sh
   railway domain
   ```
4. Check: `curl -i https://<domain>/mcp` returns `401`.
5. Read the key back when you configure clients: `railway variables --kv | grep MCP_API_KEY`.

With the GitHub-connected (dashboard) setup, Railway redeploys on each push to `main`, including the daily skill update below. `railway up` deploys only when you run it.

Do not set a Railway healthcheck path: every route, including `/mcp`, returns `401` without a token.

### Client config

Claude Code (`.mcp.json` in a project, or `~/.claude.json`):

```json
{
  "mcpServers": {
    "skills": {
      "type": "http",
      "url": "https://<domain>/mcp",
      "headers": { "Authorization": "Bearer ${SKILLS_MCP_API_KEY}" }
    }
  }
}
```

Or: `claude mcp add --transport http skills https://<domain>/mcp --header "Authorization: Bearer $SKILLS_MCP_API_KEY"`

Cursor (`~/.cursor/mcp.json` or `.cursor/mcp.json`):

```json
{
  "mcpServers": {
    "skills": {
      "url": "https://<domain>/mcp",
      "headers": { "Authorization": "Bearer ${env:SKILLS_MCP_API_KEY}" }
    }
  }
}
```

Keep the key in an environment variable (`SKILLS_MCP_API_KEY`), not in a
committed file.

### Spec deviations

- **Auth:** a Starlette ASGI middleware (`BearerAuthMiddleware`) passed through `mcp.run(transport="http", middleware=[...])`, not a FastMCP `TokenVerifier`. It guards every HTTP route, compares with `hmac.compare_digest`, and returns `401` with `WWW-Authenticate: Bearer`.
- **Resource templates:** ids contain `/`, so the templates are `skill://{skill_id*}` and `skill://{skill_id*}/{relative_path*}`. Both resolve by the longest matching skill id, so `skill://automations/heartbeat/SKILL.md` gives the same result from either template.
- **`list_skills`:** returns `files` (supporting file paths) plus an optional `metadata` key with extra frontmatter.
- **`update_skills.sh`:** adds `--init` to the submodule update, and a failed update is a warning (exit 0), so the daily job does not fail on upstream problems.
- **FastMCP version:** `requirements.txt` keeps `fastmcp>=2.0`, but tests ran on FastMCP 4.2.6. `transport="http"`, `run(middleware=...)` and `{x*}` templates need a newer FastMCP than 2.0.

### Automatic skill updates

`update_skills.sh` pulls upstream skill changes and exits 0 when there is
nothing to do:

- `git submodule update --init --remote --merge` if `.gitmodules` exists.
- `npx skills update --project --yes` inside `skills/` if `skills/skills-lock.json` (the [skills.sh](https://skills.sh) lockfile) exists.

`.github/workflows/update-skills.yml` runs it daily at 06:00 UTC and on manual
dispatch, then commits and pushes to `main` only if the working tree changed.
