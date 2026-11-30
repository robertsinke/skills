#!/usr/bin/env python3
"""Deterministic Phase 3 scan: unstamped vault checkboxes vs action dossiers.

Lives in the /today skill (skills-manager library), not extensions/.
"""
from __future__ import annotations

import argparse
import json
import re
import sqlite3
import sys
from dataclasses import asdict, dataclass
from pathlib import Path
from urllib.parse import unquote

MARKDOWN_SUFFIXES = {".md", ".mdx"}
SCAN_DOMAINS = ("meetings", "companies", "people", "projects")
EXCLUDED_DIRS = {".ok", ".git", "node_modules", "__pycache__", "personal-context-layer-template"}
EMAILS_DB = ".extensions/runtime/state/.emails.db"

TASK_RE = re.compile(
    r"^(?P<marker>\s*(?:(?:>\s*)+)?(?:[-+*]|\d+[.)])\s+)"
    r"\[(?P<state>[ xX])\]\s+(?P<text>\S(?:.*?\S)?)\s*$"
)
FENCE_RE = re.compile(r"^\s*(```+|~~~+)(.*)$")
ACTION_LINK_RE = re.compile(r"\]\(\.{0,2}/?(?:entity-vault/)?actions/([^)#]+)")
OWNER_PREFIX_RE = re.compile(r"^([A-Za-z][A-Za-z\s\-']{0,30}):\s*(.+)$")
EMAIL_SUFFIX_RE = re.compile(r"\s+—\s+\[email\]\([^)]+\)\s*$")
EMAIL_COMMENT_RE = re.compile(r"\s+<!--\s*email:[^>]+-->\s*$")
UNCLEAR_OWNERS = frozenset(
    {"both", "team", "we", "shared", "all", "everyone", "us", "joint", "together"}
)
# First-name -> person slug. Extend per vault with --owner-alias sam=sam-example
# (repeatable) or a JSON object in <root>/.owner-aliases.json.
OWNER_ALIASES: dict[str, str] = {"robert": "robert"}
ALIASES_FILE = ".owner-aliases.json"


@dataclass
class CheckboxHit:
    source: str
    line: int
    text: str
    owner_raw: str | None
    owner_slug: str | None
    status: str
    matched_action: str | None
    reason: str


@dataclass
class EmailFollowUp:
    sender: str
    subject: str
    date: str
    message_id: str
    status: str = "Email-only"


def iter_markdown(root: Path, domain: str):
    base = root / "entity-vault" / domain
    if not base.is_dir():
        return
    for path in sorted(base.rglob("*")):
        if not path.is_file() or path.suffix.lower() not in MARKDOWN_SUFFIXES:
            continue
        if any(part in EXCLUDED_DIRS for part in path.parts):
            continue
        if path.name == "index.md":
            continue
        rel = path.relative_to(root).as_posix()
        yield rel, path.read_text(encoding="utf-8", errors="replace")


def task_lines(content: str):
    in_fence = False
    fence_char = ""
    for line_number, line in enumerate(content.splitlines(), start=1):
        fence = FENCE_RE.match(line)
        if fence:
            token = fence.group(1)
            if not in_fence:
                in_fence, fence_char = True, token[0]
            elif token[0] == fence_char:
                in_fence = False
            continue
        if in_fence:
            continue
        match = TASK_RE.match(line)
        if match and match.group("state").lower() != "x":
            yield line_number, match.group("text").strip(), line


def clean_checkbox_text(text: str) -> str:
    text = EMAIL_SUFFIX_RE.sub("", text)
    text = EMAIL_COMMENT_RE.sub("", text)
    return text.strip()


def parse_owner(text: str) -> tuple[str | None, str | None]:
    match = OWNER_PREFIX_RE.match(text)
    if not match:
        return None, None
    raw = match.group(1).strip()
    key = raw.lower().split()[0]
    if key in UNCLEAR_OWNERS or raw.lower() in UNCLEAR_OWNERS:
        return raw, None
    slug = OWNER_ALIASES.get(key)
    if slug:
        return raw, slug
    return raw, None


def context_window(lines: list[str], idx: int, radius: int = 3) -> str:
    start = max(0, idx - radius)
    end = min(len(lines), idx + radius + 1)
    return "\n".join(lines[start:end])


