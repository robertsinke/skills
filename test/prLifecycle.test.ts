import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { App } from '../src/app.js';
import { autoReattachTarget, runAutoReattach, selectAutoReattach } from '../src/autoReattach.js';
import { bulkReattachBranchName, bulkReattachJobId } from '../src/bulkId.js';
import { resetBulkJobs } from '../src/bulkJob.js';
import { GitHub } from '../src/github.js';
import {
  POLL_IDLE_CACHE_MS,
  POLL_PENDING_MS,
  POLL_SETTLED_MS,
  SSE_HEARTBEAT_MS,
  checksFromGitHub,
  classifyPrKind,
  heartbeatFrame,
  pollingIntervalMs,
  resetPrTracker,
  skillIdsFromChange,
} from '../src/prTracker.js';
import type { StalenessReport } from '../src/staleness.js';
import { raw, startFixtureApp } from './helpers.js';

const oldSha = 'a'.repeat(40);
const newSha = 'b'.repeat(40);
const baseSha = 'c'.repeat(40);
const headSha = 'd'.repeat(40);
const mergeSha = 'e'.repeat(40);
const catalog = 'version: 1\nskills:\n  alpha: {category: engineering, tags: [old]}\n  bulky: {category: engineering, tags: [old]}\n';
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
const mail = { 'cf-access-authenticated-user-email': 'test@example.com' };
const post = (app: App, path: string, body: unknown, headers: Record<string, string> = mail) => raw(app, { method: 'POST', path, body, headers, auth: false });

const recorded = {
  alpha: { repo: 'o/r', path: 'skills/a', ref: 'main', sha: oldSha, importedAt: '2026-01-01T00:00:00.000Z' },
  bulky: { repo: 'o/r', path: 'skills/b', ref: 'main', sha: oldSha, importedAt: '2026-01-01T00:00:00.000Z' },
};

function reattachFake(opts: { existingPr?: boolean; refExists?: boolean; hold?: { promise: Promise<void> }; autoMerge?: 'off' } = {}) {
  const writes: { path: string; method: string; body: any }[] = [];
  const opened: { head: string; number: number; html_url: string; body: string }[] = [];
  const fetcher: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const path = url.pathname;
    const method = init?.method ?? 'GET';
    if (method !== 'GET') {
      const body = JSON.parse(String(init?.body ?? '{}'));
      writes.push({ path, method, body });
      if (method === 'POST' && path.endsWith('/pulls')) {
        const pr = { head: body.head as string, number: 9, html_url: 'https://github.com/o/r/pull/9', body: body.body as string };
        opened.push(pr);
        return json({ html_url: pr.html_url, number: pr.number, node_id: 'PR_NODE' });
      }
      if (method === 'POST' && path.endsWith('/git/refs') && opts.refExists) return json({ message: 'Reference already exists' }, 422);
      if (method === 'POST' && path.endsWith('/git/blobs') && opts.hold) await opts.hold.promise;
      if (path.endsWith('/graphql')) {
        if (opts.autoMerge === 'off') return json({ data: null, errors: [{ message: 'Pull request Auto merge is not allowed for this repository' }] });
        return json({ data: { enablePullRequestAutoMerge: { clientMutationId: '1' } } });
      }
      return json({ sha: 'f'.repeat(40) });
    }
    if (path.endsWith('/pulls')) {
      if (opts.existingPr) return json([{ html_url: 'https://github.com/o/r/pull/4', number: 4, body: '', head: { ref: 'skills-ui/bulk-reattach-existing', sha: newSha } }]);
      const head = url.searchParams.get('head') ?? '';
      const branch = head.includes(':') ? head.slice(head.indexOf(':') + 1) : '';
      const rows = opened.filter((pr) => !branch || pr.head === branch).map((pr) => ({ html_url: pr.html_url, number: pr.number, body: pr.body, head: { ref: pr.head, sha: newSha }, title: 'Reattach 1 skill', state: 'open' }));
      return json(rows);
    }
    if (/\/pulls\/\d+$/.test(path)) return json({ node_id: 'PR_NODE', number: 9, html_url: 'https://github.com/o/r/pull/9', state: 'open', title: 'Reattach 1 skill' });
    if (url.hostname === 'raw.githubusercontent.com') return new Response('skill\n');
    if (path.endsWith('/git/ref/heads/main')) return json({ object: { sha: baseSha } });
    if (path.endsWith(`/git/commits/${baseSha}`)) return json({ tree: { sha: 'e'.repeat(40) } });
    if (path.endsWith('/contents/skill-sources.json')) return json({ encoding: 'base64', content: Buffer.from(JSON.stringify(recorded)).toString('base64') });
    if (path.endsWith('/contents/catalog.ts.yaml')) return json({ encoding: 'base64', content: Buffer.from(catalog).toString('base64') });
    if (path.endsWith('/commits/main')) return json({ sha: newSha });
    if (/\/repos\/o\/r$/.test(path)) return json({ full_name: 'o/r', default_branch: 'main' });
    const file = (folder: string, name: string, sha: string) => ({ path: `${folder}/${name}`, type: 'blob', mode: '100644', size: 8, sha });
    if (path.endsWith(`/git/trees/${newSha}`)) return json({ tree: [file('skills/moved', 'SKILL.md', '4'), file('skills/moved', 'notes.md', '5')] });
    if (path.endsWith(`/git/trees/${baseSha}`)) {
      return json({ tree: [
        { path: 'skills/alpha/SKILL.md', type: 'blob', mode: '100644', size: 8, sha: 'local' },
        { path: 'skills/alpha/old.txt', type: 'blob', mode: '100644', size: 8, sha: '2' },
        { path: 'skills/bulky/SKILL.md', type: 'blob', mode: '100644', size: 8, sha: 'local' },
      ] });
    }
    return json({ message: `unexpected ${method} ${path}` }, 500);
  };
  return { fetcher, writes, opened };
}

