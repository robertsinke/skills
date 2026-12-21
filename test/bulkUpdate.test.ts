import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { App } from '../src/app.js';
import { bulkJobId } from '../src/bulkId.js';
import { resetBulkJobs } from '../src/bulkJob.js';
import { idsFrom } from '../src/manage.js';
import { raw, startFixtureApp } from './helpers.js';

const bulkHref = new URL('../ui/v2/bulk.js', import.meta.url).href;
const { combinedDiffSummary, combinedDiffSummaryText } = await import(bulkHref) as {
  combinedDiffSummary: (skills: unknown[]) => { rows: Array<{ pin: string; delta: string }> };
  combinedDiffSummaryText: (summary: { count: number; filesChanged: number; additions: number; deletions: number; withStats: number }) => string;
};

const oldSha = 'a'.repeat(40), newSha = 'b'.repeat(40), baseSha = 'c'.repeat(40);
const catalog = 'version: 1\nskills:\n  alpha: {category: engineering, tags: [old]}\n  bulky: {category: engineering, tags: [old]}\n  crlf: {category: product, tags: []}\n';
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
const mail = { 'cf-access-authenticated-user-email': 'test@example.com' };
const post = (app: App, path: string, body: unknown, headers: Record<string, string> = mail) => raw(app, { method: 'POST', path, body, headers, auth: false });

function sources(over: Record<string, { sha: string }> = {}) {
  return {
    alpha: { repo: 'o/r', path: 'skills/a', ref: 'main', sha: over.alpha?.sha ?? oldSha, importedAt: '2026-01-01T00:00:00.000Z' },
    bulky: { repo: 'o/r', path: 'skills/b', ref: 'main', sha: over.bulky?.sha ?? oldSha, importedAt: '2026-01-01T00:00:00.000Z' },
    crlf: { repo: 'o/r', path: 'skills/c', ref: 'main', sha: over.crlf?.sha ?? newSha, importedAt: '2026-01-01T00:00:00.000Z' },
  };
}

function fake(opts: { bulkyCurrent?: boolean; existingPr?: boolean; refExists?: boolean; hold?: { promise: Promise<void> } } = {}) {
  const writes: { path: string; method: string; body: any }[] = [];
  const opened: { head: string; number: number; html_url: string }[] = [];
  const stats = { inflight: 0, maxInflight: 0 };
  const recorded = sources(opts.bulkyCurrent ? { bulky: { sha: newSha } } : {});
  const fetcher: typeof fetch = async (input, init) => {
    const url = new URL(String(input)); const path = url.pathname;
    const method = init?.method ?? 'GET';
    if (method === 'POST' || method === 'PATCH') {
      const body = JSON.parse(String(init?.body ?? '{}')); writes.push({ path, method, body });
      if (method === 'POST' && path.endsWith('/pulls')) {
        const pr = { head: body.head as string, number: 9, html_url: 'https://github.com/o/r/pull/9' };
        opened.push(pr);
        return json({ html_url: pr.html_url, number: pr.number });
      }
      if (method === 'POST' && path.endsWith('/git/refs') && opts.refExists) return json({ message: 'Reference already exists' }, 422);
      if (method === 'POST' && path.endsWith('/git/blobs')) {
        stats.inflight += 1;
        stats.maxInflight = Math.max(stats.maxInflight, stats.inflight);
        await new Promise((resolve) => setTimeout(resolve, 15));
        if (opts.hold) await opts.hold.promise;
        stats.inflight -= 1;
      }
      return json({ sha: 'd'.repeat(40) });
    }
    if (method === 'GET' && path.endsWith('/pulls')) {
      if (opts.existingPr) return json([{ html_url: 'https://github.com/o/r/pull/4', number: 4 }]);
      const head = url.searchParams.get('head') ?? '';
      const branch = head.includes(':') ? head.slice(head.indexOf(':') + 1) : head;
      return json(opened.filter((pr) => pr.head === branch).map((pr) => ({ html_url: pr.html_url, number: pr.number })));
    }
    if (url.hostname === 'raw.githubusercontent.com') return new Response(path.includes(oldSha) ? 'old\n' : 'new\n');
    if (path.endsWith('/git/ref/heads/main')) return json({ object: { sha: baseSha } });
    if (path.endsWith(`/git/commits/${baseSha}`)) return json({ tree: { sha: 'e'.repeat(40) } });
    if (path.endsWith('/contents/skill-sources.json')) return json({ encoding: 'base64', content: Buffer.from(JSON.stringify(recorded)).toString('base64') });
    if (/\/contents\/catalog(?:\.ts)?\.yaml$/.test(path)) return json({ encoding: 'base64', content: Buffer.from(catalog).toString('base64') });
    if (path.endsWith('/commits/main') || path.endsWith(`/commits/${newSha}`)) return json({ sha: newSha });
    const file = (folder: string, name: string, sha: string) => ({ path: `${folder}/${name}`, type: 'blob', mode: '100644', size: 10, sha });
    if (path.endsWith(`/git/trees/${oldSha}`)) {
      return json({ tree: [
        file('skills/a', 'SKILL.md', '1'), file('skills/a', 'removed.txt', '2'), file('skills/a', 'same.txt', '3'),
        file('skills/b', 'SKILL.md', '1'), file('skills/b', 'same.txt', '3'),
        file('skills/c', 'SKILL.md', '7'),
      ] });
    }
    if (path.endsWith(`/git/trees/${newSha}`)) {
      return json({ tree: [
        file('skills/a', 'SKILL.md', '4'), file('skills/a', 'added.txt', '5'), file('skills/a', 'same.txt', '3'),
        file('skills/b', 'SKILL.md', opts.bulkyCurrent ? '8' : '4'), file('skills/b', 'same.txt', '3'),
        file('skills/c', 'SKILL.md', '7'),
      ] });
    }
    if (path.endsWith(`/git/trees/${baseSha}`)) {
      return json({ tree: [
        { ...file('skills/a', 'SKILL.md', 'local'), path: 'skills/alpha/SKILL.md' },
        { ...file('skills/a', 'removed.txt', '2'), path: 'skills/alpha/removed.txt' },
        { ...file('skills/a', 'same.txt', '3'), path: 'skills/alpha/same.txt' },
        { ...file('skills/a', 'extra.txt', '6'), path: 'skills/alpha/extra.txt' },
        { ...file('skills/b', 'SKILL.md', opts.bulkyCurrent ? '8' : '1'), path: 'skills/bulky/SKILL.md' },
        { ...file('skills/b', 'same.txt', '3'), path: 'skills/bulky/same.txt' },
        { ...file('skills/c', 'SKILL.md', '7'), path: 'skills/crlf/SKILL.md' },
      ] });
    }
    return json({ message: `unexpected request ${path}` }, 500);
  };
  return { fetcher, writes, stats, opened };
}

