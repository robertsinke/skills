import { isDeepStrictEqual } from 'node:util';
import { parse } from 'yaml';

/** Accept only existing, single-line skill entries whose category alone changed. */
export function isCategoryOnly(files: string[], baseText: string, headText: string): boolean {
  if (files.length !== 1 || files[0] !== 'catalog.ts.yaml') return false;
  try {
    const base = parse(baseText, { schema: 'yaml-1.1' });
    const head = parse(headText, { schema: 'yaml-1.1' });
    if (!base || !head || !Array.isArray(base.categories) || !base.skills || !head.skills) return false;
    const before = baseText.split('\n');
    const after = headText.split('\n');
    if (before.length !== after.length) return false;
    const changed = new Set<string>();
    const line = /^  ([a-z0-9]+(?:-[a-z0-9]+)*): \{category: ([a-z0-9]+(?:-[a-z0-9]+)*)(,.*\})$/;
    for (let i = 0; i < before.length; i++) {
      if (before[i] === after[i]) continue;
      const a = line.exec(before[i]!);
      const b = line.exec(after[i]!);
      if (!a || !b || a[1] !== b[1] || a[3] !== b[3] || a[2] === b[2]) return false;
      const key = a[1]!;
      if (changed.has(key) || !Object.hasOwn(base.skills, key) || !Object.hasOwn(head.skills, key)) return false;
      if (base.skills[key]?.category !== a[2] || head.skills[key]?.category !== b[2] || !base.categories.includes(b[2])) return false;
      base.skills[key] = { ...base.skills[key], category: b[2] };
      changed.add(key);
    }
    return changed.size > 0 && isDeepStrictEqual(base, head);
  } catch {
    return false;
  }
}
