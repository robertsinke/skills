---
name: mece
description: "Decompose a problem, question, or goal into Mutually Exclusive, Collectively Exhaustive (MECE) parts, using an issue tree. Use when the user says 'MECE', 'break this down', 'structure this problem', 'issue tree', 'what are all the causes/options/drivers of X', 'diagnose why X dropped', or has a vague, broad problem to split into non-overlapping, complete branches before analysis or planning."
---

# MECE decomposition

Split a problem into branches that do not overlap (mutually exclusive) and leave no gap (collectively exhaustive). Output is an issue tree plus a first action.

## Steps

1. **State the problem as one question.** Include scope, metric, and time frame. If vague, ask ONE clarifying question, then continue. Example: "Why did signup conversion fall from 4% to 3% in Q3?"
2. **Pick the tree type.**
   - Diagnose ("why"): causes tree.
   - Decide ("should we / which"): options or criteria tree.
   - Achieve ("how do we"): means tree.
   - Size/estimate ("how much"): formula tree.
3. **Pick ONE splitting principle per level.** One rule, applied to every branch at that level. Never mix principles in one level. Common principles:
   - Formula: revenue = traffic × conversion × price.
   - Process/time: before, during, after; funnel stages.
   - Stakeholder: customer, company, competitor, regulator.
   - Segment: region, product, channel, cohort.
   - Binary: X vs not-X (guarantees MECE by construction).
   - Internal vs external; controllable vs not.
4. **List 2–5 branches** under the principle. Name each with a short noun phrase. Add an "Other" branch only if you can state what it contains.
5. **Test each level.**
   - ME: pick any item. Does it fit exactly one branch? If two, redraw boundaries or change principle.
   - CE: is anything real missing? If unsure, add a catch-all or switch to a binary split.
6. **Recurse** on branches that matter (about 2–3 levels). Stop when a leaf is testable: you can name the data, test, or owner that resolves it. Do not expand branches already ruled out.
7. **Prioritize.** Mark the 1–3 leaves with the highest impact × likelihood, or cheapest to test first.

## Output format

```
Problem: <one question>
Tree type: <diagnose | decide | achieve | size>
Principle L1: <rule>

1. <Branch A>
   1.1 <Sub A1>  — test: <data/check>
   1.2 <Sub A2>  — test: <data/check>
2. <Branch B>
   ...
Check: ME ✔/✘ (<note>) · CE ✔/✘ (<note>)
Priority: <leaves> because <reason>
Next action: <one step, doable in under 2 minutes>
```

Max 5 branches per level. Always also render the tree as a diagram with Pele. Write scratch files to `/tmp`, never into the repo you are working in:

1. Write the outline once to `/tmp/mece/<slug>.txt` (format: [references/outline-format.md](references/outline-format.md)). Use the same text as the chat tree.
2. Run `node <skill-dir>/scripts/render.mjs /tmp/mece/<slug>.txt /tmp/mece/<slug>.html`. It builds the Mermaid and renders it, so text and diagram stay in sync.
3. Give the user the HTML path. If render fails, fix the outline and rerun; keep the text tree either way.

Skip the render only if the user asks for text only.

## Failure modes to catch

- **Overlap:** "Marketing issues" and "Low traffic" both claim the same cause. Fix: one principle per level.
- **Gap:** branches sound complete but miss a category. Fix: add binary split or explicit "Other: <what>".
- **Mixed levels:** a leaf sits beside a whole category. Fix: nest it.
- **Unequal depth by laziness:** expand only branches that matter, and say why others stop.
- **Forced MECE:** if no clean split exists, say so, use the closest principle, and note the overlap instead of hiding it.

## Example

Problem: Why did signup conversion fall from 4% to 3% in Q3?
Principle L1: funnel stage.

1. Traffic quality (who arrives)
   1.1 Channel mix shifted — test: conversion by channel, Q2 vs Q3
   1.2 Campaign targeting changed — test: ad audience diff
2. Landing → form (what they see)
   2.1 Page or copy change — test: release log, A/B history
   2.2 Load time / errors — test: RUM data
3. Form → account (what they do)
   3.1 New required field — test: field-level drop-off
   3.2 Verification failure — test: email/SMS delivery rate
Check: ME ✔ (each user is lost at exactly one stage) · CE ✔ (stages cover the full funnel)
Priority: 1.1 and 3.1 — cheapest queries, common causes.
Next action: Pull conversion by channel for Q2 vs Q3.
