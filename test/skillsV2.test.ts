import { cpSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { startApp, type App } from '../src/app.js';
import { daysBehind, statusFor } from '../src/skillsV2.js';
import { utcDay } from '../src/usage.js';
import { FIXTURE_CATALOG, FIXTURE_SKILLS, raw } from './helpers.js';
import { cfg } from './helpers.js';

const sha = (ch: string) => ch.repeat(40);
const apps: App[] = [];
afterEach(async () => { while (apps.length) await apps.pop()?.close(); });

const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });

function stalenessFetch(report: unknown | null): typeof fetch {
  return async (input) => {
    const url = String(input);
    if (url.includes('/contents/staleness.json')) {
      if (report === null) return json({ message: 'missing' }, 404);
      return json({ encoding: 'base64', content: Buffer.from(JSON.stringify(report)).toString('base64') });
    }
    return json({ message: 'unexpected' }, 500);
  };
}

async function boot(opts: { sources?: Record<string, unknown>; report?: unknown | null; usageLoads?: number } = {}): Promise<App> {
  const dir = mkdtempSync(join(tmpdir(), 'skills-v2-'));
  const catalogFile = join(dir, 'catalog.yaml');
  cpSync(FIXTURE_CATALOG, catalogFile);
  if (opts.sources) writeFileSync(join(dir, 'skill-sources.json'), JSON.stringify(opts.sources));
  const usageDataDir = mkdtempSync(join(tmpdir(), 'skills-v2-usage-'));
  if (opts.usageLoads) {
    writeFileSync(join(usageDataDir, `${utcDay()}.json`), JSON.stringify({
      date: utcDay(),
      skills: { alpha: { loads: { cursor: opts.usageLoads }, files: {} } },
    }));
  }
  const app = await startApp(cfg({ catalogFile, skillsDir: FIXTURE_SKILLS, usageDataDir, githubRepo: 'o/r' }), () => {}, { fetch: stalenessFetch(opts.report === undefined ? null : opts.report) });
  apps.push(app);
  return app;
}

const sources = {
  alpha: { repo: 'o/r', path: 'skills/a', ref: 'main', sha: sha('a'), importedAt: '2026-01-01T00:00:00.000Z' },
  bulky: { repo: 'o/r', path: 'skills/b', ref: 'main', sha: sha('b'), importedAt: '2026-02-01T00:00:00.000Z' },
  nested: { repo: 'o/r', path: 'gone', ref: 'main', sha: sha('c'), importedAt: '2026-03-01T00:00:00.000Z' },
  crlf: { repo: 'o/r', path: 'skills/c', ref: 'main', sha: sha('d'), importedAt: '2026-04-01T00:00:00.000Z' },
};

describe('v2 status helpers', () => {
  it('maps the four statuses and computes whole days behind', () => {
    expect(statusFor(undefined, undefined)).toBe('local_only');
    expect(statusFor(sources.alpha, { pinnedSha: sha('a'), error: 'gone' })).toBe('source_gone');
    expect(statusFor(sources.alpha, { pinnedSha: sha('a'), stale: true })).toBe('update_available');
    expect(statusFor(sources.alpha, { pinnedSha: sha('a'), stale: false })).toBe('up_to_date');
    expect(statusFor(sources.alpha, undefined)).toBe('up_to_date');
    expect(statusFor({ ...sources.alpha, sha: sha('e') }, { pinnedSha: sha('a'), upstreamSha: sha('e'), stale: true, filesChanged: 2, additions: 9, deletions: 9 })).toBe('up_to_date');
    expect(statusFor({ ...sources.alpha, sha: sha('f') }, { pinnedSha: sha('a'), upstreamSha: sha('e'), stale: true })).toBe('update_available');
    expect(statusFor(sources.alpha, { pinnedSha: sha('a'), upstreamSha: sha('a'), stale: true, additions: 9, deletions: 9 })).toBe('up_to_date');
    expect(daysBehind('2026-12-11T17:00:00.000Z', new Date('2026-12-21T17:00:00.000Z'))).toBe(10);
    expect(daysBehind('2026-12-22T00:00:00.000Z', new Date('2026-12-21T00:00:00.000Z'))).toBe(0);
  });
});

