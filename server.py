"""Central Skills MCP server.

Read-only MCP server that serves the skills in ./skills over Streamable HTTP.
Skill scripts are served as text and never executed.

Two access paths:
- Official MCP Skills extension (io.modelcontextprotocol/skills, SEP-2640):
  skills/list, skills/get, and resources/read at
  skill://<category>/<name>/<file>, served by FastMCP's SkillCatalogProvider
  (sha256 digests + sizes in each manifest).
- Compatibility layer: tools list_skills / load_skill / read_skill_file and the
  resource templates skill://{ref} and skill://{ref}/{relative_path}, where ref
  is a served name (skill://ce-debug), a category path (skill://engineering/ce-debug)
  or an old folder id (skill://kw_plan).

catalog.yaml is the only source of category, tags, served names, description
overrides and exclusions. Excluded skills are never listed or resolvable.
A skill folder is any folder under ./skills that has SKILL.md.

Every HTTP request needs `Authorization: Bearer <MCP_API_KEY>`.
"""

from __future__ import annotations

import hmac
import os
import re
import sys
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import yaml
from fastmcp import FastMCP
from fastmcp.skills import Skill
from fastmcp.skills.provider import SkillCatalogProvider
from starlette.middleware import Middleware
from starlette.responses import JSONResponse

ROOT = Path(__file__).resolve().parent
SKILLS_DIR = (ROOT / "skills").resolve()
CATALOG_FILE = ROOT / "catalog.yaml"
SKILL_FILE = "SKILL.md"
IGNORED_NAMES = {"__pycache__", ".DS_Store"}
IGNORED_SUFFIXES = {".pyc", ".pyo"}
SERVED_NAME_RE = re.compile(r"^[a-z0-9]+(-[a-z0-9]+)*$")
MAX_NAME_LEN = 64
ENTRY_KEYS = {"category", "tags", "name", "description", "exclude", "exclude_reason"}


class SkillError(ValueError):
    """Bad skill id or file path. The message is safe to show to the client."""


class CatalogError(ValueError):
    """catalog.yaml is invalid. The server refuses to start."""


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


# --- Catalog ----------------------------------------------------------------


@dataclass(frozen=True)
class Entry:
    folder: str  # folder id under skills/
    name: str  # served name: URI segment, tool id
    category: str
    tags: tuple[str, ...] = ()
    description: str | None = None  # overrides the frontmatter description in list_skills
    exclude: bool = False
    exclude_reason: str = ""
    path: str = field(init=False)  # category/name: URI path in the Skills extension

    def __post_init__(self) -> None:
        object.__setattr__(self, "path", f"{self.category}/{self.name}")


class Catalog:
    """Parsed catalog.yaml. Resolves skill refs; excluded skills never resolve."""

    def __init__(self, categories: list[str], entries: list[Entry]) -> None:
        self.categories = categories
        self.entries = entries  # every catalog entry, excluded ones included
        self.served = sorted((e for e in entries if not e.exclude), key=lambda e: e.name)
        self._refs: dict[str, Entry] = {}
        for e in self.served:
            for ref in (e.name, e.folder, e.path):
                self._refs[ref] = e
        # longest-first, so skill://<ref>/<file> picks the most specific skill
        self._prefixes = sorted(self._refs.items(), key=lambda kv: len(kv[0]), reverse=True)

    def resolve(self, ref: str) -> Entry:
        entry = self._refs.get(ref) if isinstance(ref, str) else None
        if entry is None:
            raise SkillError(f"Unknown skill_id {ref!r}")
        return entry

    def split_uri_path(self, path: str) -> tuple[Entry, str | None]:
        """Split the path of skill://<path> into (skill, file or None for SKILL.md)."""
        path = path.strip("/")
        for ref, entry in self._prefixes:
            if path == ref:
                return entry, None
            if path.startswith(ref + "/"):
                return entry, path[len(ref) + 1 :]
        raise SkillError(f"No skill matches resource path {path!r}")


