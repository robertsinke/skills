#!/usr/bin/env python3
"""Plan SkillSpector shards and build the pull request report. Stdlib only."""
from __future__ import annotations

import json
import math
import os
import re
import subprocess
import sys
from pathlib import Path

SARIF_SCHEMA = "https://json.schemastore.org/sarif-2.1.0.json"
SKILL_NAME = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$")
REF_NAME = re.compile(r"^[A-Za-z0-9._/-]+$")
LLM_ANALYZERS = (
    "semantic_security_discovery",
    "semantic_developer_intent",
    "semantic_quality_policy",
    "meta_analyzer",
)
LOG_NEEDLES = (
    "StructuredOutputParseError",
    "structured response validation failed",
    "response is not a complete JSON object",
    "llm_format_recovery_exhausted",
    "structured output rejected by provider",
)


def has_skill_md(directory: Path) -> bool:
    return (directory / "SKILL.md").is_file() or (directory / "skill.md").is_file()


def shard_names(names: list[str], max_shards: int = 12) -> list[dict[str, str]]:
    """Shard size is ceil(n/12), so the result has at most 12 shards."""
    count = len(names)
    if count == 0:
        return []
    size = max(1, math.ceil(count / max_shards))
    shards: list[dict[str, str]] = []
    for index in range(0, count, size):
        chunk = names[index : index + size]
        shards.append({"name": f"s{len(shards) + 1:02d}", "skills": " ".join(chunk)})
    return shards


def llm_shards_for(names: list[str], limit: int = 12) -> tuple[list[dict[str, str]], list[str]]:
    chosen = names[:limit]
    skipped = names[limit:]
    shards = [{"name": f"l{index + 1:02d}", "skills": name} for index, name in enumerate(chosen)]
    return shards, skipped


def catalog_skills(root: Path) -> list[str]:
    skills_dir = root / "skills"
    if not skills_dir.is_dir():
        return []
    names = [path.name for path in skills_dir.iterdir() if path.is_dir() and has_skill_md(path)]
    return sorted(names)


def changed_skills(root: Path, base_ref: str) -> tuple[list[str], list[str]]:
    if not REF_NAME.fullmatch(base_ref or ""):
        raise SystemExit("BASE_REF is empty or not a branch name.")
    fetch = subprocess.run(
        ["git", "fetch", "--no-tags", "origin", base_ref],
        cwd=root,
        text=True,
    )
    if fetch.returncode != 0:
        raise SystemExit(f"git fetch origin {base_ref} failed with exit {fetch.returncode}.")
    diff = subprocess.run(
        ["git", "diff", "--name-only", f"origin/{base_ref}...HEAD", "--", "skills/"],
        cwd=root,
        text=True,
        check=True,
        capture_output=True,
    )
    names: set[str] = set()
    for line in diff.stdout.splitlines():
        parts = line.split("/")
        if len(parts) >= 2 and parts[0] == "skills":
            names.add(parts[1])
    scan: list[str] = []
    removed: list[str] = []
    for name in sorted(names):
        if not SKILL_NAME.fullmatch(name):
            continue
        directory = root / "skills" / name
        if has_skill_md(directory):
            scan.append(name)
        elif not directory.exists():
            removed.append(name)
    return scan, removed


def selected_skills(root: Path, raw: str) -> list[str]:
    names: list[str] = []
    missing: list[str] = []
    for part in raw.split(","):
        name = part.strip()
        if not name:
            continue
        if not SKILL_NAME.fullmatch(name) or not has_skill_md(root / "skills" / name):
            missing.append(name)
            continue
        names.append(name)
    if missing:
        print("These skills do not exist or the name is not valid: " + ", ".join(missing))
        raise SystemExit(2)
    return names


def llm_gate(event_name: str, llm_input: str) -> tuple[bool, str]:
    """Return whether the LLM job may run, and the skip reason when it may not."""
    model = os.environ.get("LLM_MODEL", "").strip()
    secret = os.environ.get("OLLAMA_API_KEY", "")
    opted_in = event_name == "pull_request" or (
        event_name == "workflow_dispatch" and llm_input.strip().lower() in {"true", "1", "yes"}
    )
    if event_name == "schedule":
        return False, "schedule is static only"
    if not opted_in:
        return False, "LLM runs on pull_request, or on workflow_dispatch when llm is true"
    if not model:
        return False, "SKILLSPECTOR_LLM_MODEL is empty"
    if not secret:
        return False, "OLLAMA_API_KEY secret is empty"
    return True, ""


