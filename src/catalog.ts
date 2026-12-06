import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { parse } from 'yaml';
import { globToRegExp } from './glob.js';
import { parseFrontmatter } from './frontmatter.js';

export const SKILL_FILE = 'SKILL.md';
const SERVED_NAME_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const MAX_NAME_LEN = 64;
const ENTRY_KEYS = new Set(['category', 'tags', 'name', 'description', 'exclude', 'exclude_reason', 'exclude_glob']);

/** Bad skill id or file path. The message is safe to show to the client. */
export class SkillError extends Error {}
/** The catalog file is invalid. The server refuses to start. */
export class CatalogError extends Error {}

export interface Entry {
  folder: string; // folder id under skills/
  name: string; // served name: URI segment, tool id
  category: string;
  tags: readonly string[];
  description: string | undefined; // overrides the frontmatter description in list_skills
  exclude: boolean;
  excludeReason: string;
  excludeGlob: readonly string[]; // files (relative to the skill folder) that are never served
  excludePatterns: readonly RegExp[];
  path: string; // category/name: URI path in the Skills extension
}

export class Catalog {
  readonly served: readonly Entry[];
  readonly #refs = new Map<string, Entry>();
  readonly #prefixes: [string, Entry][];

  constructor(
    readonly categories: readonly string[],
    readonly entries: readonly Entry[], // every catalog entry, excluded ones included
  ) {
    this.served = entries.filter((e) => !e.exclude).sort((a, b) => cmp(a.name, b.name));
    for (const e of this.served) for (const ref of [e.name, e.folder, e.path]) this.#refs.set(ref, e);
    // longest-first, so skill://<ref>/<file> picks the most specific skill
    this.#prefixes = [...this.#refs].sort((a, b) => b[0].length - a[0].length);
  }

  resolve(ref: string): Entry {
    const entry = typeof ref === 'string' ? this.#refs.get(ref) : undefined;
    if (!entry) throw new SkillError(`Unknown skill_id ${pyRepr(ref)}`);
    return entry;
  }

  /** Split the path of skill://<path> into (skill, file or undefined for SKILL.md). */
  splitUriPath(rawPath: string): { entry: Entry; rel: string | undefined } {
    const path = rawPath.replace(/^\/+|\/+$/g, '');
    for (const [ref, entry] of this.#prefixes) {
      if (path === ref) return { entry, rel: undefined };
      if (path.startsWith(`${ref}/`)) return { entry, rel: path.slice(ref.length + 1) };
    }
    throw new SkillError(`No skill matches resource path ${pyRepr(path)}`);
  }
}

export const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Python repr() of a str, as used in the Python server's error texts. */
export function pyRepr(value: unknown): string {
  const s = String(value);
  const q = s.includes("'") && !s.includes('"') ? '"' : "'";
  const body = s.replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/\r/g, '\\r').replace(/\t/g, '\\t');
  return q + (q === "'" ? body.replace(/'/g, "\\'") : body) + q;
}

const isFile = async (p: string): Promise<boolean> => {
  try {
    return (await stat(p)).isFile();
  } catch {
    return false;
  }
};

/** Read and validate the catalog file. Throws CatalogError on any problem. */
export async function loadCatalog(catalogFile: string, skillsDir: string): Promise<Catalog> {
  let data: unknown;
  try {
    data = parse(await readFile(catalogFile, 'utf8'), { schema: 'yaml-1.1' });
  } catch (exc) {
    throw new CatalogError(`cannot read ${catalogFile.split('/').pop()}: ${(exc as Error).message}`);
  }
  const root = data as Record<string, unknown> | null;
  if (root === null || typeof root !== 'object' || Array.isArray(root) || root.version !== 1) {
    throw new CatalogError('catalog must be a mapping with `version: 1`');
  }
  const categories = root.categories;
  if (!Array.isArray(categories) || categories.length === 0 || new Set(categories).size !== categories.length) {
    throw new CatalogError('`categories` must be a non-empty list of unique ids');
  }
  const badCats = categories.filter((c) => typeof c !== 'string' || !SERVED_NAME_RE.test(c));
  if (badCats.length > 0) throw new CatalogError(`invalid category ids: ${JSON.stringify(badCats)}`);
  const raw = root.skills;
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw) || Object.keys(raw).length === 0) {
    throw new CatalogError('`skills` must be a non-empty mapping of folder id -> entry');
  }

  const errors: string[] = [];
  const entries: Entry[] = [];
  for (const [folder, spec] of Object.entries(raw as Record<string, unknown>)) {
    const where = `skills.${folder}`;
    if (spec === null || typeof spec !== 'object' || Array.isArray(spec)) {
      errors.push(`${where}: must be a mapping`);
      continue;
    }
    const s = spec as Record<string, unknown>;
    const unknown = Object.keys(s).filter((k) => !ENTRY_KEYS.has(k)).sort();
    if (unknown.length > 0) errors.push(`${where}: unknown keys ${JSON.stringify(unknown)}`);
    const skillMd = join(skillsDir, folder, SKILL_FILE);
    if (!(await isFile(skillMd))) {
      errors.push(`${where}: no folder skills/${folder}/${SKILL_FILE}`);
      continue;
    }
    const category = s.category;
    if (typeof category !== 'string' || !categories.includes(category)) {
      errors.push(`${where}: category ${pyRepr(category)} is not one of ${JSON.stringify(categories)}`);
    }
    let tags: string[] = [];
    const rawTags = s.tags ?? [];
    if (!Array.isArray(rawTags) || !rawTags.every((t) => typeof t === 'string' && t !== '')) {
      errors.push(`${where}: tags must be a list of strings`);
    } else tags = rawTags as string[];
    let description: string | undefined;
    if (s.description !== undefined && s.description !== null) {
      if (typeof s.description !== 'string') errors.push(`${where}: description must be a string`);
      else description = s.description;
    }
    const exclude = s.exclude ?? false;
    if (typeof exclude !== 'boolean') errors.push(`${where}: exclude must be true or false`);
    let excludeGlob: string[] = [];
    const rawGlob = s.exclude_glob ?? [];
    if (!Array.isArray(rawGlob) || !rawGlob.every((g) => typeof g === 'string' && g !== '' && !g.startsWith('/') && !g.includes('..'))) {
      errors.push(`${where}: exclude_glob must be a list of relative glob strings`);
    } else excludeGlob = rawGlob as string[];
    let name: unknown = s.name;
    if (name === undefined || name === null) {
      const fm = parseFrontmatter(await readFile(skillMd, 'utf8')).name;
      name = String(fm || folder);
    }
    if (typeof name !== 'string' || !SERVED_NAME_RE.test(name) || name.length > MAX_NAME_LEN) {
      errors.push(`${where}: served name ${pyRepr(name)} is not a valid spec name (add \`name:\`)`);
      continue;
    }
    if (typeof category === 'string') {
      entries.push({
        folder, name, category, tags, description,
        exclude: exclude === true,
        excludeReason: String(s.exclude_reason || ''),
        excludeGlob,
        excludePatterns: excludeGlob.map(globToRegExp),
        path: `${category}/${name}`,
      });
    }
  }
  const seen = new Map<string, string>();
  for (const e of entries) {
    const prev = seen.get(e.name);
    if (prev !== undefined) errors.push(`served name ${pyRepr(e.name)} used by both ${prev} and ${e.folder}`);
    seen.set(e.name, e.folder);
  }
  if (errors.length > 0) throw new CatalogError(`invalid catalog:\n- ${errors.join('\n- ')}`);
  return new Catalog(categories as string[], entries);
}
