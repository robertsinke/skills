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
`skills/list` or `list_skills` (or `catalog.yaml`) for the full list.

## Central Skills MCP server

`server.py` serves every skill in `skills/` to any MCP client over Streamable
HTTP at `/mcp`. Read-only: it returns file text and never runs skill scripts.

Public URL: **<https://skills.inhouse.works/mcp>**

### Browse and auth

The read-only UI will be at <https://skills.inhouse.works/> behind Cloudflare Access. Its page and read-only APIs do not require the MCP API key. The Node server does not verify Access credentials, so keep it behind Access and restrict direct access to the origin.

For a local preview, run `npm ci`, then `MCP_API_KEY=local-preview npm run dev` and open <http://localhost:8000/>.

Requests to `/mcp` need both:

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

### Catalog: `catalog.yaml`

`catalog.yaml` is the only place that says how a skill is served. Keys are
folder ids under `skills/`; every folder needs exactly one entry.

```yaml
version: 1
categories: [product, engineering, shipping, design, knowledge, communication, operations, agents, modes]
skills:
  ce-debug: {category: engineering, tags: [pack:ce, debugging]}
  kw_brainstorm: {category: knowledge, tags: [pack:kw], name: kw-brainstorm}
  search-skills: {category: agents, tags: [skills], exclude: true, exclude_reason: local hook only}
```

| Field | Meaning |
|---|---|
| `category` | one of the nine categories: `product`, `engineering`, `shipping`, `design`, `knowledge`, `communication`, `operations`, `agents`, `modes` |
| `tags` | free-form labels, returned by `list_skills` (`pack:<name>` = upstream pack, `requires:<x>` = needs a tool or app, `user-invoked`, `personal`) |
| `name` | served name, when the folder/frontmatter name is not a valid spec name (`^[a-z0-9]+(-[a-z0-9]+)*$`, max 64) |
| `description` | overrides the frontmatter description in `list_skills` |
| `exclude` | `true` = not served at all; the folder stays in the repo. `exclude_reason` says why |

Excluded skills are not listed and do not resolve by any URI form, `load_skill`
or `read_skill_file`. Currently excluded: `search-skills` (local hook only),
`grill-with-docs` (replaced by `domain-model`), and the personal set `today`,
`tomorrow`, `complete-task`, `wait-what`, `i-have-adhd`.

The server exits at startup if `catalog.yaml` is invalid. A folder without an
entry is not served (`WARN` at startup); the test suite fails on it.

### Skill ids and URIs

A skill id is its served name, e.g. `ce-debug`. Each skill has these URIs:

| URI | Use |
|---|---|
| `skill://<category>/<name>/SKILL.md` | official; listed by `skills/list`. Supporting files: `skill://<category>/<name>/<path>` |
| `skill://<name>` (and `skill://<name>/<path>`) | flat fallback, e.g. `skill://ce-debug` |
| `skill://<folder-id>` | old folder id, e.g. `skill://kw_plan` (same skill as `kw-plan`) |

The six `kw_*` skills come from an upstream every.to plugin and stay
byte-identical to upstream (folders `kw_brainstorm`, ..., frontmatter name
`kw:brainstorm`, ...), because their names are not valid spec names. The
catalog serves them as `kw-brainstorm`, `kw-compound`, `kw-confidence`,
`kw-plan`, `kw-review`, `kw-work`. The official extension rewrites the
frontmatter `name` in memory (digests describe the served bytes). Tools and
templates return the upstream file unchanged and accept both names.

### Add a skill

1. Put the folder in `skills/<id>/` with a `SKILL.md`.
2. Add `<id>: {category: ..., tags: [...]}` to `catalog.yaml`. If the frontmatter name is not a valid spec name, add `name:`. Do not edit upstream skill files.
3. Run `python -m pytest`. CI runs the same on every push and PR.

The daily update job can add new upstream folders. CI fails until they have a
catalog entry.

### Managing skills from the UI

The web UI has an **Add skills** view (sidebar). It never writes to `main` and never writes to the server disk: it opens a pull request on `robertsinke/skills` for review, and merging deploys as usual.

1. **From GitHub:** paste `owner/repo`, a `github.com` URL, a `.git` URL, or a `/tree/<branch>/<folder>` URL and click "Fetch and preview". Every folder with a `SKILL.md` is listed with its description, `SKILL.md`, file list and a warning for scripts. **skills.sh:** search the market, then "Preview" a GitHub-hosted result to land in the same list (non-GitHub results only link to skills.sh).
2. Select skills, edit the id, category and tags, and click "Open pull request". The server re-fetches the files at the previewed commit SHA (client content is never trusted), commits `skills/<id>/...` plus entries in `catalog.ts.yaml` and `catalog.yaml` to a new branch `add-skill/...`, and returns the PR link.

Select a skill in the list to manage it. If a source is recorded, **Check for updates** compares the recorded upstream commit with its current ref and shows file diffs and local changes. **Open update PR** replaces the skill files at the selected commit and warns about local changes. **Edit** changes SKILL.md, category or tags. **Remove** requires typing the skill id. Each action opens a pull request; review it before merging.

Imports record the repository, path, ref, commit and import time in the sorted root file `skill-sources.json`. Existing skills without an entry are local-only. The server updates the sidecar in the same PR as imports, updates and removals. Catalog edits preserve surrounding text and refuse entries they cannot safely edit. Binary files and large text files do not get a diff.

