// Turns a ce-code-review mode:agent JSON object into the Greptile-shaped score.
// The score is the pull request's quality. Reviewer confidence is how sure the review is.
// post-review.mjs is the only writer of the "Confidence: N/5" line.

const ANCHOR_TO_FIVE = new Map([
  [100, 5],
  [75, 4],
  [50, 3],
  [25, 2],
  [0, 1],
]);

export function scoreReview(review) {
  if (!review || typeof review !== "object") {
    return { confidence: 0, reviewerConfidence: 1, counts: emptyCounts(), stop: true, reason: "review JSON was missing" };
  }
  if (review.status !== "complete") {
    return {
      confidence: 0,
      reviewerConfidence: 1,
      counts: emptyCounts(),
      stop: true,
      reason: review.reason || `review status was ${review.status || "missing"}`,
    };
  }
  const findings = Array.isArray(review.findings) ? review.findings.filter((finding) => finding && finding.pre_existing !== true) : [];
  const counts = emptyCounts();
  for (const finding of findings) {
    if (counts[finding.severity] !== undefined) counts[finding.severity] += 1;
  }
  let confidence = 5;
  if (counts.P0 >= 2) confidence = 1;
  else if (counts.P0 === 1) confidence = 2;
  else if (counts.P1 > 0) confidence = 3;
  else if (counts.P2 > 0) confidence = 4;
  return {
    confidence,
    reviewerConfidence: reviewerConfidence(findings),
    counts,
    stop: false,
    reason: "",
  };
}

export function summaryMarkdown(review, scored, head) {
  const findings = Array.isArray(review?.findings) ? review.findings : [];
  const lines = [
    "<!-- reviewloop -->",
    "## Reviewloop",
    "",
    `Confidence: ${scored.confidence}/5`,
    `Reviewer confidence: ${scored.reviewerConfidence}/5`,
    `Head: ${head}`,
    `Review status: ${review?.status || "missing"}`,
    "",
    `P0: ${scored.counts.P0}, P1: ${scored.counts.P1}, P2: ${scored.counts.P2}, P3: ${scored.counts.P3}`,
  ];
  if (scored.reason) lines.push("", scored.reason);
  if (review?.verdict) lines.push("", `Verdict: ${review.verdict}`);
  const actionable = findings.filter((finding) => finding && finding.pre_existing !== true && finding.severity !== "P3");
  const notes = findings.filter((finding) => finding && finding.pre_existing !== true && finding.severity === "P3");
  const prior = findings.filter((finding) => finding && finding.pre_existing === true);
  lines.push("", "### Findings");
  if (actionable.length === 0) lines.push("", "None.");
  else lines.push("", ...actionable.map(findingLine));
  if (notes.length) lines.push("", "### Notes", "", ...notes.map(findingLine));
  if (prior.length) lines.push("", "### Pre-existing", "", ...prior.map(findingLine));
  lines.push(
    "",
    "P0, P1, and P2 are inline threads. P3 stays in this summary. A confidence of 0 means the review did not finish; do not treat it as a code grade.",
  );
  return lines.join("\n");
}

export function inlineBody(finding) {
  const parts = [
    "<!-- reviewloop -->",
    `**${finding.severity}** ${finding.title || "Finding"}`,
  ];
  if (finding.why_it_matters) parts.push("", finding.why_it_matters);
  if (finding.suggested_fix) parts.push("", `Suggested fix: ${finding.suggested_fix}`);
  return parts.join("\n").slice(0, 6000);
}

function findingLine(finding) {
  const where = finding.file ? `${finding.file}:${finding.line || "?"}` : "general";
  return `- ${finding.severity || "?"} ${where} — ${finding.title || "Finding"}`;
}

function reviewerConfidence(findings) {
  const anchors = findings
    .map((finding) => finding.confidence)
    .filter((anchor) => ANCHOR_TO_FIVE.has(anchor));
  if (anchors.length === 0) return 5;
  const lowest = Math.min(...anchors);
  return ANCHOR_TO_FIVE.get(lowest);
}

function emptyCounts() {
  return { P0: 0, P1: 0, P2: 0, P3: 0 };
}

function selfTest() {
  const complete = (findings) => ({ status: "complete", verdict: "Ready with fixes", findings });
  const expect = (label, actual, wanted) => {
    if (actual !== wanted) throw new Error(`${label}: got ${actual}, wanted ${wanted}`);
  };
  expect("empty", scoreReview(complete([])).confidence, 5);
  expect("p2", scoreReview(complete([{ severity: "P2", pre_existing: false, confidence: 100 }])).confidence, 4);
  expect("p1", scoreReview(complete([{ severity: "P1", pre_existing: false, confidence: 75 }])).confidence, 3);
  expect("p0", scoreReview(complete([{ severity: "P0", pre_existing: false, confidence: 75 }])).confidence, 2);
  expect("two p0", scoreReview(complete([
    { severity: "P0", pre_existing: false, confidence: 100 },
    { severity: "P0", pre_existing: false, confidence: 100 },
  ])).confidence, 1);
  expect("p3", scoreReview(complete([{ severity: "P3", pre_existing: false, confidence: 75 }])).confidence, 5);
  expect("prior", scoreReview(complete([{ severity: "P0", pre_existing: true, confidence: 100 }])).confidence, 5);
  expect("failed", scoreReview({ status: "failed", reason: "no" }).confidence, 0);
  expect("failed stops", scoreReview({ status: "failed" }).stop, true);
  expect("reviewer low", scoreReview(complete([{ severity: "P2", pre_existing: false, confidence: 50 }])).reviewerConfidence, 3);
  const text = summaryMarkdown(complete([]), scoreReview(complete([])), "abc");
  if (!text.includes("<!-- reviewloop -->") || !text.includes("Confidence: 5/5") || !text.includes("Head: abc")) {
    throw new Error("summary missing the parse contract");
  }
  console.log("score-review self-test ok");
}

if (import.meta.url === `file://${process.argv[1]}`) {
  if (process.argv[2] === "--self-test") selfTest();
  else {
    const fs = await import("node:fs");
    const review = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
    const scored = scoreReview(review);
    console.log(JSON.stringify(scored));
  }
}
