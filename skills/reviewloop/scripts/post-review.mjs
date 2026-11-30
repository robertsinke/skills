// Posts the reviewloop summary and inline threads for one ce-code-review JSON file.
// Usage: node post-review.mjs --pr <number-or-url> --review <json> [--task <full-uuid>]

import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { inlineBody, scoreReview, summaryMarkdown } from "./score-review.mjs";

const isDirectRun = process.argv[1] && import.meta.url === `file://${process.argv[1]}`;
if (isDirectRun && process.argv[2] === "--self-test") {
  const lines = rightSideLines("@@ -1,3 +10,4 @@\n context\n-removed\n+added\n same");
  if (!lines.has(10) || !lines.has(11) || !lines.has(12) || lines.has(13)) {
    throw new Error(`diff lines were ${[...lines].join(",")}`);
  }
  const wake = authorWakeMessage("https://github.com/acme/repo/pull/4", { confidence: 3, stop: false });
  if (!wake.includes("Confidence: 3/5") || !wake.includes("Fix the new findings")) {
    throw new Error(wake);
  }
  const clean = authorWakeMessage("https://github.com/acme/repo/pull/4", { confidence: 5, stop: false });
  if (!clean.includes("Land the pull request") || clean.includes("Stop and report")) throw new Error(clean);
  const plan = artifactPlan([
    { id: "old", title: "review.json", updated_at: "2026-10-12T14:35:54.765Z" },
    { id: "new", title: "review.json", updated_at: "2026-10-12T14:39:47.154Z" },
    { id: "other", title: "execution-report.md", updated_at: "2026-10-12T14:39:47.610Z" },
  ], "review.json");
  if (plan.keep !== "new" || plan.drop.join() !== "old") throw new Error(JSON.stringify(plan));
  if (artifactPlan([], "review.json").keep !== null) throw new Error("empty plan");
  console.log("post-review self-test ok");
  process.exit(0);
}

function run() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.pr || !args.review) {
    console.error("usage: post-review.mjs --pr <number-or-url> --review <json> [--task <uuid>]");
    process.exit(2);
  }
  const review = JSON.parse(readFileSync(args.review, "utf8"));
  const pr = ghJson(["pr", "view", args.pr, "--json", "number,url,headRefOid"]);
  const head = pr.headRefOid;
  const repo = repoFromUrl(pr.url);
  const scored = scoreReview(review);
  const summary = summaryMarkdown(review, scored, head);

  upsertIssueComment(repo, pr.number, summary);
  const placed = postInline(repo, pr.number, head, review);
  postReviewEvent(repo, pr.number, head, summary);
  if (args.task) attach(args.task, args.review, summary, scored, head);
  const notified = notifyAuthor(args.authorTask, pr.url, scored);

  console.log(JSON.stringify({
    confidence: scored.confidence,
    reviewerConfidence: scored.reviewerConfidence,
    head,
    inline: placed.posted,
    skippedInline: placed.skipped,
    stop: scored.stop,
    notified,
  }));
}

function postInline(repo, number, head, review) {
  const findings = (review.findings || []).filter((finding) =>
    finding && finding.pre_existing !== true && ["P0", "P1", "P2"].includes(finding.severity) && finding.file && finding.line);
  const diffLines = diffLinesByFile(repo, number);
  const existing = ghJson(["api", "--paginate", `repos/${repo}/pulls/${number}/comments`]) || [];
  let posted = 0;
  const skipped = [];
  for (const finding of findings) {
    const allowed = diffLines.get(finding.file);
    if (!allowed || !allowed.has(finding.line)) {
      skipped.push(`${finding.file}:${finding.line} is not on the diff`);
      continue;
    }
    const duplicate = existing.some((comment) =>
      comment.commit_id === head && comment.path === finding.file && comment.line === finding.line
      && typeof comment.body === "string" && comment.body.includes("<!-- reviewloop -->"));
    if (duplicate) continue;
    const result = gh(["api", "--method", "POST", `repos/${repo}/pulls/${number}/comments`, "--input", "-"], JSON.stringify({
      body: inlineBody(finding),
      commit_id: head,
      path: finding.file,
      line: finding.line,
      side: "RIGHT",
    }));
    if (result.status !== 0) {
      skipped.push(`${finding.file}:${finding.line} ${firstLine(result.stderr)}`);
      continue;
    }
    posted += 1;
  }
  return { posted, skipped };
}

function postReviewEvent(repo, number, head, summary) {
  const reviews = ghJson(["api", "--paginate", `repos/${repo}/pulls/${number}/reviews`]) || [];
  const already = reviews.some((entry) =>
    typeof entry.body === "string" && entry.body.includes("<!-- reviewloop -->") && entry.body.includes(`Head: ${head}`));
  if (already) return;
  const result = gh(["api", "--method", "POST", `repos/${repo}/pulls/${number}/reviews`, "--input", "-"], JSON.stringify({
    commit_id: head,
    body: summary,
    event: "COMMENT",
  }));
  if (result.status !== 0) console.error(`review event failed: ${firstLine(result.stderr)}`);
}

function upsertIssueComment(repo, number, summary) {
  const comments = ghJson(["api", "--paginate", `repos/${repo}/issues/${number}/comments?per_page=100`]) || [];
  const ours = comments.filter((comment) => typeof comment.body === "string" && comment.body.includes("<!-- reviewloop -->"));
  ours.sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)));
  if (ours[0]) {
    ghJson(["api", "--method", "PATCH", `repos/${repo}/issues/comments/${ours[0].id}`, "--input", "-"], JSON.stringify({ body: summary }));
    return;
  }
  ghJson(["api", "--method", "POST", `repos/${repo}/issues/${number}/comments`, "--input", "-"], JSON.stringify({ body: summary }));
}

