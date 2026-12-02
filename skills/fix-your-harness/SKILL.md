---
name: fix-your-harness
description: "Turn a slow, costly, or inconsistent skill into deterministic code: mark each step judgement or no-judgement, move the costliest no-judgement one into a script, list, cache, checker, rule, or template, and prove the gain with before/after runs. Use to audit, benchmark, harden, or token-trim a skill or repeatable workflow."
---

# Fix Your Harness

Most of what looks like model quality is what the harness already decided. A
skill asks the model to re-derive the same six decisions every run. A harness
decides them once, in code, and hands the model only the part that needs
judgement.

One loop, one decision at a time:

```
run x5  ->  mark the guesses  ->  move one  ->  run x5 again  ->  compare  ->  next
```

Keep a change only if the numbers moved and nothing got worse.

## Two modes

### Mode A: audit (changes nothing)

Trigger: "audit this skill", "why is this slow / expensive / inconsistent",
"where are the tokens going".

Read the skill. Do not edit it. Return exactly four things:

1. **The table.** Every step it performs, in order, one line each, marked
   `JUDGEMENT` or `NO JUDGEMENT`. No judgement means a person with a checklist
   would do it the same way every time.
2. **One step.** For each NO JUDGEMENT step, name what replaces it: a list, a
   script, a cache, a checker, a rule, or a template. Then name the single step
   that costs the most time or tokens today, and why.
3. **Five questions.** Yes or no questions anyone can ask of a run's *output* to
   know it worked. Not "did it look right" - things a second person could check
   without watching the model.
4. **The command.** How to run this skill five times on one input, headless,
   saving each run's machine-readable output so time, turns, and token use can be
   read back.

Nothing else. No rewrite, no roadmap beyond the one step.

### Mode B: change (one decision)

Trigger: the user approved a step, or says "do it".

Make exactly the change named as the first step. Put any script, list, or
template inside the skill's own folder and update `SKILL.md` to point at it.
Change nothing else about the skill.

Then run the same five inputs and return one before/after table: time, turns,
tokens, cost, and pass/fail on the five questions. If the numbers moved the right
way and nothing got worse, keep it and go round again with the next step. If not,
put it back. Either way you now know, and you did not guess.

## The five rules

1. **Baseline before you touch anything.** Five runs, same input, headless.
   Without a baseline the next round is an opinion.
2. **One decision per round.** Two changes at once and you cannot say which one
   did what. The loop is slow on purpose.
3. **Same inputs, same order.** Variance across different inputs measures the
   input, not the harness.
4. **Regression beats improvement.** Anything that passed before must still pass.
   A faster run that fails the five questions is a worse run.
5. **Scripts live in the skill's folder**, so the determinism travels with the
   skill instead of living in someone's head.

## Measures

| measure | what it is | how to get it |
| --- | --- | --- |
| time | seconds per run, wall clock | `scripts/bench.sh` |
| turns | times round the model loop | the harness's own session log or CLI JSON |
| tokens | what the model wrote and read | CLI JSON output, not prose |
| cost | at API rates, or "flat" on a subscription | CLI JSON output |
| pass | the five yes/no questions | a person, or the model against stated criteria |

Five runs is the convention benchmarks use, not a law. It exists to separate a
real change from a lucky run.

## Scripts

Both are dependency-free (`sh`, `awk`, `python3`) and write plain files.

```sh
# structural audit: what is always loaded, what is cited and missing,
# which steps are already mechanical, where commands are duplicated
scripts/audit-skill.sh path/to/skill

# five headless runs, then the table
scripts/bench.sh -n 5 -o .bench/after -- <the exact command>

# before/after, with deltas and a regression flag
scripts/bench.sh --compare .bench/before .bench/after
```

`scripts/bench.sh` calls `scripts/tokens.py` on each run's output to read token
and cost fields out of whatever JSON the harness printed. Neither is worth
editing per harness: if the numbers come back empty, your CLI writes them under
different names and the fix is one line in `tokens.py`.

What the scripts will not do: decide which steps are judgement, or grade the five
questions. Those stay with you and the model, because they are the only part of
the loop that is not mechanical. Do not fake them with a script to make the table
look complete.

## Source

Method and the audit prompt come from **Fix Your Harness**, Glitch Cat Club field
notes, 2 September 2026 (Kem, Glitch Cat Club):
<https://claude.ai/artifact/WwEhQDEVHT6NEWp7yzRF8M>. The loop and the judgement /
no-judgement test are theirs. Full method, worked example, and sources are in
[reference/method.md](reference/method.md).