def write_github_output(values: dict[str, str]) -> None:
    destination = os.environ.get("GITHUB_OUTPUT")
    if not destination:
        for key, value in values.items():
            print(f"{key}={value}")
        return
    secret = os.environ.get("OLLAMA_API_KEY", "")
    path = Path(destination)
    with path.open("a", encoding="utf-8") as handle:
        for key, value in values.items():
            if "\n" in value:
                marker = "SKILLSPECTOR_OUTPUT_" + os.urandom(8).hex()
                handle.write(f"{key}<<{marker}\n{value}\n{marker}\n")
            else:
                handle.write(f"{key}={value}\n")
    written = path.read_text(encoding="utf-8")
    if secret and secret in written:
        raise SystemExit("Refusing to publish job output that contains the API key.")


def plan(root: Path) -> int:
    event_name = os.environ.get("EVENT_NAME", "")
    llm_input = os.environ.get("INPUT_LLM", "")
    if event_name == "pull_request":
        mode = "changed"
        scan, removed = changed_skills(root, os.environ.get("BASE_REF", ""))
    elif event_name == "workflow_dispatch":
        raw = os.environ.get("INPUT_SKILLS", "")
        removed = []
        if raw.strip():
            mode = "selected"
            scan = selected_skills(root, raw)
        else:
            mode = "full"
            scan = catalog_skills(root)
    elif event_name == "schedule":
        mode = "full"
        scan = catalog_skills(root)
        removed = []
    else:
        print(f"Unsupported event {event_name}.")
        return 2

    enabled, reason = llm_gate(event_name, llm_input)
    llm_rows: list[dict[str, str]] = []
    skipped: list[str] = []
    if enabled:
        llm_rows, skipped = llm_shards_for(scan)
    values = {
        "shards": json.dumps(shard_names(scan)),
        "llm_shards": json.dumps(llm_rows),
        "count": str(len(scan)),
        "has_skills": "true" if scan else "false",
        "mode": mode,
        "llm_enabled": "true" if enabled else "false",
        "llm_skip_reason": reason,
        "llm_skipped": json.dumps(skipped),
        "removed": json.dumps(removed),
    }
    write_github_output(values)
    print(
        f"mode={mode} skills={len(scan)} removed={len(removed)} "
        f"llm_enabled={values['llm_enabled']} shards={len(json.loads(values['shards']))}"
    )
    if reason:
        print(f"llm_skip_reason={reason}")
    return 0


def read_json(path: Path) -> dict | None:
    try:
        value = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return None
    return value if isinstance(value, dict) else None


def write_static_status(skill: str, code: int, seconds: int, report: Path, dest: Path) -> None:
    status = "error"
    report_name: str | None = None
    if code in {124, 137}:
        status = "timed_out"
    elif report.is_file() and read_json(report) is not None and code in {0, 1}:
        status = "ok"
        report_name = report.name
    row = {
        "skill": skill,
        "stage": "static",
        "status": status,
        "seconds": seconds,
        "exit_code": code,
        "report": report_name,
    }
    dest.write_text(json.dumps(row, indent=2) + "\n", encoding="utf-8")


def llm_failure_reason(report: dict, log_text: str) -> str | None:
    """Return a short reason when the LLM report is not usable structured output."""
    meta = report.get("metadata") if isinstance(report.get("metadata"), dict) else {}
    comp = report.get("analysis_completeness") if isinstance(report.get("analysis_completeness"), dict) else {}
    if meta.get("llm_requested") is not True:
        return "metadata.llm_requested is not true"
    attempted = meta.get("llm_calls_attempted")
    succeeded = meta.get("llm_calls_succeeded")
    if not isinstance(attempted, int) or isinstance(attempted, bool) or attempted < 1:
        return "metadata.llm_calls_attempted is missing"
    if not isinstance(succeeded, int) or isinstance(succeeded, bool) or succeeded < attempted:
        return "metadata.llm_calls_succeeded is below metadata.llm_calls_attempted"
    if meta.get("llm_degraded") is True:
        return "metadata.llm_degraded is true"
    if meta.get("llm_assessment_complete") is False:
        return "metadata.llm_assessment_complete is false"
    warnings = comp.get("warnings") if isinstance(comp.get("warnings"), list) else []
    if any(isinstance(item, dict) and item.get("reason_code") == "llm_format_recovery_exhausted" for item in warnings):
        return "analysis_completeness.warnings reason_code llm_format_recovery_exhausted"
    statuses: dict[str, str] = {}
    for item in comp.get("analyzer_statuses") or []:
        if isinstance(item, dict) and isinstance(item.get("analyzer_id"), str):
            statuses[item["analyzer_id"]] = str(item.get("status"))
    for analyzer_id in LLM_ANALYZERS:
        status = statuses.get(analyzer_id)
        if status not in {"completed", "not_applicable"}:
            return f"analysis_completeness.analyzer_statuses {analyzer_id} is {status}"
    for needle in LOG_NEEDLES:
        if needle in log_text:
            return f"log contains {needle}"
    return None