async function finish(app: App, started: { status: number; body: any }) {
  expect(started.status).toBe(202);
  const jobId = started.body.jobId as string;
  expect(jobId).toMatch(/^[a-f0-9]{20}$/);
  for (let i = 0; i < 50; i++) {
    const job = await raw(app, { method: 'GET', path: `/api/github/jobs/${jobId}`, auth: false });
    if (job.body.status === 'done' || job.body.status === 'error') return job;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`job ${jobId} did not finish`);
}

describe('bulk update UI formatters', () => {
  it('uses a real arrow, a real minus, empty missing stats, and one summary line', () => {
    const summary = combinedDiffSummary([
      { folder: 'alpha', source: { sha: 'a'.repeat(40) }, staleness: { upstreamSha: 'b'.repeat(40), filesChanged: 2, additions: 6, deletions: 1 } },
      { folder: 'crlf', source: { sha: 'e'.repeat(40) }, staleness: { upstreamSha: 'f'.repeat(40), diffTruncated: true } },
    ]);
    expect(summary.rows[0]?.pin).toBe('aaaaaaa → bbbbbbb');
    expect(summary.rows[0]?.delta).toBe('+6 / −1');
    expect(summary.rows[1]?.delta).toBe('');
    expect(combinedDiffSummaryText({ count: 2, filesChanged: 2, additions: 6, deletions: 1, withStats: 1 })).toBe('2 skills · 2 files changed (+6 / −1)');
    const html = readFileSync(resolve('ui/v2/index.html'), 'utf8');
    const appJs = readFileSync(resolve('ui/v2/app.js'), 'utf8');
    expect(html).not.toContain('select-all-updates-btn');
    expect(appJs).not.toContain('select-all-updates-btn');
    expect(html).toContain('id="bulk-update"');
  });
});