async function finish(app: App, started: { status: number; body: any }) {
  expect(started.status).toBe(202);
  const jobId = started.body.jobId as string;
  for (let i = 0; i < 50; i++) {
    const job = await raw(app, { method: 'GET', path: `/api/github/jobs/${jobId}`, auth: false });
    if (job.body.status === 'done' || job.body.status === 'error') return job;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`job ${started.body.jobId} did not finish`);
}

const items = [
  { id: 'alpha', repo: 'o/r', path: 'skills/moved', ref: 'main', confidence: 'high', matchReason: 'same_repo_moved' },
  { id: 'bulky', repo: 'o/r', path: 'skills/moved', ref: 'main' },
];

describe('auto reattach qualification', () => {
  const moved = { repo: 'o/r', path: 'skills/moved', ref: 'main', score: 0.9, confidence: 'high' as const, matchReason: 'same_repo_moved', sameRepo: true, sameOwner: true };
  it('accepts a high-confidence same-repo move, same-name match, or git rename and rejects the rest', () => {
    expect(autoReattachTarget('o/r', { goneReason: 'path_moved', reattachCandidates: [moved] })?.path).toBe('skills/moved');
    expect(autoReattachTarget('o/r', { goneReason: 'path_moved', reattachCandidates: [{ ...moved, matchReason: 'same_repo_same_name' }] })).toMatchObject({ matchReason: 'same_repo_same_name' });
    expect(autoReattachTarget('o/r', { goneReason: 'path_moved', reattachCandidates: [{ ...moved, matchReason: 'same_repo_renamed' }] })).toBeTruthy();
    expect(autoReattachTarget('o/r', { goneReason: 'path_moved', reattachCandidates: [{ ...moved, matchReason: 'git_swap' }] })).toBeTruthy();
    expect(autoReattachTarget('Old/R', { goneReason: 'path_moved', reattachCandidates: [{ ...moved, repo: 'old/renamed', sameRepo: false, matchReason: 'repo_renamed' }] })?.repo).toBe('old/renamed');
    expect(autoReattachTarget('o/r', { goneReason: 'path_removed', reattachCandidates: [moved] })).toBeUndefined();
    expect(autoReattachTarget('o/r', { goneReason: 'path_moved', reattachCandidates: [{ ...moved, confidence: 'medium' }] })).toBeUndefined();
    expect(autoReattachTarget('o/r', { goneReason: 'path_moved', reattachCandidates: [{ ...moved, confidence: 'low' }] })).toBeUndefined();
    expect(autoReattachTarget('o/r', { goneReason: 'path_moved', reattachCandidates: [{ ...moved, sameOwner: false, repo: 'other/r' }] })).toBeUndefined();
    expect(autoReattachTarget('o/r', { goneReason: 'path_moved', reattachCandidates: [{ ...moved, sameRepo: false, repo: 'other/r', matchReason: 'same_repo_moved' }] })).toBeUndefined();
    expect(autoReattachTarget('o/r', { goneReason: 'path_moved', reattachCandidates: [{ ...moved, matchReason: 'same_repo_similar_name' }] })).toBeUndefined();
    expect(autoReattachTarget('o/r', { goneReason: 'path_moved', reattachCandidates: [{ ...moved, confidence: 'medium' }, { ...moved, confidence: 'high' }] })).toBeUndefined();
  });

  it('selects only qualifying skills, in id order', () => {
    const report = {
      generatedAt: '2026-12-21T00:00:00.000Z',
      skills: {
        bulky: { pinnedSha: oldSha, goneReason: 'path_moved' as const, reattachCandidates: [moved] },
        alpha: { pinnedSha: oldSha, goneReason: 'path_removed' as const, reattachCandidates: [moved] },
        nested: { pinnedSha: oldSha, goneReason: 'path_moved' as const, reattachCandidates: [{ ...moved, confidence: 'low' as const }] },
      },
    };
    expect(selectAutoReattach({ bulky: recorded.bulky, alpha: recorded.alpha, nested: recorded.alpha }, report).map((pick) => pick.id)).toEqual(['bulky']);
  });
});

