# skills

Personal agent skills library, plus a read-only MCP server that serves it.

`skills/` holds the full library, copied from the local skills-manager
collection (`~/.skills-manager/skills`). Each folder `skills/<id>/` contains a
`SKILL.md` and its supporting files (`scripts/`, `references/`, ...). The local
skills-manager collection remains the working copy; this repo is a published
snapshot.

## Install

```sh
git clone https://github.com/robertsinke/skills.git ~/.local/share/robert-skills
~/.local/share/robert-skills/scripts/link-skills.sh
```

`git pull` in that clone keeps every installed skill up to date - each one is a
symlink into this repo, not a copy.

## Skills

### fix-your-skills (`skills/fix-your-skills`)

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
`skills/fix-your-skills/reference/method.md`.

All other skills live in `skills/<id>/SKILL.md`; use the MCP server's
`skills/list` or `list_skills` (or browse the folder) for the full list.

## Central Skills MCP server

`server.py` serves every skill in `skills/` to any MCP client over Streamable
HTTP at `/mcp`. Read-only: it returns file text and never runs skill scripts.

Public URL: **<https://skills.inhouse.works/mcp>**

### Auth: two layers

Every request needs both:

1. **Cloudflare Access** service token headers: `CF-Access-Client-Id` and
   `CF-Access-Client-Secret`. Without them Cloudflare answers (403 or a
   redirect to the Access login) before the request reaches the server.
2. **Bearer key**: `Authorization: Bearer <MCP_API_KEY>`. Without it the server
   answers `401`.

On Robert's Mac the values live outside the repo (never commit them):

| File | Contents |
|---|---|
| `~/.config/skills-mcp/cf_access` | two lines: line 1 `CF-Access-Client-Id` (ends in `.access`), line 2 `CF-Access-Client-Secret` |
| `~/.config/skills-mcp/api_key` | the `MCP_API_KEY` Bearer key |

Export them as environment variables for client configs:

```sh
export SKILLS_CF_ACCESS_CLIENT_ID="$(sed -n 1p ~/.config/skills-mcp/cf_access)"
export SKILLS_CF_ACCESS_CLIENT_SECRET="$(sed -n 2p ~/.config/skills-mcp/cf_access)"
export SKILLS_MCP_API_KEY="$(cat ~/.config/skills-mcp/api_key)"
```

Check (expect `200`; drop a header to see `403`/`401`):

```sh
curl -s -o /dev/null -w '%{http_code}\n' -X POST https://skills.inhouse.works/mcp \
  -H "CF-Access-Client-Id: $SKILLS_CF_ACCESS_CLIENT_ID" \
  -H "CF-Access-Client-Secret: $SKILLS_CF_ACCESS_CLIENT_SECRET" \
  -H "Authorization: Bearer $SKILLS_MCP_API_KEY" \
  -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"curl","version":"0"}}}'
```

### Skill ids

A skill id is the skill folder path relative to `skills/`, POSIX style. The
layout is flat, so ids are folder names, e.g. `fix-your-skills`, `ce-plan`.

The six `kw_*` skills come from an upstream every.to plugin and stay
byte-identical to upstream (folders `kw_brainstorm`, ..., frontmatter name
`kw:brainstorm`, ...), because their names are not URI-safe. `skill_uri_map.json`
maps URI-safe ids to those folders at serve time:

| URI-safe id (official `skill://` URI) | Folder |
|---|---|
| `kw-brainstorm` -> `skill://kw-brainstorm/SKILL.md` | `skills/kw_brainstorm` |
| `kw-compound`, `kw-confidence`, `kw-plan`, `kw-review`, `kw-work` | `skills/kw_compound`, ... |

The official extension serves them under the URI-safe id, with the SKILL.md
frontmatter `name` rewritten in memory (digests describe the served bytes). The
compatibility tools and legacy resources accept both forms (`kw-plan` and
`kw_plan`) and return the upstream file unchanged. Add a skill with a
non-URI-safe name by adding a line to `skill_uri_map.json`.

### Access method A: official MCP Skills extension

