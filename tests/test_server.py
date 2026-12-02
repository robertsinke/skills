"""Server behaviour, in process: URI forms, exclusions, extension listing, traversal, auth."""

from __future__ import annotations

import asyncio
import base64
import hashlib
import re

import pytest
from fastmcp import Client
from fastmcp.exceptions import ToolError
from fastmcp.skills import SkillsClientExtension
from starlette.middleware import Middleware
from starlette.testclient import TestClient

import server

EXCLUDED = []
ADDED = ["baoyu-article-illustrator", "complete-task", "fix-your-harness", "grill-with-docs", "i-have-adhd", "imessage", "search-skills", "today", "tomorrow", "wait-what"]
SAMPLES = [
    ("engineering/ce-debug", "ce-debug"),
    ("product/ce-plan", "ce-plan"),
    ("knowledge/kw-brainstorm", "kw-brainstorm"),
    ("product/domain-model", "domain-model"),
]


def run(coro):
    return asyncio.run(coro)


async def _read(c: Client, uri: str) -> bytes:
    item = (await c.read_resource(uri))[0]
    blob = getattr(item, "blob", None)
    return base64.b64decode(blob) if blob is not None else item.text.encode()


def _disk(folder: str, rel: str = "SKILL.md") -> bytes:
    return (server.SKILLS_DIR / folder / rel).read_bytes()


def test_uri_forms_resolve():
    async def go():
        async with Client(server.mcp) as c:
            for cat_path, flat in SAMPLES:
                entry = server.CATALOG.resolve(flat)
                want = _disk(entry.folder)
                if entry.name.startswith("kw-"):  # frontmatter name rewritten in memory
                    want = re.sub(rb"(?m)^name:.*$", b"name: " + entry.name.encode(), want, count=1)
                assert await _read(c, f"skill://{cat_path}/SKILL.md") == want
                assert await _read(c, f"skill://{flat}") == _disk(entry.folder)  # legacy forms: disk bytes
                assert await _read(c, f"skill://{flat}/SKILL.md") == _disk(entry.folder)
            # old folder id still works through the legacy template
            assert await _read(c, "skill://kw_plan") == _disk("kw_plan")

    run(go())


def test_kw_names_resolve_in_tools():
    async def go():
        async with Client(server.mcp) as c:
            for n in ("brainstorm", "compound", "confidence", "plan", "review", "work"):
                a = (await c.call_tool("load_skill", {"skill_id": f"kw-{n}"})).content[0].text
                b = (await c.call_tool("load_skill", {"skill_id": f"kw_{n}"})).content[0].text
                assert a == b == _disk(f"kw_{n}").decode()

    run(go())


def test_list_skills_has_category_tags_and_hides_excluded():
    async def go():
        async with Client(server.mcp) as c:
            skills = (await c.call_tool("list_skills")).structured_content["result"]
            assert len(skills) == 123
            ids = {s["id"] for s in skills}
            assert not ids & set(EXCLUDED)
            assert set(ADDED) <= ids
            s = next(s for s in skills if s["id"] == "ce-debug")
            assert s["category"] == "engineering" and "debugging" in s["tags"]
            assert s["uri"] == "skill://engineering/ce-debug/SKILL.md"

    run(go())


@pytest.mark.parametrize("name", EXCLUDED)
def test_excluded_not_resolvable(name):
    entry = next(e for e in server.CATALOG.entries if e.name == name)

    async def go():
        async with Client(server.mcp) as c:
            for ref in (name, entry.folder, f"{entry.category}/{name}"):
                with pytest.raises(ToolError):
                    await c.call_tool("load_skill", {"skill_id": ref})
                with pytest.raises(ToolError):
                    await c.call_tool("read_skill_file", {"skill_id": ref, "relative_path": "SKILL.md"})
            for uri in (f"skill://{name}", f"skill://{name}/SKILL.md",
                        f"skill://{entry.category}/{name}", f"skill://{entry.category}/{name}/SKILL.md"):
                with pytest.raises(Exception):
                    await c.read_resource(uri)
        async with Client(server.mcp, extensions=[SkillsClientExtension()]) as e:
            assert not any(name == s.uri.rstrip("/").split("/")[-2] for s in await e.list_skills())

    run(go())


def test_added_skills_load():
    async def go():
        async with Client(server.mcp) as c:
            for name in ADDED:
                result = await c.call_tool("load_skill", {"skill_id": name})
                assert result.content[0].text == _disk(name).decode()

    run(go())