describe('POST /api/github/reattach/bulk/pr', () => {
  let app: App;
  let gh: ReturnType<typeof reattachFake>;
  beforeAll(async () => {
    gh = reattachFake();
    app = await startFixtureApp({ githubToken: 'test', githubRepo: 'o/r' }, { fetch: gh.fetcher });
  });
  afterAll(async () => { await app.close(); });
  beforeEach(() => { resetBulkJobs(); gh.writes.length = 0; gh.opened.length = 0; });

  it('writes one commit that updates skill files and skill-sources.json', async () => {
    const started = await post(app, '/api/github/reattach/bulk/pr', { items: [items[1], items[0], items[0]] });
    expect(started.body.jobId).toBe(bulkReattachJobId([items[0]!, items[1]!]));
    const result = await finish(app, started);
    expect(result.body.status).toBe('done');
    expect(result.body.branch).toBe(bulkReattachBranchName([items[0]!, items[1]!]));
    expect(result.body.branch).toMatch(/^skills-ui\/bulk-reattach-[a-f0-9]{16}$/);
    expect(result.body.updated).toEqual(['bulky', 'alpha']);
    const trees = gh.writes.filter((write) => write.path.endsWith('/git/trees'));
    const commits = gh.writes.filter((write) => write.path.endsWith('/git/commits'));
    const pulls = gh.writes.filter((write) => write.path.endsWith('/pulls') && write.method === 'POST');
    expect(trees).toHaveLength(1);
    expect(commits).toHaveLength(1);
    expect(pulls).toHaveLength(1);
    const tree = trees[0]!.body.tree;
    expect(tree).toContainEqual(expect.objectContaining({ path: 'skills/alpha/SKILL.md' }));
    expect(tree).toContainEqual(expect.objectContaining({ path: 'skills/alpha/notes.md' }));
    expect(tree).toContainEqual(expect.objectContaining({ path: 'skills/alpha/old.txt', sha: null }));
    expect(tree.filter((entry: { path: string }) => entry.path === 'skill-sources.json')).toHaveLength(1);
    const sources = JSON.parse(tree.find((entry: { path: string }) => entry.path === 'skill-sources.json').content);
    expect(sources.alpha).toMatchObject({ repo: 'o/r', path: 'skills/moved', ref: 'main', sha: newSha });
    expect(sources.alpha.importedAt).not.toBe(recorded.alpha.importedAt);
    expect(sources.alpha.autoReattachedAt).toBeUndefined();
    expect(pulls[0]!.body.title).toBe('Reattach 2 skills');
    expect(pulls[0]!.body.body).toContain('o/r/skills/a (main) -> o/r/skills/moved (main)');
    expect(pulls[0]!.body.body).toContain('"kind":"bulk_reattach"');
    expect(pulls[0]!.body.body).toContain('"skillIds":["alpha","bulky"]');
    expect(pulls[0]!.body.body).not.toMatch(/\u2014/);
    expect(commits[0]!.body.parents).toEqual([baseSha]);
  });

  it('returns an open pull request for the same branch instead of uploading again', async () => {
    const first = await finish(app, await post(app, '/api/github/reattach/bulk/pr', { items: [items[0]!] }));
    const commits = () => gh.writes.filter((write) => write.path.endsWith('/git/commits')).length;
    expect(commits()).toBe(1);
    resetBulkJobs();
    const again = await finish(app, await post(app, '/api/github/reattach/bulk/pr', { items: [items[0]!] }));
    expect(again.body.number).toBe(first.body.number);
    expect(again.body.branch).toBe(first.body.branch);
    expect(commits()).toBe(1);
    expect(gh.writes.filter((write) => write.path.endsWith('/pulls') && write.method === 'POST')).toHaveLength(1);
  });

  it('joins an in-flight job', async () => {
    const hold = { promise: Promise.resolve() };
    let release = () => {};
    hold.promise = new Promise<void>((resolve) => { release = resolve; });
    const held = reattachFake({ hold });
    const isolated = await startFixtureApp({ githubToken: 'test', githubRepo: 'o/r' }, { fetch: held.fetcher });
    try {
      const first = await post(isolated, '/api/github/reattach/bulk/pr', { items: [items[0]!] });
      const second = await post(isolated, '/api/github/reattach/bulk/pr', { items: [items[0]!] });
      expect(second.body.jobId).toBe(first.body.jobId);
      expect(second.body.status).toBe('running');
      release();
      const done = await finish(isolated, first);
      expect(done.body.number).toBe(9);
      expect(held.writes.filter((write) => write.path.endsWith('/git/commits'))).toHaveLength(1);
    } finally {
      release();
      await isolated.close();
    }
  });

  it('returns an already open pull request without uploading blobs', async () => {
    const current = reattachFake({ existingPr: true });
    const isolated = await startFixtureApp({ githubToken: 'test', githubRepo: 'o/r' }, { fetch: current.fetcher });
    try {
      const result = await finish(isolated, await post(isolated, '/api/github/reattach/bulk/pr', { items }));
      expect(result.body.number).toBe(4);
      expect(current.writes.filter((write) => write.path.endsWith('/git/blobs'))).toHaveLength(0);
      expect(current.writes.filter((write) => write.path.endsWith('/git/commits'))).toHaveLength(0);
    } finally {
      await isolated.close();
    }
  });

  it('reuses a branch that already exists', async () => {
    const current = reattachFake({ refExists: true });
    const isolated = await startFixtureApp({ githubToken: 'test', githubRepo: 'o/r' }, { fetch: current.fetcher });
    try {
      const result = await finish(isolated, await post(isolated, '/api/github/reattach/bulk/pr', { items: [items[0]!] }));
      expect(result.body.number).toBe(9);
      expect(current.writes.filter((write) => write.method === 'PATCH' && write.path.includes('/git/refs/'))).toHaveLength(1);
    } finally {
      await isolated.close();
    }
  });

  it('rejects a sha that does not match the ref and rejects bad input', async () => {
    const bad = await finish(app, await post(app, '/api/github/reattach/bulk/pr', { items: [{ ...items[0], sha: '9'.repeat(40) }] }));
    expect(bad.body.status).toBe('error');
    expect(bad.body.message).toMatch(/does not match/);
    expect((await post(app, '/api/github/reattach/bulk/pr', { items: [] })).status).toBe(400);
    expect((await post(app, '/api/github/reattach/bulk/pr', { items: [{ id: 'alpha', repo: 'bad repo', path: 'skills/a' }] })).status).toBe(400);
    expect((await post(app, '/api/github/reattach/bulk/pr', { items: [{ id: 'missing', repo: 'o/r', path: 'skills/a' }] })).status).toBe(404);
    expect((await post(app, '/api/github/reattach/bulk/pr', { items: [items[0]!] }, {})).status).toBe(401);
  });
});

