import { isDeepStrictEqual } from 'node:util';
import { removeCatalogEntry } from './catalogEdit.js';

export interface DiffFile { status: string; path: string }

const SKILL_FILE = /^skills\/([a-z0-9][a-z0-9_-]{0,63})\/(.+)$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

/** Parsed skill-sources.json is the base document with this one key removed, or unchanged when it had no entry. */
function sourcesOnlyDrop(baseText: string, headText: string, id: string): boolean {
  try {
    const base = JSON.parse(baseText) as unknown;
    const head = JSON.parse(headText) as unknown;
    if (!isRecord(base) || !isRecord(head)) return false;
    if (!Object.hasOwn(base, id)) return isDeepStrictEqual(base, head);
    const { [id]: _removed, ...rest } = base;
    return isDeepStrictEqual(rest, head);
  } catch {
    return false;
  }
}

/**
 * A pull request that only removes one skill: catalog.ts.yaml is the base catalog with that entry
 * removed, skill-sources.json drops that key when it had one, and every file under skills/<id>/ is
 * deleted, including SKILL.md. Any other change still runs the test suite.
 */
export function isRemovalOnly(files: DiffFile[], baseCatalog: string, headCatalog: string, baseSources: string, headSources: string): boolean {
  if (files.length === 0) return false;
  const ids = new Set<string>();
  let catalog = false;
  let sources = false;
  let skillMd = false;
  for (const file of files) {
    if (file.path === 'catalog.ts.yaml') {
      if (file.status !== 'M' || catalog) return false;
      catalog = true;
      continue;
    }
    if (file.path === 'skill-sources.json') {
      if (file.status !== 'M' || sources) return false;
      sources = true;
      continue;
    }
    const match = SKILL_FILE.exec(file.path);
    if (!match || file.status !== 'D') return false;
    const rest = match[2]!;
    if (rest.split('/').some(part => part === '' || part === '.' || part === '..')) return false;
    ids.add(match[1]!);
    if (rest === 'SKILL.md') skillMd = true;
  }
  if (!catalog || !skillMd || ids.size !== 1) return false;
  const id = [...ids][0]!;
  const sourcesChanged = baseSources !== headSources;
  if (sourcesChanged !== sources) return false;
  try {
    if (removeCatalogEntry(baseCatalog, id) !== headCatalog) return false;
  } catch {
    return false;
  }
  return sourcesOnlyDrop(baseSources, headSources, id);
}
