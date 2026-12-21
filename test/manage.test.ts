import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { App } from '../src/app.js';
import { editCatalogEntry, insertCatalogCategory, removeCatalogEntry } from '../src/catalogEdit.js';
import { unifiedDiff, validateSources, formatSources } from '../src/manage.js';
import { raw, startFixtureApp } from './helpers.js';

const oldSha = 'a'.repeat(40), newSha = 'b'.repeat(40), baseSha = 'c'.repeat(40);
const catalog = 'version: 1\nskills:\n  # alpha comment\n  alpha: {category: engineering, tags: [old]}\n  # bulky comment\n  bulky:\n    category: engineering # keep\n    tags: [old]\n    exclude_glob: [x]\n';
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
const sources = { alpha: { repo: 'o/r', path: 'skills/a', ref: 'main', sha: oldSha, importedAt: '2026-01-01T00:00:00.000Z' }, bulky: { repo: 'o/r', path: 'skills/a', ref: 'main', sha: oldSha, importedAt: '2026-01-01T00:00:00.000Z' } };
function fake() {
  const writes: { path: string; body: any }[] = [];
  const fetcher: typeof fetch = async (input, init) => {
    const url = new URL(String(input)); const path = url.pathname;
    if (init?.method === 'POST') {
      const body = JSON.parse(String(init.body)); writes.push({ path, body });
      if (path.endsWith('/pulls')) return json({ html_url: 'https://github.com/o/r/pull/1', number: 1 });
      return json({ sha: 'd'.repeat(40) });
    }
    if (url.hostname === 'raw.githubusercontent.com') return new Response(path.includes('removed') ? 'removed\n' : path.includes('added') ? 'added\n' : path.includes(oldSha) ? 'old\n' : 'new\n');
    if (path.endsWith('/git/ref/heads/main')) return json({ object: { sha: baseSha } });
    if (path.endsWith(`/git/commits/${baseSha}`)) return json({ tree: { sha: 'e'.repeat(40) } });
    if (path.endsWith('/contents/skill-sources.json')) return json({ encoding: 'base64', content: Buffer.from(JSON.stringify(sources)).toString('base64') });
    if (/\/contents\/catalog(?:\.ts)?\.yaml$/.test(path)) return json({ encoding: 'base64', content: Buffer.from(catalog).toString('base64') });
    if (path.endsWith('/commits/main') || path.endsWith(`/commits/${newSha}`)) return json({ sha: newSha });
    const file = (name: string, sha: string) => ({ path: `skills/a/${name}`, type: 'blob', mode: '100644', size: 10, sha });
    if (path.endsWith(`/git/trees/${oldSha}`)) return json({ tree: [file('SKILL.md', '1'), file('removed.txt', '2'), file('same.txt', '3')] });
    if (path.endsWith(`/git/trees/${newSha}`)) return json({ tree: [file('SKILL.md', '4'), file('added.txt', '5'), file('same.txt', '3')] });
    if (path.endsWith(`/git/trees/${baseSha}`)) return json({ tree: [{ ...file('SKILL.md', 'local'), path: 'skills/alpha/SKILL.md' }, { ...file('removed.txt', '2'), path: 'skills/alpha/removed.txt' }, { ...file('same.txt', '3'), path: 'skills/alpha/same.txt' }, { ...file('extra.txt', '6'), path: 'skills/alpha/extra.txt' }, { ...file('SKILL.md', '1'), path: 'skills/bulky/SKILL.md' }] });
    return json({ message: 'unexpected request' }, 500);
  };
  return { fetcher, writes };
}
const mail = { 'cf-access-authenticated-user-email': 'test@example.com' };
const post = (app: App, path: string, body: unknown, headers: Record<string, string> = mail) => raw(app, { method: 'POST', path, body, headers, auth: false });

