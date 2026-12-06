import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { App } from '../src/app.js';
import { assertCatalogOnlyGrew, cleanUploadPath } from '../src/upload.js';
import { raw, startFixtureApp } from './helpers.js';

const json = (data: unknown, status = 200): Response => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
const f = (path: string, text: string | Buffer) => ({ path, data: Buffer.from(text).toString('base64') });
const SKILL = '---\nname: Fresh Skill\ndescription: Does fresh things\n---\n# Fresh\n';
const mail = { 'cf-access-authenticated-user-email': 'me@example.com' };

function fakeTarget(existingFolders: string[] = []) {
  const calls: { method: string; url: string; body?: any }[] = [];
  const catalog = 'version: 1\nskills:\n  alpha: {category: engineering, tags: []}\n  omega: {category: engineering, tags: []}\n';
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = String(input); const method = init?.method ?? 'GET';
    calls.push({ method, url, body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined });
    const r = 'https://api.github.com/repos/robertsinke/skills';
    if (url === `${r}/git/ref/heads/main`) return json({ object: { sha: 'b'.repeat(40) } });
    if (url === `${r}/git/commits/${'b'.repeat(40)}` && method === 'GET') return json({ tree: { sha: 'c'.repeat(40) } });
    if (/\/contents\/catalog\.ts\.yaml\?ref=/.test(url)) return json({ content: Buffer.from(catalog).toString('base64'), encoding: 'base64' });
    let m: RegExpExecArray | null;
    if ((m = /\/contents\/skills\/([^?]+)\?ref=/.exec(url))) return existingFolders.includes(m[1]!) ? json([{ name: 'SKILL.md' }]) : json({ message: 'Not Found' }, 404);
    if (url.endsWith('/git/blobs') && method === 'POST') return json({ sha: `blob${calls.length}` }, 201);
    if (url.endsWith('/git/trees') && method === 'POST') return json({ sha: 'd'.repeat(40) }, 201);
    if (url.endsWith('/git/commits') && method === 'POST') return json({ sha: 'e'.repeat(40) }, 201);
    if (url.endsWith('/git/refs') && method === 'POST') return json({}, 201);
    if (url.endsWith('/pulls') && method === 'POST') return json({ html_url: 'https://github.com/robertsinke/skills/pull/77', number: 77 }, 201);
    return json({ message: `unexpected ${method} ${url}` }, 500);
  };
  return { fetch, calls, catalog };
}
const posts = (calls: { method: string }[]) => calls.filter((c) => c.method === 'POST');

describe('upload paths', () => {
  it.each(['../x', 'a/../b', '/abs', 'a//b', 'a\\b', 'C:/x', 'a/', '', 'a/./b', 'a\u0000b'])('rejects %j', (p) => { expect(() => cleanUploadPath(p)).toThrow(); });
  it('drops junk and .git instead of storing it', () => {
    expect(cleanUploadPath('s/.DS_Store')).toBeNull();
    expect(cleanUploadPath('__MACOSX/s/SKILL.md')).toBeNull();
    expect(cleanUploadPath('s/.git/config')).toBeNull();
    expect(cleanUploadPath('s/scripts/run.sh')).toBe('s/scripts/run.sh');
  });
});

