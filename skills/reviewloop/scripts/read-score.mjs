// Reads the latest reviewloop comment and counts unresolved reviewloop threads.
// Usage: node read-score.mjs <pr-number-or-url>
// Prints one JSON object. ready is true only when the comment's Head is the current pull request head.

import { spawnSync } from "node:child_process";

const prArg = process.argv[2];
if (!prArg) {
  console.error("usage: read-score.mjs <pr-number-or-url>");
  process.exit(2);
}

const pr = ghJson(["pr", "view", prArg, "--json", "number,url,headRefOid"]);
const repo = repoFromUrl(pr.url);
const [owner, name] = repo.split("/");
const comments = ghJson(["api", "--paginate", `repos/${repo}/issues/${pr.number}/comments?per_page=100`]) || [];
const ours = comments.filter((comment) => typeof comment.body === "string" && comment.body.includes("<!-- reviewloop -->"));
ours.sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)));
const body = ours[0]?.body || "";
const confidence = Number(/^Confidence: ([0-5])\/5$/m.exec(body)?.[1]);
const head = /^Head: ([0-9a-f]{40})$/m.exec(body)?.[1] || "";
const unresolved = unresolvedThreads(owner, name, pr.number);

const ready = Boolean(ours[0]) && head === pr.headRefOid && Number.isInteger(confidence);
console.log(JSON.stringify({
  ready,
  confidence: Number.isInteger(confidence) ? confidence : null,
  head,
  pullHead: pr.headRefOid,
  unresolved,
  stop: confidence === 0,
}));

function unresolvedThreads(owner, name, number) {
  const query = "query($owner:String!,$name:String!,$number:Int!,$cursor:String){repository(owner:$owner,name:$name){pullRequest(number:$number){reviewThreads(first:100,after:$cursor){pageInfo{hasNextPage endCursor}nodes{isResolved comments(first:1){nodes{body}}}}}}}";
  let cursor = "";
  let count = 0;
  for (let page = 0; page < 5; page += 1) {
    const args = ["api", "graphql", "-f", `query=${query}`, "-f", `owner=${owner}`, "-f", `name=${name}`, "-F", `number=${number}`];
    if (cursor) args.push("-f", `cursor=${cursor}`);
    const threads = ghJson(args)?.data?.repository?.pullRequest?.reviewThreads;
    if (!threads) break;
    for (const thread of threads.nodes || []) {
      const text = thread.comments?.nodes?.[0]?.body || "";
      if (!thread.isResolved && text.includes("<!-- reviewloop -->")) count += 1;
    }
    if (!threads.pageInfo?.hasNextPage) break;
    cursor = threads.pageInfo.endCursor || "";
    if (!cursor) break;
  }
  return count;
}

function repoFromUrl(url) {
  const match = /^https:\/\/github\.com\/([^/]+)\/([^/]+)\/pull\/\d+/.exec(url);
  if (!match) throw new Error(`cannot read owner and repo from ${url}`);
  return `${match[1]}/${match[2]}`;
}

function ghJson(args) {
  const result = spawnSync("gh", args, { encoding: "utf8" });
  if (result.status !== 0) throw new Error((result.stderr || result.stdout || "gh failed").trim().split("\n")[0]);
  return JSON.parse(result.stdout);
}