def test_extension_listing_matches_catalog():
    spec_valid = set(server.load_spec_skills())  # category/name
    served = {e.path for e in server.CATALOG.served}
    # The extension applies size, file-count, and frontmatter rules beyond the tools.
    assert spec_valid <= served and served - spec_valid == {
        "communication/archify",  # over 16 MiB
        "design/design-taste-frontend",  # over 512 files
        "design/html-reel",  # description exceeds the extension limit
        "design/illustration-flat",  # invalid YAML frontmatter
        "design/illustration-isometric-mono",  # invalid YAML frontmatter
    }

    async def go():
        async with Client(server.mcp, extensions=[SkillsClientExtension()]) as c:
            listing = await c.list_skills()
            uris = {e.uri for e in listing}
            assert uris == {f"skill://{p}/SKILL.md" for p in spec_valid}
            for uri in ("skill://engineering/ce-debug/SKILL.md", "skill://knowledge/kw-brainstorm/SKILL.md"):
                assert uri in uris
            for e in listing:
                name = e.uri.removeprefix("skill://").removesuffix("/SKILL.md").rsplit("/", 1)[-1]
                assert e.frontmatter.model_dump()["name"] == name
                for r in e.resources:
                    data = await _read(c, r.uri)
                    assert r.digest == "sha256:" + hashlib.sha256(data).hexdigest() and r.size == len(data)

    run(go())


def test_spec_invalid_skill_still_served_by_tools_and_templates():
    async def go():
        async with Client(server.mcp) as c:
            text = (await c.read_resource("skill://communication/archify/SKILL.md"))[0].text
            assert text.encode() == _disk("archify")
            assert (await c.call_tool("load_skill", {"skill_id": "archify"})).content[0].text == text

    run(go())


def test_supporting_files():
    async def go():
        async with Client(server.mcp) as c:
            got = (await c.call_tool("read_skill_file", {"skill_id": "fix-your-skills", "relative_path": "reference/method.md"})).content[0].text
            assert got.encode() == _disk("fix-your-skills", "reference/method.md")
            for uri in ("skill://fix-your-skills/reference/method.md", "skill://agents/fix-your-skills/reference/method.md"):
                assert await _read(c, uri) == _disk("fix-your-skills", "reference/method.md")

    run(go())


@pytest.mark.parametrize("sid", ["../server.py", "..", "", ".", "agents", "/etc", "fix-your-skills/../../..", "../.git"])
def test_load_skill_traversal(sid):
    async def go():
        async with Client(server.mcp) as c:
            with pytest.raises(ToolError):
                await c.call_tool("load_skill", {"skill_id": sid})

    run(go())


@pytest.mark.parametrize("rel", ["../../.env", "../../../server.py", "/etc/passwd", "..", ".", "../ce-plan/SKILL.md", "scripts/../../../../server.py"])
def test_read_file_traversal(rel):
    async def go():
        async with Client(server.mcp) as c:
            with pytest.raises(ToolError):
                await c.call_tool("read_skill_file", {"skill_id": "fix-your-skills", "relative_path": rel})

    run(go())


@pytest.mark.parametrize("uri", [
    "skill://../server.py",
    "skill://fix-your-skills/../../server.py",
    "skill://agents/fix-your-skills/../../../server.py",
    "skill://fix-your-skills/%2e%2e/%2e%2e/server.py",
    "skill://%2e%2e/server.py",
    "skill://fix-your-skills/../ce-plan/SKILL.md",
])
def test_uri_traversal(uri):
    async def go():
        async with Client(server.mcp) as c:
            with pytest.raises(Exception):
                await c.read_resource(uri)

    run(go())


def test_auth_401_without_bearer():
    app = server.mcp.http_app(middleware=[Middleware(server.BearerAuthMiddleware, token="test-key")])
    init = {"jsonrpc": "2.0", "id": 1, "method": "initialize",
            "params": {"protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": {"name": "t", "version": "0"}}}
    hdr = {"Content-Type": "application/json", "Accept": "application/json, text/event-stream"}
    with TestClient(app) as http:
        assert http.post("/mcp", json=init, headers=hdr).status_code == 401
        assert http.post("/mcp", json=init, headers={**hdr, "Authorization": "Bearer wrong"}).status_code == 401
        assert http.post("/mcp", json=init, headers={**hdr, "Authorization": "Basic test-key"}).status_code == 401
        assert http.get("/.well-known/oauth-protected-resource").status_code == 401
        assert http.post("/mcp", json=init, headers={**hdr, "Authorization": "Bearer test-key"}).status_code == 200