describe('upload preview', () => {
  let app: App;
  beforeAll(async () => { app = await startFixtureApp(); });
  afterAll(async () => { await app.close(); });
  const preview = (files: unknown, headers: Record<string, string> = {}) => raw(app, { method: 'POST', path: '/api/github/upload/preview', body: { files }, auth: false, headers });

  it('previews a picked folder: the folder name becomes the id, scripts are flagged', async () => {
    const r = await preview([f('fresh/SKILL.md', SKILL), f('fresh/notes.md', 'n'), f('fresh/scripts/run.sh', '#!/bin/sh\n'), f('fresh/.DS_Store', 'x')]);
    expect(r.status).toBe(200);
    expect(r.body.skills).toHaveLength(1);
    expect(r.body.skills[0]).toMatchObject({ id: 'fresh', path: 'fresh', name: 'Fresh Skill', description: 'Does fresh things', exists: false });
    expect(r.body.skills[0].files.map((x: any) => x.path).sort()).toEqual(['SKILL.md', 'notes.md', 'scripts/run.sh']);
    expect(r.body.skills[0].flags.scripts).toEqual(['scripts/run.sh']);
  });
  it('accepts a lone SKILL.md and marks existing ids', async () => {
    const r = await preview([f('SKILL.md', SKILL)]);
    expect(r.body.skills[0]).toMatchObject({ id: 'fresh-skill', path: '' });
    expect((await preview([f('alpha/SKILL.md', SKILL)])).body.skills[0].exists).toBe(true);
  });
  it('lists every skill of a folder that holds several', async () => {
    const r = await preview([f('pack/a/SKILL.md', SKILL), f('pack/b/SKILL.md', SKILL)]);
    expect(r.body.skills.map((s: any) => s.path)).toEqual(['pack/a', 'pack/b']);
  });
  it('reports SKILL_NOT_FOUND, bad paths, bad base64, non-UTF-8 and limits', async () => {
    const none = await preview([f('x/readme.md', 'hi')]);
    expect(none.status).toBe(400);
    expect(none.body).toMatchObject({ code: 'SKILL_NOT_FOUND' });
    expect((await preview([f('../SKILL.md', SKILL)])).status).toBe(400);
    expect((await preview([{ path: 'a/SKILL.md', data: '!!notbase64' }])).status).toBe(400);
    expect((await preview([f('a/SKILL.md', Buffer.from([0xff, 0xfe, 0xfd]))])).body.message).toMatch(/UTF-8/);
    expect((await preview([f('a/SKILL.md', SKILL), f('A/skill.md', 'x'), f('a/Notes.md', 'x'), f('a/notes.md', 'x')])).body.message).toMatch(/twice/);
    expect((await preview([f('a/SKILL.md', SKILL), f('a/big.bin', Buffer.alloc(5 * 1024 * 1024 + 1))])).body.message).toMatch(/MiB/);
    const many = [f('a/SKILL.md', SKILL), ...Array.from({ length: 200 }, (_, i) => f(`a/f${i}.md`, 'x'))];
    expect((await preview(many)).body.message).toMatch(/files \(limit 200\)/);
    expect((await preview([])).status).toBe(400);
  });
  it('does not execute or serve uploads: the preview only returns text', async () => {
    const r = await preview([f('a/SKILL.md', SKILL), f('a/x.js', 'throw new Error("ran")')]);
    expect(r.status).toBe(200);
    expect(r.body.skills[0].flags.scripts).toEqual(['x.js']);
  });
  it('rejects non-JSON content types', async () => {
    const res = await fetch(app.url.replace(/\/mcp$/, '/api/github/upload/preview'), { method: 'POST', headers: { 'content-type': 'text/plain' }, body: '{}' });
    expect(res.status).toBe(415);
  });
});

