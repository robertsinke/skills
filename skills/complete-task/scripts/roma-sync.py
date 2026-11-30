#!/usr/bin/env python3
"""One-way sync (never overwrites a file you already have): open Roma tasks -> markdown files for the task-management plugin.

No agent needed. Talks to Roma's MCP endpoint over HTTP with a personal key,
writes dated tasks to tasks/ and undated ones to ideas/, then regenerates
today.md / this-week.md / next-week.md.

Key: env ROMA_API_KEY, or the file ~/.config/roma-sync/key (chmod 600).
Make one in Roma: Settings > Agents > your agent > Make a key.

Usage: roma-sync.py [--dry-run] [--no-views]
"""
import glob, json, os, re, subprocess, sys, urllib.request, urllib.error
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

ROOT = Path(os.environ.get("ROMA_TASKS_ROOT", Path.home() / "dev/home/tasks"))  # the tasks root
MCP_URL = os.environ.get("ROMA_MCP_URL", "https://api.roma.app/mcp")
TZ = ZoneInfo(os.environ.get("ROMA_TZ", "Europe/Oslo"))
KEY_FILE = Path.home() / ".config/roma-sync/key"
PLUGIN_GLOB = str(Path.home() / ".claude/plugins/cache/teresa-torres-plugins/task-management/*/scripts/generate-daily-files.py")
DRY = "--dry-run" in sys.argv


def api_key():
    key = os.environ.get("ROMA_API_KEY") or (KEY_FILE.read_text().strip() if KEY_FILE.exists() else "")
    if not key:
        sys.exit(f"No Roma key. Set ROMA_API_KEY or write it to {KEY_FILE} (chmod 600).")
    return key


class Mcp:
    def __init__(self, key):
        self.key, self.session, self.n = key, None, 0

    def _post(self, payload):
        headers = {
            "Authorization": f"Bearer {self.key}",
            "Content-Type": "application/json",
            "Accept": "application/json, text/event-stream",
        }
        if self.session:
            headers["Mcp-Session-Id"] = self.session
        req = urllib.request.Request(MCP_URL, json.dumps(payload).encode(), headers)
        try:
            res = urllib.request.urlopen(req, timeout=60)
        except urllib.error.HTTPError as e:
            sys.exit(f"Roma HTTP {e.code}: {e.read()[:300].decode(errors='replace')}")
        self.session = res.headers.get("Mcp-Session-Id") or self.session
        body = res.read().decode()
        if "id" not in payload:  # notification
            return None
        if res.headers.get("Content-Type", "").startswith("text/event-stream"):
            for line in body.splitlines():
                if line.startswith("data:"):
                    msg = json.loads(line[5:])
                    if msg.get("id") == payload["id"]:
                        return msg
            sys.exit("Roma: no response in event stream")
        return json.loads(body)

    def request(self, method, params):
        self.n += 1
        msg = self._post({"jsonrpc": "2.0", "id": self.n, "method": method, "params": params})
        if "error" in msg:
            sys.exit(f"Roma error: {msg['error']}")
        return msg["result"]

    def start(self):
        self.request("initialize", {
            "protocolVersion": "2025-03-26", "capabilities": {},
            "clientInfo": {"name": "roma-sync", "version": "1"},
        })
        self._post({"jsonrpc": "2.0", "method": "notifications/initialized"})

    def call(self, name, args):
        res = self.request("tools/call", {"name": name, "arguments": args})
        if res.get("isError"):
            sys.exit(f"Roma tool {name} failed: {res.get('content')}")
        if res.get("structuredContent"):
            return res["structuredContent"]
        return json.loads(res["content"][0]["text"])


def local_date(due):
    return datetime.fromisoformat(due).astimezone(TZ).date().isoformat()


def slug(title):
    return re.sub(r"[^a-z0-9]+", "-", title.lower()).strip("-")[:60].strip("-")


