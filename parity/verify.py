"""The 31-check verify script (adapted from verify_remote.py of the Python deploy).

Usage: MCP_URL=http://127.0.0.1:8000/mcp MCP_API_KEY=... python verify.py [--skills-list N]
Optional: CF_ACCESS_FILE=<file with "Header: value" lines> to send Cloudflare Access headers (remote runs).
Needs fastmcp>=4.2 (pip). Never prints the key.

Expected counts: list_skills 99 on both servers. skills/list: 98 on Python (archify is over the
16 MiB limit there), 99 on TS (archify is served with exclude_glob). Pass --skills-list to set it.
"""
import asyncio, json, os, sys, urllib.request, urllib.error
from pathlib import Path
from fastmcp import Client
from fastmcp.client.transports import StreamableHttpTransport
from fastmcp.skills import SkillsClientExtension

URL = os.environ["MCP_URL"]
KEY = os.environ["MCP_API_KEY"]
EXPECT_SKILLS_LIST = int(sys.argv[sys.argv.index("--skills-list") + 1]) if "--skills-list" in sys.argv else 98
ACCESS = {"User-Agent": "skills-verify/1.0"}
if os.environ.get("CF_ACCESS_FILE"):
    for l in Path(os.environ["CF_ACCESS_FILE"]).read_text().splitlines():
        if ":" in l:
            ACCESS[l.partition(":")[0].strip()] = l.partition(":")[2].strip()
HDR = {**ACCESS, "Authorization": f"Bearer {KEY}"}
EXCL = ["search-skills", "grill-with-docs", "today", "tomorrow", "complete-task", "wait-what", "i-have-adhd", "baoyu-article-illustrator", "imessage"]
CAT = {"search-skills": "agents", "grill-with-docs": "product", "today": "operations", "tomorrow": "operations",
       "complete-task": "operations", "wait-what": "modes", "i-have-adhd": "modes", "baoyu-article-illustrator": "design", "imessage": "operations"}
R = []
def check(ok, label):
    print(("PASS " if ok else "FAIL ") + label); R.append(ok)

async def fails(coro):
    try: await coro
    except Exception: return True
    return False

async def main():
    t = StreamableHttpTransport(URL, headers=HDR)
    async with Client(t) as c:
        sk = (await c.call_tool("list_skills")).structured_content["result"]
        ids = {s["id"] for s in sk}
        check(len(sk) == 99, f"list_skills count {len(sk)} (expect 99)")
        check(all(s["category"] and "tags" in s for s in sk), "list_skills has category+tags")
        check(not ids & set(EXCL), "excluded absent from list_skills")
        check("domain-model" in ids, "domain-model listed")
        for u in ["skill://engineering/ce-debug/SKILL.md", "skill://product/ce-plan/SKILL.md",
                  "skill://knowledge/kw-brainstorm/SKILL.md", "skill://ce-debug", "skill://kw-brainstorm",
                  "skill://product/domain-model/SKILL.md", "skill://domain-model"]:
            try:
                txt = (await c.read_resource(u))[0]
                body = getattr(txt, "text", None) or getattr(txt, "blob", "")
                check(bool(body), f"resolve {u}")
            except Exception as e:
                check(False, f"resolve {u}: {type(e).__name__}")
        for n in ["brainstorm", "compound", "confidence", "plan", "review", "work"]:
            r = await c.call_tool("load_skill", {"skill_id": f"kw-{n}"})
            check(bool(r.content[0].text), f"load_skill kw-{n}")
        excluded_checks = []
        for n in EXCL:
            cat = CAT[n]
            a = await fails(c.call_tool("load_skill", {"skill_id": n}))
            b = await fails(c.read_resource(f"skill://{n}/SKILL.md"))
            d = await fails(c.read_resource(f"skill://{cat}/{n}/SKILL.md"))
            e = await fails(c.call_tool("read_skill_file", {"skill_id": n, "relative_path": "SKILL.md"}))
            excluded_checks.append(a and b and d and e)
        for n, passed in zip(EXCL[:6], excluded_checks[:6]):
            check(passed, f"excluded {n}: load_skill/flat/category/read_skill_file all fail")
        check(all(excluded_checks[6:]), "remaining excluded skills fail on tools and resources")
    async with Client(t, extensions=[SkillsClientExtension()]) as c:
        lst = await c.list_skills()
        uris = {e.uri for e in lst}
        check(len(lst) == EXPECT_SKILLS_LIST, f"skills/list count {len(lst)} (expect {EXPECT_SKILLS_LIST})")
        check(all(u.startswith("skill://") and u.count("/") == 4 for u in uris), "skills/list URIs are category/name")
        check(not any(any(f"/{n}/SKILL.md" in u for n in EXCL) for u in uris), "excluded absent from skills/list")
        for u in ["skill://engineering/ce-debug/SKILL.md", "skill://knowledge/kw-brainstorm/SKILL.md"]:
            check(u in uris, f"skills/list contains {u}")
    body = json.dumps({"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": {"name": "t", "version": "0"}}}).encode()
    for label, h in [("no Bearer", ACCESS), ("wrong Bearer", {**ACCESS, "Authorization": "Bearer wrong"})]:
        req = urllib.request.Request(URL, data=body, method="POST", headers={"Content-Type": "application/json", "Accept": "application/json, text/event-stream", **h})
        try: code = urllib.request.urlopen(req).status
        except urllib.error.HTTPError as e: code = e.code
        check(code == 401, f"{label} (with Access headers) -> {code}")
    print(f"\n{R.count(True)}/{len(R)} passed, {R.count(False)} failure(s)")
    sys.exit(1 if False in R else 0)
asyncio.run(main())
