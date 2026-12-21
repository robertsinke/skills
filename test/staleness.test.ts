import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { GitHub } from '../src/github.js';
import { STALENESS_CACHE_MS, capSkillMdDiff, computeStaleness, createStalenessReader, whyCareSummary } from '../src/staleness.js';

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
      if (/\/repos\/o\/r$/.test(url)) return json({ full_name: 'o/r', default_branch: 'main' });
      return json({}, 404);
    };
    const result = await computeStaleness(new GitHub(fetcher, undefined), { stale: source, also: source, missing: { ...source, path: 'gone' }, ref: { ...source, ref: 'missing' } }, new Date('2026-12-01T00:00:00Z'));
    expect(result.skills.stale).toMatchObject({ pinnedSha: old, upstreamSha: head, stale: true, behind: 3, lastChangedAt: '2026-01-02T00:00:00Z' });
    expect(result.skills.missing?.error).toContain('path missing');
    expect(result.skills.missing?.goneReason).toBe('path_removed');
    expect(result.skills.ref?.error).toBeTruthy();
    expect(result.skills.ref?.goneReason).toBe('branch_gone');
    expect(calls.filter(url => url.includes('/git/trees/'))).toHaveLength(2);
  });
  it('caches reports and failures for five minutes and refetches when pins change', async () => {
    let time = 0, calls = 0;
    const fetcher: typeof fetch = async () => {
      calls++;
      if (calls === 1) return json({}, 404);
      const generatedAt = calls === 2 ? 'today' : 'after-pin';
      return json({ content: Buffer.from(JSON.stringify({ generatedAt, skills: {} })).toString('base64') });
    };
    const read = createStalenessReader(fetcher, 'o/r', undefined, () => time);
    const pin = { alpha: 'a'.repeat(40) };
    expect(await read(pin)).toBeNull(); expect(await read(pin)).toBeNull(); expect(calls).toBe(1);
    time = STALENESS_CACHE_MS - 1;
    expect(await read(pin)).toBeNull(); expect(calls).toBe(1);
    time = 60_000;
    expect(await read({ alpha: 'b'.repeat(40) })).toMatchObject({ generatedAt: 'today' }); expect(calls).toBe(2);
    time = 60_000 + STALENESS_CACHE_MS;
    expect(await read({ alpha: 'b'.repeat(40) })).toMatchObject({ generatedAt: 'after-pin' }); expect(calls).toBe(3);
    expect(STALENESS_CACHE_MS).toBe(5 * 60_000);
  });
  it('refetches after the cache is invalidated', async () => {
    let calls = 0;
    const fetcher: typeof fetch = async () => {
      calls += 1;
      return json({ content: Buffer.from(JSON.stringify({ generatedAt: String(calls), skills: {} })).toString('base64') });
    };
    const read = createStalenessReader(fetcher, 'o/r', undefined, () => 0);
    expect((await read())?.generatedAt).toBe('1');
    expect((await read())?.generatedAt).toBe('1');
    read.invalidate();
    expect((await read())?.generatedAt).toBe('2');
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

describe('gone-reason classification', () => {
  const gone = { repo: 'o/r', path: 'skills/ce-brainstorm', ref: 'main', sha: old, importedAt: '2026-01-01' };

  it('classifies a deleted or private repository', async () => {
    const fetcher: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes('/commits/')) return json({}, 404);
      if (/\/repos\/o\/r$/.test(url)) return json({}, 404);
      return json({}, 404);
    };
    const result = await computeStaleness(new GitHub(fetcher, undefined), { gone }, new Date('2026-12-01T00:00:00Z'));
    expect(result.skills.gone).toMatchObject({ goneReason: 'repo_deleted_or_private' });
    expect(result.skills.gone?.goneDetail).toMatch(/deleted or is private/);
  });

  it('classifies a renamed repository', async () => {
    const fetcher: typeof fetch = async (input) => {
      const url = String(input);
      if (/\/repos\/o\/r$/.test(url)) return json({ full_name: 'o/renamed', default_branch: 'main' });
      if (url.includes('/repos/o/renamed/commits/main')) return json({ sha: head });
      if (url.includes('/repos/o/r/commits/main')) return json({}, 404);
      if (url.includes('/git/trees/')) return json({ tree: [{ path: 'skills/ce-brainstorm/SKILL.md', type: 'blob', mode: '100644', sha: 'x' }] });
      return json({}, 404);
    };
    const result = await computeStaleness(new GitHub(fetcher, undefined), { gone }, new Date('2026-12-01T00:00:00Z'));
    expect(result.skills.gone).toMatchObject({ goneReason: 'repo_renamed', suggestedRepo: 'o/renamed', suggestedPath: 'skills/ce-brainstorm' });
  });

  it('classifies a missing branch when the repository exists', async () => {
    const fetcher: typeof fetch = async (input) => {
      const url = String(input);
      if (/\/repos\/o\/r$/.test(url)) return json({ full_name: 'o/r', default_branch: 'main' });
      if (url.includes('/commits/main')) return json({}, 404);
      return json({}, 404);
    };
    const result = await computeStaleness(new GitHub(fetcher, undefined), { gone }, new Date('2026-12-01T00:00:00Z'));
    expect(result.skills.gone).toMatchObject({ goneReason: 'branch_gone' });
  });

  it('classifies a moved path and records the suggested location', async () => {
    const fetcher: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes('/commits/main')) return json({ sha: head });
      if (url.includes('/git/trees/')) return json({ tree: [
        { path: 'ce-brainstorm/SKILL.md', type: 'blob', mode: '100644', sha: url.includes(head) ? 'new' : 'old' },
      ] });
      if (/\/repos\/o\/r$/.test(url)) return json({ full_name: 'o/r', default_branch: 'main' });
      return json({}, 404);
    };
    const result = await computeStaleness(new GitHub(fetcher, undefined), { gone }, new Date('2026-12-01T00:00:00Z'));
    expect(result.skills.gone).toMatchObject({ goneReason: 'path_moved', suggestedRepo: 'o/r', suggestedPath: 'ce-brainstorm' });
    expect(result.skills.gone?.goneDetail).toBe('Moved to ce-brainstorm in o/r');
  });

  it('classifies a removed path when no matching folder remains', async () => {
    const fetcher: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes('/commits/main')) return json({ sha: head });
      if (url.includes('/git/trees/')) return json({ tree: [{ path: 'other/SKILL.md', type: 'blob', mode: '100644', sha: 'z' }] });
      if (/\/repos\/o\/r$/.test(url)) return json({ full_name: 'o/r', default_branch: 'main' });
      return json({}, 404);
    };
    const result = await computeStaleness(new GitHub(fetcher, undefined), { gone }, new Date('2026-12-01T00:00:00Z'));
    expect(result.skills.gone).toMatchObject({ goneReason: 'path_removed' });
  });
});

