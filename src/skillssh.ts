export interface SkillsShResult {
  id: string;
  source: string;
  skillId: string;
  name: string;
  installs: number;
  url: string;
  github: boolean;
  description?: string;
}

const GITHUB_SOURCE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

export class HttpError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

export const clampLimit = (raw: unknown, fallback = 20): number => {
  const n = Number.parseInt(String(raw ?? ''), 10);
  return Number.isFinite(n) ? Math.min(50, Math.max(1, n)) : fallback;
};

/** Map one skills.sh search hit to the shape the UI uses. Returns undefined for malformed items. */
export function mapSkillsShItem(item: unknown): SkillsShResult | undefined {
  if (!item || typeof item !== 'object') return undefined;
  const o = item as Record<string, unknown>;
  if (typeof o.source !== 'string' || typeof o.skillId !== 'string' || !o.source || !o.skillId) return undefined;
  const github = GITHUB_SOURCE.test(o.source);
  const installs = typeof o.installs === 'number' && Number.isFinite(o.installs) ? o.installs : 0;
  return {
    id: typeof o.id === 'string' ? o.id : `${o.source}/${o.skillId}`,
    source: o.source,
    skillId: o.skillId,
    name: typeof o.name === 'string' && o.name ? o.name : o.skillId,
    installs,
    url: github ? `https://skills.sh/${o.source}/${o.skillId}` : `https://skills.sh/site/${o.source}/${o.skillId}`,
    github,
  };
}

export async function searchSkillsSh(q: string, limit: number, doFetch: typeof fetch, timeoutMs = 8000): Promise<SkillsShResult[]> {
  const query = q.trim();
  if (query.length < 2) throw new HttpError(400, 'Type at least 2 characters to search.');
  if (query.length > 100) throw new HttpError(400, 'Search text is too long.');
  const url = `https://skills.sh/api/search?q=${encodeURIComponent(query)}&limit=${limit}`;
  let res: Response;
  try {
    res = await doFetch(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(timeoutMs) });
  } catch {
    throw new HttpError(502, 'skills.sh did not answer in time. Try again.');
  }
  if (!res.ok) throw new HttpError(502, `skills.sh returned HTTP ${res.status}.`);
  let data: unknown;
  try { data = await res.json(); } catch { throw new HttpError(502, 'skills.sh returned an unreadable answer.'); }
  const skills = (data as { skills?: unknown })?.skills;
  if (!Array.isArray(skills)) throw new HttpError(502, 'skills.sh returned an unexpected answer.');
  return skills.map(mapSkillsShItem).filter((x): x is SkillsShResult => x !== undefined).slice(0, limit);
}