Limits: 200 files and 5 MiB per skill, at most 20 skills per PR. Ids must match `^[a-z0-9][a-z0-9-]{0,63}$` and not exist yet.

| Env var | Purpose |
| --- | --- |
| `SKILLS_GITHUB_TOKEN` | Required to open PRs (also used for reads, to raise the rate limit). A fine-grained PAT or GitHub App token with Contents read/write and Pull requests read/write on `robertsinke/skills` only. Without it, search and preview work and adding is disabled. |
| `SKILLS_GITHUB_REPO` | Optional target repo, default `robertsinke/skills`. |
| `SKILLS_GITHUB_BASE` | Optional base branch, default `main`. |

Endpoints: `GET /api/skillssh/search`, `POST /api/github/preview`, `GET /api/github/status` (reads, no app auth) and `GET /api/skills/:id/source`, `POST /api/github/updates/check` (reads). Writes are `POST /api/github/pr`, `POST /api/github/updates/pr`, `POST /api/github/edit/pr`, and `POST /api/github/remove/pr`. Each write endpoint accepts a request with a non-empty `Cf-Access-Authenticated-User-Email` header or a valid `Authorization: Bearer <MCP_API_KEY>`. It trusts that header, so the origin must stay reachable only through Cloudflare Access (which sets it); never expose the origin directly.

### Access method A: official MCP Skills extension

The server declares the `io.modelcontextprotocol/skills` extension
([SEP-2640](https://modelcontextprotocol.io/extensions/skills/overview)) and the
`resources` capability, served by FastMCP's `SkillCatalogProvider`
([docs](https://gofastmcp.com/docs/servers/skills)).

| Request | Returns |
|---|---|
| `skills/list` | one entry per skill: `uri` (`skill://<category>/<name>/SKILL.md`), `frontmatter`, and `resources` - every file with `uri`, `digest` (`sha256:...`) and `size` in bytes |
| `skills/get` `{uri: "skill://<category>/<name>/SKILL.md"}` | the same entry for one skill |
| `resources/read` `skill://<category>/<name>/SKILL.md` | the SKILL.md |
| `resources/read` `skill://<category>/<name>/<file>` | a supporting file, e.g. `skill://agents/fix-your-skills/reference/method.md` |

FastMCP client:

```python
from fastmcp import Client
from fastmcp.skills import SkillsClientExtension

async with Client(transport, extensions=[SkillsClientExtension()]) as c:
    skills = await c.list_skills()
    plan = await c.get_skill("skill://knowledge/kw-plan/SKILL.md")
    text = await c.read_resource("skill://knowledge/kw-plan/SKILL.md")
```

Skills that fail the spec are left out of the extension with a startup
`WARN` and stay available through method B. Today that is only `archify`
(18 MiB; the spec limit is 16 MiB per skill), so `skills/list` shows 100 skills
and `list_skills` shows 101.

### Access method B: compatibility tools and legacy resources

| Tool | Returns |
|---|---|
| `list_skills()` | `[{id, name, category, tags, uri, description, files, metadata?}]` - `files` are relative to the skill folder |
| `load_skill(skill_id)` | full `SKILL.md` |
| `read_skill_file(skill_id, relative_path)` | text of one file in the skill folder |

| Resource template | Mirrors |
|---|---|
| `skill://{ref}` e.g. `skill://fix-your-skills` or `skill://agents/fix-your-skills` | `load_skill` |
| `skill://{ref}/{relative_path}` e.g. `skill://fix-your-skills/reference/method.md` | `read_skill_file` |

`description` comes from the `SKILL.md` YAML frontmatter (`yaml.safe_load`)
unless `catalog.yaml` overrides it; other frontmatter keys are returned as
`metadata`. A `description` override applies to `list_skills` only.

Every path is checked with `Path.resolve()` + `is_relative_to()` before any
read. A `skill_id` must be a served name from the catalog (excluded skills never
resolve); a `relative_path` must resolve to a file inside that skill folder.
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
Tests (in process, no server needed; cover the catalog, URI forms,
exclusions, digests/sizes, path traversal and the 401):

```sh
.venv/bin/pip install -r requirements-dev.txt && .venv/bin/python -m pytest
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
- **Catalog:** `catalog.yaml` renames upstream skills at serve time (`name:`) instead of editing them (see Catalog).
- **Skills provider:** `SkillCatalogProvider` fed by `load_spec_skills()` in `server.py` at `<category>/<name>` paths, not `SkillsDirectoryProvider`. The directory provider refuses to start when any folder fails the spec; this loader skips such a folder with a `WARN` and keeps it in method B.
- **Legacy file URIs:** for skills in the extension, `skill://<id>/<file>` now resolves to the extension's concrete resource (it wins over the legacy template). Content is the same, but a file whose mime type is not `text/*` (e.g. `.sh`, `.json`) comes back as a base64 `blob`, not `text`. `read_skill_file` still returns text.
- **Resource templates:** refs may contain `/` (`category/name`), so the templates are `skill://{skill_id*}` and `skill://{skill_id*}/{relative_path*}`. Both resolve by the longest matching ref (served name, `category/name` or folder id).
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
