# skills

Agent skills library for Inhouse, and the MCP server that serves it.

This repository is the source of truth. Skills are added, edited, removed and updated through the website or a pull request. Merging to `main` deploys to production. Skills Manager (`~/.skills-manager`) is retired; see `docs/skills-manager-retirement.md`.

`skills/<id>/` holds one skill: `SKILL.md` plus any supporting files. `catalog.ts.yaml` says how each skill is served. `skill-sources.json` records where an imported skill came from.

## Install locally

```sh
git clone https://github.com/robertsinke/skills.git
./scripts/link-skills.sh
```

The script writes one command stub per served skill into `~/.claude/skills`, `~/.codex/skills`, `~/.cursor/skills`, and `~/.agents/skills`. Each stub is a menu entry, not a copy of the skill. `disable-model-invocation: true` (and Codex `allow_implicit_invocation: false`) keeps the name and description out of the model context until that command is invoked. Invoking it tells the agent to load the procedure from the MCP with `load_skill`. A path that already exists and is not one of these stubs is left alone.

By default the script reads `list_skills` from `https://skills.inhouse.works/mcp`, using `~/.config/skills-mcp` (or `MCP_API_KEY`, `CF_ACCESS_CLIENT_ID`, and `CF_ACCESS_CLIENT_SECRET`). It rewrites a stub only when that skill's menu entry changed, and it removes stubs for skills the server no longer serves. An empty list or a failed request leaves the previous menu in place. `./scripts/link-skills.sh --local` uses this clone instead of the live server.

A session-start hook, `inhouse-skill-commands`, runs that refresh when Claude Code, Codex, Cursor, pi, or Antigravity starts a session. Claude Code also rescans skills before the first prompt. Pi and Antigravity read the stubs from `~/.agents/skills`. There is no background job. `./scripts/link-skills.sh --quiet` is what the hook runs.

## Add a skill

Three ways. All of them end in a pull request. Nothing is published until that pull request is merged. The server does not write the skill onto its own disk.

1. **Website, from GitHub or skills.sh.** Open <https://skills.inhouse.works/#add>. Paste `owner/repo`, a github.com URL, a `.git` URL, or a `/tree/<branch>/<folder>` URL, then "Fetch and preview". For skills.sh, search, then "Preview" a GitHub-hosted result (other results only link out to skills.sh). Choose skills, edit the id, category and tags, and "Open pull request". The server fetches the files again at the previewed commit. The branch is `add-skill/...`.
2. **Website, upload.** The same page takes a `.zip` or `.skill` archive, a skill folder, or a single `.md` file. A lone `.md` file needs frontmatter `name` and `description` and is stored as `SKILL.md`. The server shows a preview, then opens a pull request. Uploaded bytes are stored, not run.
3. **Pull request.** Add `skills/<id>/SKILL.md`, add `<id>: {category: ..., tags: [...]}` to `catalog.ts.yaml` in place (do not regenerate the file), and run `npm test` and `npm run check:catalog`.

Limits for an import or upload: 200 files and 5 MiB per skill, at most 20 skills in one GitHub import. An upload body may be 10 MiB. Ids match `^[a-z0-9][a-z0-9-]{0,63}$` and must not already exist. Absolute paths, `..`, `.git`, `__MACOSX`, `.DS_Store`, `node_modules` and symlinks are dropped. Encrypted and zip64 archives are refused. An upload does not write `skill-sources.json`, so that skill is standalone.

| Endpoint | Role |
| --- | --- |
| `GET /api/skillssh/search` | Search skills.sh |
| `POST /api/github/preview` | Preview a GitHub tree |
| `GET /api/github/status` | Whether the server can open pull requests |
| `POST /api/github/pr` | Open an add pull request |
| `POST /api/upload/preview` | Preview an upload |
| `POST /api/upload/pr` | Open an upload pull request |

