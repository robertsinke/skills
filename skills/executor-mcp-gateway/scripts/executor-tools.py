#!/usr/bin/env python3
"""Refresh the Executor app list in AGENTS.md (the block between the executor-apps markers).

Calls Executor Cloud's MCP endpoint with a personal access token and reads the
`skills` tool, which lists every app. No agent needed. On any failure it exits
quietly and leaves the existing block as it was, so a session hook never breaks.

Token: env EXECUTOR_API_KEY, or ~/.config/executor-cloud/token.
AGENTS.md path: env EXECUTOR_AGENTS_MD (default ~/dev/home/AGENTS.md).
Descriptions: app-descriptions.json beside this script (slug -> text) wins over Executor's own text.
Org:   env EXECUTOR_ORG only if the token is full-account (X-Executor-Organization).
Usage: executor-tools.py [--print]   (--print shows the block, writes nothing)
"""
import json, os, re, sys, urllib.request
from pathlib import Path

URL = os.environ.get("EXECUTOR_MCP_URL", "https://mcp.executor.sh/mcp")
AGENTS = Path(os.environ.get("EXECUTOR_AGENTS_MD", Path.home() / "dev/home/AGENTS.md"))
DESCS = Path(__file__).resolve().parent / "app-descriptions.json"  # hand-written: when to use, what data
START, END = "<!-- executor-apps:start -->", "<!-- executor-apps:end -->"
TOKEN_FILE = Path.home() / ".config/executor-cloud/token"


def fail(msg):
    print(f"executor-tools: {msg}", file=sys.stderr)
    sys.exit(0 if "--print" not in sys.argv else 1)  # never break a session hook


def rpc(token, session, n, method, params=None, notify=False):
    headers = {"Authorization": f"Bearer {token}", "Content-Type": "application/json",
               "Accept": "application/json, text/event-stream", "User-Agent": "executor-tools/1"}
    if session:
        headers["Mcp-Session-Id"] = session
    if os.environ.get("EXECUTOR_ORG"):
        headers["X-Executor-Organization"] = os.environ["EXECUTOR_ORG"]
    body = {"jsonrpc": "2.0", "method": method}
    if params is not None:
        body["params"] = params
    if not notify:
        body["id"] = n
    res = urllib.request.urlopen(urllib.request.Request(URL, json.dumps(body).encode(), headers), timeout=8)
    session = res.headers.get("Mcp-Session-Id") or session
    text = res.read().decode()
    if notify:
        return None, session
    if res.headers.get("Content-Type", "").startswith("text/event-stream"):
        for line in text.splitlines():
            if line.startswith("data:"):
                msg = json.loads(line[5:])
                if msg.get("id") == n:
                    return msg, session
        raise RuntimeError("no response in event stream")
    return json.loads(text), session


def fetch_apps(token):
    msg, sid = rpc(token, None, 1, "initialize", {
        "protocolVersion": "2025-03-26", "capabilities": {},
        "clientInfo": {"name": "executor-tools", "version": "1"}})
    if "error" in msg:
        raise RuntimeError(msg["error"])
    rpc(token, sid, 0, "notifications/initialized", notify=True)
    def call(n, name, args):
        msg, _ = rpc(token, sid, n, "tools/call", {"name": name, "arguments": args})
        if "error" in msg:
            raise RuntimeError(msg["error"])
        res = msg["result"]
        return res.get("structuredContent") or json.loads(res["content"][0]["text"])

    # Every app slug (including apps that publish no skills), then names/descriptions from skills.
    slugs = call(2, "execute", {"code": "return Object.keys(tools);"})["execution"]["value"]
    apps = {s: {"name": s, "slug": s, "desc": ""} for s in slugs if s not in ("executor", "search")}
    for sk in call(3, "skills", {}).get("skills", []):
        a = sk.get("app") or {}
        cur = apps.get(a.get("slug"))
        if not cur:
            continue
        cur["name"] = a.get("name", cur["name"])
        # Prefer the app's own `tools` skill description; else the first one seen.
        if sk.get("name") == "tools" or not cur["desc"]:
            cur["desc"] = sk.get("description", "")
    return sorted(apps.values(), key=lambda x: x["name"].lower())


def short(desc, limit=100):
    desc = re.sub(r"\s+", " ", desc).strip()
    if " " not in desc:  # a bare slug like "paper-remote-mcp" says nothing
        return ""
    first = re.split(r"(?<=[a-z)])\.\s", desc, maxsplit=1)[0].rstrip(".:")
    if len(first) <= limit:
        return first
    return first[:limit].rsplit(" ", 1)[0].rstrip(",;:") + "..."


def render(apps):
    own = json.loads(DESCS.read_text()) if DESCS.exists() else {}
    lines = [START, "Apps on Executor (auto-generated at session start; run `search` for tools):", ""]
    for a in apps:
        d = own.get(a["slug"]) or short(a["desc"])
        lines.append(f"- {a['name']} (`{a['slug']}`)" + (f": {d}" if d and d.lower() != a["name"].lower() else ""))
    lines.append(END)
    return "\n".join(lines)


def main():
    token = os.environ.get("EXECUTOR_API_KEY") or (TOKEN_FILE.read_text().strip() if TOKEN_FILE.exists() else "")
    if not token:
        fail(f"no token (set EXECUTOR_API_KEY or write {TOKEN_FILE})")
    try:
        apps = fetch_apps(token)
    except Exception as e:  # network down, token expired, server change
        fail(f"could not read apps: {e}")
    if not apps:
        fail("Executor returned no apps; keeping the existing block")
    block = render(apps)
    if "--print" in sys.argv:
        print(block)
        return
    text = AGENTS.read_text()
    if START in text and END in text:
        new = re.sub(re.escape(START) + r".*?" + re.escape(END), lambda _: block, text, flags=re.S)
    else:
        fail(f"markers not found in {AGENTS}")
    if new != text:
        AGENTS.write_text(new)
        print(f"executor-tools: updated {len(apps)} apps in AGENTS.md")


if __name__ == "__main__":
    main()
