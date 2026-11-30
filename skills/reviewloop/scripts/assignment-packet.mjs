// Builds the reviewer's whole assignment: the job, the previous review, the open
// threads, and the diff. The kickoff names this file and does not send the reviewer
// to fetch any of it.
// Usage: node assignment-packet.mjs --repo <owner/name> --number <n> --sha <sha> --url <url> --pass <first|follow-up> --task <uuid> [--author-task <uuid>] --out <path>

import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const isDirectRun = process.argv[1] && import.meta.url === `file://${process.argv[1]}`;

if (isDirectRun && process.argv[2] === "--self-test") {
  const text = renderAssignment({
    pass: "follow-up",
    url: "https://github.com/acme/repo/pull/4",
    sha: "b".repeat(40),
    previousHead: "a".repeat(40),
    previousReview: "<!-- reviewloop -->\nConfidence: 3/5\nHead: " + "a".repeat(40),
    threads: [{ path: "src/a.ts", line: 12, body: "<!-- reviewloop -->\n**P1** stale check" }],
    diff: "diff --git a/src/a.ts b/src/a.ts\n+fixed\n",
    reviewPath: "/tmp/reviewloop-" + "b".repeat(40) + ".json",
    postCommand: "node post-review.mjs --pr https://github.com/acme/repo/pull/4 --review /tmp/x.json --task abc",
    taskId: "abc",
  });
  if (text.includes("Read the existing reviewloop comment")) throw new Error("packet still sends the reviewer to fetch");
  if (!text.includes("stale check") || !text.includes("+fixed") || !text.includes("src/a.ts:12")) {
    throw new Error("packet dropped a page");
  }
  const first = renderAssignment({
    pass: "first",
    url: "https://github.com/acme/repo/pull/4",
    sha: "c".repeat(40),
    previousHead: "",
    previousReview: "",
    threads: [],
    diff: "diff --git a/src/b.ts\n",
    reviewPath: "/tmp/reviewloop.json",
    postCommand: "node post-review.mjs",
    taskId: "abc",
    verifyCommand: "/repo/.slayzone/verify-on-boxd.sh " + "c".repeat(40),
  });
  if (!first.includes("Spawn at most 4 subagents") || first.includes("Previous review")) {
    throw new Error("first pass packet has the wrong job");
  }
  if (!first.includes("verify-on-boxd.sh") || !first.includes("Leave pnpm lint, pnpm build, and pnpm test off this computer")) {
    throw new Error("first pass packet dropped the verify machine");
  }
  console.log("assignment-packet self-test ok");
  process.exit(0);
}

export function renderAssignment(input) {
  const job = input.pass === "follow-up"
    ? [
      "Pass: follow-up.",
      "Do not spawn subagents. Do not run the multi-agent ce-code-review pipeline.",
      "Keep a previous finding only when it is still true on the diff below.",
      "Add a finding only when that diff introduces a P0 or a P1. Do not add a new P2 or P3.",
    ].join("\n")
    : [
      "Pass: first.",
      "Spawn at most 4 subagents, and no others: correctness, testing, adversarial, and julik-frontend-races only if a changed file is tsx or jsx.",
      "Do not spawn maintainability, project-standards, security, performance, reliability, learnings, agent-native, or previous-comments.",
    ].join("\n");
  const threads = input.threads.length === 0
    ? "None."
    : input.threads.map((thread) => `${thread.path}:${thread.line ?? "?"}\n${thread.body}`).join("\n\n");
  const parts = [
    "This file is the whole assignment. Do not fetch the pull request, its comments, its threads, or its diff.",
    "",
    `Pull request: ${input.url}`,
    `Head to review: ${input.sha}`,
    "",
    job,
  ];
  if (input.pass === "follow-up") {
    parts.push(
      "",
      `Previous head: ${input.previousHead}`,
      "",
      "Previous review",
      "",
      input.previousReview.trim() || "None.",
      "",
      "Unresolved reviewloop threads",
      "",
      threads,
      "",
      "Diff since the previous head",
      "",
      input.diff.trim() || "No commits after the previous head.",
    );
  } else {
    parts.push("", "Pull request diff", "", input.diff.trim() || "The pull request diff was empty.");
  }
  parts.push(
    "",
    "How to file the result",
    "",
    "Do not apply fixes. Do not edit, commit, or push any git checkout. Do not merge.",
    `Write one JSON object to ${input.reviewPath}.`,
    "The object has status complete, a verdict string, and findings.",
    "Each finding has severity (P0, P1, P2, or P3), title, why_it_matters, file, line, and confidence (0, 25, 50, 75, or 100).",
    "Set pre_existing true on a finding that was already in the previous review and is still true.",
    `Then run: ${input.postCommand}`,
    "Do not write a second confidence line. Do not create review.json or execution-report.md yourself. Do not wake the author yourself.",
    `Then run the project's .slayzone/finish-task.sh with ${input.taskId} if that file exists. You do not mark the task done.`,
    "",
  );
  if (input.verifyCommand) {
    parts.push(
      "Full lint, build, and test",
      "",
      "When you run that gate, run it only on the verify machine:",
      input.verifyCommand,
      "Leave pnpm lint, pnpm build, and pnpm test off this computer. The command prints VERIFY_HEAD and exits non-zero when the gate fails. Filing the review does not require running it.",
      "",
    );
  }
  return parts.join("\n");
}