describe('recorded sources', () => {
  it('contains sorted, valid sources for existing skill directories', () => {
    const text = readFileSync('skill-sources.json', 'utf8');
    const sources = JSON.parse(text);
    const keys = Object.keys(sources);
    expect(keys).toEqual([...keys].sort());
    expect(text).toBe(JSON.stringify(sources, null, 2) + '\n');
    for (const [id, value] of Object.entries(sources)) {
      const source = value as { repo: string; path: string; ref: string; sha: string | null; importedAt: string };
      expect(statSync(join('skills', id)).isDirectory()).toBe(true);
      expect(source.repo).toMatch(/^[^/]+\/[^/]+$/);
      expect(typeof source.path).toBe('string');
      expect(source.ref).toEqual(expect.any(String));
      expect(source.ref.length).toBeGreaterThan(0);
      expect(new Date(source.importedAt).toISOString()).toBe(source.importedAt);
      expect(source.sha).toMatch(/^[0-9a-f]{40}$/);
    }
  });
});
describe('catalog text and diffs', () => {
  it('edits flow and block entries without discarding other fields or comments', () => {
    expect(editCatalogEntry(catalog, 'alpha', 'product', ['new'])).toContain('alpha: {category: product, tags: [new]}');
    expect(editCatalogEntry(catalog, 'bulky', 'product', ['new'])).toContain('category: product # keep\n    tags: [new]\n    exclude_glob: [x]');
    expect(removeCatalogEntry(catalog, 'alpha')).not.toContain('# alpha comment');
    expect(removeCatalogEntry(catalog, 'bulky')).not.toContain('exclude_glob');
    expect(insertCatalogCategory('version: 1\ncategories:\n  - engineering\nskills:\n  alpha: {category: engineering, tags: []}\n', 'research')).toContain('  - engineering\n  - research\n');
    expect(insertCatalogCategory('version: 1\ncategories: [engineering, product]\nskills:\n', 'research')).toContain('categories: [engineering, product, research]');
  });
  it('provides unified text diffs and skips binary or large files', () => {
    const bytes = (s: string) => new TextEncoder().encode(s);
    expect(unifiedDiff('a', bytes('old\n'), bytes('new\n'))).toContain('@@ -1,1 +1,1 @@\n-old\n+new');
    expect(unifiedDiff('a', bytes('\0'), bytes(''))).toBeUndefined();
    expect(unifiedDiff('a', new Uint8Array(131073), bytes(''))).toBeUndefined();
  });
});
describe('management API', () => {
  let app: App, noToken: App, gh: ReturnType<typeof fake>;
  beforeAll(async () => { gh = fake(); app = await startFixtureApp({ githubToken: 'test' }, { fetch: gh.fetcher }); noToken = await startFixtureApp({}, { fetch: gh.fetcher }); });
  afterAll(async () => { await app.close(); await noToken.close(); });
  it('returns sources and reports all update statuses and local changes', async () => {
    expect((await raw(app, { method: 'GET', path: '/api/skills/alpha/source', auth: false })).body).toMatchObject(sources.alpha);
    expect((await raw(app, { method: 'GET', path: '/api/skills/nested/source', auth: false })).body).toEqual({ localOnly: true });
    expect((await raw(app, { method: 'GET', path: '/api/skills/kw_plan/source', auth: false })).body).toEqual({ localOnly: true });
    expect((await raw(app, { method: 'GET', path: '/api/skills/kw-plan', auth: false })).body.folder).toBe('kw_plan');
    const r = await post(app, '/api/github/updates/check', { id: 'alpha' }, {});
    expect(r.status).toBe(200); expect(r.body.localChanges).toEqual(['SKILL.md', 'extra.txt']);
    expect(r.body.files.map((f: any) => f.status)).toEqual(['modified', 'added', 'removed', 'unchanged']);
    expect(r.body.files[0].diff).toContain('-old\n+new');
  });
  it('rejects missing, null and malformed source pins', () => {
    for (const sha of [null, undefined, 'abc']) {
      const invalid = { alpha: { ...sources.alpha, sha } };
      expect(() => validateSources(invalid)).toThrow();
      expect(() => formatSources(invalid as never)).toThrow();
    }
  });
  it('creates an update tree with replacements, deletions and bumped source', async () => {
    gh.writes.length = 0;
    expect((await post(app, '/api/github/updates/pr', { id: 'alpha', toSha: newSha })).status).toBe(200);
    const tree = gh.writes.find(w => w.path.endsWith('/git/trees'))!.body.tree;
    expect(tree).toContainEqual(expect.objectContaining({ path: 'skills/alpha/removed.txt', sha: null }));
    expect(tree).toContainEqual(expect.objectContaining({ path: 'skills/alpha/extra.txt', sha: null }));
    expect(tree).toContainEqual(expect.objectContaining({ path: 'skills/alpha/added.txt', sha: expect.any(String) }));
    expect(tree).toContainEqual(expect.objectContaining({ path: 'skills/alpha/SKILL.md', sha: expect.any(String) }));
    expect(JSON.parse(tree.find((x: any) => x.path === 'skill-sources.json').content).alpha.sha).toBe(newSha);
    expect(gh.writes.find(w => w.path.endsWith('/pulls'))!.body.body).toContain('extra.txt');
  });
  it('validates edits and builds catalog and markdown edits', async () => {
    expect((await post(app, '/api/github/edit/pr', { id: 'alpha', skillMd: 'no frontmatter' })).status).toBe(400);
    expect((await post(app, '/api/github/edit/pr', { id: 'alpha', tags: ['bad tag'] })).status).toBe(400);
    expect((await post(app, '/api/github/edit/pr', { id: 'alpha', category: 'not-a-real-category' })).status).toBe(400);
    gh.writes.length = 0;
    expect((await post(app, '/api/github/edit/pr', { id: 'bulky', category: 'product', tags: ['ok'], skillMd: '---\nname: bulky\ndescription: test\n---\n' })).status).toBe(200);
    const tree = gh.writes.find(w => w.path.endsWith('/git/trees'))!.body.tree;
    const catalogs = tree.filter((e: any) => e.path.startsWith('catalog'));
    expect(catalogs.map((e: any) => e.path)).toEqual(['catalog.ts.yaml']);
    expect(catalogs.every((e: any) => e.content.includes('category: product # keep'))).toBe(true);
  });
  it('requires confirmation and removes files, catalogs and metadata', async () => {
    expect((await post(app, '/api/github/remove/pr', { id: 'alpha', confirm: 'no' })).status).toBe(400);
    for (const id of ['alpha', 'bulky']) {
      gh.writes.length = 0; expect((await post(app, '/api/github/remove/pr', { id, confirm: id })).status).toBe(200);
      const tree = gh.writes.find(w => w.path.endsWith('/git/trees'))!.body.tree;
      expect(tree).toContainEqual(expect.objectContaining({ path: `skills/${id}/SKILL.md`, sha: null }));
      const catalogs = tree.filter((e: any) => e.path.startsWith('catalog'));
      expect(catalogs.map((e: any) => e.path)).toEqual(['catalog.ts.yaml']);
      expect(catalogs.every((e: any) => !e.content.includes(`${id}:`))).toBe(true);
      expect(JSON.parse(tree.find((e: any) => e.path === 'skill-sources.json').content)[id]).toBeUndefined();
    }
  });
  it.each(['/api/github/updates/pr', '/api/github/edit/pr', '/api/github/remove/pr', '/api/github/detach/pr'])('enforces all write guards on %s', async path => {
    const body = { id: 'alpha' };
    expect((await post(app, path, body, {})).status).toBe(401);
    expect((await post(noToken, path, body)).status).toBe(503);
    expect((await post(app, path, body, { ...mail, 'content-type': 'text/plain' })).status).toBe(415);
    expect((await post(app, path, body, { ...mail, 'sec-fetch-site': 'cross-site' })).status).toBe(403);
    expect((await post(app, path, body, { ...mail, origin: 'https://evil.example' })).status).toBe(403);
  });
  it('opens a detach PR that only drops the source record', async () => {
    expect((await post(app, '/api/github/detach/pr', { id: 'nested' })).status).toBe(404);
    expect((await post(app, '/api/github/detach/pr', { id: 'nope' })).status).toBe(404);
    expect((await post(app, '/api/github/detach/pr', { id: '../x' })).status).toBe(400);
    gh.writes.length = 0;
    const result = await post(app, '/api/github/detach/pr', { id: 'alpha' });
    expect(result.status).toBe(200);
    expect(result.body.branch).toMatch(/^skills-ui\/detach-skill-alpha-/);
    const tree = gh.writes.find(w => w.path.endsWith('/git/trees'))!.body.tree;
    expect(tree).toHaveLength(1);
    expect(tree[0].path).toBe('skill-sources.json');
    expect(JSON.parse(tree[0].content).alpha).toBeUndefined();
    expect(JSON.parse(tree[0].content).bulky).toMatchObject(sources.bulky);
    expect(gh.writes.find(w => w.path.endsWith('/pulls'))!.body.title).toBe('Keep as standalone: alpha');
    expect(gh.writes.find(w => w.path.endsWith('/pulls'))!.body.body).toContain('Keeps alpha as standalone');
  });
});