describe('bulk update ids', () => {
  it('deduplicates valid ids and rejects empty or invalid lists', () => {
    expect(idsFrom({ ids: ['alpha', 'alpha', 'bulky'] })).toEqual(['alpha', 'bulky']);
    expect(() => idsFrom({ ids: [] })).toThrow(/1 to 50/);
    expect(() => idsFrom({})).toThrow(/1 to 50/);
    expect(() => idsFrom({ ids: ['../x'] })).toThrow(/Invalid skill id/);
    expect(() => idsFrom({ ids: Array.from({ length: 51 }, (_, i) => `skill${i}`) })).toThrow(/1 to 50/);
  });
});

describe('POST /api/github/updates/bulk/pr', () => {
  let app: App, noToken: App, gh: ReturnType<typeof fake>;
  beforeAll(async () => {
    gh = fake();
    app = await startFixtureApp({ githubToken: 'test' }, { fetch: gh.fetcher });
    noToken = await startFixtureApp({}, { fetch: gh.fetcher });
  });
  afterAll(async () => { await app.close(); await noToken.close(); });
  beforeEach(() => { resetBulkJobs(); gh.writes.length = 0; gh.opened.length = 0; gh.stats.maxInflight = 0; gh.stats.inflight = 0; });

  it('creates one pull request with files for multiple skills and one skill-sources.json', async () => {
    const started = await post(app, '/api/github/updates/bulk/pr', { ids: ['alpha', 'bulky', 'alpha'] });
    expect(started.body.status).toBe('running');
    const result = await finish(app, started);
    expect(result.status).toBe(200);
    expect(result.body.status).toBe('done');
    expect(result.body.number).toBe(9);
    expect(result.body.branch).toMatch(/^skills-ui\/bulk-[a-f0-9]{16}$/);
    expect(result.body.updated).toEqual(['alpha', 'bulky']);
    expect(result.body.skipped).toEqual([]);
    expect(gh.stats.maxInflight).toBeGreaterThan(1);
    const trees = gh.writes.filter(w => w.path.endsWith('/git/trees'));
    const pulls = gh.writes.filter(w => w.path.endsWith('/pulls'));
    const commits = gh.writes.filter(w => w.path.endsWith('/git/commits'));
    expect(trees).toHaveLength(1);
    expect(commits).toHaveLength(1);
    expect(pulls).toHaveLength(1);
    const tree = trees[0]!.body.tree;
    expect(tree).toContainEqual(expect.objectContaining({ path: 'skills/alpha/SKILL.md', sha: expect.any(String) }));
    expect(tree).toContainEqual(expect.objectContaining({ path: 'skills/alpha/added.txt', sha: expect.any(String) }));
    expect(tree).toContainEqual(expect.objectContaining({ path: 'skills/alpha/removed.txt', sha: null }));
    expect(tree).toContainEqual(expect.objectContaining({ path: 'skills/bulky/SKILL.md', sha: expect.any(String) }));
    const sourcesFiles = tree.filter((entry: { path: string }) => entry.path === 'skill-sources.json');
    expect(sourcesFiles).toHaveLength(1);
    const next = JSON.parse(sourcesFiles[0].content);
    expect(next.alpha.sha).toBe(newSha);
    expect(next.bulky.sha).toBe(newSha);
    expect(next.alpha.importedAt).not.toBe('2026-01-01T00:00:00.000Z');
    expect(trees[0]!.body.base_tree).toBe('e'.repeat(40));
    expect(commits[0]!.body.parents).toEqual([baseSha]);
    expect(commits[0]!.body.tree).toBe('d'.repeat(40));
    expect(gh.writes.filter(w => w.path.endsWith('/git/refs'))[0]!.body.ref).toBe(`refs/heads/${result.body.branch}`);
    expect(pulls[0]!.body.head).toBe(result.body.branch);
    expect(pulls[0]!.body.title).toBe('Update 2 skills');
    expect(pulls[0]!.body.body).toContain('| alpha |');
    expect(pulls[0]!.body.body).toContain('| bulky |');
    expect(pulls[0]!.body.body).toContain(`${oldSha.slice(0, 7)} -> ${newSha.slice(0, 7)}`);
    expect(pulls[0]!.body.body).toContain('added added.txt');
  });

  it('skips skills that are already up to date and still updates the rest', async () => {
    const current = fake({ bulkyCurrent: true });
    const isolated = await startFixtureApp({ githubToken: 'test' }, { fetch: current.fetcher });
    try {
      const result = await finish(isolated, await post(isolated, '/api/github/updates/bulk/pr', { ids: ['alpha', 'bulky'] }));
      expect(result.status).toBe(200);
      expect(result.body.updated).toEqual(['alpha']);
      expect(result.body.skipped).toEqual(['bulky']);
      expect(current.writes.filter(w => w.path.endsWith('/pulls'))).toHaveLength(1);
      expect(current.writes.find(w => w.path.endsWith('/pulls'))!.body.title).toBe('Update skill: alpha');
      const tree = current.writes.find(w => w.path.endsWith('/git/trees'))!.body.tree;
      expect(tree.some((entry: { path: string }) => entry.path.startsWith('skills/bulky/'))).toBe(false);
      expect(JSON.parse(tree.find((entry: { path: string }) => entry.path === 'skill-sources.json').content).bulky.sha).toBe(newSha);
    } finally {
      await isolated.close();
    }
  });

  it('fails cleanly when every selected skill is already up to date', async () => {
    const current = fake({ bulkyCurrent: true });
    const isolated = await startFixtureApp({ githubToken: 'test' }, { fetch: current.fetcher });
    try {
      const result = await finish(isolated, await post(isolated, '/api/github/updates/bulk/pr', { ids: ['bulky', 'crlf'] }));
      expect(result.body.status).toBe('error');
      expect(result.body.message).toMatch(/Already up to date/);
      expect(current.writes.filter(w => w.path.endsWith('/pulls'))).toHaveLength(0);
    } finally {
      await isolated.close();
    }
  });

  it('rejects empty and invalid ids', async () => {
    expect((await post(app, '/api/github/updates/bulk/pr', { ids: [] })).status).toBe(400);
    expect((await post(app, '/api/github/updates/bulk/pr', { ids: ['../x'] })).status).toBe(400);
    expect((await post(app, '/api/github/updates/bulk/pr', { id: 'alpha' })).status).toBe(400);
    const missing = await finish(app, await post(app, '/api/github/updates/bulk/pr', { ids: ['nested'] }));
    expect(missing.body.status).toBe('error');
    expect(missing.body.message).toMatch(/absent/);
  });

  it('keeps single-skill POST /api/github/updates/pr working', async () => {
    gh.writes.length = 0;
    const result = await post(app, '/api/github/updates/pr', { id: 'alpha', toSha: newSha });
    expect(result.status).toBe(200);
    expect(gh.writes.filter(w => w.path.endsWith('/pulls'))).toHaveLength(1);
    expect(gh.writes.find(w => w.path.endsWith('/pulls'))!.body.title).toBe('Update skill: alpha');
    const tree = gh.writes.find(w => w.path.endsWith('/git/trees'))!.body.tree;
    expect(JSON.parse(tree.find((entry: { path: string }) => entry.path === 'skill-sources.json').content).alpha.sha).toBe(newSha);
  });

  it('enforces the same write guards as other GitHub PR routes', async () => {
    const body = { ids: ['alpha'] };
    expect((await post(app, '/api/github/updates/bulk/pr', body, {})).status).toBe(401);
    expect((await post(noToken, '/api/github/updates/bulk/pr', body)).status).toBe(503);
    expect((await post(app, '/api/github/updates/bulk/pr', body, { ...mail, 'content-type': 'text/plain' })).status).toBe(415);
    expect((await post(app, '/api/github/updates/bulk/pr', body, { ...mail, 'sec-fetch-site': 'cross-site' })).status).toBe(403);
    expect((await post(app, '/api/github/updates/bulk/pr', body, { ...mail, origin: 'https://evil.example' })).status).toBe(403);
  });

  it('returns an open pull request for the same branch instead of opening a duplicate', async () => {
    const first = await finish(app, await post(app, '/api/github/updates/bulk/pr', { ids: ['alpha', 'bulky'] }));
    expect(first.body.number).toBe(9);
    const commits = () => gh.writes.filter(w => w.path.endsWith('/git/commits')).length;
    const pulls = () => gh.writes.filter(w => w.path.endsWith('/pulls') && w.method === 'POST').length;
    expect(commits()).toBe(1);
    expect(pulls()).toBe(1);
    resetBulkJobs();
    const again = await finish(app, await post(app, '/api/github/updates/bulk/pr', { ids: ['bulky', 'alpha'] }));
    expect(again.body.number).toBe(9);
    expect(again.body.url).toBe(first.body.url);
    expect(again.body.branch).toBe(first.body.branch);
    expect(commits()).toBe(1);
    expect(pulls()).toBe(1);
  });

  it('joins an in-flight job for the same skills', async () => {
    const hold = { promise: Promise.resolve() };
    let release = () => {};
    hold.promise = new Promise<void>((resolve) => { release = resolve; });
    const held = fake({ hold });
    const isolated = await startFixtureApp({ githubToken: 'test' }, { fetch: held.fetcher });
    try {
      const first = await post(isolated, '/api/github/updates/bulk/pr', { ids: ['alpha'] });
      const second = await post(isolated, '/api/github/updates/bulk/pr', { ids: ['alpha'] });
      expect(second.body.jobId).toBe(first.body.jobId);
      expect(held.writes.filter(w => w.path.endsWith('/pulls'))).toHaveLength(0);
      release();
      const done = await finish(isolated, first);
      expect(done.body.number).toBe(9);
      expect(held.writes.filter(w => w.path.endsWith('/git/commits'))).toHaveLength(1);
      expect(held.writes.filter(w => w.path.endsWith('/pulls'))).toHaveLength(1);
    } finally {
      release();
      await isolated.close();
    }
  });

  it('reuses a branch that already exists and still opens only one pull request', async () => {
    const current = fake({ refExists: true });
    const isolated = await startFixtureApp({ githubToken: 'test' }, { fetch: current.fetcher });
    try {
      const result = await finish(isolated, await post(isolated, '/api/github/updates/bulk/pr', { ids: ['alpha'] }));
      expect(result.body.number).toBe(9);
      expect(current.writes.filter(w => w.method === 'PATCH' && w.path.includes('/git/refs/heads/'))).toHaveLength(1);
      expect(current.writes.filter(w => w.path.endsWith('/pulls'))).toHaveLength(1);
      expect(current.writes.filter(w => w.path.endsWith('/git/commits'))).toHaveLength(1);
    } finally {
      await isolated.close();
    }
  });

  it('returns an already open pull request without uploading blobs', async () => {
    const current = fake({ existingPr: true });
    const isolated = await startFixtureApp({ githubToken: 'test' }, { fetch: current.fetcher });
    try {
      const result = await finish(isolated, await post(isolated, '/api/github/updates/bulk/pr', { ids: ['alpha', 'bulky'] }));
      expect(result.body.number).toBe(4);
      expect(result.body.url).toBe('https://github.com/o/r/pull/4');
      expect(current.writes.filter(w => w.path.endsWith('/git/blobs'))).toHaveLength(0);
      expect(current.writes.filter(w => w.path.endsWith('/git/commits'))).toHaveLength(0);
      expect(current.writes.filter(w => w.path.endsWith('/pulls'))).toHaveLength(0);
    } finally {
      await isolated.close();
    }
  });
});