Search, preview and status are reads. The two `/pr` routes need a Cloudflare Access email header or `Authorization: Bearer <MCP_API_KEY>`.

## Manage a skill

Select a skill on <https://skills.inhouse.works/>.

- **Check for updates** compares the recorded upstream commit with the current ref and shows diffs. **Open update PR** replaces the skill files at the selected commit. A skill with no `skill-sources.json` entry is standalone and has no upstream check.
- **Edit** changes `SKILL.md`, category or tags.
- **Remove** asks you to type the skill id. The pull request deletes the folder, the catalog entry and the `skill-sources.json` entry.

Each action opens a pull request on a `skills-ui/...` branch.

| Endpoint | Role |
| --- | --- |
| `GET /api/skills/:id/source` | Recorded source, or standalone |
| `GET /api/usage?days=30` | Per-skill MCP load and file-read counts for the last N UTC days (1..365) |
| `POST /api/github/updates/check` | Compare with upstream |
| `POST /api/github/edit/pr` | Open an edit pull request |
| `POST /api/github/updates/pr` | Open an update pull request |
| `POST /api/github/remove/pr` | Open a remove pull request |

The page and its read APIs do not need the MCP API key. Write routes need the Access email header or the Bearer key. The server trusts that header, so the origin must stay reachable only through Cloudflare Access.

| Env var | Purpose |
| --- | --- |
| `SKILLS_GITHUB_TOKEN` | Opens pull requests. Also used for GitHub reads. Contents and pull requests on `robertsinke/skills`. Without it, search and preview still work and adding is disabled. |
| `SKILLS_GITHUB_REPO` | Target repo. Default `robertsinke/skills`. |
| `SKILLS_GITHUB_BASE` | Base branch. Default `main`. |
| `USAGE_DATA_DIR` | Directory for per-day skill usage counts. Default `/data/usage`. Missing or unwritable directories are skipped with one warning. |

## Catalog

`catalog.ts.yaml` is what production serves. Every `skills/<id>/` folder needs one entry, and every entry needs its folder.

```yaml
version: 1
categories: [product, engineering, shipping, design, knowledge, communication, operations, agents, modes]
skills:
  ce-debug: {category: engineering, tags: [pack:ce, debugging]}
  kw_brainstorm: {category: knowledge, tags: [pack:kw], name: kw-brainstorm}
```

| Field | Meaning |
| --- | --- |
| `category` | One of the nine categories above |
| `tags` | Labels returned by `list_skills`. `pack:<name>` is an upstream pack. `requires:<x>` needs a tool or app |
| `name` | Served name when the folder name is not `^[a-z0-9]+(-[a-z0-9]+)*$` (max 64) |
| `description` | Overrides the frontmatter description in `list_skills` only |
| `exclude` | `true` hides the skill from every API. The folder stays in the repo. `exclude_reason` says why |
| `exclude_glob` | Files under the skill that are never served |

Nothing is excluded right now. `npm run check:catalog` prints the entry count. It reported 134 skills when this README was written.

The server exits on startup if the catalog is invalid or a skill folder has no entry. `ALLOW_UNCATALOGED=true` turns that into a warning. Do not set it in production.

| Where | Check |
| --- | --- |
| CI, push and pull request | `npm test` and `npm run check:catalog`. A category-only catalog edit, or a pull request that only removes one skill, skips `npm test` and still runs `npm run check:catalog`. |
| CI, pull requests | `npm run check:catalog -- --base origin/main` fails if an entry was deleted while `skills/<id>` remains |
| Startup | Refuses an incomplete catalog |
| After deploy | `postdeploy-smoke` / `npm run smoke` lists live skills and requires every non-excluded entry |

`npm run smoke -- [url]` needs `MCP_API_KEY`, and `CF_ACCESS_CLIENT_ID` / `CF_ACCESS_CLIENT_SECRET` when the URL is behind Cloudflare Access.

