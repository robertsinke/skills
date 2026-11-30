"""Differential test: same requests to the Python and the TS server, diff the answers.

Usage: PY_URL=... TS_URL=... MCP_API_KEY=... python diff.py [--json out.json]
Both servers must serve the same skills snapshot (use the same SKILLS_DIR / git archive).
Known differences have explicit allowances below; anything else is reported as a DIFF.
Unsupported Python methods are recorded as differences, never as parity passes.
"""
import asyncio, base64, json, os, sys
from pathlib import Path
import yaml
from rawsk import Session
from fastmcp import Client
from fastmcp.client.transports import StreamableHttpTransport
from fastmcp.skills import SkillsClientExtension

KEY = os.environ["MCP_API_KEY"]
H = {"Authorization": f"Bearer {KEY}"}
ARCHIFY_EXCLUDED = {
    "examples/subscription-billing-rendered.html", "examples/tree-archify-repository-rendered.html",
    "examples/class-payment-processors-rendered.html", "examples/timeline-archify-dev-activity-rendered.html",
    "examples/waterfall-example-rebuild-rendered.html",
}
diffs, expected, counts = [], [], {}

def rec(kind, label, a, b, allowed=None):
    counts[kind] = counts.get(kind, 0) + 1
    if a == b:
        return
    (expected if allowed else diffs).append({"kind": kind, "item": label, "py": str(a)[:300], "ts": str(b)[:300], **({"why": allowed} if allowed else {})})

def body(item):
    t = getattr(item, "text", None)
    if t is not None: return t
    return "blob:" + (getattr(item, "blob", "") or "")

