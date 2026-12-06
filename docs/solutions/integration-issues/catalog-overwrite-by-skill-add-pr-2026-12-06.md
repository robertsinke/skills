---
title: "Skill-add PR #41 overwrote catalog.ts.yaml and stopped the skills MCP server from starting"
date: 2026-12-06
category: integration-issues
module: skills-mcp-ts
problem_type: integration_issue
component: tooling
symptoms:
  - "catalog.ts.yaml collapsed from 145 lines to 1 line after merging PR #41"
  - "Railway service skills-mcp-ts could not start on the merged catalog"
  - "CI did not flag the merge; npm test does not read the production catalog.ts.yaml"
root_cause: missing_validation
resolution_type: code_fix
severity: high
tags: [catalog, skills-mcp, railway, deploy, pr-41, pr-42, smoke-check]
---

# Skill-add PR #41 overwrote catalog.ts.yaml and stopped the skills MCP server from starting

## Problem
PR #41 (`company-ai-stack-teardown`) merged with a rewritten `catalog.ts.yaml` that held only the new entry instead of the full 145-line catalog. The Railway service `skills-mcp-ts` loads that file at startup (`CATALOG_FILE=/app/catalog.ts.yaml`), so the server could not start on the merged `main`. PR #42 repaired it and Robert confirmed live recovery.

## Symptoms
- Commit `99e72ef` shows `catalog.ts.yaml | 145 +-----` (1 insertion, 144 deletions); the skill itself arrived in a separate commit (`5d55fd3`, `skills/company-ai-stack-teardown/SKILL.md`, 46 lines).
- The merge was green: `.github/workflows/ci.yml` only runs `npm ci` and `npm test`.
- Railway `skills-mcp-ts` did not start after the merge (reported in the Roma task SKIL-3; deploy logs are not in this repo).

## What Didn't Work
- Relying on green CI as a health signal. A merged PR is not a healthy deployment: the test suite does not exercise the real, full `catalog.ts.yaml` from `main`.
- Appending the entry blind. The new entry was written by replacing the whole file instead of adding one line.

## Solution
PR #42 (`46d9b7e`, merged as `bbb79ab`):
1. Restore `catalog.ts.yaml` from the last good version: `git show 99e72ef^:catalog.ts.yaml > catalog.ts.yaml`.
2. Append the one missing entry, preserving every existing line:
   ```yaml
     company-ai-stack-teardown: {category: knowledge, tags: [research, ai, company, public-signals]}
   ```
3. Check the diff is additive: +144 lines, 0 removed; 125 entries match the `skills/` folders.
4. `npm test`: 14 files, 173 tests pass.
5. The PR was deliberately not merged or deployed by the agent; Robert merged, and confirmed the live service recovered.

## Why This Works
The entry list was restored byte-for-byte from the pre-incident commit, so the server sees the same catalog as before plus one valid line. Merge is not health: recovery was confirmed on the live service, not inferred from the merge or from CI.

## Prevention
Status key: **Implemented** = exists in the repo. **Proposed** = not built. Regressions for this incident are in `test/safeguards.test.ts`.

| Safeguard | Status |
|---|---|
| `npm test` in CI (173 tests) | Implemented |
| Startup warning for a `skills/` folder with no catalog entry | Superseded: now a startup failure (see next rows) |
| Repair PR checked as additive-only (+144/-0) | Done by hand for #42, not automated |
| Pre-merge catalog validation in CI (`npm run check:catalog`, parity plus unexpected deletions vs base) | Implemented |
| Startup refuses an incomplete catalog (`incomplete catalog`; override `ALLOW_UNCATALOGED=true`) | Implemented |
| Post-deploy smoke (`postdeploy-smoke` workflow, `npm run smoke`): needs repo secret `MCP_API_KEY`; not yet confirmed to fire on Railway deploys | Implemented, unverified live |

Proposed practices:
- **Preserve full files.** When a skill-add PR touches `catalog.ts.yaml`, edit by appending a line; never regenerate or overwrite the file. Review the diff stat: a skill add should be roughly +1 line, never -144.
- **Pre-merge validation (CI).** Parse the real `catalog.ts.yaml`, assert every `skills/<id>/` folder has an entry and every entry has a folder, and fail on a large net deletion versus `main`.
- **Startup validation.** Make the server refuse to boot (or boot loudly) when the catalog is empty or covers far fewer skills than `skills/` holds, so a bad file fails the deploy rather than a running service.
- **Post-deploy smoke check.** After each deploy, call `https://skills.inhouse.works/mcp` (list skills) and compare the count with the catalog. Treat the deploy as healthy only when that passes.
- **Merge is not health.** Do not close an incident or a task on merge. Close it on a live check.

## Related Issues
- PR #41 (cause), PR #42 (repair), commits `99e72ef`, `5d55fd3`, `46d9b7e`
- Roma task SKIL-3, "Merge and add"