A skill id in the tools is the served name, for example `ce-debug`. The six `kw_*` folders keep their upstream files and are served as `kw-brainstorm`, `kw-compound`, `kw-confidence`, `kw-plan`, `kw-review` and `kw-work`. Tools that read the file return the upstream bytes. The official skills extension rewrites the frontmatter `name` in memory.

| URI | Use |
| --- | --- |
| `skill://<category>/<name>/SKILL.md` | Official. Supporting files use the same prefix plus a relative path |
| `skill://<name>` | Flat fallback |
| `skill://<folder-id>` | Old folder id, for example `skill://kw_plan` |

## MCP server

`src/` serves the library over Streamable HTTP at `/mcp`. It returns file contents and never runs skill scripts. UTF-8 files come back as text. A file that is not UTF-8 comes back as base64. `list_skills`, `load_skill` and `read_skill_file` are the read operations. `create_skill`, `update_skill` and `delete_skill` open a review pull request; they do not write to `main` or to the server disk. Production runs `node dist/main.js`.

Public URL: <https://skills.inhouse.works/mcp>

`/mcp` needs both of these. The website does not.

1. **Cloudflare Access** service token headers `CF-Access-Client-Id` and `CF-Access-Client-Secret`. Without them Cloudflare answers before the request reaches the server.
2. **Bearer key** `Authorization: Bearer <MCP_API_KEY>`. Without it the server answers `401`.

On Robert's Mac the values live outside the repo. Do not commit them.

| File | Contents |
| --- | --- |
| `~/.config/skills-mcp/cf_access` | Line 1 client id (ends in `.access`), line 2 client secret |
| `~/.config/skills-mcp/api_key` | The Bearer key |

```sh
export SKILLS_CF_ACCESS_CLIENT_ID="$(sed -n 1p ~/.config/skills-mcp/cf_access)"
export SKILLS_CF_ACCESS_CLIENT_SECRET="$(sed -n 2p ~/.config/skills-mcp/cf_access)"
export SKILLS_MCP_API_KEY="$(cat ~/.config/skills-mcp/api_key)"
```

### Tools

Call `suggest_skills` first, then load only what it returns.

| Tool | Returns |
| --- | --- |
| `suggest_skills(task, loaded?)` | JSON `{result: [{uri, name, description}]}`; empty `result` when none applies |
| `list_skills()` | `{id, name, category, tags, uri, description, files, metadata?}` |
| `load_skill(skill_id)` | Full `SKILL.md` |
| `read_skill_file(skill_id, relative_path)` | UTF-8 text of one file, or base64 for a file that is not UTF-8 (images, audio, fonts, other binary) |
| `create_skill(skill_md, category, files?, id?, tags?)` | Opens a review pull request that adds the skill. Returns the pull request URL |
| `update_skill(skill_id, skill_md?, files?, remove_files?, category?, tags?)` | Opens a review pull request that replaces SKILL.md, writes or removes files, and can change category and tags. Returns the pull request URL |
| `delete_skill(skill_id, confirm)` | Opens a review pull request that removes the skill folder, its catalog entry and its `skill-sources.json` entry. `confirm` must match the skill id. Returns the pull request URL |

