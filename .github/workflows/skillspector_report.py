#!/usr/bin/env python3
"""Build skillspector-comment.md and skillspector.sarif from a SkillSpector JSON report."""
from __future__ import annotations

import json
import sys
from collections import Counter
from pathlib import Path

SARIF_SCHEMA = "https://json.schemastore.org/sarif-2.1.0.json"


def load_skills(report: dict) -> list[dict]:
    if report.get("multi_skill"):
        return [s for s in (report.get("skills") or []) if isinstance(s, dict)]
    # Single-skill report
    return [
        {
            "name": (report.get("skill") or {}).get("name") or "skill",
            "path": (report.get("skill") or {}).get("source") or "",
            "risk_score": (report.get("risk_assessment") or {}).get("score", report.get("risk_score", 0)),
            "risk_severity": (report.get("risk_assessment") or {}).get("severity", report.get("risk_severity", "LOW")),
            "risk_recommendation": (report.get("risk_assessment") or {}).get(
                "recommendation", report.get("risk_recommendation")
            ),
            "finding_count": len(report.get("issues") or []),
            "execution_successful": report.get("execution_successful", True),
            "issues": report.get("issues") or [],
            "analysis_completeness": report.get("analysis_completeness") or {},
        }
    ]


def issues_of(skill: dict) -> list[dict]:
    return [i for i in (skill.get("issues") or []) if isinstance(i, dict)]


def rec_of(skill: dict) -> str:
    ra = skill.get("risk_assessment") or {}
    return ra.get("recommendation") or skill.get("risk_recommendation") or ""


def write_markdown(report: dict, skills: list[dict], dest: Path) -> None:
    lines: list[str] = []
    lines.append("## SkillSpector static scan")
    lines.append("")
    lines.append("Pinned to SkillSpector v2.13.8, `--no-llm`. This check is report-only and does not fail on findings.")
    lines.append("")
    if report.get("multi_skill"):
        lines.append(
            f"- Skills in report: {report.get('skills_scanned', len(skills))} scanned, "
            f"{report.get('skills_omitted', 0)} omitted"
        )
        lines.append(
            f"- Aggregate: max score {report.get('max_risk_score')}/100, "
            f"{report.get('risk_severity')}, {report.get('risk_recommendation')}"
        )
        comp = report.get("analysis_completeness") or {}
        if comp:
            lines.append(f"- Completeness: {comp.get('status') or ('complete' if comp.get('is_complete') else 'partial')}")
        lines.append("")
    interesting = [
        s
        for s in skills
        if s.get("error")
        or issues_of(s)
        or rec_of(s) in {"CAUTION", "DO_NOT_INSTALL"}
        or int(s.get("risk_score") or 0) > 0
    ]
    interesting.sort(key=lambda s: int(s.get("risk_score") or 0), reverse=True)
    counts = Counter(rec_of(s) or "UNSCORED" for s in skills if not s.get("omitted"))
    if counts:
        lines.append("Recommendations: " + ", ".join(f"{k} {v}" for k, v in counts.most_common()))
        lines.append("")
    if not interesting:
        lines.append("No findings in the static report.")
    else:
        lines.append(f"Skills with a score, finding, or error: {len(interesting)}")
        lines.append("")
        for s in interesting[:40]:
            name = s.get("name") or s.get("path") or "(unknown)"
            if s.get("error"):
                lines.append(f"- **{name}**: scan error")
                continue
            rec = rec_of(s) or "n/a"
            lines.append(
                f"- **{name}**: score {s.get('risk_score', 'n/a')}/100, "
                f"{s.get('risk_severity') or 'n/a'}, {rec}, {s.get('finding_count', len(issues_of(s)))} findings"
            )
            for i in issues_of(s)[:6]:
                loc = i.get("location") or {}
                path = loc.get("file") or ""
                line = loc.get("start_line") or ""
                lines.append(
                    f"  - [{i.get('severity')}] {i.get('id')} {i.get('pattern')}: "
                    f"{i.get('finding')!r} @ {path}:{line}"
                )
            extra = len(issues_of(s)) - 6
            if extra > 0:
                lines.append(f"  - ... {extra} more")
        if len(interesting) > 40:
            lines.append(f"- ... {len(interesting) - 40} more skills")
    dest.write_text("\n".join(lines) + "\n")


def sarif_level(severity: str | None) -> str:
    s = (severity or "").upper()
    if s in {"CRITICAL", "HIGH"}:
        return "error"
    if s in {"MEDIUM"}:
        return "warning"
    return "note"


def write_sarif(skills: list[dict], dest: Path) -> None:
    rules: dict[str, dict] = {}
    results = []
    for s in skills:
        skill_path = s.get("path") or s.get("name") or "skills"
        for i in issues_of(s):
            rule_id = str(i.get("id") or "UNKNOWN")
            if rule_id not in rules:
                rules[rule_id] = {
                    "id": rule_id,
                    "name": i.get("pattern") or rule_id,
                    "shortDescription": {"text": i.get("pattern") or rule_id},
                    "help": {"text": i.get("explanation") or i.get("remediation") or rule_id},
                }
            loc = i.get("location") or {}
            rel = loc.get("file") or "SKILL.md"
            # Relative to repo root when we scanned ./skills
            uri = rel if rel.startswith("skills/") else f"skills/{skill_path}/{rel}".replace("//", "/")
            start = loc.get("start_line") or 1
            message = i.get("explanation") or i.get("finding") or i.get("pattern") or rule_id
            results.append(
                {
                    "ruleId": rule_id,
                    "level": sarif_level(i.get("severity")),
                    "message": {"text": str(message)},
                    "locations": [
                        {
                            "physicalLocation": {
                                "artifactLocation": {"uri": uri, "uriBaseId": "%SRCROOT%"},
                                "region": {"startLine": int(start)},
                            }
                        }
                    ],
                }
            )
    log = {
        "version": "2.1.0",
        "$schema": SARIF_SCHEMA,
        "runs": [
            {
                "tool": {
                    "driver": {
                        "name": "SkillSpector",
                        "version": "2.13.8",
                        "informationUri": "https://github.com/NVIDIA/SkillSpector",
                        "rules": list(rules.values()),
                    }
                },
                "results": results,
            }
        ],
    }
    dest.write_text(json.dumps(log, indent=2) + "\n")




