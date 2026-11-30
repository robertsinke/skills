"""Raw extension probes for both protocol eras, with no SDK method fallback."""
import json
import urllib.error
import urllib.request

EXT = {"extensions": {"io.modelcontextprotocol/skills": {}}}

class Session:
    def __init__(self, url, key, era="2025-11-25"):
        self.url, self.era, self.sid, self.id = url, era, None, 0
        self.headers = {"Content-Type": "application/json", "Accept": "application/json, text/event-stream", "Authorization": "Bearer " + key}
        if era == "2025-11-25":
            response = self.call("initialize", {"protocolVersion": era, "capabilities": EXT, "clientInfo": {"name": "diff", "version": "0"}})
            if "error" in response:
                raise RuntimeError(response)
            self.post({"jsonrpc": "2.0", "method": "notifications/initialized"})

    def post(self, body):
        headers = dict(self.headers)
        if self.sid:
            headers["mcp-session-id"] = self.sid
        if self.era == "2026-07-28":
            headers.update({"mcp-protocol-version": self.era, "mcp-method": body["method"]})
            if body["method"] == "resources/read":
                headers["mcp-name"] = body["params"]["uri"]
        req = urllib.request.Request(self.url, data=json.dumps(body).encode(), headers=headers, method="POST")
        try:
            response = urllib.request.urlopen(req, timeout=30)
        except urllib.error.HTTPError as exc:
            response = exc
        with response:
            self.sid = response.headers.get("mcp-session-id") or self.sid
            raw = response.read().decode()
            for line in raw.splitlines():
                if line.startswith("data:"):
                    raw = line[5:].strip()
            return json.loads(raw) if raw.strip() else {}

    def call(self, method, params):
        self.id += 1
        params = dict(params)
        if self.era == "2026-07-28":
            params["_meta"] = {"io.modelcontextprotocol/protocolVersion": self.era, "io.modelcontextprotocol/clientCapabilities": EXT}
        result = self.post({"jsonrpc": "2.0", "id": self.id, "method": method, "params": params})
        result.pop("id", None)
        return result

    def close(self):
        if self.sid:
            req = urllib.request.Request(self.url, headers={**self.headers, "mcp-session-id": self.sid}, method="DELETE")
            try:
                urllib.request.urlopen(req, timeout=30).close()
            except urllib.error.HTTPError as exc:
                exc.close()

if __name__ == "__main__":
    import os
    for era in ("2025-11-25", "2026-07-28"):
        for env in ("PY_URL", "TS_URL"):
            c = Session(os.environ[env], os.environ["MCP_API_KEY"], era)
            try:
                for method, uri in [("skills/get", "skill://engineering/ce-debug/SKILL.md"), ("skills/get", "skill://modes/wait-what/SKILL.md"), ("resources/directory/read", "skill://engineering/ce-debug"), ("resources/directory/read", "skill://nope")]:
                    result = c.call(method, {"uri": uri})
                    print(era, env, method, uri, json.dumps(result)[:700])
            finally:
                c.close()