def raw_init(url):
    import urllib.request
    req = urllib.request.Request(url, data=json.dumps({"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"protocolVersion": "2025-11-25", "capabilities": {}, "clientInfo": {"name": "diff", "version": "0"}}}).encode(),
        headers={"Content-Type": "application/json", "Accept": "application/json, text/event-stream", **H}, method="POST")
    raw = urllib.request.urlopen(req).read().decode()
    for line in raw.splitlines():
        if line.startswith("data:"): raw = line[5:].strip()
    return json.loads(raw)["result"]

async def call(c, name, args):
    try:
        r = await c.call_tool(name, args, raise_on_error=False)
        return ("err" if r.is_error else "ok", r.content[0].text if r.content else None)
    except Exception as e:
        return ("exc", type(e).__name__)

async def read(c, uri):
    """(status, payload, mime). Payload is the decoded bytes (text or blob alike), so representation does not matter."""
    try:
        r = await c.read_resource(uri)
        b = getattr(r[0], "blob", None)
        data = base64.b64decode(b) if b is not None else r[0].text.encode()
        return ("ok", data, r[0].mime_type)
    except Exception as e:
        return ("err", str(e), None)

FLATTENED = {"agents/macos-computer-use"}

def rec_read(label, ra, rb, allowed=None):
    if ra[0] == "err" and rb[0] == "err" and ra[1].replace("'", "") == rb[1].replace("'", ""):
        allowed = allowed or "error text identical except the quoting of the URI"
    rec("resources/read", label, ra[:2], rb[:2], allowed)
    if ra[0] == "ok" and rb[0] == "ok":
        rec("resources/read mime", label, ra[2], rb[2], "mime type guessing differs; bytes are compared separately")

def manifest(value):
    value = dict(value)
    value.pop("meta", None)
    value.pop("_meta", None)
    # Resource ordering is not meaningful. Every URI, digest and size remains checked.
    if isinstance(value.get("resources"), list):
        value["resources"] = sorted(value["resources"], key=lambda r: r["uri"])
    return value


def probe_extensions(pl, tl):
    listed = {uri: manifest(entry.model_dump(exclude_none=True)) for uri, entry in tl.items()}
    py_listed = {uri: manifest(entry.model_dump(exclude_none=True)) for uri, entry in pl.items()}
    config = yaml.safe_load((Path(__file__).resolve().parents[1] / "catalog.yaml").read_text())
    excluded = [f"skill://{v['category']}/{v.get('name', k)}/SKILL.md"
                for k, v in config["skills"].items() if v.get("exclude")]
    absent = excluded + ["skill://nope/unknown/SKILL.md"]
    # Derive every immediate directory listing from published file manifests.
    directories = {}
    for uri, entry in listed.items():
        root = uri.rsplit("/", 1)[0]
        directories.setdefault(root, {})
        for resource in entry["resources"]:
            path = resource["uri"][len(root) + 1:]
            parts = path.split("/")
            parent = root
            for i, name in enumerate(parts):
                child = parent + "/" + name
                is_dir = i < len(parts) - 1
                directories.setdefault(parent, {})[name] = (child, is_dir, None if is_dir else resource["size"])
                parent = child
    invalid_dirs = ["skill://", "skill://engineering", "skill://nope", *absent,
                    *[uri.rsplit("/", 1)[0] for uri in absent]]
    stats = {}
    for era in ("2025-11-25", "2026-07-28"):
        py = Session(os.environ["PY_URL"], KEY, era)
        ts = Session(os.environ["TS_URL"], KEY, era)
        stats[era] = {"skills_get_python_supported": 0, "skills_get_python_unsupported": 0,
                      "directory_python_unsupported": 0}
        try:
            for uri in sorted(set(listed) | set(absent)):
                pa = py.call("skills/get", {"uri": uri})
                ta = ts.call("skills/get", {"uri": uri})
                kind, label = f"skills/get {era}", uri
                if uri in listed:
                    got = manifest(ta.get("result", {}).get("skill", {}))
                    rec(kind + " TS manifest", label, listed[uri], got)
                else:
                    rec(kind + " TS error", label, -32602, ta.get("error", {}).get("code"))
                if era == "2025-11-25":
                    want = {"code": -32601, "message": "Method 'skills/get' is not available at protocol version '2025-11-25'."}
                    rec(kind + " Python unsupported", label, want, pa.get("error"))
                    stats[era]["skills_get_python_unsupported"] += 1
                    rec(kind, label, pa, ta, "Python does not support skills/get at 2025-11-25; TS implements it")
                elif uri not in py_listed:
                    rec(kind + " Python error", label,
                        {"code": -32602, "message": f"Unknown skill URI: {uri}"}, pa.get("error"))
                    why = "archify exceeds Python's size limit" if uri in listed else "SDK unknown-skill error wording differs"
                    rec(kind, label, pa, ta, why)
                else:
                    stats[era]["skills_get_python_supported"] += 1
                    got_py = manifest(pa.get("result", {}).get("skill", {}))
                    rec(kind + " Python manifest", label, py_listed[uri], got_py)
                    # The same metadata and block-scalar differences checked for skills/list.
                    flat = any(f in uri for f in FLATTENED)
                    normalized_py, normalized_ts = json.dumps(got_py, sort_keys=True), json.dumps(got, sort_keys=True)
                    newline_only = normalized_py.replace("\\n\"", "\"") == normalized_ts.replace("\\n\"", "\"")
                    rec(kind, label, got_py, got,
                        "metadata flattened (adapter)" if flat else "block-scalar description trailing newline" if newline_only else None)
                    # Version is allowed to differ, other modern result envelope values must match.
                    pa_env = {k: v for k, v in pa["result"].items() if k not in ("skill", "_meta")}
                    ta_env = {k: v for k, v in ta["result"].items() if k not in ("skill", "_meta")}
                    rec(kind + " envelope", label, pa_env, ta_env)
            for uri in sorted(set(directories) | set(invalid_dirs)):
                pa = py.call("resources/directory/read", {"uri": uri})
                ta = ts.call("resources/directory/read", {"uri": uri})
                kind = f"resources/directory/read {era}"
                rec(kind + " Python unsupported", uri,
                    {"code": -32601, "message": "Method not found", "data": "resources/directory/read"}, pa.get("error"))
                stats[era]["directory_python_unsupported"] += 1
                rec(kind, uri, pa, ta, "Python has no resources/directory/read handler; TS implements it")
                if uri in directories:
                    got = {r["name"]: (r["uri"], r.get("mimeType") == "inode/directory", r.get("size"))
                           for r in ta.get("result", {}).get("resources", [])}
                    rec(kind + " TS entries", uri, directories[uri], got)
                else:
                    rec(kind + " TS error", uri, -32602, ta.get("error", {}).get("code"))
        finally:
            py.close()
            ts.close()
    counts["_protocol_probes"] = stats


async def main():
    py = Client(StreamableHttpTransport(os.environ["PY_URL"], headers=H))
    ts = Client(StreamableHttpTransport(os.environ["TS_URL"], headers=H))
    pye = Client(StreamableHttpTransport(os.environ["PY_URL"], headers=H), extensions=[SkillsClientExtension()])
    tse = Client(StreamableHttpTransport(os.environ["TS_URL"], headers=H), extensions=[SkillsClientExtension()])
    async with py, ts, pye, tse:
        # initialize
        pi, ti = raw_init(os.environ["PY_URL"]), raw_init(os.environ["TS_URL"])
        rec("initialize", "instructions", pi.get("instructions"), ti.get("instructions"), "TS instructs clients to use suggest_skills first")
        rec("initialize", "serverInfo.name", pi["serverInfo"]["name"], ti["serverInfo"]["name"])
        rec("initialize", "protocolVersion", pi["protocolVersion"], ti["protocolVersion"])
        rec("initialize", "version", pi["serverInfo"]["version"], ti["serverInfo"]["version"], "server version string differs by design")
        rec("initialize", "capabilities.tools/resources present", [k for k in ("tools", "resources") if k in pi["capabilities"]], [k for k in ("tools", "resources") if k in ti["capabilities"]])

        # tools/list
        def norm_tool(t):
            d = t.model_dump(exclude_none=True)
            d.pop("meta", None); d.pop("_meta", None)
            return json.dumps(d, sort_keys=True)
        pt = {t.name: t for t in await py.list_tools()}
        tt = {t.name: t for t in await ts.list_tools()}
        rec("tools/list", "names", sorted(pt), sorted(set(tt) - {"suggest_skills"}))
        rec("tools/list", "TS suggestion tool", True, "suggest_skills" in tt)
        for n in pt:
            if n in tt:
                for f in ("title", "description", "annotations"):
                    rec("tools/list", f"{n}.{f}", str(getattr(pt[n], f, None)), str(getattr(tt[n], f, None)))
                pa, ta = dict(pt[n].inputSchema), dict(tt[n].inputSchema)
                marker = ta.pop("$schema", None)
                rec("tools/list", f"{n}.inputSchema", pa, ta)
                rec("tools/list", f"{n}.inputSchema.$schema", None, marker,
                    "SDK declares JSON-Schema draft 2020-12" if marker == "https://json-schema.org/draft/2020-12/schema" else None)
                rec("tools/list", f"{n}.outputSchema", json.dumps(pt[n].outputSchema, sort_keys=True), json.dumps(tt[n].outputSchema, sort_keys=True),
                    "x-fastmcp-wrap-result marker is FastMCP-only")

        # templates
        ptp = {t.name: (t.uriTemplate, t.mimeType, t.description) for t in await py.list_resource_templates()}
        ttp = {t.name: (t.uriTemplate, t.mimeType, t.description) for t in await ts.list_resource_templates()}
        rec("templates/list", "legacy templates (names, uriTemplate, mime, description)", ptp, {k: v for k, v in ttp.items() if k in ptp})
        rec("templates/list", "extra templates on TS", [], sorted(set(ttp) - set(ptp)), "TS adds the SDK's skills-extension template (skill://{+path}); Python serves it as concrete resources")

        # extension clients
        pt_e = {t.name for t in await pye.list_tools()}
        tt_e = {t.name for t in await tse.list_tools()}
        rec("ext-client tools/list", "tools visible to extension clients", sorted(pt_e), sorted(tt_e - {"suggest_skills"}), "TS hides the compat tools from extension clients (spike design); Python shows them")
        rec("ext-client tools/list", "TS suggestion tool", True, "suggest_skills" in tt_e)
        ptpe = {t.name for t in await pye.list_resource_templates()}
        ttpe = {t.name for t in await tse.list_resource_templates()}
        rec("ext-client templates", "templates visible to extension clients", sorted(ptpe), sorted(ttpe), "TS hides the legacy templates from extension clients")

        # skills/list
        pl = {e.uri: e for e in await pye.list_skills()}
        tl = {e.uri: e for e in await tse.list_skills()}
        rec("skills/list", "uris", sorted(set(pl) - set(tl)), [])
        extra = sorted(set(tl) - set(pl))
        rec("skills/list", "extra uris on TS", [], extra, "archify: served with exclude_glob (over 16 MiB on Python)" if extra == ["skill://communication/archify/SKILL.md"] else None)
        for u in set(pl) & set(tl):
            a, b = pl[u].model_dump(exclude_none=True), tl[u].model_dump(exclude_none=True)
            for e in (a, b):
                e.pop("meta", None); e.pop("_meta", None)
            ka = json.dumps({k: v for k, v in a.items() if k != "resources"}, sort_keys=True)
            kb = json.dumps({k: v for k, v in b.items() if k != "resources"}, sort_keys=True)
            if ka != kb and json.dumps(json.loads(ka), sort_keys=True).replace("\\n\"", "\"") == json.dumps(json.loads(kb), sort_keys=True).replace("\\n\"", "\""):
                rec("skills/list", f"{u} entry", ka, kb, "SDK keeps the trailing newline of a block-scalar description in the frontmatter field")
            else:
                rec("skills/list", f"{u} entry", ka, kb, "metadata flattened (adapter)" if any(f in u for f in FLATTENED) else None)
            ra = {r["uri"]: (r.get("digest"), r.get("size")) for r in a.get("resources", [])} if isinstance(a.get("resources"), list) else a.get("resources")
            rb = {r["uri"]: (r.get("digest"), r.get("size")) for r in b.get("resources", [])} if isinstance(b.get("resources"), list) else b.get("resources")
            rec("skills/list", f"{u} resources(digest,size)", ra, rb, "SKILL.md digest differs: metadata flattened (adapter)" if any(f in u for f in FLATTENED) else None)

        # Raw requests avoid SDK fallbacks that conceal unsupported protocol methods.
        probe_extensions(pl, tl)

        # list_skills tool
        a = (await py.call_tool("list_skills")).structured_content["result"]
        b = (await ts.call_tool("list_skills")).structured_content["result"]
        rec("list_skills", "ids", [x["id"] for x in a], [x["id"] for x in b])
        bm = {x["id"]: x for x in b}
        for x in a:
            y = bm.get(x["id"])
            if not y: continue
            if x["id"] == "archify":
                rec("list_skills", "archify.files minus exclude_glob", [f for f in x["files"] if f not in ARCHIFY_EXCLUDED], y["files"])
                rec("list_skills", "archify.files", x["files"], y["files"], "exclude_glob removes 5 example files from every surface")
                x = {k: v for k, v in x.items() if k != "files"}; y = {k: v for k, v in y.items() if k != "files"}
            rec("list_skills", f"{x['id']} item", json.dumps(x, sort_keys=True), json.dumps(y, sort_keys=True))

        # load_skill + read_skill_file for everything
        ids = [x["id"] for x in a] + ["today", "grill-with-docs", "search-skills", "nope", "../x", "", "kw_plan", "kw_work", "engineering/ce-debug", "communication/archify"]
        for sid in ids:
            rec("load_skill", sid, await call(py, "load_skill", {"skill_id": sid}), await call(ts, "load_skill", {"skill_id": sid}))
        n_files = 0
        for x in a:
            files = ["SKILL.md", "nope.md", "../SKILL.md", "", "."] + x["files"]
            for f in files:
                n_files += 1
                allowed = "excluded by exclude_glob on TS" if x["id"] == "archify" and f in ARCHIFY_EXCLUDED else None
                rec("read_skill_file", f"{x['id']}:{f}", await call(py, "read_skill_file", {"skill_id": x["id"], "relative_path": f}), await call(ts, "read_skill_file", {"skill_id": x["id"], "relative_path": f}), allowed)
        for args in [{}, {"skill_id": 5}]:
            ra, rb = await call(py, "load_skill", args), await call(ts, "load_skill", args)
            rec("tool arg validation", json.dumps(args), ra[0], rb[0])
        for name, args in [("list_skills", {}), ("load_skill", {"skill_id": "ce-debug"}),
                           ("read_skill_file", {"skill_id": "ce-debug", "relative_path": "SKILL.md"})]:
            bad = {**args, "unexpected": True}
            ra, rb = await call(py, name, bad), await call(ts, name, bad)
            rec("tool unknown args", name + " Python rejection", "err", ra[0])
            rec("tool unknown args", name + " TS rejection", "err", rb[0])
        ra, rb = await call(py, "zzz", {}), await call(ts, "zzz", {})
        rec("unknown tool", "zzz", ra[0], rb[0], "TS answers a JSON-RPC InvalidParams error (SDK, per spec); Python answers an isError tool result")

        # resource reads, every URI form
        by_id = {x["id"]: x for x in a}
        for x in a:
            for form in (f"skill://{x['id']}", f"skill://{x['id']}/SKILL.md", f"skill://{x['category']}/{x['id']}", f"skill://{x['category']}/{x['id']}/SKILL.md"):
                ra, rb = await read(py, form), await read(ts, form)
                flat = form.endswith("/SKILL.md") and f"{x['category']}/{x['id']}" in FLATTENED and form.startswith(f"skill://{x['category']}/")
                rec_read(form, ra, rb, "nested frontmatter metadata is flattened for the Skills extension (serve-time adapter)" if flat else None)
            for f in x["files"][:3]:
                for form in (f"skill://{x['id']}/{f}", f"skill://{x['category']}/{x['id']}/{f}"):
                    rec_read(form, await read(py, form), await read(ts, form))
        folder_forms = ["skill://kw_plan", "skill://kw_plan/SKILL.md", "skill://nope", "skill://today", "skill://", "skill://fix-your-skills/", "skill://fix-your-skills/nope.md", "skill://fix-your-skills/../x", "skill://fix-your-skills/reference"]
        for u in folder_forms:
            ra, rb = await read(py, u), await read(ts, u)
            rec_read(u, ra, rb)

        # extension clients read the same bytes
        for x in a[:]:
            for f in ["SKILL.md"] + x["files"][:2]:
                u = f"skill://{x['category']}/{x['id']}/{f}"
                if x["id"] == "archify" and f in ARCHIFY_EXCLUDED: continue
                rec_read("ext:" + u, await read(pye, u), await read(tse, u),
                         "nested frontmatter metadata is flattened for the Skills extension (serve-time adapter)" if f == "SKILL.md" and f"{x['category']}/{x['id']}" in FLATTENED else None)

        # resources/list as seen by plain and extension clients
        def uris(rs): return sorted(str(r.uri) for r in rs)
        pr, tr = uris(await py.list_resources()), uris(await ts.list_resources())
        why = "TS lists one SKILL.md resource per skill (SDK); Python lists every file plus a _manifest per skill. All remain readable."
        rec("resources/list", "uri set", pr, tr, why)
        rec("resources/list", "count", len(pr), len(tr), why)
        miss = [u for u in pr if u.endswith("/SKILL.md") and u not in set(tr) and "archify" not in u]
        rec("resources/list", "every Python SKILL.md resource is listed on TS", [], miss)
        counts["_scan"] = {"resources_py": len(pr), "resources_ts": len(tr), "read_skill_file_calls": n_files}

    out = {"counts": counts, "unexpected_diffs": diffs, "expected_diffs": expected}
    if "--json" in sys.argv:
        json.dump(out, open(sys.argv[sys.argv.index("--json") + 1], "w"), indent=1)
    total = sum(v for k, v in counts.items() if not k.startswith("_") and isinstance(v, int))
    print(f"compared {total} items; {len(diffs)} unexpected diffs; {len(expected)} expected diffs")
    for k, v in sorted(counts.items()):
        print(f"  {k}: {v}")
    for d in diffs[:40]:
        print("DIFF", d["kind"], d["item"], "\n   py:", d["py"], "\n   ts:", d["ts"])
    sys.exit(1 if diffs else 0)

asyncio.run(main())
