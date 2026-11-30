"""Central Skills MCP server.

Read-only MCP server that serves the skills in ./skills over Streamable HTTP.
Skill scripts are served as text and never executed.

Two access paths:
- Official MCP Skills extension (io.modelcontextprotocol/skills, SEP-2640):
  skills/list, skills/get, and resources/read at skill://<id>/<file>, served by
  FastMCP's SkillCatalogProvider (sha256 digests + sizes in each manifest).
- Compatibility layer: tools list_skills / load_skill / read_skill_file and the
  legacy skill://{skill_id} and skill://{skill_id}/{relative_path} templates.

Skill id = path of the skill folder relative to ./skills, POSIX style,
e.g. "automations/heartbeat". A skill folder is any folder that has SKILL.md.

Every HTTP request needs `Authorization: Bearer <MCP_API_KEY>`.
"""

from __future__ import annotations

import hmac
import json
import os
import re
import sys
from pathlib import Path
from typing import Any

import yaml
from fastmcp import FastMCP
from fastmcp.skills import Skill
from fastmcp.skills.provider import SkillCatalogProvider
from starlette.middleware import Middleware
from starlette.responses import JSONResponse

SKILLS_DIR = (Path(__file__).resolve().parent / "skills").resolve()
SKILL_FILE = "SKILL.md"
IGNORED_NAMES = {"__pycache__", ".DS_Store"}
IGNORED_SUFFIXES = {".pyc", ".pyo"}
URI_MAP_FILE = Path(__file__).resolve().parent / "skill_uri_map.json"


def _load_uri_map() -> dict[str, str]:
    """URI-safe id -> folder id, for upstream skills we must not edit."""
    data = json.loads(URI_MAP_FILE.read_text(encoding="utf-8")) if URI_MAP_FILE.is_file() else {}
    return {k: v for k, v in data.items() if not k.startswith("_")}


ID_TO_FOLDER = _load_uri_map()
FOLDER_TO_ID = {v: k for k, v in ID_TO_FOLDER.items()}


class SkillError(ValueError):
    """Bad skill id or file path. The message is safe to show to the client."""


# --- Auth -------------------------------------------------------------------


class BearerAuthMiddleware:
    """ASGI middleware: reject every HTTP request without the right Bearer token."""

    def __init__(self, app: Any, token: str) -> None:
        self.app = app
        self.token = token.encode()

    async def __call__(self, scope: dict, receive: Any, send: Any) -> None:
        if scope["type"] == "http" and not self._authorized(scope):
            response = JSONResponse(
                {"error": "unauthorized", "error_description": "Missing or invalid Bearer token"},
                status_code=401,
                headers={"WWW-Authenticate": 'Bearer realm="skills-mcp"'},
            )
            await response(scope, receive, send)
            return
        await self.app(scope, receive, send)

    def _authorized(self, scope: dict) -> bool:
        for name, value in scope.get("headers", []):
            if name == b"authorization":
                scheme, _, supplied = value.partition(b" ")
                return scheme.lower() == b"bearer" and hmac.compare_digest(supplied.strip(), self.token)
        return False


# --- Skill discovery ----------------------------------------------------------


def _parse_frontmatter(text: str) -> dict[str, Any]:
    """Return the YAML frontmatter of a SKILL.md as a dict ({} if none or invalid)."""
    if not text.startswith("---"):
        return {}
    lines = text.splitlines()
    if lines[0].strip() != "---":
        return {}
    for i, line in enumerate(lines[1:], start=1):
        if line.strip() == "---":
            try:
                data = yaml.safe_load("\n".join(lines[1:i]))
            except yaml.YAMLError:
                return {}
            return data if isinstance(data, dict) else {}
    return {}


def _is_ignored(path: Path) -> bool:
    return (
        any(part in IGNORED_NAMES or part.startswith(".") for part in path.parts)
        or path.suffix in IGNORED_SUFFIXES
    )


def _folder_ids() -> list[str]:
    ids = []
    for skill_md in SKILLS_DIR.rglob(SKILL_FILE):
        rel = skill_md.parent.relative_to(SKILLS_DIR)
        if skill_md.is_file() and not _is_ignored(rel):
            ids.append(rel.as_posix())
    return sorted(ids)


