export interface NewEntry { id: string; category: string; tags: readonly string[] }

const KEY_LINE = /^ {2}("?)([^\s":#][^":]*)\1:(\s|$)/;
export const CATEGORY_SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function isCategorySlug(value: unknown): value is string {
  return typeof value === 'string' && value.length >= 1 && value.length <= 40 && CATEGORY_SLUG.test(value);
}

export const entryLine = (e: NewEntry, eol = '\n'): string =>
  `  ${e.id}: {category: ${e.category}, tags: [${e.tags.join(', ')}]}${eol}`;

/** True when `id` is already a key under `skills:` in this catalog text. */
export function hasCatalogKey(text: string, id: string): boolean {
  return text.split(/\r?\n/).some((line) => KEY_LINE.exec(line)?.[2] === id);
}

/**
 * Textual insert of one-line entries under `skills:`. Keeps every other byte (comments, flow and block
 * styles, line endings). Each entry goes before the first existing key that sorts after it, or at the end
 * of the skills block. Comment lines directly above that key stay attached to it.
 */
export function insertCatalogEntries(text: string, entries: readonly NewEntry[]): string {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((l) => /^skills:\s*(#.*)?$/.test(l));
  if (start === -1) throw new Error('catalog has no top-level "skills:" section');
  for (const entry of [...entries].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))) {
    if (hasCatalogKey(lines.join('\n'), entry.id)) throw new Error(`catalog already has ${entry.id}`);
    let end = lines.length;
    for (let i = start + 1; i < lines.length; i++) if (/^\S/.test(lines[i]!) && !lines[i]!.startsWith('#')) { end = i; break; }
    let at = -1;
    for (let i = start + 1; i < end; i++) {
      const key = KEY_LINE.exec(lines[i]!)?.[2];
      if (key !== undefined && key > entry.id) { at = i; break; }
    }
    if (at === -1) {
      at = end;
      while (at > start + 1 && lines[at - 1]!.trim() === '') at--;
    } else {
      while (at > start + 1 && /^ {2}#/.test(lines[at - 1]!)) at--;
    }
    lines.splice(at, 0, entryLine(entry, '').trimEnd());
  }
  return lines.join(eol);
}

function entryBounds(lines: string[], id: string): { start: number; end: number; key: number } {
  const key = lines.findIndex((line) => KEY_LINE.exec(line)?.[2] === id);
  if (key < 0) throw new Error(`catalog has no entry for ${id}`);
  let start = key;
  while (start > 0 && /^ {2}#/.test(lines[start - 1]!)) start--;
  let end = key + 1;
  while (end < lines.length && !KEY_LINE.test(lines[end]!) && !/^\S/.test(lines[end]!)) {
    if (/^ {2}#/.test(lines[end]!)) break;
    end++;
  }
  while (end > key + 1 && !lines[end - 1]!.trim()) end--;
  return { start, end, key };
}

export function removeCatalogEntry(text: string, id: string): string {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(/\r?\n/);
  const { start, end } = entryBounds(lines, id);
  lines.splice(start, end - start);
  return lines.join(eol);
}

/** Append a category to `categories:` while keeping comments, existing items, and line endings. */
export function insertCatalogCategory(text: string, category: string): string {
  if (!isCategorySlug(category)) throw new Error('Invalid category.');
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((l) => /^categories:\s*(?:#.*)?$/.test(l) || /^categories:\s*\[/.test(l));
  if (start === -1) throw new Error('catalog has no top-level "categories:" section');
  const header = lines[start]!;
  const flow = /^categories:\s*\[(.*)\]\s*(#.*)?$/.exec(header);
  if (flow) {
    const items = flow[1]!.split(',').map((s) => s.trim()).filter(Boolean);
    if (items.includes(category)) return text;
    const comment = flow[2] ? ` ${flow[2]}` : '';
    lines[start] = `categories: [${[...items, category].join(', ')}]${comment}`;
    return lines.join(eol);
  }
  let end = lines.length;
  const existing: string[] = [];
  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i]!;
    if (/^\S/.test(line) && !line.startsWith('#')) { end = i; break; }
    const item = /^ {2}- ([a-z0-9]+(?:-[a-z0-9]+)*)\s*(?:#.*)?$/.exec(line);
    if (item) existing.push(item[1]!);
    end = i + 1;
  }
  if (existing.includes(category)) return text;
  let at = end;
  while (at > start + 1 && lines[at - 1]!.trim() === '') at--;
  lines.splice(at, 0, `  - ${category}`);
  return lines.join(eol);
}

export function editCatalogEntry(text: string, id: string, category?: string, tags?: readonly string[]): string {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(/\r?\n/);
  const { key, end } = entryBounds(lines, id);
  const line = lines[key]!;
  if (/\{.*\}/.test(line)) {
    let out = line;
    if (category !== undefined) {
      if (!/\bcategory:\s*[^,}]+/.test(out)) throw new Error('Cannot safely edit catalog category.');
      out = out.replace(/(\bcategory:\s*)[^,}]+/, `$1${category}`);
    }
    if (tags !== undefined) {
      if (!/\btags:\s*\[[^\]]*\]/.test(out)) throw new Error('Cannot safely edit catalog tags.');
      out = out.replace(/(\btags:\s*)\[[^\]]*\]/, `$1[${tags.join(', ')}]`);
    }
    lines[key] = out;
  } else {
    for (const [field, value] of [['category', category], ['tags', tags === undefined ? undefined : `[${tags.join(', ')}]`]] as const) {
      if (value === undefined) continue;
      const indexes = Array.from({ length: end - key - 1 }, (_, i) => key + 1 + i).filter((i) => new RegExp(`^ {4}${field}:`).test(lines[i]!));
      if (indexes.length !== 1) throw new Error(`Cannot safely edit catalog ${field}.`);
      const i = indexes[0]!;
      const pattern = field === 'tags' ? /^( {4}tags:\s*)\[[^\]]*\](\s*(?:#.*)?)$/ : /^( {4}category:\s*)[^#\s]+(\s*(?:#.*)?)$/;
      if (!pattern.test(lines[i]!)) throw new Error(`Cannot safely edit catalog ${field}.`);
      lines[i] = lines[i]!.replace(pattern, `$1${value}$2`);
    }
  }
  return lines.join(eol);
}
