import { isDeepStrictEqual } from 'node:util';
import { parse } from 'yaml';
import { isCategorySlug } from './catalogEdit.js';

const SKILL_LINE = /^  ([a-z0-9]+(?:-[a-z0-9]+)*): \{category: ([a-z0-9]+(?:-[a-z0-9]+)*)(,.*\})$/;
const CATEGORY_ITEM = /^  - ([a-z0-9]+(?:-[a-z0-9]+)*)$/;

function categoriesOf(value: unknown): string[] | undefined {
  return Array.isArray(value) && value.every((c) => typeof c === 'string') ? value as string[] : undefined;
}

/** Existing categories stay in order; new valid slugs may be inserted; none are removed, edited, or duplicated. */
function addedCategories(base: readonly string[], head: readonly string[]): string[] | undefined {
  if (new Set(head).size !== head.length) return undefined;
  const added: string[] = [];
  let i = 0;
  for (const category of head) {
    if (i < base.length && category === base[i]) { i++; continue; }
    if (!isCategorySlug(category) || base.includes(category) || added.includes(category)) return undefined;
    added.push(category);
  }
  return i === base.length ? added : undefined;
}

function categoryLines(lines: string[]): { start: number; items: Array<{ index: number; slug: string }> } | undefined {
  const start = lines.findIndex((l) => /^categories:\s*(?:#.*)?$/.test(l));
  if (start === -1) return undefined;
  const items: Array<{ index: number; slug: string }> = [];
  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i]!;
    if (/^\S/.test(line) && !line.startsWith('#')) break;
    if (line.trim() === '' || /^ {2}#/.test(line)) continue;
    const item = CATEGORY_ITEM.exec(line);
    if (!item) return undefined;
    items.push({ index: i, slug: item[1]! });
  }
  return { start, items };
}

/** Accept category-only catalog edits, including newly added category slugs. */
export function isCategoryOnly(files: string[], baseText: string, headText: string): boolean {
  if (files.length !== 1 || files[0] !== 'catalog.ts.yaml') return false;
  try {
    const base = parse(baseText, { schema: 'yaml-1.1' });
    const head = parse(headText, { schema: 'yaml-1.1' });
    if (!base || !head || !base.skills || !head.skills) return false;
    const baseCats = categoriesOf(base.categories);
    const headCats = categoriesOf(head.categories);
    if (!baseCats || !headCats) return false;
    const added = addedCategories(baseCats, headCats);
    if (!added) return false;

    const before = baseText.split('\n');
    const after = headText.split('\n');
    const baseBlock = categoryLines(before);
    const headBlock = categoryLines(after);

    if (added.length > 0) {
      if (!baseBlock || !headBlock) return false;
      if (baseBlock.items.map((i) => i.slug).join('\0') !== baseCats.join('\0')) return false;
      if (headBlock.items.map((i) => i.slug).join('\0') !== headCats.join('\0')) return false;
      const baseItemLines = new Set(baseBlock.items.map((i) => before[i.index]));
      for (const item of headBlock.items) {
        if (baseCats.includes(item.slug)) {
          if (!baseItemLines.has(after[item.index])) return false;
        } else if (!CATEGORY_ITEM.test(after[item.index]!) || !added.includes(item.slug)) return false;
      }
    } else if (before.length !== after.length) {
      return false;
    }

    const skip = new Set<number>();
    if (added.length > 0 && headBlock) {
      for (const item of headBlock.items) if (added.includes(item.slug)) skip.add(item.index);
    }
    const filteredAfter = after.filter((_, i) => !skip.has(i));
    if (filteredAfter.length !== before.length) return false;

    const changed = new Set<string>();
    for (let i = 0; i < before.length; i++) {
      if (before[i] === filteredAfter[i]) continue;
      const a = SKILL_LINE.exec(before[i]!);
      const b = SKILL_LINE.exec(filteredAfter[i]!);
      if (!a || !b || a[1] !== b[1] || a[3] !== b[3] || a[2] === b[2]) return false;
      const key = a[1]!;
      if (changed.has(key) || !Object.hasOwn(base.skills, key) || !Object.hasOwn(head.skills, key)) return false;
      if (base.skills[key]?.category !== a[2] || head.skills[key]?.category !== b[2] || !headCats.includes(b[2]!)) return false;
      base.skills[key] = { ...base.skills[key], category: b[2] };
      changed.add(key);
    }
    if (changed.size === 0) return false;
    base.categories = [...headCats];
    return isDeepStrictEqual(base, head);
  } catch {
    return false;
  }
}
