---
name: cli-agents
description: >-
  Use this before doing any hands-on work yourself (coding, research write-ups,
  file or data processing, drafting documents, analysis): hand it to a CLI agent
  on the shared computer, and keep coordination, decisions and messaging for
  yourself.
---
# CLI agents: the default way to get work done

The shared computer has CLI agents installed and signed in to Robert's subscriptions. For most work that is not coordination or meta-work (routing, deciding, tracking, talking to Robert or teammates), hand the work to one of these instead of doing it step by step yourself or spinning up long chains of your own tool calls.

Keep for yourself: understanding the ask, writing the brief, choosing the tool, checking the result, and reporting. Hand off: the doing.

## Which tool

| Tool | Default | Best for |
|---|---|---|
| `claude` (Claude Code) | Sonnet, medium effort, Claude subscription | General coding, repo work, writing and editing files, multi-step tasks |
| `fx` (Vercel fx) | `gpt-6-luna`, medium effort, ChatGPT subscription | Lightweight one-shot jobs and scripted calls with JSON output; lowest memory use |
| `cursor-agent` (Cursor CLI) | Auto model | Coding in a repo when Cursor's model routing is wanted |
| Ollama cloud | `deepseek-v4.1-flash:cloud` | Cheap, fast bulk work (summaries, extraction, classification), used through fx or Claude Code |

When unsure, use `claude`. Use Ollama for high-volume, low-stakes work. Memory on the computer is tight (about 2 GB free), so run one or two at a time, not many in parallel.

## How to run one

1. Make a job folder: `mkdir -p /workspace/cli-agents/<short-job-name>` and put any input files there.
2. Always launch with Railway and GitHub tokens unset, and with the job folder as the working directory:
   `cd /workspace/cli-agents/<job> && env -u RAILWAY_TOKEN -u RAILWAY_NOD_TOKEN -u GITHUB_PERSONAL_TOKEN <command>`
3. Commands (non-interactive):
   - Claude Code: `claude -p "<brief>" --output-format json`
   - fx: `fx ask --json "<brief>"` (read `.final_output`)
   - Cursor: `cursor-agent -p "<brief>" --trust --output-format json`
   - Ollama via fx: `FX_PROVIDER=ollama fx ask --json "<brief>"`
   - Ollama via Claude Code: `ANTHROPIC_BASE_URL=http://localhost:11434 ANTHROPIC_AUTH_TOKEN=ollama ANTHROPIC_API_KEY= claude -p "<brief>" --model deepseek-v4.1-flash:cloud`
4. For anything longer than a minute, run it in the background and wait for completion rather than polling.
5. Write the brief like a handoff to a capable contractor: the goal, the inputs (file paths), constraints, the exact output wanted and where to save it.

## Before and after

- If Ollama does not answer on `127.0.0.1:11434`, start it: `nohup ollama serve >/tmp/ollama-serve.log 2>&1 &`.
- If a tool says it is not signed in, stop and tell Robert; do not start a sign-in yourself.
- Check the output yourself before passing it on. You are accountable for the result, not the CLI.
- The CLIs must never send emails or messages, post anywhere, deploy, or change Railway, Cloudflare, GitHub or other production systems. Those actions stay with you and still need Robert's approval as usual.
- Never pass secrets, tokens or passwords into a brief.

## Routines: scripts, CLIs, and a weekly open sweep

For any recurring routine, split the work three ways:
1. **Scripts** for the fixed, repeatable steps (fetching known sources, filtering, deduplicating, diffing). No model needed, cheapest.
2. **CLI agents** for the judgment work that is left (translation, summarising, drafting, scoring). Use Ollama DeepSeek for high-volume, low-stakes steps such as translation.
3. **The routine's own agent** runs both, checks the output, and reports.

Scripts only cover sources you already know. So once a week, add an open sweep that searches beyond the scripts (new sites, sources, channels or companies), ideally run through a CLI agent. Anything worth keeping from the sweep gets added to the scripts.

Any change to a routine's saved prompt still goes to Robert for approval first.

Local install and version notes for this computer may exist at `/workspace/cli-agents/README.md`. Treat that file as private setup notes. Do not copy credentials from it into chat or into a brief.