def render(item):
    """New file. Existing files are never re-rendered (see update_frontmatter)."""
    due = item.get("dueAt")
    lines = ["---"]
    if due:
        lines += ["type: task", f"due: {local_date(due)}"]
    else:
        lines += ["type: idea", "status: in-progress" if item["taskStatus"] == "inProgress" else "status: noodling"]
    lines += [f"roma_id: {item['identifier']}", f"roma_list: {item.get('listName', '')}", "---",
              f"# {item['title']}", ""]
    if item.get("body"):
        lines.append(item["body"].strip())
    return "\n".join(lines) + "\n"


def set_key(fm, key, value):
    """Set/replace/remove (value None) one frontmatter line; leave all others."""
    out, done = [], False
    for ln in fm:
        if re.match(rf"{key}:", ln):
            if value is not None and not done:
                out.append(f"{key}: {value}")
            done = True
        else:
            out.append(ln)
    if value is not None and not done:
        out.append(f"{key}: {value}")
    return out


def update_frontmatter(text, item):
    """Roma owns metadata, the user owns content.

    Always set from Roma: type, due, status, roma_list. Never touched: the title,
    the body, and every frontmatter key Roma does not manage (tags, etc.).
    """
    m = re.match(r"---\n(.*?)\n---\n", text, re.S)
    if not m:
        return text
    fm = m.group(1).split("\n")
    if item.get("dueAt"):
        fm = set_key(fm, "type", "task")
        fm = set_key(fm, "due", local_date(item["dueAt"]))
        fm = set_key(fm, "status", None)
    else:
        fm = set_key(fm, "type", "idea")
        fm = set_key(fm, "due", None)
        fm = set_key(fm, "status", "in-progress" if item["taskStatus"] == "inProgress" else "noodling")
    fm = set_key(fm, "roma_due", None)  # retired bookkeeping key
    fm = set_key(fm, "roma_list", item.get("listName", ""))
    return "---\n" + "\n".join(fm) + "\n---\n" + text[m.end():]


def existing_managed():
    """roma_id -> path, for every synced file."""
    found = {}
    for sub in ("tasks", "ideas"):
        for p in (ROOT / sub).glob("*.md"):
            m = re.search(r"^roma_id:\s*(\S+)", p.read_text(), re.M)
            if m:
                found[m.group(1)] = p
    return found


def main():
    mcp = Mcp(api_key())
    mcp.start()
    items = mcp.call("list_items", {"taskStatus": ["todo", "inProgress"], "limit": 200})["items"]
    if len(items) >= 200:  # Roma's page cap: a truncated list must not look like "completed"
        sys.exit("roma-sync: hit the 200-item cap; aborting so nothing is moved to completed/.")
    old = existing_managed()
    wanted, created, updated, moved = set(), 0, 0, 0
    for it in items:
        wanted.add(it["identifier"])
        folder = "tasks" if it.get("dueAt") else "ideas"
        prev = old.get(it["identifier"])
        if prev is None:  # new in Roma -> create
            path = ROOT / folder / f"{it['identifier'].lower()}-{slug(it['title'])}.md"
            created += 1
            if not DRY:
                path.write_text(render(it))
            continue
        text = prev.read_text()
        new_text = update_frontmatter(text, it)
        dest = prev if prev.parent.name == folder else ROOT / folder / prev.name
        if new_text == text and dest == prev:
            continue
        updated += 1
        if not DRY:
            prev.write_text(new_text)
            if dest != prev:
                prev.rename(dest)
    # Gone from Roma's open set (done or deleted there) -> move to completed/.
    for rid, p in old.items():
        if rid not in wanted and p.exists():
            moved += 1
            if not DRY:
                (ROOT / "completed").mkdir(exist_ok=True)
                p.rename(ROOT / "completed" / p.name)
    print(f"roma-sync: {len(items)} open in Roma, {created} new, {updated} updated (frontmatter only), {moved} moved to completed/" + (" [dry run]" if DRY else ""))
    if DRY or "--no-views" in sys.argv:
        return
    gens = sorted(glob.glob(PLUGIN_GLOB))
    if gens:
        subprocess.run(["python3", gens[-1]], cwd=ROOT, check=True, stdout=subprocess.DEVNULL)
        print("roma-sync: regenerated today.md, this-week.md, next-week.md")
    else:
        print("roma-sync: task-management plugin not found, skipped views")


if __name__ == "__main__":
    main()