describe('editPr createCategory', () => {
  it('inserts a new category when createCategory is true and still rejects unknown categories otherwise', async () => {
    const writes: { path: string; body: any }[] = [];
    const catalogWithCats = 'version: 1\ncategories:\n  - engineering\n  - product\n  - knowledge\n  - modes\nskills:\n  alpha: {category: engineering, tags: [old]}\n';
    const fetcher: typeof fetch = async (input, init) => {
      const url = new URL(String(input)); const path = url.pathname;
      if (init?.method === 'POST') {
        const body = JSON.parse(String(init.body)); writes.push({ path, body });
        if (path.endsWith('/pulls')) return json({ html_url: 'https://github.com/o/r/pull/2', number: 2 });
        return json({ sha: 'd'.repeat(40) });
      }
      if (path.endsWith('/git/ref/heads/main')) return json({ object: { sha: baseSha } });
      if (path.endsWith(`/git/commits/${baseSha}`)) return json({ tree: { sha: 'e'.repeat(40) } });
      if (/\/contents\/catalog(?:\.ts)?\.yaml$/.test(path)) return json({ encoding: 'base64', content: Buffer.from(catalogWithCats).toString('base64') });
      return json({ message: 'unexpected request' }, 500);
    };
    const app = await startFixtureApp({ githubToken: 'test' }, { fetch: fetcher });
    try {
      expect((await post(app, '/api/github/edit/pr', { id: 'alpha', category: 'research' })).status).toBe(400);
      expect((await post(app, '/api/github/edit/pr', { id: 'alpha', category: 'Research', createCategory: true })).status).toBe(400);
      writes.length = 0;
      expect((await post(app, '/api/github/edit/pr', { id: 'alpha', category: 'research', createCategory: true })).status).toBe(200);
      const catalog = writes.find(w => w.path.endsWith('/git/trees'))!.body.tree.find((e: any) => e.path === 'catalog.ts.yaml').content;
      expect(catalog).toContain('  - modes\n  - research\n');
      expect(catalog).toContain('alpha: {category: research, tags: [old]}');
    } finally {
      await app.close();
    }
  });
});
