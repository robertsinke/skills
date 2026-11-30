# Outline format (single source for chat text and diagram)

Write the tree once as an indented outline. Paste it in chat as the text tree, and pass the same file to `scripts/render.mjs`. The script builds the Mermaid and the Pele SVG from it, so they cannot drift apart.

```
Why did signup conversion fall 4% to 3%?
  1. Traffic quality
    1.1 Channel mix shifted — test: conversion by channel *
    1.2 Targeting changed — test: ad audience diff
  2. Landing to form
    2.1 Page or copy change — test: release log
    2.2 Load time or errors — test: RUM data
  3. Form to account
    3.1 New required field — test: field drop-off *
    3.2 Verification failure — test: email/SMS delivery
```

Rules:
- Line 1 is the root problem (no indent). Every level indents exactly 2 spaces, +1 level per line at most.
- Number nodes (1, 1.1, 1.2).
- ` — test: ...` stays in the chat text, and the diagram drops it.
- A trailing ` *` marks a priority leaf (highlighted in the diagram).
- Keep labels under ~40 characters before the test. Max 5 children per node, 3 levels.