describe('bulk update client', () => {
  const bulkHref = new URL('../ui/v2/bulk.js', import.meta.url).href;

  it('excludes a same-sha row from bulk updates and drops stale diff stats', async () => {
    const { actionableUpdates, guardSkill, pinsMatch, combinedDiffSummary } = await import(bulkHref) as {
      actionableUpdates: (skills: unknown[]) => { id: string; status: string; staleness?: { additions?: number; diffPending?: boolean } }[];
      guardSkill: (skill: unknown) => { status: string; staleness?: { additions?: number; upstreamSha?: string; diffPending?: boolean } };
      pinsMatch: (from: string, to: string) => boolean;
      combinedDiffSummary: (skills: unknown[]) => { count: number; additions: number; rows: { pin: string; delta: string }[] };
    };
    const current = `${'033b13e'}${'3'.repeat(33)}`;
    expect(pinsMatch(current, current)).toBe(true);
    expect(pinsMatch('033b13e', current)).toBe(true);
    expect(pinsMatch(current, 'e'.repeat(40))).toBe(false);
    const same = {
      id: 'ce-code-review',
      folder: 'ce-code-review',
      status: 'update_available',
      source: { sha: current },
      staleness: { upstreamSha: current, filesChanged: 2, additions: 9, deletions: 9, summary: 'old' },
    };
    const behind = {
      id: 'ce-plan',
      folder: 'ce-plan',
      status: 'update_available',
      source: { sha: 'f'.repeat(40) },
      staleness: { upstreamSha: 'e'.repeat(40), diffPending: true, filesChanged: 2, additions: 9, deletions: 9 },
    };
    expect(guardSkill(same)).toMatchObject({ status: 'up_to_date', daysBehind: null, staleness: { upstreamSha: current } });
    expect(guardSkill(same).staleness?.additions).toBeUndefined();
    const updates = actionableUpdates([same, behind]);
    expect(updates.map((skill) => skill.id)).toEqual(['ce-plan']);
    expect(updates[0]?.staleness?.additions).toBeUndefined();
    expect(updates[0]?.staleness?.diffPending).toBe(true);
    const summary = combinedDiffSummary(updates);
    expect(summary.count).toBe(1);
    expect(summary.additions).toBe(0);
    expect(summary.rows[0]?.delta).toBe('');
    expect(summary.rows[0]?.pin.startsWith('fffffff')).toBe(true);
    expect(summary.rows[0]?.pin.endsWith('eeeeeee')).toBe(true);
  });

  it('uses the same job id as the server', async () => {
    const { bulkJobId: clientJobId } = await import(bulkHref) as { bulkJobId: (ids: string[]) => Promise<string> };
    expect(await clientJobId(['bulky', 'alpha', 'alpha'])).toBe(bulkJobId(['alpha', 'bulky']));
  });

  it('shows an error state for a failed job and a timeout, and recovers a pull request after timeout', async () => {
    const { runBulkUpdate, bulkFailureState } = await import(bulkHref) as {
      runBulkUpdate: (ids: string[], options: Record<string, unknown>) => Promise<{ url: string; number: number }>;
      bulkFailureState: (error: { code?: string; message?: string }) => { status: string; retry: boolean; prefix: string; message: string };
    };
    const sleep = async () => {};
    const failed = await import(bulkHref).then(() => runBulkUpdate(['alpha'], {
      sleep,
      timeoutMs: 50,
      intervalMs: 0,
      maxPolls: 1,
      fetchImpl: async (path: string) => new Response(JSON.stringify(String(path).includes('/jobs/') ? { status: 'error', message: 'Already up to date: alpha.' } : { jobId: 'x', status: 'running' }), { status: 200, headers: { 'content-type': 'application/json' } }),
    })).catch((error: { message?: string; code?: string }) => error);
    expect(failed).toMatchObject({ message: 'Already up to date: alpha.', code: 'error' });
    expect(bulkFailureState(failed as { message: string })).toMatchObject({ status: 'error', retry: true, prefix: 'Already up to date: alpha. · ' });

    const timedOut = await runBulkUpdate(['alpha'], {
      sleep,
      timeoutMs: 20,
      intervalMs: 0,
      maxPolls: 2,
      fetchImpl: async (path: string, init?: RequestInit) => {
        if (String(path).includes('/updates/bulk/pr')) {
          return await new Promise((_resolve, reject) => {
            const timer = setTimeout(() => reject(new Error('late')), 1000);
            init?.signal?.addEventListener('abort', () => { clearTimeout(timer); reject(Object.assign(new Error('aborted'), { name: 'AbortError' })); });
          });
        }
        return new Response(JSON.stringify({ status: 'running' }), { status: 200, headers: { 'content-type': 'application/json' } });
      },
    }).catch((error: { code?: string; message?: string }) => error);
    expect(timedOut).toMatchObject({ code: 'timeout' });
    expect(bulkFailureState(timedOut as { code: string })).toMatchObject({ status: 'error', retry: true, message: 'Timed out opening the pull request', prefix: 'Timed out opening the pull request · ' });

    const recovered = await runBulkUpdate(['alpha'], {
      sleep,
      timeoutMs: 20,
      intervalMs: 0,
      maxPolls: 1,
      fetchImpl: async (path: string, init?: RequestInit) => {
        if (String(path).includes('/updates/bulk/pr')) {
          return await new Promise((_resolve, reject) => {
            const timer = setTimeout(() => reject(new Error('late')), 1000);
            init?.signal?.addEventListener('abort', () => { clearTimeout(timer); reject(Object.assign(new Error('aborted'), { name: 'AbortError' })); });
          });
        }
        if (String(path).includes('lookup=1')) {
          return new Response(JSON.stringify({ status: 'done', url: 'https://github.com/o/r/pull/9', number: 9, branch: 'skills-ui/bulk-abc' }), { status: 200, headers: { 'content-type': 'application/json' } });
        }
        return new Response(JSON.stringify({ status: 'running', branch: 'skills-ui/bulk-abc' }), { status: 200, headers: { 'content-type': 'application/json' } });
      },
    });
    expect(recovered).toMatchObject({ number: 9, url: 'https://github.com/o/r/pull/9' });
  });
});