describe('runAutoReattach', () => {
  const report: StalenessReport = {
    generatedAt: '2026-12-21T00:00:00.000Z',
    skills: {
      alpha: { pinnedSha: oldSha, goneReason: 'path_moved', reattachCandidates: [{ repo: 'o/r', path: 'skills/moved', ref: 'main', score: 0.9, confidence: 'high', matchReason: 'same_repo_moved', sameRepo: true, sameOwner: true }] },
    },
  };

  it('dry-run selects the branch and does not call GitHub', async () => {
    const result = await runAutoReattach({
      sources: recorded,
      report,
      dryRun: true,
      repo: 'o/r',
      gh: new GitHub(async () => { throw new Error('network'); }, 'test'),
    });
    expect(result.opened).toBe(false);
    expect(result.autoMerge).toBe('skipped');
    expect(result.branch).toMatch(/^skills-auto\/reattach-[a-f0-9]{16}$/);
    expect(result.selected.map((pick) => pick.id)).toEqual(['alpha']);
  });

  it('opens one auto reattach pull request, records the reason, and enables squash auto-merge', async () => {
    const gh = reattachFake();
    const result = await runAutoReattach({ sources: recorded, report, dryRun: false, repo: 'o/r', gh: new GitHub(gh.fetcher, 'test'), now: () => new Date('2026-12-21T03:00:00.000Z') });
    expect(result.opened).toBe(true);
    expect(result.autoMerge).toBe('enabled');
    expect(result.number).toBe(9);
    const tree = gh.writes.find((write) => write.path.endsWith('/git/trees'))!.body.tree;
    const sources = JSON.parse(tree.find((entry: { path: string }) => entry.path === 'skill-sources.json').content);
    expect(sources.alpha).toMatchObject({ path: 'skills/moved', autoReattachedAt: '2026-12-21T03:00:00.000Z', autoReattachedReason: 'moved_in_repo' });
    expect(gh.writes.find((write) => write.path.endsWith('/pulls'))!.body.body).toContain('"kind":"auto_reattach"');
    expect(gh.writes.find((write) => write.path.endsWith('/graphql'))!.body.variables.id).toBe('PR_NODE');
    expect(gh.writes.some((write) => write.path.endsWith('/merge'))).toBe(false);
    const again = await runAutoReattach({ sources: recorded, report, dryRun: false, repo: 'o/r', gh: new GitHub(gh.fetcher, 'test') });
    expect(again.opened).toBe(false);
    expect(again.number).toBe(9);
    expect(gh.writes.filter((write) => write.path.endsWith('/pulls') && write.method === 'POST')).toHaveLength(1);
  });

  it('leaves the pull request open when auto-merge is not enabled', async () => {
    const gh = reattachFake({ autoMerge: 'off' });
    const result = await runAutoReattach({ sources: recorded, report, dryRun: false, repo: 'o/r', gh: new GitHub(gh.fetcher, 'test') });
    expect(result.opened).toBe(true);
    expect(result.autoMerge).toBe('unavailable');
    expect(result.note).toMatch(/not enabled/);
    expect(gh.writes.some((write) => write.path.endsWith('/merge'))).toBe(false);
  });
});

