const SKILL_PR_KINDS = ['reattach', 'bulk_reattach', 'auto_reattach', 'update', 'bulk_update', 'add', 'remove', 'other'] as const;
export type SkillPrKind = (typeof SKILL_PR_KINDS)[number];

const ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const MARKER = /<!--\s*skills-pr-meta\s*([\s\S]*?)\s*-->/;

export function isSkillPrKind(value: string): value is SkillPrKind {
  return (SKILL_PR_KINDS as readonly string[]).includes(value);
}

/** Machine-readable skill ids for pull request tracking. Kept in the body so a later read does not depend on the diff. */
export function skillPrMarker(kind: SkillPrKind, skillIds: readonly string[]): string {
  const unique = [...new Set(skillIds)].sort();
  return `<!-- skills-pr-meta\n${JSON.stringify({ kind, skillIds: unique })}\n-->`;
}

export function readSkillPrMarker(body: string | null | undefined): { kind: SkillPrKind; skillIds: string[] } | undefined {
  if (!body) return undefined;
  const match = MARKER.exec(body);
  if (!match?.[1]) return undefined;
  try {
    const parsed = JSON.parse(match[1]) as { kind?: unknown; skillIds?: unknown };
    if (typeof parsed.kind !== 'string' || !isSkillPrKind(parsed.kind) || !Array.isArray(parsed.skillIds)) return undefined;
    const skillIds: string[] = [];
    for (const id of parsed.skillIds) {
      if (typeof id === 'string' && ID_RE.test(id) && !skillIds.includes(id)) skillIds.push(id);
    }
    skillIds.sort();
    return { kind: parsed.kind, skillIds };
  } catch {
    return undefined;
  }
}

export function withSkillPrMarker(text: string, kind: SkillPrKind, skillIds: readonly string[]): string {
  return `${text.trimEnd()}\n\n${skillPrMarker(kind, skillIds)}\n`;
}
