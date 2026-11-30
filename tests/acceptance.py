"""Acceptance tests for server.py against a running server.

Usage:
  MCP_API_KEY=test-key python server.py &      # test-key is a test-only value
  MCP_API_KEY=test-key python tests/acceptance.py [http://127.0.0.1:8000/mcp]
"""

from __future__ import annotations

import asyncio
import json
import os
import sys
import urllib.error
import urllib.request
from pathlib import Path

from fastmcp import Client
from fastmcp.client.transports import StreamableHttpTransport

URL = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:8000/mcp"
KEY = os.environ["MCP_API_KEY"]
SKILLS = Path(__file__).resolve().parent.parent / "skills"
FAILS: list[str] = []


def check(cond: bool, label: str) -> None:
    print(("PASS " if cond else "FAIL ") + label)
    if not cond:
        FAILS.append(label)


def raw_post(path: str = "", headers: dict | None = None) -> int:
    body = json.dumps({
        "jsonrpc": "2.0", "id": 1, "method": "initialize",
        "params": {"protocolVersion": "2025-06-18", "capabilities": {},
                   "clientInfo": {"name": "t", "version": "0"}},
    }).encode()
    h = {"Content-Type": "application/json", "Accept": "application/json, text/event-stream"}
    h.update(headers or {})
    req = urllib.request.Request(URL + path, data=body, headers=h, method="POST")
    try:
        with urllib.request.urlopen(req) as r:
            return r.status
    except urllib.error.HTTPError as e:
        return e.code


def raw_get(url: str) -> int:
    try:
        with urllib.request.urlopen(url) as r:
            return r.status
    except urllib.error.HTTPError as e:
        return e.code


def text_of(result) -> str:
    return result.content[0].text if hasattr(result, "content") else result[0].text


async def expect_error(coro, label: str) -> None:
    try:
        out = await coro
    except Exception as e:  # noqa: BLE001
        check(True, f"{label} -> rejected: {str(e)[:100]}")
        return
    check(False, f"{label} -> NO ERROR, returned {str(out)[:80]}")


async def main() -> None:
    # 2. Auth
    base = URL.rsplit("/mcp", 1)[0]
    s = raw_post(); check(s == 401, f"no token -> {s}")
    s = raw_post(headers={"Authorization": "Bearer wrong"}); check(s == 401, f"wrong token -> {s}")
    s = raw_post(headers={"Authorization": f"Basic {KEY}"}); check(s == 401, f"wrong scheme -> {s}")
    s = raw_post(headers={"Authorization": f"Bearer {KEY}"}); check(s == 200, f"right token -> {s}")
    s = raw_get(base + "/.well-known/oauth-protected-resource"); check(s == 401, f"other route, no token -> {s}")

    transport = StreamableHttpTransport(URL, headers={"Authorization": f"Bearer {KEY}"})
    async with Client(transport) as c:
        # 3. Accuracy
        skills = (await c.call_tool("list_skills")).structured_content["result"]
        ids = [s["id"] for s in skills]
        disk_ids = sorted(p.parent.relative_to(SKILLS).as_posix() for p in SKILLS.rglob("SKILL.md"))
        check(ids == disk_ids, f"list_skills ids {ids}")
        for s in skills:
            check(bool(s["name"]) and bool(s["description"]), f"{s['id']}: name={s['name']!r}, {len(s['files'])} files")
            for f in s["files"]:
                assert (SKILLS / s["id"] / f).is_file(), f
            disk = (SKILLS / s["id"] / "SKILL.md").read_text()
            got = text_of(await c.call_tool("load_skill", {"skill_id": s["id"]}))
            check(got == disk, f"load_skill({s['id']}) byte-equal ({len(got)} chars)")
            res = text_of(await c.read_resource(f"skill://{s['id']}"))
            check(res == disk, f"resource skill://{s['id']} byte-equal")
            res2 = text_of(await c.read_resource(f"skill://{s['id']}/SKILL.md"))
            check(res2 == disk, f"resource skill://{s['id']}/SKILL.md byte-equal")
            if s["files"]:
                f = next((x for x in s["files"] if x.endswith((".md", ".sh", ".py"))), s["files"][0])
                disk_f = (SKILLS / s["id"] / f).read_text()
                got = text_of(await c.call_tool("read_skill_file", {"skill_id": s["id"], "relative_path": f}))
                check(got == disk_f, f"read_skill_file({s['id']}, {f}) byte-equal")
                res = text_of(await c.read_resource(f"skill://{s['id']}/{f}"))
                check(res == disk_f, f"resource skill://{s['id']}/{f} byte-equal")
        templates = [t.uriTemplate for t in await c.list_resource_templates()]
        check(len(templates) == 2, f"resource templates {templates}")

        # 4. Traversal
        for sid in ["../server.py", "..", "", ".", "automations", "/etc", "automations/heartbeat/../../..", "../.git"]:
            await expect_error(c.call_tool("load_skill", {"skill_id": sid}), f"load_skill({sid!r})")
        for rel in ["../../.env", "../../../server.py", "/etc/passwd", "..", ".", "../fix-your-harness/SKILL.md", "scripts/../../../../server.py"]:
            await expect_error(
                c.call_tool("read_skill_file", {"skill_id": "automations/heartbeat", "relative_path": rel}),
                f"read_skill_file(heartbeat, {rel!r})",
            )
        await expect_error(c.call_tool("read_skill_file", {"skill_id": "../..", "relative_path": "server.py"}), "read_skill_file('../..', 'server.py')")
        for uri in ["skill://../server.py", "skill://automations/heartbeat/../../../server.py",
                    "skill://automations/heartbeat/%2e%2e/%2e%2e/%2e%2e/server.py", "skill://%2e%2e/server.py",
                    "skill://automations/heartbeat/../../agents/fix-your-harness/SKILL.md"]:
            await expect_error(c.read_resource(uri), f"resource {uri}")

    print(f"\n{len(FAILS)} failure(s)")
    sys.exit(1 if FAILS else 0)


asyncio.run(main())
