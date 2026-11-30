import { readdir, readFile, realpath, stat } from 'node:fs/promises';
import { join, relative, resolve, sep } from 'node:path';
import { Catalog, SKILL_FILE, SkillError, cmp, loadCatalog, pyRepr, type Entry } from './catalog.js';
import { matchesAny } from './glob.js';
import { parseFrontmatter } from './frontmatter.js';

const IGNORED_NAMES = new Set(['__pycache__', '.DS_Store']);
const IGNORED_SUFFIXES = ['.pyc', '.pyo'];

/** Same rule as the Python server: hidden or cache path parts and compiled python files are never listed. */
export function isIgnored(relPath: string): boolean {
  const parts = relPath.split('/');
  return parts.some((p) => IGNORED_NAMES.has(p) || p.startsWith('.')) || IGNORED_SUFFIXES.some((s) => relPath.endsWith(s));
}

export interface SkillListItem {
  id: string;
  name: string;
  category: string;
  tags: string[];
  uri: string;
  description: string;
  files: string[];
  metadata?: Record<string, unknown>;
}

/** Skills on disk + catalog. Read-only; everything it serves comes from the skills directory. */
export class Library {
  private constructor(
    readonly skillsDir: string,
    readonly catalog: Catalog,
  ) {}

  static async load(skillsDir: string, catalogFile: string): Promise<Library> {
    const root = await realpath(resolve(skillsDir));
    return new Library(root, await loadCatalog(catalogFile, root));
  }

  /** Folders under skills/ with a SKILL.md that catalog.yaml does not mention. */
  async uncataloged(): Promise<string[]> {
    const known = new Set(this.catalog.entries.map((e) => e.folder));
    const found: string[] = [];
    const walk = async (dir: string): Promise<void> => {
      for (const d of await readdir(dir, { withFileTypes: true })) {
        if (!d.isDirectory() || d.name.startsWith('.') || IGNORED_NAMES.has(d.name)) continue;
        const abs = join(dir, d.name);
        const rel = relative(this.skillsDir, abs).split(sep).join('/');
        if (await isFile(join(abs, SKILL_FILE))) found.push(rel);
        await walk(abs);
      }
    };
    await walk(this.skillsDir);
    return found.filter((f) => !known.has(f)).sort(cmp);
  }

  /** Resolve a served skill ref to its folder. Excluded and unknown skills fail. */
  async skillDir(skillId: string): Promise<{ entry: Entry; dir: string }> {
    const entry = this.catalog.resolve(skillId);
    const dir = await safeResolve(join(this.skillsDir, entry.folder));
    if (dir === this.skillsDir || !isInside(dir, this.skillsDir)) {
      throw new SkillError(`Invalid skill_id ${pyRepr(skillId)}: path escapes the skills directory`);
    }
    if (!(await isFile(join(dir, SKILL_FILE)))) throw new SkillError(`Unknown skill_id ${pyRepr(skillId)}: no ${SKILL_FILE} found`);
    return { entry, dir };
  }

  /** Servable files of a skill (relative, sorted, SKILL.md included): not ignored, not exclude_glob. */
  async allFiles(entry: Entry): Promise<string[]> {
    const base = join(this.skillsDir, entry.folder);
    const out: string[] = [];
    const walk = async (dir: string): Promise<void> => {
      for (const d of await readdir(dir, { withFileTypes: true })) {
        const abs = join(dir, d.name);
        const rel = relative(base, abs).split(sep).join('/');
        if (isIgnored(rel)) continue;
        if (d.isDirectory()) await walk(abs);
        else if ((d.isFile() || (d.isSymbolicLink() && (await isFile(abs)))) && !matchesAny(entry.excludePatterns, rel)) out.push(rel);
      }
    };
    await walk(base);
    return out.sort(cmp);
  }

  async supportingFiles(entry: Entry): Promise<string[]> {
    return (await this.allFiles(entry)).filter((f) => f !== SKILL_FILE);
  }

  /** Raw SKILL.md text of a catalog entry, from disk. */
  async skillText(entry: Entry): Promise<string> {
    return readText(join(this.skillsDir, entry.folder, SKILL_FILE), `${entry.name}/${SKILL_FILE}`);
  }

  async listSkills(): Promise<SkillListItem[]> {
    const items: SkillListItem[] = [];
    for (const entry of this.catalog.served) {
      const { dir } = await this.skillDir(entry.name);
      const meta = parseFrontmatter(await readText(join(dir, SKILL_FILE), `${entry.name}/${SKILL_FILE}`));
      const description = entry.description ?? meta.description;
      const extra = Object.fromEntries(Object.entries(meta).filter(([k]) => k !== 'name' && k !== 'description'));
      const item: SkillListItem = {
        id: entry.name,
        name: entry.name,
        category: entry.category,
        tags: [...entry.tags],
        uri: `skill://${entry.path}/${SKILL_FILE}`,
        description: pyStr(description),
        files: await this.supportingFiles(entry),
      };
      if (Object.keys(extra).length > 0) item.metadata = extra;
      items.push(item);
    }
    return items;
  }

  async loadSkill(skillId: string): Promise<string> {
    const { dir } = await this.skillDir(skillId);
    return readText(join(dir, SKILL_FILE), `${skillId}/${SKILL_FILE}`);
  }

  async readSkillFile(skillId: string, relativePath: string): Promise<string> {
    const { entry, dir } = await this.skillDir(skillId);
    if (!relativePath) throw new SkillError('relative_path is required');
    const resolved = await safeResolve(join(dir, relativePath));
    if (resolved === dir || !isInside(resolved, dir)) {
      throw new SkillError(`Invalid relative_path ${pyRepr(relativePath)}: path escapes skill ${pyRepr(skillId)}`);
    }
    const rel = relative(dir, resolved).split(sep).join('/');
    if (!(await isFile(resolved)) || matchesAny(entry.excludePatterns, rel)) {
      throw new SkillError(`File ${pyRepr(relativePath)} not found in skill ${pyRepr(skillId)}`);
    }
    return readText(resolved, `${skillId}/${relativePath}`);
  }

  /** Resolve the path part of skill://<path>: bare ref = SKILL.md, anything after it = supporting file. */
  async readSkillUri(path: string): Promise<string> {
    const { entry, rel } = this.catalog.splitUriPath(path);
    return rel === undefined ? this.loadSkill(entry.name) : this.readSkillFile(entry.name, rel);
  }
}

const pyStr = (v: unknown): string => (v === undefined || v === null || v === '' || v === false || v === 0 ? '' : String(v));

async function isFile(p: string): Promise<boolean> {
  try {
    return (await stat(p)).isFile();
  } catch {
    return false;
  }
}

/** Python Path.resolve(strict=False): follow symlinks of the longest existing prefix, normalise the rest. */
async function safeResolve(p: string): Promise<string> {
  const abs = resolve(p);
  try {
    return await realpath(abs);
  } catch {
    return abs;
  }
}

const isInside = (child: string, parent: string): boolean => child === parent || child.startsWith(parent + sep);

const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
async function readText(path: string, label: string): Promise<string> {
  const bytes = await readFile(path);
  try {
    // Python read_text() uses universal newlines: CRLF and lone CR become LF.
    return decoder.decode(bytes).replace(/\r\n?/g, '\n');
  } catch {
    throw new SkillError(`${label} is not a UTF-8 text file`);
  }
}