describe('pull request tracking', () => {
  it('parses check runs, maps skill ids, and chooses the polling interval', () => {
    const checks = checksFromGitHub({
      check_runs: [
        { name: 'test', status: 'completed', conclusion: 'success', started_at: '2026-12-21T00:00:00.000Z', completed_at: '2026-12-21T00:01:30.000Z', html_url: 'https://github.com/o/r/runs/1', output: { title: 'ok', summary: 'fine' } },
        { name: 'lint', status: 'completed', conclusion: 'failure', started_at: '2026-12-21T00:00:00.000Z', completed_at: '2026-12-21T00:00:10.000Z', html_url: 'https://github.com/o/r/runs/2', output: { title: 'Lint', summary: 'unused import' } },
        { name: 'build', status: 'in_progress', conclusion: null, started_at: '2026-12-21T00:02:00.000Z', completed_at: null, html_url: null, output: {} },
      ],
    }, { statuses: [{ context: 'ci/extra', state: 'error', target_url: 'https://example.test/ci', description: 'boom' }] });
    expect(checks.total).toBe(4);
    expect(checks.passed).toBe(1);
    expect(checks.failed).toBe(2);
    expect(checks.pending).toBe(1);
    expect(checks.requiredPassed).toBe(false);
    expect(checks.runs[0]).toMatchObject({ name: 'test', durationSec: 90, htmlUrl: 'https://github.com/o/r/runs/1', summary: null });
    expect(checks.runs[1]).toMatchObject({ summary: 'Lint: unused import', durationSec: 10 });
    expect(checks.runs[2]).toMatchObject({ durationSec: null, conclusion: null });
    expect(checks.runs[3]).toMatchObject({ name: 'ci/extra', conclusion: 'failure', summary: 'ci/extra: boom', htmlUrl: 'https://example.test/ci' });
    expect(skillIdsFromChange({ body: '<!-- skills-pr-meta\n{"kind":"bulk_reattach","skillIds":["bulky","alpha"]}\n-->', branch: 'skills-ui/bulk-reattach-abc', files: ['skills/other/SKILL.md'] })).toEqual(['alpha', 'bulky']);
    expect(skillIdsFromChange({ branch: 'skills-ui/update-skill-alpha-k3-abcd1234', files: ['skills/alpha/SKILL.md', 'skills/bulky/notes.md', 'catalog.ts.yaml'] })).toEqual(['alpha', 'bulky']);
    expect(skillIdsFromChange({ branch: 'skills-ui/reattach-skill-alpha-k3-abcd1234', files: ['skill-sources.json'] })).toEqual(['alpha']);
    expect(classifyPrKind({ branch: 'skills-auto/reattach-abc', title: 'Reattach 2 skills', body: '' })).toBe('auto_reattach');
    expect(pollingIntervalMs({ sseClients: 0, openPrs: 2, pendingChecks: true })).toBe(0);
    expect(pollingIntervalMs({ sseClients: 1, openPrs: 0, pendingChecks: false })).toBe(0);
    expect(pollingIntervalMs({ sseClients: 2, openPrs: 1, pendingChecks: true })).toBe(POLL_PENDING_MS);
    expect(pollingIntervalMs({ sseClients: 2, openPrs: 1, pendingChecks: false })).toBe(POLL_SETTLED_MS);
    expect(POLL_PENDING_MS).toBe(12_000);
    expect(POLL_SETTLED_MS).toBe(45_000);
    expect(POLL_IDLE_CACHE_MS).toBe(60_000);
    expect(SSE_HEARTBEAT_MS).toBe(25_000);
    expect(heartbeatFrame()).toBe(': heartbeat\n\n');
  });
});

