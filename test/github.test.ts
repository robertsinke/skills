import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { App } from '../src/app.js';
import { insertCatalogEntries } from '../src/catalogEdit.js';
import { parseSource, slugify } from '../src/github.js';
import { resetSkillDescriptionCache } from '../src/skillDescriptions.js';
import { mapSkillsShItem } from '../src/skillssh.js';
import { loadConfig } from '../src/config.js';
import { raw, startFixtureApp, KEY } from './helpers.js';

const SHA = 'a'.repeat(40);
const json = (data: unknown, status = 200, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json', ...headers } });

describe('parseSource', () => {
  it.each([
    ['owner/repo', { owner: 'owner', repo: 'repo', treeParts: [] }],
    ['https://github.com/owner/repo', { owner: 'owner', repo: 'repo', treeParts: [] }],
    ['https://github.com/owner/repo.git', { owner: 'owner', repo: 'repo', treeParts: [] }],
    ['github.com/owner/repo/', { owner: 'owner', repo: 'repo', treeParts: [] }],
    ['git@github.com:owner/repo.git', { owner: 'owner', repo: 'repo', treeParts: [] }],
    ['https://github.com/owner/repo/tree/main/skills/x', { owner: 'owner', repo: 'repo', treeParts: ['main', 'skills', 'x'] }],
    ['https://github.com/owner/repo/tree/feature/a/skills', { owner: 'owner', repo: 'repo', treeParts: ['feature', 'a', 'skills'] }],
    ['https://github.com/owner/repo/issues/3', { owner: 'owner', repo: 'repo', treeParts: [] }],
  ])('parses %s', (input, want) => {
    expect(parseSource(input)).toMatchObject(want);
  });
  it('marks blob links', () => {
    expect(parseSource('https://github.com/o/r/blob/main/a/SKILL.md')).toMatchObject({ blobFile: true, treeParts: ['main', 'a', 'SKILL.md'] });
  });
  it.each(['', 'owner', 'https://gitlab.com/o/r', 'https://evil.com/github.com/o/r', 'https://github.com.evil.com/o/r', 'ftp://github.com/o/r', 'o/r/tree/main/../x'])('rejects %j', (input) => {
    expect(() => parseSource(input)).toThrow();
  });
  it('slugifies', () => {
    expect(slugify('My_Cool Skill!')).toBe('my-cool-skill');
  });
});

describe('skills.sh mapping', () => {
  it('maps github and site sources', () => {
    expect(mapSkillsShItem({ id: 'a/b/c', source: 'a/b', skillId: 'c', name: 'c', installs: 5 })).toEqual({ id: 'a/b/c', source: 'a/b', skillId: 'c', name: 'c', installs: 5, url: 'https://skills.sh/a/b/c', github: true });
    expect(mapSkillsShItem({ source: 'open.feishu.cn', skillId: 'x', installs: 'n' })).toMatchObject({ github: false, url: 'https://skills.sh/site/open.feishu.cn/x', installs: 0, name: 'x' });
    expect(mapSkillsShItem({ source: 'a/b' })).toBeUndefined();
  });
});

describe('insertCatalogEntries', () => {
  const text = `# header comment\nversion: 1\ncategories:\n  - a\nskills:\n  alpha: {category: a, tags: []}\n  # about gamma\n  gamma:\n    category: a\n    tags: [x]\n  zeta: {category: a, tags: []}\n`;
  it('inserts in sorted position, keeps comments, and appends at the end', () => {
    const out = insertCatalogEntries(text, [{ id: 'beta', category: 'a', tags: ['t1', 'pack:x'] }, { id: 'zz', category: 'a', tags: [] }]);
    expect(out).toBe(`# header comment\nversion: 1\ncategories:\n  - a\nskills:\n  alpha: {category: a, tags: []}\n  beta: {category: a, tags: [t1, pack:x]}\n  # about gamma\n  gamma:\n    category: a\n    tags: [x]\n  zeta: {category: a, tags: []}\n  zz: {category: a, tags: []}\n`);
  });
  it('keeps CRLF and rejects duplicates', () => {
    expect(insertCatalogEntries(text.replace(/\n/g, '\r\n'), [{ id: 'b', category: 'a', tags: [] }])).toContain('\r\n  b: {category: a, tags: []}\r\n  # about');
    expect(() => insertCatalogEntries(text, [{ id: 'alpha', category: 'a', tags: [] }])).toThrow();
  });
});

describe('config', () => {
  it('reads optional github settings and starts without them', () => {
    expect(loadConfig({ MCP_API_KEY: 'k' }).githubToken).toBeUndefined();
    expect(loadConfig({ MCP_API_KEY: 'k', SKILLS_GITHUB_TOKEN: ' t ', SKILLS_GITHUB_REPO: 'o/r', SKILLS_GITHUB_BASE: 'dev' })).toMatchObject({ githubToken: 't', githubRepo: 'o/r', githubBase: 'dev' });
  });
});

// A tiny fake GitHub for the source repo and the target repo.
function fakeGitHub() {
  const calls: { method: string; url: string; body?: any; auth?: string }[] = [];
  const catalog = 'version: 1\nskills:\n  alpha: {category: engineering, tags: []}\n  omega: {category: engineering, tags: []}\n';
  const tree = [
    { path: 'skills/cool', type: 'tree' },
    { path: 'skills/cool/SKILL.md', type: 'blob', mode: '100644', size: 60 },
    { path: 'skills/cool/notes.md', type: 'blob', mode: '100644', size: 5 },
    { path: 'skills/cool/scripts/run.sh', type: 'blob', mode: '100755', size: 9 },
    { path: 'skills/alpha/SKILL.md', type: 'blob', mode: '100644', size: 30 },
    { path: 'skills/cool/.git/config', type: 'blob', mode: '100644', size: 1 },
    { path: 'README.md', type: 'blob', mode: '100644', size: 3 },
  ];
  const files: Record<string, string> = {
    'skills/cool/SKILL.md': '---\nname: Cool Skill\ndescription: Does cool things\n---\n# Cool\n',
    'skills/cool/notes.md': 'hello',
    'skills/cool/scripts/run.sh': '#!/bin/sh\n',
    'skills/alpha/SKILL.md': '---\nname: alpha\ndescription: x\n---\n',
  };
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = String(input); const method = init?.method ?? 'GET';
    const headers = (init?.headers ?? {}) as Record<string, string>;
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    calls.push({ method, url, body, auth: headers.authorization });
    let m: RegExpExecArray | null;
    if (url.startsWith('https://skills.sh/api/search')) return json({ skills: [{ source: 'o/r', skillId: 'cool', name: 'cool', installs: 3 }], count: 1 });
    if ((m = /^https:\/\/raw\.githubusercontent\.com\/o\/r\/(?:HEAD|[0-9a-f]{40})\/(.+)$/.exec(url))) {
      const content = files[decodeURIComponent(m[1]!)];
      return content === undefined ? new Response('nf', { status: 404 }) : new Response(content);
    }
    if (/^https:\/\/api\.github\.com\/repos\/o\/r\/commits\/(main|HEAD)$/.test(url)) return json({ sha: SHA });
    if (url.includes('/repos/o/r/commits/')) return json({ message: 'Not Found' }, 404);
    if (url === `https://api.github.com/repos/o/r/git/trees/${SHA}?recursive=1`) return json({ tree, truncated: false });
    if (url === 'https://api.github.com/repos/o/missing/commits/HEAD') return json({ message: 'Not Found' }, 404);
    if (url === 'https://api.github.com/repos/o/limited/commits/HEAD') return json({}, 403, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1800000000' });
    if (url === 'https://api.github.com/repos/robertsinke/skills/git/ref/heads/main') return json({ object: { sha: 'b'.repeat(40) } });
    if (url === `https://api.github.com/repos/robertsinke/skills/git/commits/${'b'.repeat(40)}` && method === 'GET') return json({ tree: { sha: 'c'.repeat(40) } });
    if (/\/contents\/skill-sources\.json\?ref=/.test(url)) return json({ content: Buffer.from('{}').toString('base64'), encoding: 'base64' });
    if ((m = /\/contents\/(catalog(?:\.ts)?\.yaml)\?ref=/.exec(url))) return json({ content: Buffer.from(catalog).toString('base64'), encoding: 'base64' });
    if (url.endsWith('/git/blobs') && method === 'POST') return json({ sha: `blob${calls.length}` }, 201);
    if (url.endsWith('/git/trees') && method === 'POST') return json({ sha: 'd'.repeat(40) }, 201);
    if (url.endsWith('/git/commits') && method === 'POST') return json({ sha: 'e'.repeat(40) }, 201);
    if (url.endsWith('/git/refs') && method === 'POST') return json({}, 201);
    if (url.endsWith('/pulls') && method === 'POST') return json({ html_url: 'https://github.com/robertsinke/skills/pull/99', number: 99 }, 201);
    return json({ message: `unexpected ${method} ${url}` }, 500);
  };
  return { fetch, calls };
}

const post = (app: App, path: string, body: unknown, headers: Record<string, string> = {}, auth = false) => raw(app, { method: 'POST', path, body, headers, auth });

describe('github and skills.sh API', () => {
  let app: App; let fake: ReturnType<typeof fakeGitHub>;
  beforeAll(async () => { resetSkillDescriptionCache(); fake = fakeGitHub(); app = await startFixtureApp({}, { fetch: fake.fetch }); });
  afterAll(async () => { await app.close(); });

  it('searches skills.sh without a key and clamps the limit', async () => {
    const r = await raw(app, { method: 'GET', path: '/api/skillssh/search?q=react&limit=999', auth: false });
    expect(r.status).toBe(200);
    expect(r.body.skills[0]).toMatchObject({ source: 'o/r', github: true, url: 'https://skills.sh/o/r/cool', description: 'Does cool things' });
    expect(fake.calls.some((c) => c.url === 'https://skills.sh/api/search?q=react&limit=50')).toBe(true);
    expect(fake.calls.some((c) => c.url === 'https://raw.githubusercontent.com/o/r/HEAD/skills/cool/SKILL.md' && !c.auth)).toBe(true);
    expect((await raw(app, { method: 'GET', path: '/api/skillssh/search?q=a', auth: false })).status).toBe(400);
  });

  it('previews every skill under the repo with flags and the pinned sha', async () => {
    const r = await post(app, '/api/github/preview', { source: 'https://github.com/o/r' });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ owner: 'o', repo: 'r', sha: SHA });
    const cool = r.body.skills.find((s: any) => s.id === 'cool');
    expect(cool).toMatchObject({ name: 'Cool Skill', description: 'Does cool things', path: 'skills/cool', exists: false });
    expect(cool.skillMd).toContain('# Cool');
    expect(cool.files.map((f: any) => f.path).sort()).toEqual(['SKILL.md', 'notes.md', 'scripts/run.sh']);
    expect(cool.flags.scripts).toEqual(['scripts/run.sh']);
    expect(r.body.skills.find((s: any) => s.id === 'alpha').exists).toBe(true);
  });

  it('narrows by skillId, resolves a tree URL ref, and reports clear errors', async () => {
    const one = await post(app, '/api/github/preview', { source: 'o/r', skillId: 'cool' });
    expect(one.body.skills.map((s: any) => s.id)).toEqual(['cool']);
    const sub = await post(app, '/api/github/preview', { source: 'https://github.com/o/r/tree/main/skills/cool' });
    expect(sub.body).toMatchObject({ ref: 'main', subpath: 'skills/cool' });
    expect(sub.body.skills).toHaveLength(1);
    expect((await post(app, '/api/github/preview', { source: 'https://gitlab.com/o/r' })).body.message).toMatch(/github\.com/);
    const missing = await post(app, '/api/github/preview', { source: 'o/missing' });
    expect(missing.status).toBe(404);
    expect(missing.body.message).toMatch(/not found/i);
    const limited = await post(app, '/api/github/preview', { source: 'o/limited' });
    expect(limited.status).toBe(429);
    expect(limited.body.message).toMatch(/rate limit/i);
    expect((await post(app, '/api/github/preview', { source: 'o/r/tree/main/nothing' })).status).toBe(404);
  });

  it('reports status without leaking a token', async () => {
    const r = await raw(app, { method: 'GET', path: '/api/github/status', auth: false });
    expect(r.body).toMatchObject({ canWrite: false, repo: 'robertsinke/skills' });
    expect(r.body.reason).toMatch(/SKILLS_GITHUB_TOKEN/);
  });

  it('write endpoint: 401 without Access header or key, 503 without token', async () => {
    const body = { owner: 'o', repo: 'r', sha: SHA, skills: [{ path: 'skills/cool', id: 'cool', category: 'engineering', tags: [] }] };
    expect((await post(app, '/api/github/pr', body)).status).toBe(401);
    expect((await post(app, '/api/github/pr', body, { authorization: 'Bearer wrong' })).status).toBe(401);
    expect((await post(app, '/api/github/pr', body, { 'cf-access-authenticated-user-email': '  ' })).status).toBe(401);
    const a = await post(app, '/api/github/pr', body, { 'cf-access-authenticated-user-email': 'me@example.com' });
    expect(a.status).toBe(503);
    expect(a.body.message).toMatch(/SKILLS_GITHUB_TOKEN/);
    expect((await post(app, '/api/github/pr', body, { authorization: `Bearer ${KEY}` })).status).toBe(503);
  });

  it('keeps the other API routes closed', async () => {
    expect((await raw(app, { method: 'GET', path: '/api/github/pr', auth: false })).status).toBe(404);
    expect((await raw(app, { method: 'POST', path: '/api/github/other', auth: false })).status).toBe(404);
  });
});