describe('GET /api/v2/skills', () => {
  it('returns the four-state model, daysBehind, and real loads30d', async () => {
    const pinnedAt = new Date(Date.now() - 5 * 86_400_000).toISOString();
    const app = await boot({
      sources,
      usageLoads: 7,
      report: {
        generatedAt: '2026-12-20T05:30:00.000Z',
        skills: {
          alpha: { pinnedSha: sha('a'), upstreamSha: sha('e'), stale: true, behind: 3, lastChangedAt: '2026-12-19T00:00:00Z', pinnedAt, summary: '1 commit touched 1 file (+2 / -1 lines): Update alpha.', filesChanged: 1, additions: 2, deletions: 1 },
          bulky: { pinnedSha: sha('b'), upstreamSha: sha('e'), stale: false, behind: 0, lastChangedAt: '2026-12-01T00:00:00Z' },
          nested: { pinnedSha: sha('c'), error: 'Upstream path missing.', goneReason: 'path_moved', goneDetail: 'Moved to skills/nested in o/r', suggestedRepo: 'o/r', suggestedPath: 'skills/nested', reattachCandidates: [{ repo: 'o/r', path: 'skills/nested', ref: 'main', score: 0.91, confidence: 'high', matchReason: 'same_repo_moved', sameRepo: true, sameOwner: true }], candidatesCheckedAt: '2026-12-20T05:30:00.000Z' },
          crlf: { pinnedSha: sha('d'), upstreamSha: sha('e'), stale: false, behind: 0 },
        },
      },
    });
    const result = await raw(app, { method: 'GET', path: '/api/v2/skills', auth: false });
    expect(result.status).toBe(200);
    expect(result.body.generatedAt).toBe('2026-12-20T05:30:00.000Z');
    expect(result.body.stalenessAvailable).toBe(true);
    expect(result.body.categories).toEqual(['engineering', 'product', 'knowledge', 'modes']);
    expect(result.body.usage).toMatchObject({ days: 30, totalLoads: 7, hasData: true });
    const byId = Object.fromEntries(result.body.skills.map((s: { id: string }) => [s.id, s]));
    expect(byId.alpha).toMatchObject({ status: 'update_available', behind: 3, loads30d: 7, folder: 'alpha', source: { repo: 'o/r', sha: sha('a'), pinnedAt } });
    expect(byId.alpha.daysBehind).toBeGreaterThanOrEqual(4);
    expect(byId.alpha.daysBehind).toBeLessThanOrEqual(5);
    expect(byId.alpha.staleness.summary).toContain('touched 1 file');
    expect(byId.alpha.pendingPrs).toEqual([]);
    expect(byId.bulky).toMatchObject({ status: 'up_to_date', daysBehind: null, loads30d: 0 });
    expect(byId.nested).toMatchObject({ status: 'source_gone', behind: null });
    expect(byId.nested.staleness).toMatchObject({ goneReason: 'path_moved', suggestedPath: 'skills/nested', candidatesCheckedAt: '2026-12-20T05:30:00.000Z' });
    expect(byId.nested.staleness.reattachCandidates).toHaveLength(1);
    expect(byId.nested.daysBehind).toBeGreaterThanOrEqual(0);
    expect(byId.nested.source.importedAt).toBe(sources.nested.importedAt);
    expect(byId['kw-plan']).toMatchObject({ status: 'local_only', source: null, staleness: null, daysBehind: null, loads30d: 0 });
    expect(result.body.counts).toMatchObject({ update_available: 1, source_gone: 1, local_only: 3, total: 7 });
    expect(result.body.counts.up_to_date).toBe(2);
    expect(result.body.skills.some((s: { id: string }) => s.id === 'hidden')).toBe(false);
  });

  it('treats a staleness row from an older pin as up to date when the current pin is already upstream', async () => {
    const current = sha('e');
    const app = await boot({
      sources: { ...sources, alpha: { ...sources.alpha, sha: current } },
      report: {
        generatedAt: '2026-12-21T21:20:00.000Z',
        skills: {
          alpha: {
            pinnedSha: sha('a'),
            upstreamSha: current,
            stale: true,
            behind: 4,
            pinnedAt: '2026-12-01T00:00:00.000Z',
            summary: 'old diff',
            filesChanged: 2,
            additions: 9,
            deletions: 9,
            commits: [{ sha: sha('c'), subject: 'Old', author: 'Ada', date: '2026-12-01T00:00:00Z' }],
            skillMdDiff: '@@ -1 +1 @@',
          },
        },
      },
    });
    const body = (await raw(app, { method: 'GET', path: '/api/v2/skills', auth: false })).body;
    const alpha = body.skills.find((s: { id: string }) => s.id === 'alpha');
    expect(alpha.status).toBe('up_to_date');
    expect(alpha.daysBehind).toBeNull();
    expect(alpha.behind).toBeNull();
    expect(alpha.staleness).toEqual({ upstreamSha: current });
    expect(alpha.staleness.additions).toBeUndefined();
    expect(body.counts.update_available).toBe(0);
  });

  it('keeps an update when the pin moved but is still behind, without the old diff', async () => {
    const app = await boot({
      sources: { ...sources, alpha: { ...sources.alpha, sha: sha('f') } },
      report: {
        generatedAt: '2026-12-21T21:20:00.000Z',
        skills: {
          alpha: { pinnedSha: sha('a'), upstreamSha: sha('e'), stale: true, behind: 4, filesChanged: 2, additions: 9, deletions: 9, summary: 'old diff', commits: [{ sha: sha('c'), subject: 'Old', author: 'Ada', date: '2026-12-01T00:00:00Z' }] },
        },
      },
    });
    const body = (await raw(app, { method: 'GET', path: '/api/v2/skills', auth: false })).body;
    const alpha = body.skills.find((s: { id: string }) => s.id === 'alpha');
    expect(alpha.status).toBe('update_available');
    expect(alpha.behind).toBeNull();
    expect(alpha.staleness).toEqual({ upstreamSha: sha('e'), diffPending: true });
    expect(body.counts.update_available).toBe(1);
  });

  it('handles a missing staleness report and old reports without why-care fields', async () => {
    const missing = await boot({ sources, report: null });
    const empty = await raw(missing, { method: 'GET', path: '/api/v2/skills', auth: false });
    expect(empty.body).toMatchObject({ generatedAt: null, stalenessAvailable: false, usage: { days: 30, totalLoads: 0, hasData: false } });
    expect(empty.body.skills.find((s: { id: string }) => s.id === 'alpha')).toMatchObject({ status: 'up_to_date', staleness: null, daysBehind: null, loads30d: 0 });
    expect(empty.body.skills.find((s: { id: string }) => s.id === 'kw-plan')).toMatchObject({ status: 'local_only' });

    const old = await boot({
      sources,
      report: { generatedAt: '2026-12-01T00:00:00.000Z', skills: { alpha: { pinnedSha: sha('a'), upstreamSha: sha('e'), stale: true, behind: 2, lastChangedAt: '2026-11-30T00:00:00Z' } } },
    });
    const body = (await raw(old, { method: 'GET', path: '/api/v2/skills', auth: false })).body;
    const alpha = body.skills.find((s: { id: string }) => s.id === 'alpha');
    expect(alpha.status).toBe('update_available');
    expect(alpha.staleness).toEqual({ upstreamSha: sha('e'), lastChangedAt: '2026-11-30T00:00:00Z' });
    expect(alpha.daysBehind).toBeGreaterThan(0);
    expect(alpha.source.pinnedAt).toBeUndefined();
  });

  it('keeps GET /api/skills and GET /api/skills/:id backwards compatible', async () => {
    const app = await boot({ sources });
    const list = await raw(app, { method: 'GET', path: '/api/skills', auth: false });
    expect(list.body.find((item: { id: string }) => item.id === 'alpha').files).toEqual(['assets/beep.wav', 'assets/dot.png', 'assets/logo.bin', 'assets/mark.woff2', 'references/guide.md', 'scripts/run.sh']);
    const detail = await raw(app, { method: 'GET', path: '/api/skills/alpha', auth: false });
    expect(detail.body.files).toEqual(['assets/beep.wav', 'assets/dot.png', 'assets/logo.bin', 'assets/mark.woff2', 'references/guide.md', 'scripts/run.sh']);
    expect(detail.body.content).toContain('# Alpha');
    expect(detail.body.fileSizes[0]).toMatchObject({ path: 'SKILL.md' });
    expect(detail.body.fileSizes.map((f: { path: string }) => f.path)).toContain('scripts/run.sh');
    expect(detail.body.fileSizes.every((f: { size: number }) => Number.isInteger(f.size) && f.size >= 0)).toBe(true);
  });

  it('exposes automatic reattach metadata on the source', async () => {
    const app = await boot({
      sources: {
        alpha: { ...sources.alpha, autoReattachedAt: '2026-12-21T00:00:00.000Z', autoReattachedReason: 'moved_in_repo' },
      },
      report: null,
    });
    const body = (await raw(app, { method: 'GET', path: '/api/v2/skills', auth: false })).body;
    expect(body.skills.find((s: { id: string }) => s.id === 'alpha').source).toMatchObject({
      autoReattachedAt: '2026-12-21T00:00:00.000Z',
      autoReattachedReason: 'moved_in_repo',
    });
  });
});
