import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { App } from '../src/app.js';
import { idsFrom } from '../src/manage.js';
import { raw, startFixtureApp } from './helpers.js';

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

function fake(opts: { bulkyCurrent?: boolean } = {}) {
  const writes: { path: string; body: any }[] = [];
  const recorded = sources(opts.bulkyCurrent ? { bulky: { sha: newSha } } : {});
  const fetcher: typeof fetch = async (input, init) => {
    const url = new URL(String(input)); const path = url.pathname;
    if (init?.method === 'POST') {
      const body = JSON.parse(String(init.body)); writes.push({ path, body });
      if (path.endsWith('/pulls')) return json({ html_url: 'https://github.com/o/r/pull/9', number: 9 });
      return json({ sha: 'd'.repeat(40) });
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
  return { fetcher, writes };
}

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

  it('creates one pull request with files for multiple skills and one skill-sources.json', async () => {
    gh.writes.length = 0;
    const result = await post(app, '/api/github/updates/bulk/pr', { ids: ['alpha', 'bulky', 'alpha'] });
    expect(result.status).toBe(200);
    expect(result.body.number).toBe(9);
    expect(result.body.branch).toMatch(/^skills-ui\/bulk-update-/);
    expect(result.body.updated).toEqual(['alpha', 'bulky']);
    expect(result.body.skipped).toEqual([]);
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
      const result = await post(isolated, '/api/github/updates/bulk/pr', { ids: ['alpha', 'bulky'] });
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
      const result = await post(isolated, '/api/github/updates/bulk/pr', { ids: ['bulky', 'crlf'] });
      expect(result.status).toBe(400);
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
    expect((await post(app, '/api/github/updates/bulk/pr', { ids: ['nested'] })).status).toBe(404);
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
});