def write_llm_status(
    skill: str, code: int, seconds: int, report: Path, log_path: Path, dest: Path
) -> None:
    log_text = ""
    if log_path.is_file():
        log_text = log_path.read_text(encoding="utf-8", errors="replace")
    status = "error"
    reason = ""
    report_name: str | None = None
    parsed = read_json(report) if report.is_file() else None
    parse_errors = log_text.count("StructuredOutputParseError")
    cap_hit = code == 124 and (
        "StructuredOutputParseError" in log_text
        or "structured response validation failed" in log_text
    )
    if cap_hit:
        status = "invalid_output"
        reason = "model returned non-JSON; SkillSpector was still retrying when the cap hit"
    elif code in {124, 137}:
        status = "timed_out"
    elif parsed is not None:
        report_name = report.name
        failure = llm_failure_reason(parsed, log_text)
        if failure:
            status = "invalid_output"
            reason = failure
        elif code in {0, 1}:
            status = "ok"
        else:
            status = "error"
    row = {
        "skill": skill,
        "stage": "llm",
        "status": status,
        "seconds": seconds,
        "exit_code": code,
        "report": report_name,
        "reason": reason,
        "parse_errors": parse_errors,
    }
    dest.write_text(json.dumps(row, indent=2) + "\n", encoding="utf-8")


def scrub_log(source: Path, dest: Path) -> None:
    secret = os.environ.get("OLLAMA_API_KEY", "")
    if source.is_file():
        lines = source.read_text(encoding="utf-8", errors="replace").splitlines()
    else:
        lines = []
    tail = lines[-40:]
    text = "\n".join(tail)
    if secret:
        text = text.replace(secret, "[redacted]")
    dest.write_text(text + ("\n" if text else ""), encoding="utf-8")
    if secret and secret in dest.read_text(encoding="utf-8"):
        raise SystemExit("Refusing to write a log tail that still contains the API key.")


def load_status_dir(directory: Path) -> dict[str, dict]:
    found: dict[str, dict] = {}
    if not directory.is_dir():
        return found
    for path in sorted(directory.glob("*.status.json")):
        row = read_json(path)
        if not row:
            continue
        name = str(row.get("skill") or path.name.removesuffix(".status.json"))
        found[name] = row
    return found


def report_for(directory: Path, row: dict) -> dict | None:
    name = row.get("report")
    if not isinstance(name, str) or not name:
        return None
    return read_json(directory / Path(name).name)


def finding_count(report: dict | None) -> int | None:
    if not report:
        return None
    issues = report.get("issues")
    if isinstance(issues, list):
        return len(issues)
    return None


def risk_text(report: dict | None) -> str:
    if not report:
        return "n/a"
    assessment = report.get("risk_assessment") if isinstance(report.get("risk_assessment"), dict) else {}
    score = assessment.get("score", report.get("risk_score", "n/a"))
    severity = assessment.get("severity", report.get("risk_severity", "n/a"))
    recommendation = assessment.get("recommendation", report.get("risk_recommendation", "n/a"))
    return f"{score}/100, {severity}, {recommendation}"


def static_cell(row: dict | None) -> str:
    if row is None:
        return "not run"
    status = row.get("status")
    seconds = row.get("seconds")
    if status == "ok":
        return "ok"
    if status == "timed_out":
        return f"timed out after {seconds}s"
    if status == "error":
        return f"error (exit {row.get('exit_code')})"
    return str(status or "not run")


def llm_problem_lines(llm_rows: dict[str, dict]) -> list[str]:
    """One line per LLM row that did not finish cleanly. An ok row is omitted."""
    problems: list[str] = []
    for name in sorted(llm_rows):
        row = llm_rows[name]
        if row.get("status") not in {"invalid_output", "timed_out", "error"}:
            continue
        detail = llm_cell(row, None, "").replace("\n", " ")
        problems.append(f"`{name}` {detail}")
    return problems