describe('upload pull request', () => {
  const good = (over: Record<string, unknown> = {}) => ({
    files: [f('fresh/SKILL.md', SKILL), f('fresh/notes.md', 'n'), f('fresh/scripts/run.sh', '#!/bin/sh\n'), f('fresh/.git/config', 'x')],
    skills: [{ path: 'fresh', id: 'fresh', category: 'engineering', tags: ['a'] }], ...over,
  });
  const run = async (fake: ReturnType<typeof fakeTarget>, body: unknown, headers: Record<string, string> = mail, token: string | null = 'tok') => {
    const app = await startFixtureApp(token ? { githubToken: token } : {}, { fetch: fake.fetch });
    try { return await raw(app, { method: 'POST', path: '/api/github/upload/pr', body, auth: false, headers }); } finally { await app.close(); }
  };

  it('requires sign-in, a server token and a same-site request', async () => {
    const fake = fakeTarget();
    expect((await run(fake, good(), {})).status).toBe(401);
    expect((await run(fake, good(), mail, null)).status).toBe(503);
    expect((await run(fake, good(), { ...mail, 'sec-fetch-site': 'cross-site' })).status).toBe(403);
    expect(posts(fake.calls)).toHaveLength(0);
  });

  it('opens a PR on a new branch that only adds files and one catalog line', async () => {
    const fake = fakeTarget();
    const r = await run(fake, good());
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ url: 'https://github.com/robertsinke/skills/pull/77', number: 77, files: 3 });
    const tree = fake.calls.find((c) => c.url.endsWith('/git/trees'))!.body;
    expect(tree.base_tree).toBe('c'.repeat(40));
    expect(tree.tree.map((t: any) => t.path)).toEqual(['skills/fresh/SKILL.md', 'skills/fresh/notes.md', 'skills/fresh/scripts/run.sh', 'catalog.ts.yaml']);
    expect(tree.tree.every((t: any) => t.mode === '100644')).toBe(true);
    expect(tree.tree.some((t: any) => t.path === 'skill-sources.json')).toBe(false);
    expect(tree.tree.at(-1).content).toBe('version: 1\nskills:\n  alpha: {category: engineering, tags: []}\n  fresh: {category: engineering, tags: [a]}\n  omega: {category: engineering, tags: []}\n');
    const commit = fake.calls.find((c) => c.url.endsWith('/git/commits') && c.method === 'POST')!.body;
    expect(commit.parents).toEqual(['b'.repeat(40)]);
    const ref = fake.calls.find((c) => c.url.endsWith('/git/refs'))!.body;
    expect(ref.ref).toMatch(/^refs\/heads\/add-skill\/upload-fresh-/);
    const blobs = fake.calls.filter((c) => c.url.endsWith('/git/blobs'));
    expect(Buffer.from(blobs[0]!.body.content, 'base64').toString()).toContain('Fresh Skill');
    const pr = fake.calls.find((c) => c.url.endsWith('/pulls'))!.body;
    expect(pr).toMatchObject({ base: 'main', title: 'Add skill (upload): fresh' });
    expect(pr.body).toContain('skills/fresh/scripts/run.sh');
    expect(pr.body).toContain('me@example.com');
    // Nothing writes to the base branch directly.
    expect(fake.calls.some((c) => c.method === 'PATCH' || c.method === 'PUT' || c.url.includes('/refs/heads/main') && c.method !== 'GET')).toBe(false);
  });

  it('refuses ids that exist in the library, in the catalog on main, or as an uncataloged folder', async () => {
    const fake = fakeTarget(['orphan']);
    expect((await run(fake, good({ skills: [{ path: 'fresh', id: 'alpha', category: 'engineering', tags: [] }] }))).body.message).toMatch(/already in the library/);
    expect((await run(fake, good({ skills: [{ path: 'fresh', id: 'omega', category: 'engineering', tags: [] }] }))).status).toBe(409);
    const orphan = await run(fake, good({ skills: [{ path: 'fresh', id: 'orphan', category: 'engineering', tags: [] }] }));
    expect(orphan.status).toBe(409);
    expect(orphan.body.message).toMatch(/already exists/);
    expect(posts(fake.calls)).toHaveLength(0);
  });

  it.each([
    ['bad id', { skills: [{ path: 'fresh', id: 'Bad_Id', category: 'engineering', tags: [] }] }, /Invalid id/],
    ['bad category', { skills: [{ path: 'fresh', id: 'fresh', category: 'nope', tags: [] }] }, /Unknown category/],
    ['bad tag', { skills: [{ path: 'fresh', id: 'fresh', category: 'engineering', tags: ['a]\nb'] }] }, /Invalid tag/],
    ['unknown path', { skills: [{ path: 'nope', id: 'fresh', category: 'engineering', tags: [] }] }, /No SKILL\.md/],
    ['traversing path', { skills: [{ path: '../x', id: 'fresh', category: 'engineering', tags: [] }] }, /Invalid path/],
    ['traversing file', { files: [f('../evil/SKILL.md', SKILL)] }, /Invalid file path/],
    ['no skills', { skills: [] }, /at least one/],
  ])('rejects %s before any write', async (_n, patch, msg) => {
    const fake = fakeTarget();
    const r = await run(fake, good(patch));
    expect(r.status).toBe(400);
    expect(r.body.message).toMatch(msg);
    expect(posts(fake.calls)).toHaveLength(0);
  });
});

describe('catalog preservation guard', () => {
  const before = 'version: 1\nskills:\n  a: {category: x, tags: []}\n  b: {category: x, tags: []}\n';
  const added = [{ id: 'c', category: 'x', tags: [] as string[] }];
  it('accepts a pure addition', () => { expect(() => assertCatalogOnlyGrew(before, before + '  c: {category: x, tags: []}\n', added)).not.toThrow(); });
  it('rejects an overwrite like #41, a dropped entry and a missing new entry', () => {
    expect(() => assertCatalogOnlyGrew(before, 'version: 1\nskills:\n  c: {category: x, tags: []}\n', added)).toThrow(/more than the new entries/);
    expect(() => assertCatalogOnlyGrew(before, 'version: 1\nskills:\n  a: {category: x, tags: []}\n  c: {category: x, tags: []}\n', added)).toThrow();
    expect(() => assertCatalogOnlyGrew(before, before, added)).toThrow(/missing/);
  });
});
