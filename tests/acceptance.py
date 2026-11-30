"""Acceptance tests for server.py against a running server.

Usage:
  MCP_API_KEY=test-key python server.py &      # test-key is a test-only value
  MCP_API_KEY=test-key python tests/acceptance.py [http://127.0.0.1:8000/mcp]
"""

from __future__ import annotations

import asyncio
import base64
import hashlib
import json
import re
import time
import os
import sys
import urllib.error
import urllib.request
from pathlib import Path

from fastmcp import Client
from fastmcp.client.transports import StreamableHttpTransport
from fastmcp.skills import Skill, SkillsClientExtension

URL = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:8000/mcp"
KEY = os.environ["MCP_API_KEY"]
SKILLS = Path(__file__).resolve().parent.parent / "skills"
FAILS: list[str] = []
URI_MAP = {k: v for k, v in json.loads((SKILLS.parent / "skill_uri_map.json").read_text()).items() if not k.startswith("_")}
URI_MAP_INV = {v: k for k, v in URI_MAP.items()}
KW = ["brainstorm", "compound", "confidence", "plan", "review", "work"]


def folder(sid: str) -> Path:
    """On-disk folder of a public skill id."""
    return SKILLS / URI_MAP.get(sid, sid)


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


def bytes_of(contents) -> bytes:
    """Resource contents as bytes. Spec resources with a non-text/* mime type are blobs."""
    item = contents[0]
    blob = getattr(item, "blob", None)
    return base64.b64decode(blob) if blob is not None else item.text.encode("utf-8")


def spec_ids(ids: list[str]) -> list[str]:
    """Skill ids the server can serve through the official extension (same check as server.py)."""
    ok = []
    for sid in ids:
        try:
            if sid not in URI_MAP:  # mapped skills are served under a rewritten name
                Skill.from_directory(folder(sid))
            ok.append(sid)
        except (OSError, ValueError):
            pass
    return ok


def served(sid: str, rel: str) -> bytes:
    """Bytes the official extension serves: disk bytes, except mapped skills get their frontmatter name rewritten."""
    data = (folder(sid) / rel).read_bytes()
    if sid in URI_MAP and rel == "SKILL.md":
        data = re.sub(rb"(?m)^name:.*$", b"name: " + sid.encode(), data, count=1)
    return data


