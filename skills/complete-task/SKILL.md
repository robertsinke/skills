---
name: complete-task
description: Mark a task done in Roma (via Executor) and archive its local markdown file. Use when the user says "complete", "finish", "done with", "tick off" or "close" a task, by Roma id (PERS-2), file name or title.
---

# Complete a task

Roma is reached through the Executor MCP (`tools.roma.*`). The bundled `scripts/roma-sync.py` (needs the key in `~/.config/roma-sync/key`) does the one-way pull and archive; it is also what the launchd job runs.

1. **Find the file.** Match the user's id, file name or title to a file in `tasks/` or `ideas/` (grep titles if needed; confirm if several match). Read its `roma_id:` (e.g. `PERS-2`). No `roma_id` means it is not a Roma task: stop and say so.
2. **Find the Roma item.** Executor `call` with `tools.roma.list_items`, input `{ taskStatus: ["todo","inProgress"], query: "<title>", limit: 20 }` and the accountId from `search`. Pick the item whose `identifier` equals the `roma_id`; its `id` (UUID) is the `itemId`. If none is open, it is already done in Roma: skip to step 4.
3. **Complete it in Roma.** `tools.roma.update_items` with `{ items: [{ itemId }], taskStatus: "completed" }`. Check the result shows `completed`.
4. **Archive locally.** Add `completed: <today YYYY-MM-DD>` as the last frontmatter line, before the closing `---`, with the Edit tool. macOS `sed` cannot insert it, so don't use it. Do not touch the body. Then run `python3 <this skill's folder>/scripts/roma-sync.py` (set `ROMA_TASKS_ROOT` if the tasks root is not `~/dev/home/tasks`): it moves files whose task is no longer open in Roma into `completed/` and regenerates `today.md`, `this-week.md`, `next-week.md`.
5. **Report** in two lines: Roma status, and the file's new location.

Never delete the file or edit its body. If the Roma call fails, leave the file where it is and show the error.
