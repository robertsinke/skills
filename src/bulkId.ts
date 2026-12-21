import { createHash } from 'node:crypto';

/** Stable id for one bulk request. Sorted unique skill ids, not target shas. */
export function bulkJobId(ids: readonly string[]): string {
  const seen = new Set<string>();
  const unique: string[] = [];
  for (const id of ids) {
    if (seen.has(id)) continue;
    seen.add(id);
    unique.push(id);
  }
  unique.sort();
  return createHash('sha256').update(unique.join('\n')).digest('hex').slice(0, 20);
}

/** Stable branch for a resolved bulk update. Same ids and target shas always match. */
export function bulkBranchName(pins: readonly { id: string; toSha: string }[]): string {
  const lines = pins.map((pin) => `${pin.id} ${pin.toSha}`).sort();
  return `skills-ui/bulk-${createHash('sha256').update(lines.join('\n')).digest('hex').slice(0, 16)}`;
}

function reattachLines(items: readonly { id: string; repo: string; path: string }[]): string[] {
  return items.map((item) => `${item.id} ${item.repo} ${item.path}`).sort();
}

function reattachHash(items: readonly { id: string; repo: string; path: string }[]): string {
  return createHash('sha256').update(reattachLines(items).join('\n')).digest('hex');
}

/** Stable job id for one bulk reattach. Distinct from a bulk update of the same skill ids. */
export function bulkReattachJobId(items: readonly { id: string; repo: string; path: string }[]): string {
  return createHash('sha256').update(['reattach', ...reattachLines(items)].join('\n')).digest('hex').slice(0, 20);
}

/** Stable branch for a bulk reattach. Same skill ids and target repo/path always match. */
export function bulkReattachBranchName(items: readonly { id: string; repo: string; path: string }[]): string {
  return `skills-ui/bulk-reattach-${reattachHash(items).slice(0, 16)}`;
}

/** Stable branch for the scheduled auto reattach of one qualifying set. */
export function autoReattachBranchName(items: readonly { id: string; repo: string; path: string }[]): string {
  return `skills-auto/reattach-${reattachHash(items).slice(0, 16)}`;
}
