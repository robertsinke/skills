# The method, in full

Source: **Fix Your Harness**, Glitch Cat Club field notes, 2 September 2026
(Kem, Glitch Cat Club) - <https://claude.ai/artifact/WwEhQDEVHT6NEWp7yzRF8M>.
This file restates the method; the prompts in section 4 are theirs, unchanged.

## 1. What a harness is

No vendor defines the word. It is the loop around the model, and it has three
parts:

| part | what it is | left to the model | your edit |
| --- | --- | --- | --- |
| **remembers** | what the model sees each turn | it re-derives the task every turn | instructions, memory files, what gets compacted |
| **hands over** | tools, sources, which model does which step | it guesses the tool, spends tokens finding out, guesses differently tomorrow | tool definitions, source lists, per-step model choice |
| **decides** | the order, what may run, when it stops, what is checked | it stops when it feels done and marks its own work | permissions, hooks, checkers, exit rules |

Everything outside the model is code, and code does the same thing every time.
That is the whole lever: you cannot change the model's next release, you can
change the harness today.

Four things you have already watched happen in a session, none of which is the
model being clever:

- a sub-agent spawning with its own context - a Markdown file in `.claude/agents/`
- a permission prompt before a command ran - allow/deny rules in `settings.json`
- the context compacting mid-session - a summarisation step, by hand or automatic
- something running before or after a tool - a hook, at one of the loop's fixed points

## 2. The five step loop

1. **Baseline.** Five runs, same input, headless. The JSON at the end has time,
   turns, and cost. Write them down.
2. **Name the guesses.** Mark every step judgement or no judgement. No judgement
   means a checklist would do it the same way every time.
3. **Move one.** The no-judgement step that costs most becomes a list, a script, a
   cache, a checker, a rule, or a template.
4. **Same five again.** It counts only if the numbers moved and nothing got worse.
   What passed before must pass now.
5. **Next one.** One decision at a time, so you always know which change did what.

Five runs is the convention benchmarks use, not a law. Anthropic's guidance for
agents is the same shape: start from real failures, track latency, tokens, cost,
and error rate on a fixed set of inputs.

## 3. The worked example

Task: a five-item digest on a topic, each item with a title, two sentences, and a
link, laid out as a newsletter page. Run three times on the same topic, same
model, twice.

| decision | the skill (model decides each run) | the harness (decided once, in code) |
| --- | --- | --- |
| sources | a fresh web search every run | eight fixed sources - a list |
| reader | the model, every page in full | a script fetches and shortlists - a script |
| re-reads | everything, every run | each source once a day - a cache |
| links | nobody checks | every link opened before it counts - a checker |
| stop | when it feels done | check passes, or one retry - a rule |
| layout | whatever it fancies, if it remembers | the same page every time - a template |

Result, same model both ways:

| measure | skill | harness |
| --- | --- | --- |
| pages that came back | 1 of 3 runs | 3 of 3 runs |
| time per run | 2m 32s | 36s |
| turns round the loop | 21 | 8 |
| tokens the model wrote | 10,328 | 2,468 |
| cost | 5x | 1x |

## 4. The two prompts, verbatim

**Audit (changes nothing).** Run in the folder that holds the skill.

> Read the skill at [path to SKILL.md]. Do not change it.
>
> 1. List every step it performs, in order, one line each.
> 2. Mark each step JUDGEMENT or NO JUDGEMENT. No judgement means a person with a
>    checklist would do it the same way every time.
> 3. For each NO JUDGEMENT step, name what replaces it: a list, a script, a cache,
>    a checker, a rule or a template. Then name the one step that costs the most
>    time or tokens today, and why.
> 4. Write five yes or no questions I can ask of any run's output to know it worked.
> 5. Give me a command for my operating system that runs this skill five times on
>    one input, headless and saves each run's JSON output so I can read the time,
>    turns and cost.
>
> Output: the table, the one step to fix first, the five questions, the command.
> Nothing else.

**Change (after the baseline).**

> Make the change you named as the first step. Put any script, list or template
> inside the skill's own folder and update SKILL.md to use it. Change nothing else
> about the skill.
>
> Then run the same five inputs headless, save each run's JSON and show me one
> table: before and after, with time, turns, cost and my five yes or no questions.
>
> If the numbers moved and nothing got worse, keep it and go round again with the
> next step. If not, put it back. Either way you now know, and you did not guess.

## 5. Evidence behind the framing

- OpenAI, *How enabling two settings tripled our scores on the ARC-AGI-3 benchmark*,
  29 July 2026: 13.3% to 38.3%, six times fewer tokens, same model, two settings.
- *Scaffold Effects on GAIA: A Controlled Comparison*, arXiv 2606.08529: up to 28
  points of difference within one model.
- *The Scaffold Effect in Coding Agents: Harness Choice as a Hidden Variable*, arXiv
  2607.22585: 40x tokens per solved task, 0 to 8 points of score.
- Anthropic, *Demystifying evals for AI agents*: 20 to 50 tasks, the metric set,
  pass^k. pass^k originates in Sierra's tau-bench, arXiv 2406.12045.
- Glitch Cat Club's own runs, 2 September 2026: 50 runs across five topics without
  the layout step, then six on one topic with it; same model, same prompt, same
  grader both ways.

Caveat worth keeping: the model-improvement half of their argument is about
Anthropic's Fable 5.1 release and does not transfer. The harness half is the part
that holds, because it is a property of your setup, not of a vendor.
