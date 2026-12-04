import { readFile } from 'node:fs/promises';
import { parse } from 'yaml';

/** Slug: lowercase letters, digits and single hyphens, at most 40 characters. */
export const AGENT_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export interface AgentPrefs {
  agents: ReadonlyMap<string, readonly string[]>;
}

export type AgentResolution =
  | { agent: 'none'; categories: [] }
  | { agent: 'unknown'; categories: [] }
  | { agent: 'resolved'; id: string; categories: string[] };

/** Parse and validate the mapping. Throws on unknown categories or bad ids so a typo fails at startup. */
export function parseAgentPrefs(text: string, categories: readonly string[]): AgentPrefs {
  const data = parse(text, { schema: 'yaml-1.1' }) as { agents?: Record<string, unknown> } | null;
  const raw = data?.agents ?? {};
  const known = new Set(categories);
  const agents = new Map<string, readonly string[]>();
  for (const [id, value] of Object.entries(raw)) {
    if (!AGENT_ID.test(id) || id.length > 40) throw new Error(`agents: invalid agent id ${JSON.stringify(id)}`);
    if (!Array.isArray(value) || value.some((c) => typeof c !== 'string')) throw new Error(`agents.${id}: expected a list of categories`);
    for (const c of value as string[]) if (!known.has(c)) throw new Error(`agents.${id}: unknown category ${JSON.stringify(c)}`);
    agents.set(id, [...new Set(value as string[])]);
  }
  return { agents };
}

export async function loadAgentPrefs(file: string, categories: readonly string[]): Promise<AgentPrefs> {
  return parseAgentPrefs(await readFile(file, 'utf8'), categories);
}

/** Per-request and stateless: the result depends only on the id passed in. */
export function resolveAgent(prefs: AgentPrefs, id: string | undefined | null): AgentResolution {
  if (id === undefined || id === null || id === '') return { agent: 'none', categories: [] };
  const categories = AGENT_ID.test(id) ? prefs.agents.get(id) : undefined;
  if (!categories || categories.length === 0) return { agent: 'unknown', categories: [] };
  return { agent: 'resolved', id, categories: [...categories] };
}