def digest(path: Path) -> str:
    return "sha256:" + hashlib.sha256(path.read_bytes()).hexdigest()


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
        disk_ids = sorted(URI_MAP_INV.get(p.parent.relative_to(SKILLS).as_posix(), p.parent.relative_to(SKILLS).as_posix()) for p in SKILLS.rglob("SKILL.md"))
        check(ids == disk_ids, f"list_skills ids {ids}")
        for s in skills:
            check(bool(s["name"]) and bool(s["description"]), f"{s['id']}: name={s['name']!r}, {len(s['files'])} files")
            for f in s["files"]:
                assert (folder(s["id"]) / f).is_file(), f
            disk = (folder(s["id"]) / "SKILL.md").read_text()
            got = text_of(await c.call_tool("load_skill", {"skill_id": s["id"]}))
            check(got == disk, f"load_skill({s['id']}) byte-equal ({len(got)} chars)")
            res = text_of(await c.read_resource(f"skill://{s['id']}"))
            check(res == disk, f"resource skill://{s['id']} byte-equal")
            res2 = bytes_of(await c.read_resource(f"skill://{s['id']}/SKILL.md")).decode()
            check(res2.encode() == served(s["id"], "SKILL.md"), f"resource skill://{s['id']}/SKILL.md byte-equal (name rewritten for mapped ids)")
            if s["files"]:
                f = next((x for x in s["files"] if x.endswith((".md", ".sh", ".py"))), s["files"][0])
                disk_f = (folder(s["id"]) / f).read_text()
                got = text_of(await c.call_tool("read_skill_file", {"skill_id": s["id"], "relative_path": f}))
                check(got == disk_f, f"read_skill_file({s['id']}, {f}) byte-equal")
                res = bytes_of(await c.read_resource(f"skill://{s['id']}/{f}"))
                check(res == (folder(s["id"]) / f).read_bytes(), f"resource skill://{s['id']}/{f} byte-equal")
        templates = [t.uriTemplate for t in await c.list_resource_templates()]
        check(len(templates) == 2, f"resource templates {templates}")
        check(not any("_" in i or ":" in i for i in ids if i.startswith("kw")), "legacy ids are URI-safe (no kw_ or ':')")
        check(all(f"kw-{n}" in ids for n in KW), "legacy list_skills returns kw-* ids")
        for n in KW:  # legacy tools accept both the URI-safe id and the original folder id
            a = text_of(await c.call_tool("load_skill", {"skill_id": f"kw-{n}"}))
            b = text_of(await c.call_tool("load_skill", {"skill_id": f"kw_{n}"}))
            up = (SKILLS / f"kw_{n}" / "SKILL.md").read_text()
            check(a == b == up, f"load_skill kw-{n} == kw_{n} == upstream bytes")
        r1 = text_of(await c.read_resource("skill://kw_plan")); r2 = text_of(await c.read_resource("skill://kw-plan"))
        check(r1 == r2 == (SKILLS / "kw_plan" / "SKILL.md").read_text(), "legacy resource skill://kw_plan and skill://kw-plan")
        await expect_error(c.call_tool("read_skill_file", {"skill_id": "kw-plan", "relative_path": "../../.env"}), "read_skill_file(kw-plan, ../../.env)")
        excluded = sorted(set(ids) - set(spec_ids(ids)))
        for sid in excluded:
            got = text_of(await c.call_tool("load_skill", {"skill_id": sid}))
            check(got == (folder(sid) / "SKILL.md").read_text(), f"spec-invalid {sid} still served by load_skill")

        # 4. Traversal
        for sid in ["../server.py", "..", "", ".", "agents", "/etc", "fix-your-skills/../../..", "../.git"]:
            await expect_error(c.call_tool("load_skill", {"skill_id": sid}), f"load_skill({sid!r})")
        for rel in ["../../.env", "../../../server.py", "/etc/passwd", "..", ".", "../ce-plan/SKILL.md", "scripts/../../../../server.py"]:
            await expect_error(
                c.call_tool("read_skill_file", {"skill_id": "fix-your-skills", "relative_path": rel}),
                f"read_skill_file(fix-your-skills, {rel!r})",
            )
        await expect_error(c.call_tool("read_skill_file", {"skill_id": "../..", "relative_path": "server.py"}), "read_skill_file('../..', 'server.py')")
        for uri in ["skill://../server.py", "skill://fix-your-skills/../../server.py",
                    "skill://fix-your-skills/%2e%2e/%2e%2e/server.py", "skill://%2e%2e/server.py",
                    "skill://fix-your-skills/../ce-plan/SKILL.md"]:
            await expect_error(c.read_resource(uri), f"resource {uri}")

    # 5. Official Skills extension (io.modelcontextprotocol/skills, SEP-2640)
    async with Client(transport, extensions=[SkillsClientExtension()]) as c:
        exts = (c.server_capabilities.extensions or {}).keys()
        check("io.modelcontextprotocol/skills" in exts, f"server declares skills extension {list(exts)}")
        check(c.server_capabilities.resources is not None, "server declares resources capability")
        t0 = time.monotonic()
        official = await c.list_skills()
        print(f"INFO skills/list took {time.monotonic() - t0:.2f}s for {len(official)} skills")
        by_id = {e.uri.removeprefix("skill://").removesuffix("/SKILL.md"): e for e in official}
        check(sorted(by_id) == spec_ids(ids), f"official ids == spec-valid legacy ids ({len(by_id)})")
        bad = []
        for sid, e in by_id.items():
            fm = e.frontmatter.model_dump()
            if e.uri != f"skill://{sid}/SKILL.md" or fm.get("name") != sid.split("/")[-1] or not fm.get("description"):
                bad.append(f"{sid}: entry")
            uris = {r.uri for r in e.resources}
            if f"skill://{sid}/SKILL.md" not in uris:
                bad.append(f"{sid}: no SKILL.md resource")
            for r in e.resources:
                data = served(sid, r.uri.removeprefix(f"skill://{sid}/"))
                if r.digest != "sha256:" + hashlib.sha256(data).hexdigest() or r.size != len(data):
                    bad.append(f"{r.uri}: digest/size")
        check(not bad, f"official entries: uri, frontmatter, sha256 digest + size match disk {bad[:5]}")

        e = await c.get_skill("skill://kw-plan/SKILL.md")
        check(e.uri == "skill://kw-plan/SKILL.md" and e.frontmatter.model_dump()["name"] == "kw-plan",
              "skills/get skill://kw-plan/SKILL.md")
        md = bytes_of(await c.read_resource("skill://kw-plan/SKILL.md"))
        check(md == served("kw-plan", "SKILL.md"), "resources/read skill://kw-plan/SKILL.md byte-equal")

        sid = "fix-your-skills"
        e = await c.get_skill(f"skill://{sid}/SKILL.md")
        files = sorted(r.uri.removeprefix(f"skill://{sid}/") for r in e.resources)
        check(len(files) > 1 and "SKILL.md" in files, f"skills/get {sid}: {files}")
        for f in files:
            got = bytes_of(await c.read_resource(f"skill://{sid}/{f}"))
            check(got == served(sid, f), f"resources/read skill://{sid}/{f} byte-equal")

    print(f"\n{len(FAILS)} failure(s)")
    sys.exit(1 if FAILS else 0)


asyncio.run(main())