def _skill_ids() -> list[str]:
    """Public skill ids: folder ids, with aliased folders under their URI-safe id."""
    return sorted(FOLDER_TO_ID.get(i, i) for i in _folder_ids())


def _skill_dir(skill_id: str) -> Path:
    """Resolve a skill id to its folder. Reject anything outside SKILLS_DIR."""
    if not skill_id or not isinstance(skill_id, str):
        raise SkillError("skill_id is required")
    skill_id = ID_TO_FOLDER.get(skill_id, skill_id)  # accept alias id or original folder id
    resolved = (SKILLS_DIR / skill_id).resolve()
    if resolved == SKILLS_DIR or not resolved.is_relative_to(SKILLS_DIR):
        raise SkillError(f"Invalid skill_id {skill_id!r}: path escapes the skills directory")
    if not (resolved / SKILL_FILE).is_file():
        raise SkillError(f"Unknown skill_id {skill_id!r}: no {SKILL_FILE} found")
    return resolved


def _read_text(path: Path, label: str) -> str:
    try:
        return path.read_text(encoding="utf-8")
    except UnicodeDecodeError:
        raise SkillError(f"{label} is not a UTF-8 text file") from None


def _supporting_files(skill_dir: Path) -> list[str]:
    files = []
    for path in skill_dir.rglob("*"):
        rel = path.relative_to(skill_dir)
        if path.is_file() and rel.as_posix() != SKILL_FILE and not _is_ignored(rel):
            files.append(rel.as_posix())
    return sorted(files)


# --- Core operations (shared by tools and resources) ---------------------------


def list_skills_impl() -> list[dict[str, Any]]:
    skills = []
    for skill_id in _skill_ids():
        skill_dir = _skill_dir(skill_id)
        meta = _parse_frontmatter(_read_text(skill_dir / SKILL_FILE, f"{skill_id}/{SKILL_FILE}"))
        name = meta.get("name") or skill_dir.name
        description = meta.get("description") or ""
        extra = {k: v for k, v in meta.items() if k not in ("name", "description")}
        entry: dict[str, Any] = {
            "id": skill_id,
            "name": str(name),
            "description": str(description),
            "files": _supporting_files(skill_dir),
        }
        if extra:
            entry["metadata"] = extra
        skills.append(entry)
    return skills


def load_skill_impl(skill_id: str) -> str:
    skill_dir = _skill_dir(skill_id)
    return _read_text(skill_dir / SKILL_FILE, f"{skill_id}/{SKILL_FILE}")


def read_skill_file_impl(skill_id: str, relative_path: str) -> str:
    skill_dir = _skill_dir(skill_id)
    if not relative_path:
        raise SkillError("relative_path is required")
    resolved = (skill_dir / relative_path).resolve()
    if resolved == skill_dir or not resolved.is_relative_to(skill_dir):
        raise SkillError(f"Invalid relative_path {relative_path!r}: path escapes skill {skill_id!r}")
    if not resolved.is_file():
        raise SkillError(f"File {relative_path!r} not found in skill {skill_id!r}")
    return _read_text(resolved, f"{skill_id}/{relative_path}")


def read_skill_uri(path: str) -> str:
    """Resolve the path part of skill://<path>.

    Skill ids contain "/", so skill://<id>/<file> is ambiguous for URI templates.
    Match the longest known skill id instead: exact id -> SKILL.md, id prefix -> file.
    """
    path = path.strip("/")
    ids = _skill_ids() + list(FOLDER_TO_ID)  # public ids, plus original folder ids
    if path in ids:
        return load_skill_impl(path)
    for skill_id in sorted(ids, key=len, reverse=True):
        if path.startswith(skill_id + "/"):
            return read_skill_file_impl(skill_id, path[len(skill_id) + 1 :])
    raise SkillError(f"No skill matches resource path {path!r}")


# --- Official Skills extension ----------------------------------------------


