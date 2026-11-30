import { Scalar, parseDocument, visit } from 'yaml';

/** Python str.splitlines() separators. Keeps frontmatter parsing identical to the Python server. */
const LINE_BREAK = new RegExp('\\r\\n|[\\n\\r\\v\\f\\x1c\\x1d\\x1e\\x85\\u2028\\u2029]');

function jsonable(value: unknown): unknown {
  if (value instanceof Date) {
    // PyYAML yields date for `2024-01-01` and datetime otherwise; json encodes them as ISO strings.
    const iso = value.toISOString();
    return iso.endsWith('T00:00:00.000Z') ? iso.slice(0, 10) : iso.replace(/\.000Z$/, '');
  }
  if (Array.isArray(value)) return value.map(jsonable);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, jsonable(v)]));
  }
  return value;
}

/** YAML frontmatter of a SKILL.md as a plain object ({} if none or invalid). */
export function parseFrontmatter(text: string): Record<string, unknown> {
  if (!text.startsWith('---')) return {};
  const lines = text.split(LINE_BREAK);
  if (lines[0]?.trim() !== '---') return {};
  for (let i = 1; i < lines.length; i++) {
    if (lines[i]?.trim() === '---') {
      try {
        const src = lines.slice(1, i).join('\n');
        const doc = parseDocument(src, { schema: 'yaml-1.1' });
        if (doc.errors.length > 0) return {};
        // PyYAML drops the final line break of a block scalar (`>` / `|`) that ends the stream with no newline.
        // The joined frontmatter has none, so mirror that for the last scalar of the document.
        let last: Scalar | undefined;
        visit(doc, { Scalar: (_k, node) => { last = node; } });
        const tail: Scalar | undefined = last;
        if (tail && (tail.type === Scalar.BLOCK_FOLDED || tail.type === Scalar.BLOCK_LITERAL) && typeof tail.value === 'string' && tail.value.endsWith('\n')) {
          tail.value = tail.value.slice(0, -1);
        }
        const data: unknown = doc.toJS();
        return data !== null && typeof data === 'object' && !Array.isArray(data)
          ? (jsonable(data) as Record<string, unknown>)
          : {};
      } catch {
        return {};
      }
    }
  }
  return {};
}

/**
 * Rewrite only the first `name:` line of the frontmatter. In memory; disk is never touched.
 * Throws when the frontmatter has no unique place to rewrite (same rule as the Python server).
 */
export function rewriteName(markdown: string, name: string): string {
  const idx = markdown.indexOf('\n---\n');
  if (idx === -1) throw new Error(`${name}: cannot rewrite frontmatter name`);
  const head = markdown.slice(0, idx);
  const rest = markdown.slice(idx);
  let hits = 0;
  const out = head.replace(/^name:.*$/m, () => {
    hits += 1;
    return `name: ${name}`;
  });
  if (hits !== 1) throw new Error(`${name}: cannot rewrite frontmatter name`);
  return out + rest;
}

const isStringMap = (v: unknown): boolean =>
  v !== null && typeof v === 'object' && !Array.isArray(v) && Object.values(v as Record<string, unknown>).every((x) => typeof x === 'string');

/**
 * The Skills extension (and the Agent Skills spec) want `metadata` to map strings to strings. Some upstream skills
 * nest objects under it (`metadata: {hermes: {tags: [...]}}`). Rewrite only that block, in memory, with each non-string
 * value JSON-encoded as a string. Returns undefined when the skill needs no change. Throws when the block cannot be located.
 */
export function flattenMetadata(markdown: string): string | undefined {
  const meta = parseFrontmatter(markdown.replace(/\r\n?/g, '\n')).metadata;
  if (meta === undefined || meta === null || isStringMap(meta)) return undefined;
  if (typeof meta !== 'object' || Array.isArray(meta)) throw new Error('frontmatter metadata is not a mapping');
  const idx = markdown.indexOf('\n---\n');
  if (idx === -1) throw new Error('cannot rewrite frontmatter metadata');
  const lines = markdown.slice(0, idx).split('\n');
  const at = lines.findIndex((l) => /^metadata:[ \t]*$/.test(l));
  if (at === -1) throw new Error('cannot rewrite frontmatter metadata');
  let end = at + 1;
  while (end < lines.length && /^([ \t]|$)/.test(lines[end] as string)) end += 1;
  const key = (k: string): string => (/^[A-Za-z0-9_.-]+$/.test(k) ? k : JSON.stringify(k));
  const flat = Object.entries(meta as Record<string, unknown>).map(
    ([k, v]) => `  ${key(k)}: ${JSON.stringify(typeof v === 'string' ? v : JSON.stringify(v))}`,
  );
  lines.splice(at + 1, end - at - 1, ...flat);
  return lines.join('\n') + markdown.slice(idx);
}