The server declares the `io.modelcontextprotocol/skills` extension
([SEP-2640](https://modelcontextprotocol.io/extensions/skills/overview)) and the
`resources` capability, served by FastMCP's `SkillCatalogProvider`
([docs](https://gofastmcp.com/docs/servers/skills)).

| Request | Returns |
|---|---|
| `skills/list` | one entry per skill: `uri` (`skill://<id>/SKILL.md`), `frontmatter`, and `resources` - every file with `uri`, `digest` (`sha256:...`) and `size` in bytes |
| `skills/get` `{uri: "skill://<id>/SKILL.md"}` | the same entry for one skill |
| `resources/read` `skill://<id>/SKILL.md` | the SKILL.md |
| `resources/read` `skill://<id>/<file>` | a supporting file, e.g. `skill://fix-your-skills/reference/method.md` |

FastMCP client:

```python
from fastmcp import Client
from fastmcp.skills import SkillsClientExtension

async with Client(transport, extensions=[SkillsClientExtension()]) as c:
    skills = await c.list_skills()
    plan = await c.get_skill("skill://kw-plan/SKILL.md")
    text = await c.read_resource("skill://kw-plan/SKILL.md")
```

Skills that fail the spec are left out of the extension with a startup
`WARN` and stay available through method B. Today that is only `archify`
(18 MiB; the spec limit is 16 MiB per skill).

### Access method B: compatibility tools and legacy resources

| Tool | Returns |
|---|---|
| `list_skills()` | `[{id, name, description, files, metadata?}]` - `files` are relative to the skill folder |
| `load_skill(skill_id)` | full `SKILL.md` |
| `read_skill_file(skill_id, relative_path)` | text of one file in the skill folder |

| Resource template | Mirrors |
|---|---|
| `skill://{skill_id}` e.g. `skill://fix-your-skills` | `load_skill` |
| `skill://{skill_id}/{relative_path}` e.g. `skill://fix-your-skills/reference/method.md` | `read_skill_file` |

`name` and `description` come from the `SKILL.md` YAML frontmatter
(`yaml.safe_load`); other frontmatter keys are returned as `metadata`.

Every path is checked with `Path.resolve()` + `is_relative_to()` before any
read. A `skill_id` must resolve to a folder inside `skills/` that has
`SKILL.md`; a `relative_path` must resolve to a file inside that skill folder.
Anything else (`../server.py`, `../../.env`, absolute paths) is an error.

### Client config

Claude Code (`.mcp.json` in a project, or `~/.claude.json`):

```json
{
  "mcpServers": {
    "skills": {
      "type": "http",
      "url": "https://skills.inhouse.works/mcp",
      "headers": {
        "CF-Access-Client-Id": "${SKILLS_CF_ACCESS_CLIENT_ID}",
        "CF-Access-Client-Secret": "${SKILLS_CF_ACCESS_CLIENT_SECRET}",
        "Authorization": "Bearer ${SKILLS_MCP_API_KEY}"
      }
    }
  }
}
```

Or:

```sh
claude mcp add --transport http skills https://skills.inhouse.works/mcp \
  --header "CF-Access-Client-Id: $SKILLS_CF_ACCESS_CLIENT_ID" \
  --header "CF-Access-Client-Secret: $SKILLS_CF_ACCESS_CLIENT_SECRET" \
  --header "Authorization: Bearer $SKILLS_MCP_API_KEY"
```

(The CLI form writes the expanded values into `~/.claude.json`; the JSON form
keeps only variable references.)

Cursor (`~/.cursor/mcp.json` or `.cursor/mcp.json`):

```json
{
  "mcpServers": {
    "skills": {
      "url": "https://skills.inhouse.works/mcp",
      "headers": {
        "CF-Access-Client-Id": "${env:SKILLS_CF_ACCESS_CLIENT_ID}",
        "CF-Access-Client-Secret": "${env:SKILLS_CF_ACCESS_CLIENT_SECRET}",
        "Authorization": "Bearer ${env:SKILLS_MCP_API_KEY}"
      }
    }
  }
}
```

Keep the values in environment variables, not in a committed file.

### Run locally

```sh
python3 -m venv .venv && .venv/bin/pip install -r requirements.txt
MCP_API_KEY=$(openssl rand -hex 32) .venv/bin/python server.py   # 0.0.0.0:${PORT:-8000}/mcp
```

The server exits at startup if `MCP_API_KEY` is missing or empty. Locally there
is no Cloudflare layer: only the Bearer key. Every HTTP request needs
`Authorization: Bearer $MCP_API_KEY`; otherwise the response is `401`.
Acceptance tests (server must be running; covers auth, both access methods,
digests/sizes, and path traversal):

```sh
MCP_API_KEY=test-key .venv/bin/python tests/acceptance.py [http://127.0.0.1:8000/mcp]
```

### Deploy

Railway builds the `Dockerfile` and redeploys on each push to `main`
(including the daily skill update below). `MCP_API_KEY` is a Railway variable;
Railway sets `PORT`. Public traffic reaches it only through
`https://skills.inhouse.works` behind Cloudflare Access.

Do not set a Railway healthcheck path: every route, including `/mcp`, returns
`401` without a token.

### Spec deviations

- **Auth:** a Starlette ASGI middleware (`BearerAuthMiddleware`) passed through `mcp.run(transport="http", middleware=[...])`, not a FastMCP `TokenVerifier`. It guards every HTTP route, compares with `hmac.compare_digest`, and returns `401` with `WWW-Authenticate: Bearer`.
- **URI map:** `skill_uri_map.json` renames upstream skills at serve time instead of editing them (see Skill ids).
- **Skills provider:** `SkillCatalogProvider` fed by `load_spec_skills()` in `server.py`, not `SkillsDirectoryProvider`. The directory provider refuses to start when any folder fails the spec; this loader skips such a folder with a `WARN` and keeps it in method B.
- **Legacy file URIs:** for skills in the extension, `skill://<id>/<file>` now resolves to the extension's concrete resource (it wins over the legacy template). Content is the same, but a file whose mime type is not `text/*` (e.g. `.sh`, `.json`) comes back as a base64 `blob`, not `text`. `read_skill_file` still returns text.
- **Resource templates:** ids may contain `/` (nested folders are supported), so the templates are `skill://{skill_id*}` and `skill://{skill_id*}/{relative_path*}`. Both resolve by the longest matching skill id.
- **`list_skills`:** returns `files` (supporting file paths) plus an optional `metadata` key with extra frontmatter.
- **`update_skills.sh`:** adds `--init` to the submodule update, and a failed update is a warning (exit 0), so the daily job does not fail on upstream problems.
- **FastMCP version:** `requirements.txt` pins `fastmcp>=4.2` (tested on 4.2.6), needed for the Skills extension, `run(middleware=...)` and `{x*}` templates.

### Automatic skill updates

`update_skills.sh` pulls upstream skill changes and exits 0 when there is
nothing to do:

- `git submodule update --init --remote --merge` if `.gitmodules` exists.
- `npx skills update --project --yes` inside `skills/` if `skills/skills-lock.json` (the [skills.sh](https://skills.sh) lockfile) exists.

`.github/workflows/update-skills.yml` runs it daily at 06:00 UTC and on manual
dispatch, then commits and pushes to `main` only if the working tree changed.
