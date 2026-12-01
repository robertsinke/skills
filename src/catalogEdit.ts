export interface NewEntry { id: string; category: string; tags: readonly string[] }

const KEY_LINE = /^ {2}("?)([^\s":#][^":]*)\1:(\s|$)/;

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