def _aliased_skill(skill_id: str) -> Skill:
    """Build a skill from an upstream folder, serving it under its URI-safe name.

    Only the `name:` line in the SKILL.md frontmatter is rewritten, in memory.
    Files on disk stay byte-identical to upstream.
    """
    folder = _skill_dir(skill_id)
    files = {SKILL_FILE: (folder / SKILL_FILE).read_bytes()}
    for rel in _supporting_files(folder):
        files[rel] = (folder / rel).read_bytes()
    head, sep, rest = files[SKILL_FILE].decode("utf-8").partition("\n---\n")
    head, n = re.subn(r"(?m)^name:.*$", f"name: {skill_id}", head, count=1)
    if not sep or n != 1:
        raise SkillError(f"{skill_id}: cannot rewrite frontmatter name")
    files[SKILL_FILE] = (head + sep + rest).encode("utf-8")
    return Skill.from_files(files)


def load_spec_skills() -> dict[str, Skill]:
    """Snapshot every skill that meets the Agent Skills spec, keyed by skill id.

    SkillsDirectoryProvider refuses to start when any folder is invalid. Here an
    invalid folder (e.g. over the 16 MiB per-skill limit) is skipped with a
    warning instead: it stays reachable through the compatibility tools.
    """
    skills: dict[str, Skill] = {}
    for skill_id in _skill_ids():
        try:
            if skill_id in ID_TO_FOLDER:
                skills[skill_id] = _aliased_skill(skill_id)
            else:
                skills[skill_id] = Skill.from_directory(SKILLS_DIR / skill_id)
        except (OSError, ValueError) as exc:
            reason = str(exc).splitlines()[0] if str(exc) else type(exc).__name__
            print(f"WARN: skill {skill_id!r} not in Skills extension: {reason}", file=sys.stderr)
    return skills


# --- MCP surface -------------------------------------------------------------

mcp = FastMCP(
    "central-skills",
    instructions=(
        "Read-only library of agent skills. Call list_skills, then load_skill(<id>) and "
        "read_skill_file(<id>, <path>) for supporting files. Skill ids are folder paths "
        "relative to skills/, e.g. 'automations/heartbeat'. Clients with the "
        "io.modelcontextprotocol/skills extension can use skills/list and skills/get."
    ),
)
# Registers the io.modelcontextprotocol/skills extension and the concrete
# skill://<id>/<file> resources. Concrete resources win over the legacy
# templates below, which still serve skill://<id> and spec-invalid skills.
mcp.add_provider(SkillCatalogProvider(load_spec_skills()))


@mcp.tool(annotations={"readOnlyHint": True})
def list_skills() -> list[dict[str, Any]]:
    """List all skills: id, name, description, and supporting file paths (relative to the skill folder)."""
    return list_skills_impl()


@mcp.tool(annotations={"readOnlyHint": True})
def load_skill(skill_id: str) -> str:
    """Return the full SKILL.md of a skill. skill_id is a path relative to skills/, e.g. 'automations/heartbeat'."""
    return load_skill_impl(skill_id)


@mcp.tool(annotations={"readOnlyHint": True})
def read_skill_file(skill_id: str, relative_path: str) -> str:
    """Return the text of a supporting file inside a skill folder, e.g. ('automations/heartbeat', 'reference/CLI.md')."""
    return read_skill_file_impl(skill_id, relative_path)


@mcp.resource("skill://{skill_id*}", mime_type="text/markdown")
def skill_resource(skill_id: str) -> str:
    """SKILL.md of a skill (mirrors load_skill)."""
    return read_skill_uri(skill_id)


@mcp.resource("skill://{skill_id*}/{relative_path*}", mime_type="text/plain")
def skill_file_resource(skill_id: str, relative_path: str) -> str:
    """Supporting file of a skill (mirrors read_skill_file)."""
    return read_skill_uri(f"{skill_id}/{relative_path}")


def main() -> None:
    api_key = os.environ.get("MCP_API_KEY", "").strip()
    if not api_key:
        print("FATAL: MCP_API_KEY is not set or empty. Refusing to start.", file=sys.stderr)
        sys.exit(1)
    port = int(os.environ.get("PORT", "8000"))
    mcp.run(
        transport="http",
        host="0.0.0.0",
        port=port,
        middleware=[Middleware(BearerAuthMiddleware, token=api_key)],
    )


if __name__ == "__main__":
    main()
