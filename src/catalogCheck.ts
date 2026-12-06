import { parse } from 'yaml';
import { CatalogError, loadCatalog } from './catalog.js';
import { Library } from './library.js';

export interface ParityResult {
  problems: string[];
  entries: number;
  folders: number;
}

/**
 * Check the real catalog against the real skills/ tree: the file must parse and pass the schema,
 * every entry needs its folder (loadCatalog), and every skills/<id>/SKILL.md folder needs an entry.
 * A catalog rewritten down to one line fails the last rule: that is how PR #41 broke the server.
 */
export async function checkParity(catalogFile: string, skillsDir: string): Promise<ParityResult> {
  let library: Library;
  try {
    library = await Library.load(skillsDir, catalogFile);
  } catch (exc) {
    if (exc instanceof CatalogError) return { problems: [exc.message], entries: 0, folders: 0 };
    throw exc;
  }
  const uncataloged = await library.uncataloged();
  const entries = library.catalog.entries.length;
  return {
    problems: uncataloged.map((f) => `skills/${f} has no catalog entry`),
    entries,
    folders: entries + uncataloged.length,
  };
}

/** Catalog entry ids of a catalog text, or undefined when it does not parse into a skills mapping. */
export function entryIds(text: string): Set<string> | undefined {
  try {
    const root = parse(text, { schema: 'yaml-1.1' }) as { skills?: unknown } | null;
    const skills = root?.skills;
    if (skills === null || typeof skills !== 'object' || Array.isArray(skills)) return undefined;
    return new Set(Object.keys(skills));
  } catch {
    return undefined;
  }
}

/**
 * Entries that vanished between base and head while their skills/<id> folder is still there.
 * Removing an entry together with its folder is a deliberate retirement and is not flagged.
 */
export function unexpectedDeletions(baseText: string, headText: string, folderExists: (id: string) => boolean): string[] {
  const base = entryIds(baseText);
  if (!base) return [];
  const head = entryIds(headText) ?? new Set<string>();
  return [...base].filter((id) => !head.has(id) && folderExists(id)).sort().map(
    (id) => `catalog entry "${id}" was deleted but skills/${id} still exists`,
  );
}
