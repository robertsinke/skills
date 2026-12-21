import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { SkillFileEntry, SkillFiles } from '@modelcontextprotocol/server/ext/skills';
import { SKILL_FILE, cmp, type Entry } from './catalog.js';
import { flattenMetadata, parseFrontmatter, rewriteName } from './frontmatter.js';
import type { Library } from './library.js';

const enc = new TextEncoder();
const dec = new TextDecoder('utf-8', { ignoreBOM: true });

/**
 * Serve-time adapter for the official Skills extension: `<category>/<served-name>/...` over the real
 * `<folder>/...` tree. Three adaptations can differ from disk:
 *   1. SKILL.md `name:` is rewritten in memory when the frontmatter name is not the served name (kw_plan -> kw-plan).
 *   2. Files matching the entry's `exclude_glob` (and ignored files) are not served.
 *   3. Nested frontmatter `metadata:` is flattened to string values (the spec wants string -> string), for any skill.
 * The SDK computes digests and sizes from what `read` returns, so published digest == served bytes.
 */
export class CatalogSkillFiles implements SkillFiles {
  readonly #byPath = new Map<string, Entry>();
  readonly #files = new Map<string, Set<string>>();
  readonly #adapt = new Map<string, (skillMd: string) => string>();

  private constructor(
    private readonly lib: Library,
    readonly entries: readonly Entry[],
    private readonly onRead?: (path: string) => void,
  ) {
    for (const e of entries) this.#byPath.set(e.path, e);
  }

  /** Entries whose SKILL.md cannot be adapted (no safe place for `name:` or `metadata:`) are left out; they stay on tools and templates. */
  static async create(lib: Library, onWarning: (msg: string) => void = () => {}, onRead?: (path: string) => void): Promise<CatalogSkillFiles> {
    const ok: Entry[] = [];
    const pending: [Entry, ((skillMd: string) => string) | undefined][] = [];
    for (const entry of lib.catalog.served) {
      try {
        const text = await lib.skillText(entry);
        const raw = new TextDecoder('utf-8', { ignoreBOM: true }).decode(await readFile(join(lib.skillsDir, entry.folder, SKILL_FILE)));
        const renames = parseFrontmatter(text).name !== entry.name;
        const adapt = (md: string): string => {
          const named = renames ? rewriteName(md, entry.name) : md;
          return flattenMetadata(named) ?? named;
        };
        const adapted = adapt(raw); // validates only; throws when the skill cannot be adapted
        pending.push([entry, adapted === raw ? undefined : adapt]);
        ok.push(entry);
      } catch (exc) {
        onWarning(`skill ${JSON.stringify(entry.name)} not in Skills extension: ${(exc as Error).message.split('\n')[0]}`);
      }
    }
    const self = new CatalogSkillFiles(lib, ok, onRead);
    for (const [entry, adapt] of pending) {
      self.#files.set(entry.path, new Set(await lib.allFiles(entry)));
      if (adapt) self.#adapt.set(entry.path, adapt);
    }
    return self;
  }

  /** True when `category/name/rest` is a file the extension serves. */
  has(entryPath: string, rest: string): boolean {
    return this.#files.get(entryPath)?.has(rest) ?? false;
  }

  entryFor(entryPath: string): Entry | undefined {
    return this.#byPath.get(entryPath);
  }

  async list(dir: string): Promise<SkillFileEntry[]> {
    if (dir === '') {
      return [...new Set(this.entries.map((e) => e.category))].sort(cmp).map((name) => ({ name, kind: 'directory' as const }));
    }
    const segs = dir.split('/');
    if (segs.length === 1) {
      return this.entries.filter((e) => e.category === dir).map((e) => ({ name: e.name, kind: 'directory' as const })).sort((a, b) => cmp(a.name, b.name));
    }
    const entry = this.#byPath.get(`${segs[0]}/${segs[1]}`);
    const files = entry ? this.#files.get(entry.path) : undefined;
    if (!entry || !files) return [];
    const prefix = segs.slice(2).join('/');
    const base = prefix === '' ? '' : `${prefix}/`;
    const seen = new Map<string, SkillFileEntry['kind']>();
    for (const f of files) {
      if (!f.startsWith(base)) continue;
      const [head, ...tail] = f.slice(base.length).split('/');
      if (head) seen.set(head, tail.length > 0 ? 'directory' : 'file');
    }
    return [...seen].map(([name, kind]) => ({ name, kind })).sort((a, b) => cmp(a.name, b.name));
  }

  async read(path: string): Promise<Uint8Array> {
    const [cat, name, ...rest] = path.split('/');
    const rel = rest.join('/');
    const entryPath = `${cat}/${name}`;
    const entry = this.#byPath.get(entryPath);
    if (!entry || !this.has(entryPath, rel)) throw new Error(`not found: ${path}`);
    const bytes = new Uint8Array(await readFile(join(this.lib.skillsDir, entry.folder, rel)));
    const adapt = rel === SKILL_FILE ? this.#adapt.get(entryPath) : undefined;
    const out = adapt === undefined ? bytes : enc.encode(adapt(dec.decode(bytes)));
    try { this.onRead?.(path); } catch { /* usage counting must never fail a read */ }
    return out;
  }
}
