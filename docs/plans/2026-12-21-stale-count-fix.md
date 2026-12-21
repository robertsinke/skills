---
artifact_contract: ce-unified-plan/v1
product_contract_source: ce-plan-bootstrap
execution: code
---

# Stop counting an update when the pin already matches upstream

## Goal Capsule

**Objective:** After a bulk skill update merges, the library shows those skills as up to date instead of "18 updates" with a sha pointing at itself.

**Means:** Compare the current `skill-sources.json` pin to `staleness.upstreamSha` before trusting a cached staleness row. Drop diff stats computed against an older pin. Refresh the status branch on pushes to `main` that change skills or pins, and shorten the in-memory staleness cache to 5 minutes, also dropping it when pins change.

**Authority:** The bug report in this thread outranks this plan if they disagree.

**Stop:** Do not merge, close, or edit pull requests 114 or 115. Do not change Railway settings or env vars.

**Ship:** One pull request from `t3/skills-stale-count-fix` into `main`. Do not merge it.

## Product Contract

### Summary

The skills UI and `/api/v2/skills` treat a skill as needing an update only when its current pin differs from the cached upstream sha. A staleness row written for an older pin does not contribute diff stats. The status workflow reruns when those pins land on `main`, and the server rereads `staleness.json` within 5 minutes or immediately when the pins it cached no longer match disk.

### Problem Frame

Pull request 114 moved 18 pins in `skill-sources.json` (for example ce-code-review to `033b13e`). `staleness.json` on the `status` branch was generated before that merge, so it still says `pinnedSha=75695be`, `upstreamSha=033b13e`, `stale=true`, with diff stats for `75695be..033b13e`. `statusFor` in `src/skillsV2.ts` returns `update_available` whenever `entry.stale === true` and ignores the current pin. The UI then shows "18 updates" and rows like `033b13e -> 033b13e +9/-9`.

### Requirements

- R1. A skill is `update_available` only when its current pin differs from `staleness.upstreamSha`, except a trusted row (its `pinnedSha` matches the current pin) that is `stale: true` and has no `upstreamSha`, which stays `update_available` so older reports keep their meaning.
- R2. When `staleness.pinnedSha` is not the current pin, ignore that row's diff stats, why-care summary, commits, and behind count. If the current pin equals `upstreamSha`, status is `up_to_date` and the response has no diff. If it does not, status is `update_available` and the response sets `diffPending` with no diff numbers.
- R3. The v2 UI does not count or offer an update whose from sha and to sha are the same, including Update all and the bulk confirm.
- R4. `.github/workflows/staleness.yml` still runs on the daily schedule and `workflow_dispatch`, and also on push to `main` for `skills/**` and `skill-sources.json`. Runs stay in one concurrency group so they do not overlap.
- R5. The in-memory staleness cache TTL is 5 minutes. A request whose skill pins differ from the pins used for the cached report fetches again immediately. Railway settings and env vars stay as they are.
- R6. Tests cover same-sha not `update_available`, a stale row with a moved pin, bulk exclusion of same-sha rows, and cache refresh. `npm test`, `npm run typecheck`, `npm run build`, and `npm run check:catalog` pass.

### Scope Boundaries

In: `src/skillsV2.ts`, `src/staleness.ts` cache, `src/api.ts` pin passing, `ui/v2/app.js`, `ui/v2/bulk.js`, `ui/v2/whycare.js`, `.github/workflows/staleness.yml`, and the tests those files already use.

Out: Merging or editing pull requests 114 and 115. Rewriting `staleness.json` by hand. Railway. The separate scan-status file used by `scripts/update-skills.ts`. MCP `list_skills`, which does not return update status.

### Success Criteria

The report names the root cause in one line, the PR URL, the cache TTL before and after, and why pull request 115 differs from 114, with the file-list evidence.

## Planning Contract

### Key Technical Decisions

- KTD1. `statusFor` keeps `stale: true` as the positive signal when `pinnedSha` matches the current pin. Sha equality is a veto: equal pin and `upstreamSha` is `up_to_date` even if `stale` is true. A row whose `pinnedSha` does not match is not trusted; `upstreamSha` alone decides, and a missing `upstreamSha` is `up_to_date`. Rationale: `bulky` in the v2 fixture has a different upstream sha and `stale: false` and must stay up to date. The unit test with `stale: true` and no `upstreamSha` must stay `update_available`.
- KTD2. Same-sha means case-insensitive equality, or a shared prefix of at least 7 characters, so a 7-character label cannot read as an update onto itself.
- KTD3. Untrusted diff stats are omitted and `diffPending: true` is set only when the skill is still behind upstream. An up-to-date skill gets no diff and no pending flag.
- KTD4. Cache TTL becomes `STALENESS_CACHE_MS` = 5 minutes (was 10). `createStalenessReader` takes optional pins and refetches when the pin fingerprint changes. Callers in `src/api.ts` pass pins from `skill-sources.json`. A newer `generatedAt` on the status branch is picked up on the next TTL expiry, because the server cannot see that timestamp without fetching.
- KTD5. The workflow already has `concurrency.group: skill-staleness` and `cancel-in-progress: false`. Keep that group. Add the push trigger only.

### Assumptions

- A1. Prefix matching at 7 characters is the right same-sha rule for the label the UI shows. A 7-character collision is acceptable.
- A2. `list_skills` has no update field, so the MCP surface is covered by fixing `/api/v2/skills`, which is what the UI reads.
- A3. Pull request 114's "32 files" figure in the request does not match the GitHub files API. Both 114 and 115 list 155 files. The explanation uses the API lists.

## Implementation Units

### U1. Status from the current pin

Files: `src/skillsV2.ts`, `test/skillsV2.test.ts`

`sameCommit`, `statusFor`, and `buildSkillsV2` implement R1 and R2. `SkillV2Staleness` gains optional `diffPending`.

### U2. UI and bulk

Files: `ui/v2/bulk.js`, `ui/v2/app.js`, `ui/v2/whycare.js`, `test/bulkUpdate.test.ts`

`guardSkill` and `actionableUpdates` drop same-sha rows. `loadAll` stores guarded skills. `hasDiffStats` is false when `diffPending` is set. The why-care panel says diff stats are waiting for the next staleness refresh.

### U3. Cache and workflow

Files: `src/staleness.ts`, `src/api.ts`, `.github/workflows/staleness.yml`, `test/staleness.test.ts`

TTL 5 minutes, pin fingerprint invalidation, push paths on `main`.

## Verification Contract

- `npm test`
- `npm run typecheck`
- `npm run build`
- `npm run check:catalog`

Scenarios: current pin equals `upstreamSha` with an old `pinnedSha` is `up_to_date` and has no diff fields; current pin differs from both `pinnedSha` and `upstreamSha` is `update_available` with `diffPending` and no additions; bulk `actionableUpdates` omits the same-sha skill; reader serves cache inside 5 minutes and refetches when pins change or the TTL elapses.

## Definition of Done

- U1, U2, and U3 behaviors are covered by tests and the four commands pass.
- Branch `t3/skills-stale-count-fix` is pushed and a pull request is open against `main`, not merged.
- The user-facing report has the root cause, PR URL, TTL before and after, and the 114 vs 115 explanation. No em dashes in that report.