describe('pull request flow', () => {
  let app: App; let fake: ReturnType<typeof fakeGitHub>;
  beforeAll(async () => { resetSkillDescriptionCache(); fake = fakeGitHub(); app = await startFixtureApp({ githubToken: 'tok-test' }, { fetch: fake.fetch }); });
  afterAll(async () => { await app.close(); });
  const good = { owner: 'o', repo: 'r', sha: SHA, ref: 'main', skills: [{ path: 'skills/cool', id: 'cool', category: 'engineering', tags: ['a', 'pack:b'] }] };
  const mail = { 'cf-access-authenticated-user-email': 'me@example.com' };

  it('status says canWrite', async () => {
    expect((await raw(app, { method: 'GET', path: '/api/github/status', auth: false })).body).toMatchObject({ canWrite: true, categories: expect.arrayContaining(['engineering']) });
  });

  it.each([
    ['bad id', { skills: [{ ...good.skills[0], id: 'Bad_Id' }] }, /Invalid id/],
    ['existing id', { skills: [{ ...good.skills[0], id: 'alpha' }] }, /already in the library/],
    ['duplicate ids', { skills: [good.skills[0], { ...good.skills[0], path: 'skills/other' }] }, /used twice/],
    ['bad category', { skills: [{ ...good.skills[0], category: 'nope' }] }, /Unknown category/],
    ['bad tag', { skills: [{ ...good.skills[0], tags: ['a]\nb'] }] }, /Invalid tag/],
    ['bad path', { skills: [{ ...good.skills[0], path: '../x' }] }, /Invalid path/],
    ['bad sha', { sha: 'main' }, /sha/],
    ['empty', { skills: [] }, /at least one/],
  ])('rejects %s', async (_n, patch, msg) => {
    const r = await post(app, '/api/github/pr', { ...good, ...patch }, mail);
    expect(r.status).toBe(400);
    expect(r.body.message).toMatch(msg);
    expect(fake.calls.some((c) => c.method === 'POST')).toBe(false);
  });

  it('opens a PR via the Git Data API with server-fetched content', async () => {
    const r = await post(app, '/api/github/pr', { ...good, content: 'ignored client content' }, mail);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ url: 'https://github.com/robertsinke/skills/pull/99', number: 99, files: 3 });
    const writes = fake.calls.filter((c) => c.method === 'POST').map((c) => c.url.replace('https://api.github.com/repos/robertsinke/skills', ''));
    expect(writes).toEqual(['/git/blobs', '/git/blobs', '/git/blobs', '/git/trees', '/git/commits', '/git/refs', '/pulls']);
    const blobs = fake.calls.filter((c) => c.url.endsWith('/git/blobs'));
    expect(Buffer.from(blobs[0]!.body.content, 'base64').toString()).toContain('Cool Skill');
    expect(blobs.every((b) => b.body.encoding === 'base64' && b.auth === 'Bearer tok-test')).toBe(true);
    // .git files are skipped; file bytes come from raw.githubusercontent at the pinned sha
    expect(fake.calls.some((c) => c.url.includes('.git/config'))).toBe(false);
    expect(fake.calls.some((c) => c.url === `https://raw.githubusercontent.com/o/r/${SHA}/skills/cool/notes.md`)).toBe(true);
    const tree = fake.calls.find((c) => c.url.endsWith('/git/trees'))!.body;
    expect(tree.base_tree).toBe('c'.repeat(40));
    expect(tree.tree.map((t: any) => t.path)).toEqual(['skills/cool/SKILL.md', 'skills/cool/notes.md', 'skills/cool/scripts/run.sh', 'catalog.ts.yaml', 'skill-sources.json']);
    expect(JSON.parse(tree.tree[4].content).cool).toMatchObject({ repo: 'o/r', path: 'skills/cool', ref: 'main', sha: SHA });
    expect(tree.tree[2].mode).toBe('100755');
    const ts = tree.tree[3].content as string;
    expect(ts).toBe('version: 1\nskills:\n  alpha: {category: engineering, tags: []}\n  cool: {category: engineering, tags: [a, pack:b]}\n  omega: {category: engineering, tags: []}\n');
    const commit = fake.calls.find((c) => c.url.endsWith('/git/commits') && c.method === 'POST')!.body;
    expect(commit).toMatchObject({ parents: ['b'.repeat(40)], tree: 'd'.repeat(40), author: { name: 'Skills UI' } });
    const ref = fake.calls.find((c) => c.url.endsWith('/git/refs'))!.body;
    expect(ref.ref).toMatch(/^refs\/heads\/add-skill\/cool-aaaaaaa-/);
    const pr = fake.calls.find((c) => c.url.endsWith('/pulls'))!.body;
    expect(pr).toMatchObject({ base: 'main', head: ref.ref.replace('refs/heads/', ''), title: 'Add skill: cool' });
    expect(pr.body).toContain('me@example.com');
    expect(pr.body).toContain(SHA);
    expect(pr.body).toContain('skills/cool/scripts/run.sh');
    expect(pr.body).not.toContain('\u2014');
  });

  it('rejects non-JSON content types and cross-site requests, and allows same-origin', async () => {
    const url = app.url.replace(/\/mcp$/, '/api/github/pr');
    const send = (headers: Record<string, string>) => fetch(url, { method: 'POST', headers: { ...mail, ...headers }, body: JSON.stringify({ ...good, skills: [] }) });
    const json = { 'content-type': 'application/json' };
    expect((await send({ 'content-type': 'text/plain' })).status).toBe(415);
    expect((await fetch(url.replace('/pr', '/preview'), { method: 'POST', headers: { 'content-type': 'text/plain' }, body: '{}' })).status).toBe(415);
    expect((await send({ ...json, 'sec-fetch-site': 'cross-site' })).status).toBe(403);
    expect((await send({ ...json, 'sec-fetch-site': 'same-site' })).status).toBe(403);
    expect((await send({ ...json, origin: 'https://evil.example' })).status).toBe(403);
    expect((await send({ ...json, origin: 'null' })).status).toBe(403);
    // Same-origin headers pass the guards and reach validation (400 for the empty skills list).
    const host = new URL(url).host;
    expect((await send({ 'content-type': 'application/json; charset=utf-8', 'sec-fetch-site': 'same-origin', origin: `http://${host}` })).status).toBe(400);
    expect((await send({ ...json, 'sec-fetch-site': 'none' })).status).toBe(400);
    expect((await send({ ...json, origin: 'https://skills.example.com', 'x-forwarded-host': 'skills.example.com' })).status).toBe(400);
    const ok = await post(app, '/api/github/pr', good, { ...mail, 'sec-fetch-site': 'same-origin', origin: `http://${host}` });
    expect(ok.status).toBe(200);
  });

  it('refuses an id already on the target branch and a path with no SKILL.md', async () => {
    const dup = await post(app, '/api/github/pr', { ...good, skills: [{ ...good.skills[0], id: 'omega' }] }, mail);
    expect(dup.status).toBe(409);
    const nope = await post(app, '/api/github/pr', { ...good, skills: [{ ...good.skills[0], path: 'skills/none' }] }, mail);
    expect(nope.status).toBe(400);
  });
});