def load_catalog(path: Path = CATALOG_FILE, skills_dir: Path | None = None) -> Catalog:
    """Read and validate catalog.yaml. Raise CatalogError on any problem."""
    skills_dir = skills_dir or SKILLS_DIR
    try:
        data = yaml.safe_load(path.read_text(encoding="utf-8"))
    except (OSError, yaml.YAMLError) as exc:
        raise CatalogError(f"cannot read {path.name}: {exc}") from None
    if not isinstance(data, dict) or data.get("version") != 1:
        raise CatalogError("catalog must be a mapping with `version: 1`")
    categories = data.get("categories")
    if not isinstance(categories, list) or not categories or len(set(categories)) != len(categories):
        raise CatalogError("`categories` must be a non-empty list of unique ids")
    bad = [c for c in categories if not isinstance(c, str) or not SERVED_NAME_RE.match(c)]
    if bad:
        raise CatalogError(f"invalid category ids: {bad}")
    raw = data.get("skills")
    if not isinstance(raw, dict) or not raw:
        raise CatalogError("`skills` must be a non-empty mapping of folder id -> entry")

    errors: list[str] = []
    entries: list[Entry] = []
    for folder, spec in raw.items():
        where = f"skills.{folder}"
        if not isinstance(spec, dict):
            errors.append(f"{where}: must be a mapping")
            continue
        if unknown := set(spec) - ENTRY_KEYS:
            errors.append(f"{where}: unknown keys {sorted(unknown)}")
        if not (skills_dir / str(folder) / SKILL_FILE).is_file():
            errors.append(f"{where}: no folder skills/{folder}/{SKILL_FILE}")
            continue
        category = spec.get("category")
        if category not in categories:
            errors.append(f"{where}: category {category!r} is not one of {categories}")
        tags = spec.get("tags") or []
        if not isinstance(tags, list) or not all(isinstance(t, str) and t for t in tags):
            errors.append(f"{where}: tags must be a list of strings")
            tags = []
        description = spec.get("description")
        if description is not None and not isinstance(description, str):
            errors.append(f"{where}: description must be a string")
            description = None
        exclude = spec.get("exclude", False)
        if not isinstance(exclude, bool):
            errors.append(f"{where}: exclude must be true or false")
        name = spec.get("name")
        if name is None:
            text = (skills_dir / str(folder) / SKILL_FILE).read_text(encoding="utf-8")
            name = str(_parse_frontmatter(text).get("name") or folder)
        if not isinstance(name, str) or not SERVED_NAME_RE.match(name) or len(name) > MAX_NAME_LEN:
            errors.append(f"{where}: served name {name!r} is not a valid spec name (add `name:`)")
            continue
        if isinstance(category, str):
            entries.append(
                Entry(str(folder), name, category, tuple(tags), description, exclude is True,
                      str(spec.get("exclude_reason") or ""))
            )
    seen: dict[str, str] = {}
    for e in entries:
        if e.name in seen:
            errors.append(f"served name {e.name!r} used by both {seen[e.name]} and {e.folder}")
        seen[e.name] = e.folder
    if errors:
        raise CatalogError("invalid catalog.yaml:\n- " + "\n- ".join(errors))
    return Catalog(categories, entries)


def _uncataloged(catalog: Catalog) -> list[str]:
    known = {e.folder for e in catalog.entries}
    return [f for f in _folder_ids() if f not in known]


