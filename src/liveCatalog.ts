import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import type { SkillCommand } from './linkSkills.js';
import type { SkillsAuth } from './skillsAuth.js';

export function commandsFromList(rows: readonly { id?: unknown; description?: unknown }[]): SkillCommand[] {
  const skills: SkillCommand[] = [];
  for (const row of rows) {
    if (typeof row.id !== 'string' || row.id === '') continue;
    skills.push({ id: row.id, description: typeof row.description === 'string' ? row.description : '' });
  }
  return skills;
}

/** Skills currently served. An empty or failed list throws so the caller leaves the previous menu in place. */
export async function fetchLiveSkills(auth: SkillsAuth, fetchImpl: typeof fetch = fetch): Promise<SkillCommand[]> {
  const client = new Client({ name: 'link-skills', version: '0' }, { capabilities: {} });
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL(auth.url), { requestInit: { headers: auth.headers }, fetch: fetchImpl } as never));
    const res = await client.callTool({ name: 'list_skills', arguments: {} });
    if (res.isError) throw new Error('list_skills returned an error');
    const rows = (res.structuredContent as { result?: { id?: unknown; description?: unknown }[] } | undefined)?.result;
    if (!Array.isArray(rows)) throw new Error('list_skills returned no skill list');
    const skills = commandsFromList(rows);
    if (skills.length === 0) throw new Error('live library listed no skills; left the local commands in place');
    return skills;
  } finally {
    await client.close().catch(() => {});
  }
}