def load_actions(root: Path) -> list[dict]:
    actions_dir = root / "entity-vault" / "actions"
    if not actions_dir.is_dir():
        return []
    rows: list[dict] = []
    for path in sorted(actions_dir.glob("*.md")):
        if path.name == "index.md":
            continue
        content = path.read_text(encoding="utf-8", errors="replace")
        owner_match = re.search(r"(?m)^owner:\s*(\S+)", content)
        truth_match = re.search(r"(?m)^## Compiled truth\s*\n\s*\n(.+)", content)
        truth = truth_match.group(1).strip() if truth_match else ""
        state = "open"
        if truth.lower().startswith("done"):
            state = "done"
        elif truth.lower().startswith("superseded"):
            state = "superseded"
        rows.append(
            {
                "slug": path.stem,
                "owner": owner_match.group(1) if owner_match else None,
                "state": state,
                "truth": truth,
                "content": content,
            }
        )
    return rows


def action_link_in_context(context: str) -> str | None:
    match = ACTION_LINK_RE.search(context)
    return unquote(match.group(1)).removesuffix(".md") if match else None


def normalize_tokens(text: str) -> set[str]:
    words = re.findall(r"[a-z0-9]{4,}", text.lower())
    stop = {
        "with", "from", "that", "this", "have", "will", "send", "them", "they",
        "their", "about", "after", "before", "into", "over", "when", "what",
        "Robert", "template", "meeting", "email",
    }
    return {w for w in words if w not in stop}


def match_action(source: str, text: str, owner_slug: str | None, actions: list[dict]) -> tuple[str | None, str]:
    tokens = normalize_tokens(text)
    if not tokens:
        return None, ""

    source_stem = Path(source).stem
    best: tuple[str, str, int] | None = None
    for action in actions:
        if owner_slug and action["owner"] and action["owner"] != owner_slug:
            continue
        action_tokens = normalize_tokens(action["truth"] + " " + action["slug"].replace("-", " "))
        overlap = tokens & action_tokens
        source_linked = source in action["content"] or source_stem in action["content"]
        if source_linked and len(overlap) >= 1:
            score = len(overlap) + 3
        elif len(overlap) >= 3:
            score = len(overlap)
        else:
            continue
        if best is None or score > best[2]:
            best = (
                action["slug"],
                f"matched action dossier ({', '.join(sorted(overlap)[:4])})",
                score,
            )
    if best:
        return best[0], best[1]
    return None, ""


def classify_hit(
    source: str,
    line: int,
    raw_text: str,
    line_content: str,
    all_lines: list[str],
    actions: list[dict],
) -> CheckboxHit:
    text = clean_checkbox_text(raw_text)
    context = context_window(all_lines, line - 1)
    linked = action_link_in_context(line_content + "\n" + context)
    if linked:
        return CheckboxHit(
            source=source,
            line=line,
            text=text,
            owner_raw=None,
            owner_slug=None,
            status="Already dossier",
            matched_action=linked,
            reason="checkbox or context links to action dossier",
        )

    owner_raw, owner_slug = parse_owner(text)
    if owner_raw and owner_slug is None:
        return CheckboxHit(
            source=source,
            line=line,
            text=text,
            owner_raw=owner_raw,
            owner_slug=None,
            status="Ownership unclear",
            matched_action=None,
            reason="owner prefix needs assignment",
        )

    matched, reason = match_action(source, text, owner_slug, actions)
    if matched:
        return CheckboxHit(
            source=source,
            line=line,
            text=text,
            owner_raw=owner_raw,
            owner_slug=owner_slug,
            status="Already dossier",
            matched_action=matched,
            reason=reason,
        )

    if owner_slug:
        return CheckboxHit(
            source=source,
            line=line,
            text=text,
            owner_raw=owner_raw,
            owner_slug=owner_slug,
            status="Ready to stamp",
            matched_action=None,
            reason="clear owner, no dossier",
        )

    return CheckboxHit(
        source=source,
        line=line,
        text=text,
        owner_raw=owner_raw,
        owner_slug=None,
        status="Ownership unclear",
        matched_action=None,
        reason="no owner prefix",
    )