def _skill_dir(skill_id: str) -> Path:
    """Resolve a served skill ref to its folder. Excluded and unknown skills fail."""
    entry = CATALOG.resolve(skill_id)
    resolved = (SKILLS_DIR / entry.folder).resolve()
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
    for entry in CATALOG.served:
        skill_dir = _skill_dir(entry.name)
        meta = _parse_frontmatter(_read_text(skill_dir / SKILL_FILE, f"{entry.name}/{SKILL_FILE}"))
        description = entry.description if entry.description is not None else meta.get("description")
        extra = {k: v for k, v in meta.items() if k not in ("name", "description")}
        item: dict[str, Any] = {
            "id": entry.name,
            "name": entry.name,
            "category": entry.category,
            "tags": list(entry.tags),
            "uri": f"skill://{entry.path}/{SKILL_FILE}",
            "description": str(description or ""),
            "files": _supporting_files(skill_dir),
        }
        if extra:
            item["metadata"] = extra
        skills.append(item)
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

    <path> starts with a served name (ce-debug), a category path (engineering/ce-debug)
    or an old folder id (kw_plan). Match the longest known prefix: the bare ref is
    SKILL.md, anything after it is a supporting file.
    """
    entry, rel = CATALOG.split_uri_path(path)
    return load_skill_impl(entry.name) if rel is None else read_skill_file_impl(entry.name, rel)


# --- Official Skills extension ----------------------------------------------


def _extension_skill(entry: Entry) -> Skill:
    """Build the Skills-extension view of a skill.

    Normally the folder as is. When the frontmatter name differs from the served name
    (SEP-2640 needs name == last URI segment), only the `name:` line of SKILL.md is
    rewritten, in memory. Files on disk stay byte-identical to upstream.
    """
    folder = _skill_dir(entry.name)
    if _parse_frontmatter(_read_text(folder / SKILL_FILE, entry.folder)).get("name") == entry.name:
        return Skill.from_directory(folder)
    files = {SKILL_FILE: (folder / SKILL_FILE).read_bytes()}
    for rel in _supporting_files(folder):
        files[rel] = (folder / rel).read_bytes()
    head, sep, rest = files[SKILL_FILE].decode("utf-8").partition("\n---\n")
    head, n = re.subn(r"(?m)^name:.*$", f"name: {entry.name}", head, count=1)
    if not sep or n != 1:
        raise SkillError(f"{entry.name}: cannot rewrite frontmatter name")
    files[SKILL_FILE] = (head + sep + rest).encode("utf-8")
    return Skill.from_files(files)


def load_spec_skills() -> dict[str, Skill]:
    """Snapshot every served skill that meets the Agent Skills spec, keyed by URI path.

    SkillsDirectoryProvider refuses to start when any folder is invalid. Here an
    invalid folder (e.g. over the 16 MiB per-skill limit) is skipped with a
    warning instead: it stays reachable through the compatibility tools and templates.
    """
    skills: dict[str, Skill] = {}
    for entry in CATALOG.served:
        try:
            skills[entry.path] = _extension_skill(entry)
        except (OSError, ValueError) as exc:
            reason = str(exc).splitlines()[0] if str(exc) else type(exc).__name__
            print(f"WARN: skill {entry.name!r} not in Skills extension: {reason}", file=sys.stderr)
    return skills


# --- MCP surface -------------------------------------------------------------

try:
    CATALOG = load_catalog()
except CatalogError as exc:
    print(f"FATAL: {exc}", file=sys.stderr)
    sys.exit(1)
for _folder in _uncataloged(CATALOG):
    print(f"WARN: skills/{_folder} has no catalog.yaml entry: not served", file=sys.stderr)

mcp = FastMCP(
    "central-skills",
    instructions=(
        "Read-only library of agent skills, grouped by category. Call list_skills, then "
        "load_skill(<id>) and read_skill_file(<id>, <path>) for supporting files. A skill id "
        "is its served name, e.g. 'ce-debug'. URIs: skill://<category>/<name>/SKILL.md, or "
        "skill://<name>. Clients with the io.modelcontextprotocol/skills extension can use "
        "skills/list and skills/get."
    ),
)
# Registers the io.modelcontextprotocol/skills extension and the concrete
# skill://<category>/<name>/<file> resources. Concrete resources win over the
# templates below, which serve skill://<name>[/<file>], old folder ids and
# spec-invalid skills.
mcp.add_provider(SkillCatalogProvider(load_spec_skills()))


@mcp.tool(annotations={"readOnlyHint": True})
def list_skills() -> list[dict[str, Any]]:
    """List served skills: id (served name), category, tags, uri, description, and supporting file paths (relative to the skill folder)."""
    return list_skills_impl()


@mcp.tool(annotations={"readOnlyHint": True})
def load_skill(skill_id: str) -> str:
    """Return the full SKILL.md of a skill. skill_id is a served name, e.g. 'ce-debug' (old folder ids like 'kw_plan' also work)."""
    return load_skill_impl(skill_id)


@mcp.tool(annotations={"readOnlyHint": True})
def read_skill_file(skill_id: str, relative_path: str) -> str:
    """Return the text of a supporting file inside a skill folder, e.g. ('fix-your-skills', 'reference/method.md')."""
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
