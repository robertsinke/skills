import { describe, expect, it } from 'vitest';
import { GitHub } from '../src/github.js';
import { computeStaleness, createStalenessReader } from '../src/staleness.js';

const old = 'a'.repeat(40), head = 'b'.repeat(40);
const source = { repo: 'o/r', path: 'skill', ref: 'main', sha: old, importedAt: '2026-01-01' };
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });

describe('staleness', () => {
  it('compares folders, records upstream errors and reuses shared trees', async () => {
    const calls: string[] = [];
    const fetcher: typeof fetch = async input => {
      const url = String(input); calls.push(url);
      if (url.includes('/commits/missing')) return json({}, 404);
      if (url.includes('/commits/main')) return json({ sha: head });
      if (url.includes('/git/trees/')) return json({ tree: [{ path: 'skill/SKILL.md', type: 'blob', mode: '100644', sha: url.includes(head) ? 'new' : 'old' }] });
      if (url.includes('/commits?')) return json([{ commit: { committer: { date: '2026-01-02T00:00:00Z' } } }]);
      if (url.includes('/compare/')) return json({ status: 'ahead', ahead_by: 3 });
      return json({}, 404);
    };
    const result = await computeStaleness(new GitHub(fetcher, undefined), { stale: source, also: source, missing: { ...source, path: 'gone' }, ref: { ...source, ref: 'missing' } }, new Date('2026-12-01T00:00:00Z'));
    expect(result.skills.stale).toMatchObject({ pinnedSha: old, upstreamSha: head, stale: true, behind: 3, lastChangedAt: '2026-01-02T00:00:00Z' });
    expect(result.skills.missing?.error).toContain('path missing');
    expect(result.skills.ref?.error).toBeTruthy();
    expect(calls.filter(url => url.includes('/git/trees/'))).toHaveLength(2);
  });
  it('caches reports and failures for ten minutes', async () => {
    let time = 0, calls = 0;
    const fetcher: typeof fetch = async () => { calls++; return calls === 1 ? json({}, 404) : json({ content: Buffer.from(JSON.stringify({ generatedAt: 'today', skills: {} })).toString('base64') }); };
    const read = createStalenessReader(fetcher, 'o/r', undefined, () => time);
    expect(await read()).toBeNull(); expect(await read()).toBeNull(); expect(calls).toBe(1);
    time = 600_000;
    expect(await read()).toMatchObject({ generatedAt: 'today' }); expect(calls).toBe(2);
  });
});