describe('GET /api/github/prs and POST /api/github/prs/:number/merge', () => {
  const pulls: { state: string; draft: boolean; mergeable: boolean | null; mergeableState: string; conclusion: string | null; status: string; body: string; files?: { filename: string }[] }[] = [];
  function pull(over: Partial<(typeof pulls)[number]> = {}) {
    return {
      state: 'open',
      draft: false,
      mergeable: true,
      mergeableState: 'clean',
      conclusion: 'success',
      status: 'completed',
      body: '<!-- skills-pr-meta\n{"kind":"reattach","skillIds":["alpha"]}\n-->',
      ...over,
    };
  }
  const writes: { path: string; method: string; body: any }[] = [];
  const fetcher: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const path = url.pathname;
    const method = init?.method ?? 'GET';
    const current = pulls[0] ?? pull();
    if (method !== 'GET') {
      writes.push({ path, method, body: JSON.parse(String(init?.body ?? '{}')) });
      if (path.endsWith('/merge')) return json({ sha: mergeSha, merged: true });
      return json({ sha: headSha });
    }
    if (path.endsWith('/pulls')) {
      const state = url.searchParams.get('state');
      if (state === 'closed') return json([]);
      return json([{
        number: 12,
        title: 'Reattach skill source: alpha',
        html_url: 'https://github.com/o/r/pull/12',
        state: current.state,
        draft: current.draft,
        mergeable: current.mergeable,
        mergeable_state: current.mergeableState,
        body: current.body,
        created_at: '2026-12-21T00:00:00.000Z',
        updated_at: '2026-12-21T01:00:00.000Z',
        merged_at: null,
        head: { ref: 'skills-ui/reattach-skill-alpha-1', sha: headSha },
      }]);
    }
    if (/\/pulls\/12$/.test(path)) {
      return json({
        number: 12,
        title: 'Reattach skill source: alpha',
        html_url: 'https://github.com/o/r/pull/12',
        state: current.state,
        draft: current.draft,
        mergeable: current.mergeable,
        mergeable_state: current.mergeableState,
        body: current.body,
        created_at: '2026-12-21T00:00:00.000Z',
        updated_at: '2026-12-21T01:00:00.000Z',
        merged_at: null,
        head: { ref: 'skills-ui/reattach-skill-alpha-1', sha: headSha },
      });
    }
    if (path.includes('/check-runs')) {
      return json({ total_count: 1, check_runs: [{ name: 'test', status: current.status, conclusion: current.conclusion, started_at: '2026-12-21T00:00:00.000Z', completed_at: current.status === 'completed' ? '2026-12-21T00:00:05.000Z' : null, html_url: 'https://github.com/o/r/runs/7', output: { title: 'Test', summary: 'failed step' } }] });
    }
    if (path.endsWith('/status')) return json({ statuses: [] });
    if (path.endsWith('/files')) return json(current.files ?? []);
    return json({ message: `unexpected ${path}` }, 500);
  };
  let app: App;
  beforeAll(async () => { app = await startFixtureApp({ githubToken: 'test', githubRepo: 'o/r' }, { fetch: fetcher }); });
  afterAll(async () => { await app.close(); });
  beforeEach(() => { resetPrTracker(); writes.length = 0; pulls[0] = pull(); });
  afterEach(() => { resetPrTracker(); });

  it('lists tracked pull requests and maps files to skill ids', async () => {
    pulls[0] = pull({ body: 'Update files', files: [{ filename: 'skills/bulky/SKILL.md' }, { filename: 'skills/alpha/notes.md' }] });
    const listed = await raw(app, { method: 'GET', path: '/api/github/prs', auth: false });
    expect(listed.status).toBe(200);
    expect(listed.body.pollingMs).toBe(0);
    expect(listed.body.prs).toHaveLength(1);
    expect(listed.body.prs[0]).toMatchObject({ number: 12, state: 'open', kind: 'reattach', skillIds: ['alpha', 'bulky'], checks: { passed: 1, failed: 0, pending: 0, requiredPassed: true } });
    expect(listed.body.prs[0].checks.runs[0]).toMatchObject({ name: 'test', durationSec: 5, htmlUrl: 'https://github.com/o/r/runs/7' });
    const one = await raw(app, { method: 'GET', path: '/api/github/prs/12', auth: false });
    expect(one.body.number).toBe(12);
  });

  it('streams a prs event while checks are pending', async () => {
    pulls[0] = pull({ status: 'in_progress', conclusion: null });
    const controller = new AbortController();
    const res = await fetch(`http://127.0.0.1:${app.port}/api/github/prs/events`, { signal: controller.signal, headers: { accept: 'text/event-stream' } });
    expect(res.headers.get('content-type')).toContain('text/event-stream');
    const reader = res.body!.getReader();
    const chunk = new TextDecoder().decode((await reader.read()).value);
    controller.abort();
    await reader.cancel().catch(() => undefined);
    expect(chunk).toContain('event: prs');
    expect(chunk).toContain('"pollingMs":12000');
    expect(chunk).toContain('"pending":1');
  });

  it('refuses to merge when checks are pending, failing, or the pull request cannot merge', async () => {
    const merge = () => post(app, '/api/github/prs/12/merge', {});
    pulls[0] = pull({ status: 'in_progress', conclusion: null });
    expect((await merge()).body.message).toMatch(/still running/);
    pulls[0] = pull({ conclusion: 'failure' });
    expect((await merge()).body.message).toMatch(/check failed/);
    pulls[0] = pull({ mergeable: false, mergeableState: 'dirty' });
    expect((await merge()).body.message).toMatch(/not mergeable/);
    pulls[0] = pull({ mergeableState: 'behind' });
    expect((await merge()).body.message).toMatch(/not mergeable/);
    pulls[0] = pull({ draft: true });
    expect((await merge()).body.message).toMatch(/Draft/);
    pulls[0] = pull({ state: 'closed' });
    expect((await merge()).body.message).toMatch(/not open/);
    expect(writes.filter((write) => write.path.endsWith('/merge'))).toHaveLength(0);
    expect((await merge()).status).toBe(409);
  });

  it('squash-merges when the pull request is open and checks are green', async () => {
    const result = await post(app, '/api/github/prs/12/merge', {});
    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({ ok: true, merged: true, sha: mergeSha, number: 12, url: 'https://github.com/o/r/pull/12' });
    const call = writes.find((write) => write.path.endsWith('/merge'));
    expect(call).toMatchObject({ method: 'PUT', body: { merge_method: 'squash', sha: headSha } });
    expect((await post(app, '/api/github/prs/12/merge', {}, {})).status).toBe(401);
  });
});