function run() {
  const args = parseArgs(process.argv.slice(2));
  for (const key of ["repo", "number", "sha", "url", "pass", "task", "out"]) {
    if (!args[key]) {
      console.error("usage: assignment-packet.mjs --repo <owner/name> --number <n> --sha <sha> --url <url> --pass <first|follow-up> --task <uuid> [--author-task <uuid>] --out <path>");
      process.exit(2);
    }
  }
  if (args.pass !== "first" && args.pass !== "follow-up") {
    console.error(`error: pass must be first or follow-up, got ${args.pass}`);
    process.exit(2);
  }
  const reviewPath = `/tmp/reviewloop-${args.sha}.json`;
  const author = args.authorTask ? ` --author-task ${args.authorTask}` : "";
  const postCommand = `node ${path.join(args.scriptDir, "post-review.mjs")} --pr ${args.url} --review ${reviewPath} --task ${args.task}${author}`;
  const previous = args.pass === "follow-up" ? latestReview(args.repo, args.number) : null;
  if (args.pass === "follow-up" && !previous) {
    console.error("error: follow-up assignment has no reviewloop comment");
    process.exit(1);
  }
  const previousHead = previous ? (/^Head: ([0-9a-f]{40})$/m.exec(previous)?.[1] || "") : "";
  if (args.pass === "follow-up" && !previousHead) {
    console.error("error: reviewloop comment has no Head line");
    process.exit(1);
  }
  const diff = args.pass === "follow-up"
    ? compareDiff(args.repo, previousHead, args.sha)
    : gh(["pr", "diff", args.number, "--repo", args.repo]);
  const text = renderAssignment({
    pass: args.pass,
    url: args.url,
    sha: args.sha,
    previousHead,
    previousReview: previous || "",
    threads: unresolvedThreads(args.repo, args.number),
    diff,
    reviewPath,
    postCommand,
    taskId: args.task,
    verifyCommand: args.verify ? `${args.verify} ${args.sha}` : "",
  });
  writeFileSync(args.out, text);
  console.log(args.out);
}

function latestReview(repo, number) {
  const comments = ghJson(["api", "--paginate", `repos/${repo}/issues/${number}/comments?per_page=100`]) || [];
  const ours = comments.filter((comment) => typeof comment.body === "string" && comment.body.includes("<!-- reviewloop -->"));
  ours.sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)));
  return ours[0]?.body || "";
}

function unresolvedThreads(repo, number) {
  const [owner, name] = repo.split("/");
  const query = `query($owner:String!,$name:String!,$number:Int!,$cursor:String) {
    repository(owner:$owner, name:$name) {
      pullRequest(number:$number) {
        reviewThreads(first:100, after:$cursor) {
          pageInfo { hasNextPage endCursor }
          nodes {
            isResolved
            comments(first:30) { nodes { body path line } }
          }
        }
      }
    }
  }`;
  const threads = [];
  let cursor = "";
  for (;;) {
    const flags = ["api", "graphql", "-f", `query=${query}`, "-f", `owner=${owner}`, "-f", `name=${name}`, "-F", `number=${number}`];
    if (cursor) flags.push("-f", `cursor=${cursor}`);
    const data = ghJson(flags);
    const connection = data?.data?.repository?.pullRequest?.reviewThreads;
    for (const thread of connection?.nodes || []) {
      if (!thread || thread.isResolved) continue;
      const comments = (thread.comments?.nodes || []).filter((comment) => typeof comment.body === "string" && comment.body.includes("<!-- reviewloop -->"));
      if (comments.length === 0) continue;
      const first = comments[0];
      threads.push({
        path: first.path || "general",
        line: first.line,
        body: comments.map((comment) => comment.body).join("\n\n"),
      });
    }
    if (!connection?.pageInfo?.hasNextPage) break;
    cursor = connection.pageInfo.endCursor;
  }
  return threads;
}

function compareDiff(repo, previousHead, sha) {
  if (previousHead === sha) return "";
  return gh(["api", "-H", "Accept: application/vnd.github.diff", `repos/${repo}/compare/${previousHead}...${sha}`]);
}

function ghJson(args) {
  const text = gh(args).trim();
  if (!text) return null;
  return JSON.parse(text);
}

function gh(args) {
  const result = spawnSync("gh", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (result.status !== 0) {
    throw new Error((result.stderr || result.stdout || "gh failed").trim().split("\n")[0]);
  }
  return result.stdout;
}

function parseArgs(argv) {
  const out = { scriptDir: path.dirname(fileURLToPath(import.meta.url)) };
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i];
    if (key === "--repo") out.repo = argv[++i];
    else if (key === "--number") out.number = argv[++i];
    else if (key === "--sha") out.sha = argv[++i];
    else if (key === "--url") out.url = argv[++i];
    else if (key === "--pass") out.pass = argv[++i];
    else if (key === "--task") out.task = argv[++i];
    else if (key === "--author-task") out.authorTask = argv[++i];
    else if (key === "--out") out.out = argv[++i];
    else if (key === "--verify") out.verify = argv[++i];
  }
  return out;
}

if (isDirectRun && process.argv[2] !== "--self-test") {
  try {
    run();
  } catch (err) {
    console.error(`error: ${err.message}`);
    process.exit(1);
  }
}