function diffLinesByFile(repo, number) {
  const files = ghJson(["api", "--paginate", `repos/${repo}/pulls/${number}/files?per_page=100`]) || [];
  const map = new Map();
  for (const file of files) map.set(file.filename, rightSideLines(file.patch || ""));
  return map;
}

export function rightSideLines(patch) {
  const lines = new Set();
  let next = null;
  for (const line of patch.split("\n")) {
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (hunk) {
      next = Number(hunk[1]);
      continue;
    }
    if (next === null) continue;
    if (line.startsWith("-")) continue;
    if (line.startsWith("\\")) continue;
    lines.add(next);
    next += 1;
  }
  return lines;
}

export function artifactPlan(artifacts, title) {
  const matches = artifacts.filter((artifact) => artifact && artifact.title === title && artifact.id);
  matches.sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)));
  return { keep: matches[0]?.id ?? null, drop: matches.slice(1).map((artifact) => artifact.id) };
}

function attach(task, reviewPath, summary, scored, head) {
  let artifacts = [];
  try {
    artifacts = slayJson(["tasks", "artifacts", "list", task, "--json"])?.artifacts || [];
  } catch (err) {
    console.error(`artifact list failed: ${err.message}`);
  }
  putArtifact(task, artifacts, "review.json", readFileSync(reviewPath, "utf8"), "artifact upload failed");
  const report = [
    "# Execution report",
    "",
    `Posted a reviewloop comment for head ${head}. Confidence: ${scored.confidence}/5.`,
    "",
    "## Visual evidence",
    "",
    "No UI changes. This task only comments on a pull request.",
    "",
    summary,
  ].join("\n");
  putArtifact(task, artifacts, "execution-report.md", report, "execution report failed");
}

function putArtifact(task, artifacts, title, body, label) {
  const plan = artifactPlan(artifacts, title);
  const args = plan.keep
    ? ["tasks", "artifacts", "write", plan.keep]
    : ["tasks", "artifacts", "create", title, "--task", task];
  const written = gh(args, body, "slay");
  if (written.status !== 0) {
    console.error(`${label}: ${firstLine(written.stderr || written.stdout)}`);
    return;
  }
  for (const id of plan.drop) {
    const removed = gh(["tasks", "artifacts", "delete", id], null, "slay");
    if (removed.status !== 0) console.error(`artifact delete failed: ${firstLine(removed.stderr || removed.stdout)}`);
  }
}

function slayJson(args) {
  const result = gh(args, null, "slay");
  if (result.status !== 0) throw new Error(firstLine(result.stderr) || firstLine(result.stdout) || "slay failed");
  const text = result.stdout.trim();
  if (!text) return null;
  return JSON.parse(text);
}

function repoFromUrl(url) {
  const match = /^https:\/\/github\.com\/([^/]+)\/([^/]+)\/pull\/\d+/.exec(url);
  if (!match) throw new Error(`cannot read owner and repo from ${url}`);
  return `${match[1]}/${match[2]}`;
}

function ghJson(args, input) {
  const result = gh(args, input);
  if (result.status !== 0) throw new Error(firstLine(result.stderr) || firstLine(result.stdout) || "gh failed");
  const text = result.stdout.trim();
  if (!text) return null;
  return JSON.parse(text);
}

function gh(args, input, bin = "gh") {
  return spawnSync(bin, args, { input: input ?? undefined, encoding: "utf8" });
}

function firstLine(text) {
  return String(text || "").trim().split("\n")[0];
}

export function authorWakeMessage(url, scored) {
  if (scored.stop || scored.confidence === 0) {
    return `Reviewloop landed on ${url}. Confidence: 0/5. The review did not finish. Stop and report. Do not change code from this review.`;
  }
  if (scored.confidence === 5) {
    return `Reviewloop landed on ${url}. Confidence: 5/5. Read the reviewloop comment. If no reviewloop thread is unresolved, the review is clean. Land the pull request the way this project's worker brief says. The reviewer does not merge.`;
  }
  return `Reviewloop landed on ${url}. Confidence: ${scored.confidence}/5. Read the reviewloop comment and inline threads. Fix the new findings, commit only those files, and push the task branch. Do not review your own diff.`;
}

function notifyAuthor(authorTask, url, scored) {
  if (!authorTask) return false;
  const submitted = spawnSync("slay", ["pty", "submit", "--no-wait", authorTask, authorWakeMessage(url, scored)], { encoding: "utf8" });
  if (submitted.status !== 0) {
    console.error(`author wake failed: ${firstLine(submitted.stderr || submitted.stdout)}`);
    return false;
  }
  // These PTYs are terminal mode even while an agent TUI owns the screen.
  // submit pastes. The turn starts only when Enter follows. Without it the
  // author keeps waiting on the review it already has.
  spawnSync("sleep", ["1"]);
  const entered = spawnSync("slay", ["pty", "type", authorTask, "\r"], { encoding: "utf8" });
  if (entered.status !== 0) {
    console.error(`author wake enter failed: ${firstLine(entered.stderr || entered.stdout)}`);
    return false;
  }
  return true;
}

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i];
    if (key === "--pr") out.pr = argv[++i];
    else if (key === "--review") out.review = argv[++i];
    else if (key === "--task") out.task = argv[++i];
    else if (key === "--author-task") out.authorTask = argv[++i];
  }
  return out;
}

if (isDirectRun && process.argv[2] !== "--self-test") run();
