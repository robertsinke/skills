"""Catalog checks: catalog.yaml must stay in step with skills/ and the spec naming rules."""

from __future__ import annotations

import re

import pytest
import yaml

import server

CATEGORIES = {
    "product", "engineering", "shipping", "design", "knowledge",
    "communication", "operations", "agents", "modes",
}
NAME_RE = re.compile(r"^[a-z0-9]+(-[a-z0-9]+)*$")
RAW = yaml.safe_load(server.CATALOG_FILE.read_text(encoding="utf-8"))


def test_every_folder_has_an_entry_and_every_entry_a_folder():
    folders = set(server._folder_ids())
    entries = set(RAW["skills"])
    assert folders - entries == set(), "skills/ folders without a catalog.yaml entry"
    assert entries - folders == set(), "catalog.yaml entries without a skills/ folder"


def test_typescript_catalog_matches_python_catalog():
    # The TypeScript catalog adds exclude_glob for its Skills extension.
    catalog = yaml.safe_load((server.ROOT / "catalog.ts.yaml").read_text(encoding="utf-8"))
    for spec in catalog["skills"].values():
        spec.pop("exclude_glob", None)
    assert catalog == RAW


def test_exactly_the_nine_categories():
    assert set(RAW["categories"]) == CATEGORIES
    assert len(RAW["categories"]) == len(CATEGORIES)
    bad = {k: v.get("category") for k, v in RAW["skills"].items() if v.get("category") not in CATEGORIES}
    assert bad == {}


def test_tags_are_strings():
    for folder, spec in RAW["skills"].items():
        tags = spec.get("tags") or []
        assert all(isinstance(t, str) and t for t in tags), folder


def test_served_names_valid_and_unique():
    names = [e.name for e in server.CATALOG.entries]
    for n in names:
        assert NAME_RE.match(n) and len(n) <= 64, n
    assert len(names) == len(set(names))


def test_frontmatter_name_matches_served_name_or_is_aliased():
    for e in server.CATALOG.entries:
        fm = server._parse_frontmatter((server.SKILLS_DIR / e.folder / "SKILL.md").read_text(encoding="utf-8"))
        fm_name = str(fm.get("name") or e.folder)
        if fm_name != e.name:
            assert RAW["skills"][e.folder].get("name") == e.name, f"{e.folder}: alias missing from catalog"


def test_kw_aliases():
    for n in ("brainstorm", "compound", "confidence", "plan", "review", "work"):
        assert server.CATALOG.resolve(f"kw-{n}").folder == f"kw_{n}"


def test_exclusions():
    expected = {"search-skills", "grill-with-docs", "today", "tomorrow", "complete-task", "wait-what", "i-have-adhd", "baoyu-article-illustrator", "imessage"}
    assert {e.folder for e in server.CATALOG.entries if e.exclude} == expected
    assert all(e.exclude_reason for e in server.CATALOG.entries if e.exclude)
    assert len(server.CATALOG.served) == len(RAW["skills"]) - len(expected) == 113


@pytest.mark.parametrize(
    "mutate, message",
    [
        (lambda d: d.update(version=2), "version: 1"),
        (lambda d: d["skills"]["ce-debug"].update(category="nope"), "category"),
        (lambda d: d["skills"]["ce-debug"].update(name="Bad_Name"), "valid spec name"),
        (lambda d: d["skills"]["ce-plan"].update(name="ce-debug"), "used by both"),
        (lambda d: d["skills"].update(ghost={"category": "modes"}), "no folder"),
        (lambda d: d["skills"]["ce-debug"].update(bogus=1), "unknown keys"),
        (lambda d: d["skills"]["ce-debug"].update(tags="x"), "tags"),
    ],
)
def test_invalid_catalog_fails_fast(tmp_path, mutate, message):
    data = yaml.safe_load(server.CATALOG_FILE.read_text(encoding="utf-8"))
    mutate(data)
    bad = tmp_path / "catalog.yaml"
    bad.write_text(yaml.safe_dump(data), encoding="utf-8")
    with pytest.raises(server.CatalogError, match=message):
        server.load_catalog(bad)
