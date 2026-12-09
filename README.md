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
`skills/list` or `list_skills` (or `catalog.ts.yaml`) for the full list.

## Central Skills MCP server

The TypeScript server in `src/` serves every skill in `skills/` to any MCP
client over Streamable HTTP at `/mcp`. It returns file text and never runs
skill scripts. `list_skills`, `load_skill` and `read_skill_file` are the read
operations. `create_skill`, `update_skill` and `delete_skill` open a review
pull request; they do not write to `main` or to the server disk. Production
runs `node dist/main.js`.

Public URL: **<https://skills.inhouse.works/mcp>**

### Upload a skill

The **Add skills** page has an **Upload** tab (`#add`). It mirrors the local install of
[Skills Manager](https://github.com/xingkongliang/skills-manager) (`src-tauri/src/core/installer.rs`):
use the single upload control: drag and drop onto it, or click it and choose **File** or **Folder** from the menu. It takes a `.zip` or `.skill` archive, a skill folder, or a single `.md` file (frontmatter with `name` and `description`; it is stored as `SKILL.md`, with the id taken from the name). The server reads it, shows a preview (SKILL.md, files,
scripts) and opens a pull request. Nothing is published until the PR is merged.

- One skill per upload, with a `SKILL.md` (or `skill.md`, stored as `SKILL.md`) within 4 folder levels. Frontmatter needs `name` and `description`.
- Limits: 200 files, 5 MiB per skill, 10 MiB request. Absolute and `..` paths, `.git`, `__MACOSX`, `.DS_Store`, `node_modules` and symlinks are dropped. Encrypted and zip64 archives are refused.
- Add only. An existing id or an existing `skills/<id>/` folder is refused (409). The PR edits `catalog.ts.yaml` in place, and the server checks that every old entry is still there before opening it. `skill-sources.json` is untouched, so the skill is local-only.
- Uploaded files are parsed and stored as bytes. They are never run. Scripts are listed in the PR for review.
- API: `POST /api/upload/preview` and `POST /api/upload/pr` (JSON `{name, archive: base64}` (also accepted for a `.md` name), or `{name, files: [{path, content: base64}]}`, plus `id`, `category`, `tags` on `/pr`). `/pr` needs the same Access identity or Bearer key as the other write endpoints.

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

### Catalog: `catalog.ts.yaml`

`catalog.ts.yaml` is the catalog production serves. Keys are folder ids under
`skills/`; every folder needs exactly one entry.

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
or `read_skill_file`. Nothing is excluded right now.

The server exits at startup if `catalog.ts.yaml` is invalid, or if any
`skills/` folder with a `SKILL.md` has no entry (`incomplete catalog`). A
catalog cut down to a few lines therefore fails the deploy instead of serving a
fraction of the library (PR #41). `ALLOW_UNCATALOGED=true` downgrades that to a
`WARN`; do not set it in production.

Safeguards, all on the real `catalog.ts.yaml` and `skills/`:

| Where | Check |
|---|---|
| CI, every push and PR | `npm run check:catalog`: schema, every entry has its folder, every folder has an entry |
| CI, pull requests | `npm run check:catalog -- --base origin/main`: fails on an entry deleted while `skills/<id>` still exists. Retire a skill by deleting folder and entry together |
| `npm test` | `test/safeguards.test.ts` reproduces #41 (one-entry catalog) against parity, deletion and startup checks |
| Startup | `incomplete catalog` refusal above |
| After deploy | `postdeploy-smoke` workflow / `npm run smoke`: lists skills on the live `/mcp` and requires every non-excluded catalog entry. Login HTML, a wrong key, an empty list or a missing skill fails |

`npm run smoke -- [url]` needs `MCP_API_KEY` (and `CF_ACCESS_CLIENT_ID` /
`CF_ACCESS_CLIENT_SECRET` if the URL is behind Cloudflare Access). The workflow
reads those as repo secrets and runs on a successful `deployment_status` or by
hand. It does not weaken auth: the key is always sent.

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
2. Add `<id>: {category: ..., tags: [...]}` to `catalog.ts.yaml`. If the frontmatter name is not a valid spec name, add `name:`. Do not edit upstream skill files.
3. Add the line to the file; never regenerate or overwrite it. The diff should be about +1 line.
4. Run `npm test` and `npm run check:catalog`.

New skills need a catalog entry. CI fails until they have one. The daily update
job does not add skills and does not edit `catalog.ts.yaml`.

### Managing skills from the UI

The web UI has an **Add skills** view (sidebar). It never writes to `main` and never writes to the server disk: it opens a pull request on `robertsinke/skills` for review, and merging deploys as usual.

1. **From GitHub:** paste `owner/repo`, a `github.com` URL, a `.git` URL, or a `/tree/<branch>/<folder>` URL and click "Fetch and preview". Every folder with a `SKILL.md` is listed with its description, `SKILL.md`, file list and a warning for scripts. **skills.sh:** search the market, then "Preview" a GitHub-hosted result to land in the same list (non-GitHub results only link to skills.sh).
2. Select skills, edit the id, category and tags, and click "Open pull request". The server re-fetches the files at the previewed commit SHA (client content is never trusted), commits `skills/<id>/...` plus an entry in `catalog.ts.yaml` to a new branch `add-skill/...`, and returns the PR link.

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
`resources` capability, served by `SkillCatalog` from
`@modelcontextprotocol/server`.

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
`WARN` and stay available through method B. The catalog serves 124 skills.
`skills/list` and `list_skills` both show 124.

### Access method B: compatibility tools and legacy resources

| Tool | Returns |
|---|---|
| `list_skills()` | Read. `[{id, name, category, tags, uri, description, files, metadata?}]` - `files` are relative to the skill folder |
| `load_skill(skill_id)` | Read. full `SKILL.md` |
| `read_skill_file(skill_id, relative_path)` | Read. text of one file in the skill folder |
| `create_skill(skill_md, category, files?, id?, tags?)` | Opens a review pull request that adds the skill. Returns the pull request URL |
| `update_skill(skill_id, skill_md?, files?, remove_files?, category?, tags?)` | Opens a review pull request that replaces SKILL.md, writes or removes files, and can change category and tags. Returns the pull request URL |
| `delete_skill(skill_id, confirm)` | Opens a review pull request that removes the skill folder, its catalog entry and its `skill-sources.json` entry. `confirm` must match the skill id. Returns the pull request URL |

| Resource template | Mirrors |
|---|---|
| `skill://{ref}` e.g. `skill://fix-your-skills` or `skill://agents/fix-your-skills` | `load_skill` |
| `skill://{ref}/{relative_path}` e.g. `skill://fix-your-skills/reference/method.md` | `read_skill_file` |

`description` comes from the `SKILL.md` YAML frontmatter
unless `catalog.ts.yaml` overrides it; other frontmatter keys are returned as
`metadata`. A `description` override applies to `list_skills` only.

Every path is checked with `Path.resolve()` + `is_relative_to()` before any
read. A `skill_id` must be a served name from the catalog (excluded skills never
resolve); a `relative_path` must resolve to a file inside that skill folder.
Anything else (`../package.json`, `../../.env`, absolute paths) is an error.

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
npm ci
MCP_API_KEY=$(openssl rand -hex 32) npm run dev   # 0.0.0.0:${PORT:-8000}/mcp
```

The server exits at startup if `MCP_API_KEY` is missing or empty. Locally there
is no Cloudflare layer: only the Bearer key. Every `/mcp` request needs
`Authorization: Bearer $MCP_API_KEY`; otherwise the response is `401`.

```sh
npm test
```

### Deploy

Railway service `skills-mcp-ts` builds `Dockerfile` and redeploys on each push
to `main`. The daily update job opens pull requests and does not push to `main`. The image is Node 22 and
starts `node dist/main.js`. It serves `catalog.ts.yaml`. `MCP_API_KEY` and
`TYPESAFE_API_KEY` are Railway variables; Railway sets `PORT`. Public traffic
reaches it only through `https://skills.inhouse.works` behind Cloudflare Access.

Do not set a Railway healthcheck path: `/mcp` returns `401` without a token.
The UI at `/` does not require the MCP API key.

### Spec deviations

- **Auth:** `src/auth.ts` checks `Authorization: Bearer <key>` on `/mcp` with a constant-time compare and returns `401` with `WWW-Authenticate: Bearer`. The browse UI and its read APIs do not require that key.
- **Catalog:** `catalog.ts.yaml` renames upstream skills at serve time (`name:`) instead of editing them (see Catalog).
- **Skills provider:** `SkillCatalog` from `@modelcontextprotocol/server` loads skills at `<category>/<name>` paths. A folder that fails the spec is left out of the extension with a startup `WARN` and stays available through method B.
- **Legacy file URIs:** for skills in the extension, `skill://<id>/<file>` now resolves to the extension's concrete resource (it wins over the legacy template). Content is the same, but a file whose mime type is not `text/*` (e.g. `.sh`, `.json`) comes back as a base64 `blob`, not `text`. `read_skill_file` still returns text.
- **Resource templates:** refs may contain `/` (`category/name`), so the templates are `skill://{skill_id*}` and `skill://{skill_id*}/{relative_path*}`. Both resolve by the longest matching ref (served name, `category/name` or folder id).
- **`list_skills`:** returns `files` (supporting file paths) plus an optional `metadata` key with extra frontmatter.

### Automatic skill updates

The daily job does not push to `main`. `.github/workflows/update-skills.yml` runs at 06:00 UTC and opens pull requests on branches named `skills-update/<unit>-<shortsha>`. A human merges them. There is no auto-merge. The script refuses to write the base branch.

Packs stay on one commit. One pull request updates every member: `ce-*` and `lfg`, `kw_*`, `ponytail*`, and the Monologue toolkit skills (`clean-transcript`, `customer-call-to-product-work`, `monologue-notes`, `morning-note-to-work-session`, `topic-synthesis`, `voice-inbox`, `weekly-work-update`). Every other skill is its own pull request. The job opens a pull request only when a recorded pin is not the upstream commit and the upstream files changed. A skill with `sha: null` is unpinned. The job does not replace those files. If the local files already match upstream, the job only writes the pin. At most 5 new `skills-update/` pull requests are opened per 7 days. A unit that already has an open pull request is skipped (`skills-update/<unit>-` branch prefix, or a title `Update skill: <id>` / `Update skills: <unit>`).

Manual dispatch is a dry run by default. A scheduled run is not.

```sh
npm run update-skills -- --dry-run
```

`DRY_RUN=1` does the same thing.

One-time token: store a fine-grained PAT as the Actions secret `SKILLS_UPDATE_TOKEN`. Give it Contents (read and write) and Pull requests (read and write) on `robertsinke/skills` only. The workflow uses that secret when it is set, and `github.token` otherwise. A pull request opened with `github.token` does not start other workflows, so CI and SkillSpector do not run on it until someone pushes a new commit or the PAT is in place. Do not commit the token.

### Skill digest

`scripts/skill-digest` prints stale pins, unpinned skills, open update pull requests, and recent SkillSpector `[HIGH]` / `[CRITICAL]` lines. It reads `skill-sources.json` from GitHub through `gh`, so it works from any directory. It does not need `npm install`.

From the Mac:

```sh
~/.local/share/robert-skills/scripts/skill-digest
```

Or from a clone of this repo:

```sh
scripts/skill-digest
scripts/skill-digest --repo robertsinke/skills
scripts/skill-digest --json
```

`gh` must already be authenticated. The command exits 0 unless `gh` itself fails. On a GitHub rate limit it prints that and exits 0.
