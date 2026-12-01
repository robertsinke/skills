# Skills Manager retirement checklist

Audit date: 2026-12-01. This is a read-only inventory, not permission to remove anything.

## Current installation and data

- `/Applications/skills-manager.app` is version 1.44.0. No matching application process appeared in the process list. No matching login item was listed. No matching Homebrew cask was found.
- `~/.skills-manager/skills` contains 122 skill folders. The database has 120 records: 94 Git, 11 skills.sh, 13 local and 2 import. Folder and record counts differ, so reconcile them before migration.
- `~/.skills-manager/skills-manager.db` holds the database. `~/.skills-manager` also holds settings, cache, backups and other data. Configuration directories include `~/Library/Application Support/skills-manager` and `~/.config/agent-skill-manager`.
- `~/Library/LaunchAgents/com.robert.skills-autosync.plist` is registered with launchctl. Its owner and behavior must be verified before changing it. `com.robert.skill-gateway.http-mcp` and `sh.skillsync.desktop.helper` were also registered. They may serve other tools.
- Git backup settings contain an encrypted remote value and use the git2 engine. The remote URL could not be established safely from this read-only audit. The central library Git checkout has no configured remote. Confirm backup status in the app before retirement.
- `~/.config/skills-mcp` and `~/dev/local-skills` exist. `~/.local/share/robert-skills` was not found at the time of the audit.

| Agent folder | Links to manager | Links to robert-skills | Other links | Plain entries |
| --- | ---: | ---: | ---: | ---: |
| `~/.claude/skills` | 12 | 0 | 0 | 2 |
| `~/.agents/skills` | 0 | 0 | 0 | 1 |
| `~/.cursor/skills` | 113 | 0 | 0 | 1 |
| `~/.codex/skills` | 12 | 0 | 1 | 1 |
| `~/.gemini/skills` | 0 | 0 | 1 | 3 |
| `~/.config/opencode/skills` | 12 | 0 | 1 | 6 |

Counts are immediate directory entries. Other links and plain entries need individual review before any replacement. Links may be shared by more than one agent.

Git source records: archify, beautiful-shadows, caveman, ce-agent-native-architecture, ce-agent-native-audit, ce-brainstorm, ce-clean-gone-branches, ce-code-review, ce-commit, ce-commit-push-pr, ce-compound, ce-compound-refresh, ce-debug, ce-demo-reel, ce-doc-review, ce-frontend-design, ce-ideate, ce-optimize, ce-plan, ce-proof, ce-resolve-pr-feedback, ce-sessions, ce-simplify-code, ce-strategy, ce-test-browser, ce-work, ce-worktree, check-pr, clean-transcript, code-to-design, customer-call-to-product-work, design-an-interface, design-taste-frontend, design-to-code, diagnose, domain-model, editorial-tech, familiar, fix-your-harness, frame-a-proposal, grill-me, grill-with-docs, handoff, html-explainer-video, html-reel, human-review, i-have-adhd, icm-architect, illustration-flat, illustration-ink-sketch, illustration-isometric-mono, illustration-one-line, knowledge-base, kw:brainstorm, kw:compound, kw:confidence, kw:plan, kw:review, kw:work, lfg, manage-skills, mcp-builder, monologue-notes, morning-note-to-work-session, no-ai-design-slop, number-details, okf-knowledge-base, open-knowledge, personal-crm, ponytail, ponytail-audit, ponytail-debt, ponytail-gain, ponytail-help, ponytail-review, progressive-blur, prototype, record-a-decision, research-with-sources, review-a-design, tdd, to-issues, to-prd, topic-synthesis, triage, typesafe-ai, ub-mode, ubiquitous-language, visual-design-foundations, voice-inbox, webmcp, weekly-work-update, write-a-skill, write-a-spec.

## Replacement and gaps

The planned skills web UI manages imports, updates, edits and removals through pull requests. The skills MCP server serves the catalog. `scripts/link-skills.sh` installs local links. Existing entries need verified source metadata before the web UI can check their upstream updates. The inventory does not establish parity for automatic syncing, backup, agent selection, or every manager record. Verify these before retirement.

## Ordered checklist

1. Review this inventory and reconcile the folder, database and agent link counts. Confirm the backup remote and decide which skills and agent targets must remain available.
2. Back up `~/.skills-manager`, including the database and settings, to a separate location. Check the backup can be restored. **Needs Robert's approval** before creating or moving data outside the worktree.
3. Merge and deploy the replacement only through the normal review process. Test add, update, edit and remove PRs, and verify the MCP catalog. Confirm source metadata for any existing skill that needs updates.
4. Test local installation for each affected agent and check representative skills in each client. Retain the old library and links until the new paths work. Replacing links or changing autosync **needs Robert's approval**.
5. After a successful observation period, separately approve disabling the manager's sync, removing its app and retiring its data. Each destructive action **needs Robert's approval**. Preserve the backup until Robert approves its removal. If a client fails, restore its prior links and data from the verified backup, restart the relevant client, and check a representative skill.
