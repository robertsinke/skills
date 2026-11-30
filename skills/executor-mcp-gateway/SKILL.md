---
name: executor-mcp-gateway
description: "Use the selected Executor MCP surface as the gateway for discovering and calling integrations. Local Executor and Executor Cloud are separate catalogs: discover against the endpoint you will call, and never assume a local computer integration is available remotely. Read this when using Executor, looking for an MCP tool, or checking whether a capability is reachable."
trigger: auto
---

# Executor is the MCP gateway

Executor is a gateway, not a static tool list. The endpoint determines the
catalog, connections, permissions, and reachable tools.

## Separate surfaces

- **Local Executor** (`executor`, exposed as `mcp__executor__*`) runs against the
  laptop's local connections and computer-bound integrations.
- **Executor Cloud** (`executor cloud`, exposed as `mcp__executor_cloud__*`) runs
  against its hosted connections and remote integrations.

These catalogs are independent. `paper`, `pencil`, and `monologue` are examples
of local computer integrations; do not assume they exist in Executor Cloud.
The examples in this file are orientation only, never an inventory.

## Discovery, in order

1. Call `capabilities({})` on the **specific Executor endpoint** when available.
   Use its structured `surface`, `mode`, `skills`, and live integration summary
   to choose the endpoint and tool family.
2. Call `skills({ name: "execute" })` on that same endpoint. Its response is the
   authoritative, current guide for that surface. Do not copy a tool list from
   this file or another endpoint.
3. Inside that endpoint's `execute` sandbox, inspect saved connections when
   needed:

   ```ts
   const result = await tools.executor.coreTools.connections.list({});
   if (!result.ok) return result;
   return result.data.connections;
   ```

   This reports connection addresses and health. It is not a substitute for tool
   search.

4. Search the live tool catalog, then read the exact schema:

   ```ts
   const { items, total, hasMore, nextOffset } =
     await tools.search({ query: "create calendar event", limit: 12 });
   const details = await tools.describe.tool({ path: items[0].path });
   // details.inputTypeScript / outputTypeScript / typeScriptDefinitions
   ```

   Narrow with `tools.search({ namespace: "github", query: "issues" })` when the
   integration is already known. Fetch `nextOffset` when `hasMore` is true.

5. Call the **full path returned by search**. Never guess a namespace, owner,
   connection, or tool name:

   ```ts
   const result = await tools.<integration>.<owner>.<connection>.<tool>(args);
   ```

## Availability rule

If a directly mounted MCP server disappears, check the selected Executor
surface's live `skills`, connections, and tool search before declaring the
capability unavailable. A degraded connection may still expose usable tools;
search and test the specific namespace.

## Sandbox rules

- `tools` is a lazy proxy. `Object.keys(tools)`, spread, and `for...in` throw.
- Return ordinary structured data. Use `emit(...)` for user-visible content,
  MCP content blocks, and `ToolFile` attachments.
- Do not use `fetch`; all outbound calls go through `tools.*`.
- Results are a union: `{ ok: true, data }` or `{ ok: false, error }`. Branch on
  `result.ok`.
- HTTP-backed tools may include `http: { status, headers }`; use headers for
  pagination and rate limits.
- Filter large collections in sandbox code instead of making one call per item.
- TypeScript annotations are stripped before execution; decorators and `enum`
  are unsupported.
- If execution pauses, resume it with the returned `resumePayload`.

## App list in AGENTS.md

`scripts/executor-tools.py` rewrites the block between `<!-- executor-apps:start/end -->` in `~/dev/home/AGENTS.md` (override with `EXECUTOR_AGENTS_MD`). A `sessionStart` hook (matcher `startup`, registered in `~/.hooks/manifest.json` for Claude, Codex, OpenCode) runs it once per new session, not per message.

- Source: Executor Cloud MCP (`https://mcp.executor.sh/mcp`) with the token in `~/.config/executor-cloud/token`. App slugs come from `execute` (`Object.keys(tools)`), names from `skills`.
- Descriptions: edit `scripts/app-descriptions.json` (slug -> when to use, what data it holds). It wins over Executor's text. Executor has no edit field for installed catalog apps, so this file is the home for them.
- Apps with no tools or a 401 are marked in their description. Update the file when that changes.
- Offline or no token: the script exits silently and the old block stays.
- Test: `python3 scripts/executor-tools.py --print` shows the block and writes nothing.
