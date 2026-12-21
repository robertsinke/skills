import { describe, expect, it } from 'vitest';
import { GitHub } from '../src/github.js';
import { capSkillMdDiff, computeStaleness, createStalenessReader, whyCareSummary } from '../src/staleness.js';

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
  it('reads old and new staleness.json payloads', async () => {
    const reports = [
      { generatedAt: 'old', skills: { alpha: { pinnedSha: old, stale: true, behind: 1 } } },
      { generatedAt: 'new', skills: { alpha: { pinnedSha: old, stale: true, behind: 1, pinnedAt: '2026-01-01T00:00:00Z', summary: '1 commit touched 1 file (+1 / -0 lines): Hi.', filesChanged: 1, additions: 1, deletions: 0, commits: [{ sha: head, subject: 'Hi', author: 'Ada', date: '2026-01-02T00:00:00Z' }], skillMdDiff: '@@', diffTruncated: false } } },
    ];
    for (const report of reports) {
      const fetcher: typeof fetch = async () => json({ content: Buffer.from(JSON.stringify(report)).toString('base64') });
      expect(await createStalenessReader(fetcher, 'o/r')()).toMatchObject({ generatedAt: report.generatedAt });
    }
  });
  it('extracts why-care stats, path-filtered commits, and caps the SKILL.md diff', async () => {
    const longPatch = Array.from({ length: 220 }, (_, i) => `+line ${i} ${'x'.repeat(80)}`).join('\n');
    const fetcher: typeof fetch = async input => {
      const url = String(input);
      if (url.includes('/commits/main')) return json({ sha: head });
      if (url.includes(`/commits/${old}`)) return json({ commit: { committer: { date: '2026-01-01T00:00:00Z' } } });
      if (url.includes('/git/trees/')) return json({ tree: [{ path: 'skill/SKILL.md', type: 'blob', mode: '100644', sha: url.includes(head) ? 'new' : 'old' }, { path: 'skill/notes.md', type: 'blob', mode: '100644', sha: url.includes(head) ? 'n2' : 'n1' }] });
      if (url.includes('/commits?') && url.includes('per_page=1')) return json([{ commit: { committer: { date: '2026-02-01T00:00:00Z' } } }]);
      if (url.includes('/compare/')) return json({
        status: 'ahead', ahead_by: 4,
        base_commit: { commit: { committer: { date: '2026-01-01T00:00:00Z' } } },
        files: [
          { filename: 'skill/SKILL.md', additions: 4, deletions: 1, patch: longPatch },
          { filename: 'skill/notes.md', additions: 2, deletions: 0, patch: '+notes' },
          { filename: 'other/README.md', additions: 90, deletions: 9, patch: '+nope' },
        ],
      });
      if (url.includes('/commits?') && url.includes('per_page=20')) return json([
        { sha: 'c'.repeat(40), commit: { message: `${'S'.repeat(160)}\nbody`, author: { name: 'A'.repeat(80), date: '2026-02-03T00:00:00Z' }, committer: { date: '2026-02-03T00:00:00Z' } } },
        { sha: 'd'.repeat(40), commit: { message: 'Second change', author: { name: 'Bea', date: '2026-02-02T00:00:00Z' }, committer: { date: '2026-02-02T00:00:00Z' } } },
        { sha: old, commit: { message: 'Pinned', author: { name: 'Ada', date: '2026-01-01T00:00:00Z' }, committer: { date: '2026-01-01T00:00:00Z' } } },
        { sha: 'e'.repeat(40), commit: { message: 'Too old', author: { name: 'Ada', date: '2025-12-01T00:00:00Z' }, committer: { date: '2025-12-01T00:00:00Z' } } },
      ]);
      return json({}, 404);
    };
    const result = await computeStaleness(new GitHub(fetcher, undefined), { stale: source }, new Date('2026-12-01T00:00:00Z'));
    const entry = result.skills.stale!;
    expect(entry).toMatchObject({ stale: true, behind: 4, pinnedAt: '2026-01-01T00:00:00Z', filesChanged: 2, additions: 6, deletions: 1, diffTruncated: true });
    expect(entry.skillMdDiff!.length).toBeLessThanOrEqual(12_000);
    expect(entry.skillMdDiff!.split('\n').length).toBeLessThanOrEqual(200);
    expect(entry.commits).toHaveLength(2);
    expect(entry.commits![0]!.subject).toHaveLength(140);
    expect(entry.commits![0]!.author).toHaveLength(60);
    expect(entry.commits!.map(c => c.subject)).toEqual(['S'.repeat(140), 'Second change']);
    expect(entry.summary).toBe('2 upstream commits since your pin, 2 files (+6 / -1 lines): ' + `${'S'.repeat(140)}; Second change.`);
    expect(entry.summary).not.toMatch(/[—–]/);
  });
  it('caps diffs and builds a deterministic summary', () => {
    expect(capSkillMdDiff('a\nb')).toEqual({ text: 'a\nb', truncated: false });
    expect(capSkillMdDiff('x'.repeat(12_001)).truncated).toBe(true);
    expect(whyCareSummary([{ sha: old, subject: 'One', author: 'Ada', date: 'd' }], 1, 3, 0)).toBe('1 upstream commit since your pin, 1 file (+3 / -0 lines): One.');
    expect(whyCareSummary([{ sha: old, subject: 'fix(scratch): Keep pin', author: 'Ada', date: 'd' }, { sha: head, subject: 'feat: Add note (#2185)', author: 'Ada', date: 'd' }], 0, 0, 0)).toBe('2 upstream commits since your pin: Keep pin; Add note (#2185).');
    expect(whyCareSummary([{ sha: old, subject: 'chore(deps)!: Bump', author: 'Ada', date: 'd' }], 0, 0, 0)).not.toMatch(/0 files|\+0 \/ -0/);
  });
});