describe('reattach candidate reuse across staleness runs', () => {
  const gone = { repo: 'o/r', path: 'skills/ce-brainstorm', ref: 'main', sha: old, importedAt: '2026-01-01' };
  const localMd = '---\nname: ce-brainstorm\ndescription: Brainstorm ideas.\n---\n# Brainstorm\n';

  function skillsDir(): string {
    const dir = mkdtempSync(join(tmpdir(), 'staleness-skills-'));
    mkdirSync(join(dir, 'gone'));
    writeFileSync(join(dir, 'gone', 'SKILL.md'), localMd);
    return dir;
  }

  function trackingFetch(calls: string[]): typeof fetch {
    return async (input, init) => {
      const url = String(input); calls.push(url);
      if (url.includes('skills.sh')) return json({ skills: [] });
      if (url.includes('raw.githubusercontent.com')) return new Response(localMd);
      if (url.includes('/commits/main')) return json({ sha: head });
      if (url.includes('/git/trees/')) return json({ tree: [{ path: 'ce-brainstorm/SKILL.md', type: 'blob', mode: '100644', sha: 'n' }] });
      if (/\/repos\/o\/r$/.test(url)) return json({ full_name: 'o/r', default_branch: 'main' });
      void init;
      return json({}, 404);
    };
  }

  it('reuses cached candidates younger than 7 days for the same pinned sha', async () => {
    const dir = skillsDir();
    const firstCalls: string[] = [];
    const first = await computeStaleness(new GitHub(trackingFetch(firstCalls), undefined), { gone }, new Date('2026-12-01T00:00:00Z'), { localSkillsDir: dir, doFetch: trackingFetch(firstCalls) });
    expect(first.skills.gone?.reattachCandidates?.length).toBeGreaterThan(0);
    expect(first.skills.gone?.candidatesCheckedAt).toBe('2026-12-01T00:00:00.000Z');
    expect(firstCalls.some((url) => url.includes('skills.sh') || url.includes('raw.githubusercontent.com'))).toBe(true);

    const secondCalls: string[] = [];
    const second = await computeStaleness(new GitHub(trackingFetch(secondCalls), undefined), { gone }, new Date('2026-12-05T00:00:00Z'), {
      localSkillsDir: dir,
      previousReport: first,
      doFetch: trackingFetch(secondCalls),
    });
    expect(second.skills.gone?.reattachCandidates).toEqual(first.skills.gone?.reattachCandidates);
    expect(second.skills.gone?.candidatesCheckedAt).toBe(first.skills.gone?.candidatesCheckedAt);
    expect(secondCalls.some((url) => url.includes('skills.sh') || url.includes('raw.githubusercontent.com'))).toBe(false);
  });

  it('refreshes candidates when they are older than 7 days or the skill is newly orphaned', async () => {
    const dir = skillsDir();
    const stalePrev = {
      generatedAt: '2026-11-20T00:00:00.000Z',
      skills: {
        gone: {
          pinnedSha: old,
          error: 'Upstream path missing.',
          goneReason: 'path_moved' as const,
          reattachCandidates: [{ repo: 'o/r', path: 'ce-brainstorm', ref: 'main', score: 0.9, confidence: 'high' as const, matchReason: 'same_repo_moved', sameRepo: true, sameOwner: true }],
          candidatesCheckedAt: '2026-11-20T00:00:00.000Z',
        },
      },
    };
    const refreshCalls: string[] = [];
    const refreshed = await computeStaleness(new GitHub(trackingFetch(refreshCalls), undefined), { gone }, new Date('2026-12-01T00:00:00Z'), {
      localSkillsDir: dir,
      previousReport: stalePrev,
      doFetch: trackingFetch(refreshCalls),
    });
    expect(refreshed.skills.gone?.candidatesCheckedAt).toBe('2026-12-01T00:00:00.000Z');
    expect(refreshCalls.some((url) => url.includes('raw.githubusercontent.com') || url.includes('/git/trees/'))).toBe(true);

    const freshCalls: string[] = [];
    const newly = await computeStaleness(new GitHub(trackingFetch(freshCalls), undefined), { gone }, new Date('2026-12-01T00:00:00Z'), {
      localSkillsDir: dir,
      previousReport: { generatedAt: '2026-11-30T00:00:00.000Z', skills: { gone: { pinnedSha: old, stale: false, behind: 0 } } },
      doFetch: trackingFetch(freshCalls),
    });
    expect(newly.skills.gone?.candidatesCheckedAt).toBe('2026-12-01T00:00:00.000Z');
    expect(freshCalls.some((url) => url.includes('raw.githubusercontent.com'))).toBe(true);
  });

  it('drops low-confidence third-party candidates from the staleness report', async () => {
    const dir = skillsDir();
    const weakMd = '---\nname: ce-brainstorm\ndescription: Unrelated notes.\n---\n# Other\nCompletely different words about gardening.\n';
    const fetcher: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes('skills.sh')) return json({ skills: [{ id: 'other/skills/ce-brainstorm', source: 'other/skills', skillId: 'ce-brainstorm', name: 'ce-brainstorm', installs: 1 }] });
      if (url.includes('raw.githubusercontent.com/other/skills')) return new Response(weakMd);
      if (url.includes('raw.githubusercontent.com/o/r')) return new Response('---\nname: other\ndescription: Other.\n---\n# Other\n');
      if (url.includes('/commits/main')) return json({ sha: head });
      if (url.includes('/git/trees/')) return json({ tree: [{ path: 'other/SKILL.md', type: 'blob', mode: '100644', sha: 'n' }] });
      if (/\/repos\/o\/r$/.test(url)) return json({ full_name: 'o/r', default_branch: 'main' });
      return json({}, 404);
    };
    const result = await computeStaleness(new GitHub(fetcher, undefined), { gone }, new Date('2026-12-01T00:00:00Z'), { localSkillsDir: dir, doFetch: fetcher });
    expect(result.skills.gone?.reattachCandidates ?? []).toEqual([]);
  });

  it('fetches the previous staleness report in the scheduled workflow', () => {
    const workflow = readFileSync('.github/workflows/staleness.yml', 'utf8');
    expect(workflow).toContain('prev-staleness.json');
    expect(workflow).toContain('ref=status');
    expect(workflow).toContain("cron: '30 5 * * *'");
    expect(workflow).toContain('workflow_dispatch');
    expect(workflow).toContain('group: skill-staleness');
    expect(workflow).toContain('skill-sources.json');
    expect(workflow).toContain('auto-reattach:');
    expect(workflow).toContain('pull-requests: write');
    expect(workflow).toContain('contents: write');
    expect(workflow).toContain("github.event_name == 'schedule' || github.event_name == 'workflow_dispatch'");
    expect(workflow).toContain('npx tsx src/autoReattach.ts');
    expect(workflow).not.toMatch(/auto-reattach:[\s\S]*push:/);
    expect(workflow).toContain("branches:");
    expect(workflow).toMatch(/push:[\s\S]*skills\/\*\*/);
    const script = readFileSync('scripts/staleness.ts', 'utf8');
    expect(script).toContain('prev-staleness.json');
    expect(script).toContain('localSkillsDir');
  });
});