def summarize_llm_report(path: Path) -> str:
    try:
        d = json.loads(path.read_text())
    except Exception:
        return "  (could not parse LLM report)\n"
    ra = d.get("risk_assessment") or {}
    lines = [
        f"  score {ra.get('score', d.get('risk_score', 'n/a'))}/100, "
        f"{ra.get('severity') or d.get('risk_severity') or 'n/a'}, "
        f"{ra.get('recommendation') or d.get('risk_recommendation') or 'n/a'}",
        f"  findings: {len(d.get('issues') or [])}",
    ]
    issues = d.get("issues") or []
    for i in issues[:8]:
        loc = i.get("location") or {}
        path_s = loc.get("file") or ""
        line = loc.get("start_line") or ""
        lines.append(
            f"  - [{i.get('severity')}] {i.get('id')} {i.get('pattern')}: "
            f"{i.get('finding')!r} @ {path_s}:{line}"
        )
    if len(issues) > 8:
        lines.append(f"  - ... {len(issues) - 8} more")
    return "\n".join(lines) + "\n"


def post_pr_comment(body_path: Path) -> None:
    import os
    import subprocess

    body = body_path.read_text()
    repo = os.environ["GITHUB_REPOSITORY"]
    pr = os.environ["PR_NUMBER"]
    marker = "<!-- skillspector-report -->"
    raw = subprocess.check_output(
        ["gh", "api", f"repos/{repo}/issues/{pr}/comments", "--paginate"],
        text=True,
    )
    comments = json.loads(raw) if raw.strip() else []
    existing = next((c for c in comments if marker in (c.get("body") or "")), None)
    payload = json.dumps({"body": body})
    if existing:
        dest = f"repos/{repo}/issues/comments/{existing['id']}"
        method = "PATCH"
    else:
        dest = f"repos/{repo}/issues/{pr}/comments"
        method = "POST"
    subprocess.run(
        ["gh", "api", "--method", method, dest, "--input", "-"],
        input=payload,
        text=True,
        check=True,
    )


def merge_static_reports(directory: Path) -> dict:
    skills: list[dict] = []
    max_score = 0
    omitted = 0
    for path in sorted(directory.glob("*.json")):
        try:
            d = json.loads(path.read_text())
        except Exception:
            omitted += 1
            skills.append({"name": path.stem, "error": "unreadable report"})
            continue
        if d.get("multi_skill"):
            skills.extend(load_skills(d))
            max_score = max(max_score, int(d.get("max_risk_score") or 0))
            continue
        entry = {
            "name": (d.get("skill") or {}).get("name") or path.stem,
            "path": path.stem,
            "risk_score": (d.get("risk_assessment") or {}).get("score", d.get("risk_score", 0)),
            "risk_severity": (d.get("risk_assessment") or {}).get("severity", d.get("risk_severity", "LOW")),
            "risk_recommendation": (d.get("risk_assessment") or {}).get(
                "recommendation", d.get("risk_recommendation")
            ),
            "finding_count": len(d.get("issues") or []),
            "execution_successful": d.get("execution_successful", True),
            "issues": d.get("issues") or [],
            "analysis_completeness": d.get("analysis_completeness") or {},
            "risk_assessment": d.get("risk_assessment") or {},
        }
        skills.append(entry)
        try:
            max_score = max(max_score, int(entry["risk_score"] or 0))
        except (TypeError, ValueError):
            pass
    def rec_from_score(score: int) -> tuple[str, str]:
        if score >= 81:
            return "CRITICAL", "DO_NOT_INSTALL"
        if score >= 51:
            return "HIGH", "DO_NOT_INSTALL"
        if score >= 21:
            return "MEDIUM", "CAUTION"
        return "LOW", "SAFE"
    sev, rec = rec_from_score(max_score)
    report = {
        "multi_skill": True,
        "skill_count": len(skills),
        "skills_scanned": sum(1 for s in skills if not s.get("error")),
        "skills_omitted": omitted,
        "max_risk_score": max_score,
        "risk_severity": sev,
        "risk_recommendation": rec,
        "skills": skills,
    }
    return report

def main() -> int:
    if len(sys.argv) >= 2 and sys.argv[1] == "summarize-llm":
        sys.stdout.write(summarize_llm_report(Path(sys.argv[2])))
        return 0
    if len(sys.argv) >= 2 and sys.argv[1] == "post-comment":
        post_pr_comment(Path(sys.argv[2]))
        return 0
    if len(sys.argv) >= 2 and sys.argv[1] == "merge-static":
        report = merge_static_reports(Path(sys.argv[2]))
        Path("skillspector-static.json").write_text(json.dumps(report, indent=2) + "\n")
        skills = load_skills(report)
        write_markdown(report, skills, Path("skillspector-comment.md"))
        write_sarif(skills, Path("skillspector.sarif"))
        return 0
    if len(sys.argv) != 2:
        print("usage: skillspector_report.py REPORT.json", file=sys.stderr)
        return 2
    src = Path(sys.argv[1])
    report = json.loads(src.read_text())
    skills = load_skills(report)
    write_markdown(report, skills, Path("skillspector-comment.md"))
    write_sarif(skills, Path("skillspector.sarif"))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