def scan_checkboxes(root: Path) -> list[CheckboxHit]:
    actions = load_actions(root)
    hits: list[CheckboxHit] = []
    for domain in SCAN_DOMAINS:
        for source, content in iter_markdown(root, domain):
            lines = content.splitlines()
            for line_no, raw_text, line_content in task_lines(content):
                hits.append(
                    classify_hit(source, line_no, raw_text, line_content, lines, actions)
                )
    return hits


def scan_email_only(root: Path, checkbox_hits: list[CheckboxHit]) -> list[EmailFollowUp]:
    db_path = root / EMAILS_DB
    if not db_path.is_file():
        return []
    known_ids: set[str] = set()
    for hit in checkbox_hits:
        for mid in re.findall(r"inbox/([a-f0-9]+)", hit.text, re.I):
            known_ids.add(mid)
    actions = load_actions(root)
    action_content = "\n".join(a["content"] for a in actions)
    rows: list[EmailFollowUp] = []
    with sqlite3.connect(db_path) as conn:
        conn.row_factory = sqlite3.Row
        for row in conn.execute(
            "SELECT sender, subject, date, message_id FROM emails "
            "WHERE handled=0 ORDER BY date DESC LIMIT 30"
        ):
            mid = row["message_id"] or ""
            if mid in known_ids or mid in action_content:
                continue
            rows.append(
                EmailFollowUp(
                    sender=row["sender"] or "",
                    subject=row["subject"] or "",
                    date=row["date"] or "",
                    message_id=mid,
                )
            )
    return rows


def markdown_table(hits: list[CheckboxHit], emails: list[EmailFollowUp]) -> str:
    unstamped = [h for h in hits if h.status != "Already dossier"]
    if not unstamped and not emails:
        return "_None — all open follow-ups have action dossiers or no scratch checkboxes found._"

    lines = [
        "| Status | Source | Item | Owner |",
        "| --- | --- | --- | --- |",
    ]
    for hit in unstamped:
        owner = f"`{hit.owner_slug}`" if hit.owner_slug else "_assign owner_"
        item = hit.text.replace("|", "\\|")
        if len(item) > 120:
            item = item[:117] + "…"
        lines.append(f"| {hit.status} | `{hit.source}:{hit.line}` | {item} | {owner} |")
    for email in emails:
        subj = email.subject.replace("|", "\\|")
        if len(subj) > 80:
            subj = subj[:77] + "…"
        lines.append(
            f"| Email-only | SQLite | {subj} from {email.sender} | _assign owner_ |"
        )
    return "\n".join(lines)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Scan unstamped vault checkboxes for /today")
    parser.add_argument("--root", type=Path, default=Path.cwd(), help="Personal OS repo root")
    parser.add_argument("--markdown", action="store_true", help="Print markdown table to stdout")
    parser.add_argument("--json", action="store_true", dest="as_json", help="Print JSON (default)")
    parser.add_argument(
        "--owner-alias", action="append", default=[], metavar="NAME=SLUG",
        help="Map an owner prefix to a person slug, e.g. sam=sam-example (repeatable)",
    )
    args = parser.parse_args(argv)

    root = args.root.resolve()
    aliases_path = root / ALIASES_FILE
    if aliases_path.is_file():
        OWNER_ALIASES.update({k.lower(): v for k, v in json.loads(aliases_path.read_text()).items()})
    for pair in args.owner_alias:
        name, sep, slug = pair.partition("=")
        if not sep or not name or not slug:
            parser.error(f"--owner-alias expects NAME=SLUG, got {pair!r}")
        OWNER_ALIASES[name.strip().lower()] = slug.strip()
    hits = scan_checkboxes(root)
    emails = scan_email_only(root, hits)

    payload = {
        "root": str(root),
        "checkboxes": [asdict(h) for h in hits],
        "email_only": [asdict(e) for e in emails],
        "counts": {
            "total_open": len(hits),
            "ready_to_stamp": sum(1 for h in hits if h.status == "Ready to stamp"),
            "ownership_unclear": sum(1 for h in hits if h.status == "Ownership unclear"),
            "already_dossier": sum(1 for h in hits if h.status == "Already dossier"),
            "email_only": len(emails),
        },
        "markdown_table": markdown_table(hits, emails),
    }

    if args.markdown:
        print(payload["markdown_table"])
    else:
        print(json.dumps(payload, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