def emit_llm_warnings(llm_rows: dict[str, dict]) -> None:
    """Annotate the report job. The check stays green; the warning is the visible failure."""
    for problem in llm_problem_lines(llm_rows):
        print(f"::warning title=SkillSpector LLM::{problem}")


def llm_cell(row: dict | None, report: dict | None, skip_reason: str) -> str:
    if row is None:
        reason = skip_reason or "result missing"
        return f"not run ({reason})"
    status = row.get("status")
    if status == "ok":
        count = finding_count(report)
        return f"ok, {count if count is not None else 0} findings"
    if status == "timed_out":
        return f"timed out after {row.get('seconds')}s"
    if status == "invalid_output":
        reason = row.get("reason") or "structured output was not usable"
        text = f"invalid output ({reason})"
        count = row.get("parse_errors")
        if (
            reason == "model returned non-JSON; SkillSpector was still retrying when the cap hit"
            and isinstance(count, int)
            and not isinstance(count, bool)
        ):
            text += f"; {count} parse errors"
        return text
    if status == "error":
        return f"error (exit {row.get('exit_code')})"
    return str(status or "not run")


def parse_name_list(raw: str) -> list[str]:
    raw = (raw or "").strip()
    if not raw:
        return []
    try:
        value = json.loads(raw)
    except json.JSONDecodeError:
        return []
    if not isinstance(value, list):
        return []
    return [str(item) for item in value if isinstance(item, str)]


def build_markdown(
    static_dir: Path,
    llm_dir: Path,
) -> tuple[str, list[dict]]:
    static_rows = load_status_dir(static_dir)
    llm_rows = load_status_dir(llm_dir)
    removed = parse_name_list(os.environ.get("REMOVED", ""))
    skipped = parse_name_list(os.environ.get("LLM_SKIPPED", ""))
    skip_reason = os.environ.get("LLM_SKIP_REASON", "").strip()
    model = os.environ.get("LLM_MODEL", "").strip() or "not set"
    names = sorted(set(static_rows) | set(llm_rows))
    sarif_skills: list[dict] = []
    lines = [
        "<!-- skillspector-report -->",
        "## SkillSpector report",
        "",
        "Pinned to SkillSpector v2.13.8. This check reports only. Findings, a timeout, or an LLM failure do not fail the check.",
        "",
        "A skill that timed out was not fully scanned. A timeout is not a pass.",
        "",
        f"Mode: {os.environ.get('MODE', 'unknown')}.",
        f"LLM model variable: {model}.",
    ]
    method = os.environ.get("LLM_STRUCTURED_OUTPUT_METHOD", "").strip()
    if method:
        lines.append(f"LLM structured output method: {method}.")
    lines.append("")
    problems = llm_problem_lines(llm_rows)
    if problems:
        lines.append("LLM did not finish cleanly: " + "; ".join(problems) + ".")
        lines.append("")
    if not names and not removed:
        lines.append("No skill directories to scan.")
        lines.append("")
    if removed:
        lines.append("Removed, nothing to scan: " + ", ".join(f"`{name}`" for name in removed) + ".")
        lines.append("")
    if names:
        lines.extend(
            [
                "| Skill | Static | Findings | Risk | LLM |",
                "| --- | --- | --- | --- | --- |",
            ]
        )
        for name in names:
            static_row = static_rows.get(name)
            llm_row = llm_rows.get(name)
            static_report = report_for(static_dir, static_row) if static_row else None
            llm_report = report_for(llm_dir, llm_row) if llm_row else None
            if static_row and static_row.get("status") == "ok" and static_report:
                count = finding_count(static_report)
                risk = risk_text(static_report)
                sarif_skills.extend(load_skills(static_report))
            else:
                count = "n/a"
                risk = "n/a"
            per_skill_reason = skip_reason
            if name in skipped:
                per_skill_reason = "over the 12 skill LLM cap"
            elif llm_row is not None:
                per_skill_reason = ""
            lines.append(
                "| "
                + " | ".join(
                    [
                        f"`{name}`",
                        static_cell(static_row),
                        str(count if count is not None else "n/a"),
                        risk,
                        llm_cell(llm_row, llm_report, per_skill_reason),
                    ]
                )
                + " |"
            )
        lines.append("")
    if skipped:
        lines.append("LLM cap skipped: " + ", ".join(f"`{name}`" for name in skipped) + ".")
        lines.append("")
    lines.append(
        "Jobs: "
        f"plan {os.environ.get('PLAN_RESULT', 'unknown')}, "
        f"static {os.environ.get('STATIC_RESULT', 'unknown')}, "
        f"llm {os.environ.get('LLM_RESULT', 'unknown')}."
    )
    lines.append("")
    return "\n".join(lines) + "\n", sarif_skills