Clients that speak the [skills extension](https://modelcontextprotocol.io/extensions/skills/overview) (`io.modelcontextprotocol/skills`) use `skills/list`, `skills/get` and `resources/read` instead of the three read tools. `suggest_skills` is still there. A skill that fails the spec is left out of the extension with a startup warning and stays available through the tools.

Paths are resolved and checked before any read. A `skill_id` must be a served name. A `relative_path` must stay inside that skill folder.

`suggest_skills` calls TypeSafe. It fails if `TYPESAFE_API_KEY` is unset.

The first call gates whether the request needs a skill and ranks the catalog by each skill's description. A passing request sends the top three to a second call, which rereads each description and the opening of its `SKILL.md`. The result is empty when the gate is below `0.3` or every shortlisted fit is below `0.3`. The prompt hook injects the returned description, not a numeric score.

### Client config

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

Claude Code:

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

Keep the values in the environment, not in a committed file.

### Run locally

```sh
npm ci
MCP_API_KEY=$(openssl rand -hex 32) npm run dev
```

Listens on `0.0.0.0:${PORT:-8000}`. There is no Cloudflare layer locally: only the Bearer key. The process exits if `MCP_API_KEY` is missing. The website is at `/` and does not need the key. `/` serves the v2 UI. `/v2` and `/v2/` serve the same page. The previous UI stays at `/legacy` and `/legacy/` for rollback.

To roll back, set `HOME_UI` in `src/app.ts` from `'v2'` to `'legacy'` and redeploy. That makes `/` serve the previous UI again. `/v2` still serves the v2 UI.

```sh
npm test
npm run check:catalog
```

## Deploy

Railway builds `Dockerfile` (Node 22) and redeploys when `main` changes. The image runs `node dist/main.js` and serves `catalog.ts.yaml` plus `skills/`. Public traffic reaches it through <https://skills.inhouse.works> behind Cloudflare Access.

`MCP_API_KEY` and `TYPESAFE_API_KEY` are server variables. Railway sets `PORT`. Do not set a healthcheck path of `/mcp`: it returns `401` without a token. `ENABLE_HEALTHZ=true` opens `GET /healthz`.

`main` is protected. Pull requests need the `test` and `Report` checks. The daily update job opens pull requests and does not push to `main`.

## Automatic skill updates

`.github/workflows/update-skills.yml` runs at 06:00 UTC and opens pull requests on `skills-update/<unit>-<shortsha>`. A person merges them. The script refuses to write the base branch. There is no auto-merge.

Packs stay on one commit. One pull request updates every member: `ce-*` and `lfg`, `kw_*`, `ponytail*`, and the Monologue skills (`clean-transcript`, `customer-call-to-product-work`, `monologue-notes`, `morning-note-to-work-session`, `topic-synthesis`, `voice-inbox`, `weekly-work-update`). Every other skill is its own pull request. The job opens a pull request only when a recorded pin is not the upstream commit and the upstream files changed. A skill with `sha: null` is unpinned; the job does not replace those files. If the local files already match upstream, the job only writes the pin. At most 5 new `skills-update/` pull requests are opened per 7 days. A unit that already has an open pull request is skipped.

Manual dispatch is a dry run by default. A scheduled run is not.

```sh
npm run update-skills -- --dry-run
```

`DRY_RUN=1` does the same thing.

Store a fine-grained PAT as the Actions secret `SKILLS_UPDATE_TOKEN`, with contents and pull requests on `robertsinke/skills` only. The workflow uses that secret when it is set, and `github.token` otherwise. A pull request opened with `github.token` does not start other workflows. Do not commit the token.

The scheduled runs on 7 and 8 Dec 2026 failed with `GitHub refused access to Update skill: grill-me`. `SKILLS_UPDATE_TOKEN` is not set, and the default `GITHUB_TOKEN` cannot open pull requests in this repository. The job still reads upstream. It stops when it tries to publish.

## Skill digest

`scripts/skill-digest` prints stale pins, unpinned skills, open update pull requests, and recent SkillSpector `[HIGH]` / `[CRITICAL]` lines. It reads `skill-sources.json` from GitHub through `gh`. It does not need `npm install`.

```sh
scripts/skill-digest
scripts/skill-digest --repo robertsinke/skills
scripts/skill-digest --json
```

`gh` must already be authenticated. The command exits 0 unless `gh` itself fails.

## One skill in the library

`skills/fix-your-skills` turns a slow or inconsistent skill into deterministic code: audit without changing it, then make one change and compare a before/after bench. Method notes are in `skills/fix-your-skills/reference/method.md`. The scripts are `scripts/audit-skill.sh` and `scripts/bench.sh` inside that skill, not at the repo root.
