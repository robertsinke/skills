---
name: reviewloop
description: >
  Iteratively reviews a GitHub pull request on this computer until the local review
  scores 5/5 with no unresolved review threads. Opens a reviewer terminal on the
  author task, runs ce-code-review, posts a confidence score and inline comments,
  then fixes and repeats. Use when Greptile or greploop cannot run, or when the
  user asks for reviewloop or a local code review loop on a pull request.
compatibility: Requires gh authenticated for the repository, slay, and node. GitHub pull requests only. The reviewer runs on this computer.
---

# Reviewloop

Review a GitHub pull request the way greploop does, without Greptile. The reviewer is another terminal on the author task. It runs the `ce-code-review` skill in `mode:agent` and posts the result. You fix the comments and repeat until the grade is 5/5 and no reviewloop thread is still open.

Do not comment `@greptile review`. Do not run greploop while this skill is the one in use.

Scripts live next to this file, in `scripts/`. The scorer in `scripts/score-review.mjs` is the only source of the grade. The rubric is in `references/scoring.md`.

## Inputs

A pull request number or URL. If neither is given, use the pull request for the current branch.

## Loop owner

Repeat at most 5 times. You fix code. You do not review your own diff in this session.

1. Push the branch you want reviewed. The review covers the pull request head, not unpushed commits.
2. Run `scripts/dispatch-review.sh` with the pull request. It reads the author task from the `task/` branch, or from `--author-task`, and opens a reviewer terminal on that task. The reviewer is sol (`openai/gpt-6.1-sol`, medium reasoning). That is the stronger model. An OpenAI worker is luna (`openai/gpt-6-luna`, high), not sol. The script refuses to guess when it cannot read the author; pass `--author-provider` (openai, xai, cursor, zhipu, deepseek, anthropic, or google). A worker may run it. The script starts the reviewer. It does not wait for the panel. It does not create a review task and it does not start a worktree, because the reviewer commits nothing. A later head reuses that terminal when it is still up. The first completed review is the wide pass, capped at 4 subagents. Every later pass checks the open findings and new P0 or P1 commits only, and spawns no subagents. A second run for a head whose reviewer is already going prints `IN_PROGRESS`.
3. Do not spoof the panel id. Do not review the diff yourself. If the script prints `IN_PROGRESS`, wait for that reviewer.
4. Wait for the wake-up on your own terminal, not the reviewer terminal. Posting the comment is the publish. `post-review.mjs` submits one line to the author session (the task id, a colon, and the task id again) and then sends Enter, because a terminal-mode session only pastes until Enter starts the turn. There is no GitHub webhook and no status-change automation for this. A confidence of 0 means stop. A confidence of 5 with no unresolved reviewloop thread means the review loop is over: land the pull request the way this project's worker brief says. Otherwise fix and push. If 30 minutes pass with no wake-up, run `node scripts/read-score.mjs` once. Do not fix from a comment whose head is stale.
5. The review loop ends when confidence is 5 and `unresolved` is 0. Do not keep reviewing. The reviewer does not merge.
6. Otherwise fix every new P0, P1, and P2 in the summary, including findings that could not be placed on the diff. A false positive gets a reply that says why, then the thread is resolved. Do not resolve a thread you have not addressed. Do not resolve threads that lack the `reviewloop` marker.
7. Commit only the files you changed. The message is `address reviewloop feedback (iteration N)`. Push. Resolve the threads that this push addresses. Then go back to step 2. Do not pass `--again` for a new head. `--again` only resubmits on the same task when that reviewer stalled on the same head.

The reviewer terminal stays open across heads. Do not close the author task after a comment. The author lands the task when the pull request is merged, the way that project's worker brief says.

## Reviewer

You were dispatched in a terminal on the author task. Do only this:

1. Stay on the provider you were started with. The kickoff names the author's provider. Do not send the diff to a model from that provider. The assignment file named in the kickoff is the whole assignment. It already contains the pass rules, the previous review, the unresolved threads, and the diff. Do not fetch the pull request, its comments, its threads, or its diff. Do not apply fixes. Do not check out the pull request. Do not edit, commit, or push a git checkout. Write the JSON to the path the assignment gives, then run the post command it gives. When that file names a verify command, a full lint, build, and test runs only through that command. Leave `pnpm lint`, `pnpm build`, and `pnpm test` off this computer.
2. The post command posts the summary and the inline threads, then wakes the author's terminal. Do not create `review.json` or `execution-report.md` yourself. Do not write a second confidence line. Do not submit a second wake-up yourself. Do not replace the author's execution report.
3. Do not run `finish-task.sh`. You do not merge, and you do not mark the task done.

## What gets commented

The summary is one issue comment, updated in place, plus a pull request review. Inline threads are the new P0, P1, and P2 findings whose line is on the diff. Every reviewloop body contains `<!-- reviewloop -->`. The grade line is exactly `Confidence: N/5`.

## Report

```
Reviewloop complete.
  Pull request:  15
  Iterations:    2
  Confidence:    5/5
  Unresolved:    0
```

If it stops early, say why and list the remaining findings as `path:line — title`.