def load_skills(report: dict) -> list[dict]:
    if report.get("multi_skill"):
        return [skill for skill in (report.get("skills") or []) if isinstance(skill, dict)]
    return [
        {
            "name": (report.get("skill") or {}).get("name") or "skill",
            "path": (report.get("skill") or {}).get("source") or "",
            "issues": report.get("issues") or [],
        }
    ]


def issues_of(skill: dict) -> list[dict]:
    return [issue for issue in (skill.get("issues") or []) if isinstance(issue, dict)]


def sarif_level(severity: str | None) -> str:
    label = (severity or "").upper()
    if label in {"CRITICAL", "HIGH"}:
        return "error"
    if label == "MEDIUM":
        return "warning"
    return "note"


def write_sarif(skills: list[dict], dest: Path) -> None:
    rules: dict[str, dict] = {}
    results = []
    for skill in skills:
        skill_path = skill.get("path") or skill.get("name") or "skills"
        for issue in issues_of(skill):
            rule_id = str(issue.get("id") or "UNKNOWN")
            if rule_id not in rules:
                rules[rule_id] = {
                    "id": rule_id,
                    "name": issue.get("pattern") or rule_id,
                    "shortDescription": {"text": issue.get("pattern") or rule_id},
                    "help": {"text": issue.get("explanation") or issue.get("remediation") or rule_id},
                }
            location = issue.get("location") or {}
            rel = location.get("file") or "SKILL.md"
            uri = rel if str(rel).startswith("skills/") else f"skills/{skill_path}/{rel}".replace("//", "/")
            start = location.get("start_line") or 1
            message = issue.get("explanation") or issue.get("finding") or issue.get("pattern") or rule_id
            results.append(
                {
                    "ruleId": rule_id,
                    "level": sarif_level(issue.get("severity")),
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
    payload = {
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
    dest.write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8")


def aggregate(static_dir: Path, llm_dir: Path, markdown_path: Path, sarif_path: Path) -> int:
    emit_llm_warnings(load_status_dir(llm_dir))
    body, skills = build_markdown(static_dir, llm_dir)
    markdown_path.write_text(body, encoding="utf-8")
    if skills:
        write_sarif(skills, sarif_path)
    elif sarif_path.exists():
        sarif_path.unlink()
    return 0


def post_pr_comment(body_path: Path) -> None:
    body = body_path.read_text(encoding="utf-8")
    repo = os.environ["GITHUB_REPOSITORY"]
    pr = os.environ["PR_NUMBER"]
    marker = "<!-- skillspector-report -->"
    raw = subprocess.check_output(
        ["gh", "api", f"repos/{repo}/issues/{pr}/comments", "--paginate"],
        text=True,
    )
    comments = json.loads(raw) if raw.strip() else []
    existing = next((comment for comment in comments if marker in (comment.get("body") or "")), None)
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


def main(argv: list[str]) -> int:
    if len(argv) >= 2 and argv[1] == "plan":
        return plan(Path.cwd())
    if len(argv) >= 7 and argv[1] == "write-static-status":
        write_static_status(argv[2], int(argv[3]), int(argv[4]), Path(argv[5]), Path(argv[6]))
        return 0
    if len(argv) >= 8 and argv[1] == "write-llm-status":
        write_llm_status(argv[2], int(argv[3]), int(argv[4]), Path(argv[5]), Path(argv[6]), Path(argv[7]))
        return 0
    if len(argv) >= 4 and argv[1] == "scrub-log":
        scrub_log(Path(argv[2]), Path(argv[3]))
        return 0
    if len(argv) >= 2 and argv[1] == "aggregate":
        flags = dict(zip(argv[2::2], argv[3::2]))
        return aggregate(
            Path(flags["--static"]),
            Path(flags["--llm"]),
            Path(flags["--md"]),
            Path(flags["--sarif"]),
        )
    if len(argv) >= 3 and argv[1] == "post-comment":
        post_pr_comment(Path(argv[2]))
        return 0
    print(
        "usage: skillspector_report.py plan | write-static-status | write-llm-status | "
        "scrub-log | aggregate | post-comment",
        file=sys.stderr,
    )
    return 2


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
