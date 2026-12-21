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
