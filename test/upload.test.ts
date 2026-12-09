import { deflateRawSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { App } from '../src/app.js';
import { insertCatalogEntries } from '../src/catalogEdit.js';
import { parseUpload, readZip } from '../src/upload.js';
import { raw, startFixtureApp } from './helpers.js';

const crc = (b: Buffer): number => { let c, x = ~0; for (const byte of b) { c = (x ^ byte) & 0xff; for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1; x = (x >>> 8) ^ c; } return ~x >>> 0; };
interface Z { path: string; data: string | Buffer; mode?: number; store?: boolean }
/** Builds a zip in memory. `mode` is the unix mode (0o120777 = symlink). */
function zip(entries: Z[]): Buffer {
  const locals: Buffer[] = [], central: Buffer[] = [];
  let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.path), data = Buffer.from(e.data), method = e.store ? 0 : 8, comp = e.store ? data : deflateRawSync(data);
    const l = Buffer.alloc(30); l.writeUInt32LE(0x04034b50, 0); l.writeUInt16LE(20, 4); l.writeUInt16LE(method, 8); l.writeUInt32LE(crc(data), 14); l.writeUInt32LE(comp.length, 18); l.writeUInt32LE(data.length, 22); l.writeUInt16LE(name.length, 26);
    const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(0x031e, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(method, 10); c.writeUInt32LE(crc(data), 16); c.writeUInt32LE(comp.length, 20); c.writeUInt32LE(data.length, 24); c.writeUInt16LE(name.length, 28); c.writeUInt32LE(((e.mode ?? 0o100644) << 16) >>> 0, 38); c.writeUInt32LE(offset, 42);
    locals.push(l, name, comp); central.push(c, name); offset += 30 + name.length + comp.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}
const md = (name = 'Demo Skill', description = 'Does a demo thing.') => `---\nname: ${name}\ndescription: ${description}\n---\n\n# Demo\n`;
const archive = (entries: Z[], name = 'demo.zip') => ({ name, archive: zip(entries).toString('base64') });
const files = (list: Record<string, string>) => ({ name: 'folder', files: Object.entries(list).map(([path, c]) => ({ path, content: Buffer.from(c).toString('base64') })) });

describe('upload parsing (zip, .skill, folder)', () => {
  it('reads stored and deflated entries, and a .skill archive with a top folder', () => {
    const s = parseUpload(archive([{ path: 'my-skill/SKILL.md', data: md() }, { path: 'my-skill/notes.txt', data: 'hi', store: true }], 'my.skill'));
    expect(s.id).toBe('my-skill');
    expect(s.name).toBe('Demo Skill');
    expect(s.files.map(f => f.path).sort()).toEqual(['SKILL.md', 'notes.txt']);
  });
  it('accepts a SKILL.md at the archive root and names a root skill from its frontmatter name', () => {
    expect(parseUpload(archive([{ path: 'SKILL.md', data: md('Cool Thing') }], 'upload.zip')).id).toBe('cool-thing');
    expect(parseUpload(files({ 'SKILL.md': md() })).files).toHaveLength(1);
  });
  it('accepts skill.md and stores it as SKILL.md, as Skills Manager does', () => {
    expect(parseUpload(archive([{ path: 'x/skill.md', data: md() }])).files.map(f => f.path)).toEqual(['SKILL.md']);
  });
  it('accepts a folder upload (webkitdirectory paths)', () => {
    const s = parseUpload(files({ 'folder-skill/SKILL.md': md(), 'folder-skill/scripts/run.sh': '#!/bin/sh\n', '.DS_Store': 'x' }));
    expect(s.id).toBe('folder-skill');
    expect(s.scripts).toEqual(['scripts/run.sh']);
  });
  it('drops zip-slip, absolute, .git and symlink entries instead of writing them', () => {
    const s = parseUpload(archive([
      { path: 's/SKILL.md', data: md() }, { path: '../evil.txt', data: 'x' }, { path: '/abs.txt', data: 'x' }, { path: 's/..\\x.txt', data: 'x' },
      { path: 's/.git/config', data: 'x' }, { path: 's/link', data: '/etc/passwd', mode: 0o120777 }, { path: '__MACOSX/s/._SKILL.md', data: 'x' },
    ]));
    expect(s.files.map(f => f.path)).toEqual(['SKILL.md']);
  });
  it('rejects several skills, no SKILL.md, missing frontmatter, wrong extension and non-zip bytes', () => {
    expect(() => parseUpload(archive([{ path: 'a/SKILL.md', data: md() }, { path: 'b/SKILL.md', data: md() }]))).toThrow(/Multiple skill folders/);
    expect(() => parseUpload(archive([{ path: 'a/readme.md', data: 'x' }]))).toThrow(/No SKILL.md/);
    expect(() => parseUpload(archive([{ path: 'a/SKILL.md', data: '# no frontmatter' }]))).toThrow(/frontmatter/);
    expect(() => parseUpload({ name: 'a.tar', archive: Buffer.from('x').toString('base64') })).toThrow(/\.zip or \.skill/);
    expect(() => parseUpload({ name: 'a.zip', archive: Buffer.from('not a zip at all, definitely').toString('base64') })).toThrow(/Not a zip/);
    expect(() => parseUpload({ name: 'a.zip', archive: '***' })).toThrow(/base64/);
  });
  it('enforces size and file limits, including a zip bomb that lies about its size', () => {
    expect(() => parseUpload(archive([{ path: 'a/SKILL.md', data: md() }, { path: 'a/big.bin', data: Buffer.alloc(5 * 1024 * 1024 + 1, 1) }]))).toThrow(/too large|MiB/);
    const many = Array.from({ length: 201 }, (_, i) => [`f${i}.txt`, 'x'] as const);
    expect(() => parseUpload(files({ 'SKILL.md': md(), ...Object.fromEntries(many) }))).toThrow(/limit 200/);
    const z = zip([{ path: 'a/SKILL.md', data: md() }, { path: 'a/b.bin', data: Buffer.alloc(100_000, 0) }]);
    const cd = z.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]), z.indexOf(Buffer.from('b.bin')) - 100); // central header of b.bin
    z.writeUInt32LE(10, cd + 24); // declare 10 bytes, actually inflates to 100000
    expect(() => readZip(z)).toThrow(/Cannot read|declared size/);
  });
  it('never executes uploaded code: scripts are only listed', () => {
    const s = parseUpload(files({ 's/SKILL.md': md(), 's/scripts/x.js': 'throw new Error("ran");', 's/a.py': 'raise SystemExit(9)' }));
    expect(s.scripts.sort()).toEqual(['a.py', 'scripts/x.js']);
  });
});

const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
const baseSha = 'c'.repeat(40);
const catalog = 'version: 1\ncategories: [engineering, product, knowledge, modes]\nskills:\n  # keep me\n  alpha: {category: engineering, tags: [a]}\n  zed: {category: product, tags: []}\n';
function fake(opts: { collide?: boolean } = {}) {
  const writes: { path: string; body: any }[] = [];
  const fetcher: typeof fetch = async (input, init) => {
    const url = new URL(String(input)), path = url.pathname;
    if (init?.method === 'POST') { const body = JSON.parse(String(init.body)); writes.push({ path, body }); return path.endsWith('/pulls') ? json({ html_url: 'https://github.com/o/r/pull/9', number: 9 }) : json({ sha: 'd'.repeat(40) }); }
    if (path.endsWith('/git/ref/heads/main')) return json({ object: { sha: baseSha } });
    if (path.endsWith(`/git/commits/${baseSha}`)) return json({ tree: { sha: 'e'.repeat(40) } });
    if (path.endsWith('/contents/skill-sources.json')) return json({ encoding: 'base64', content: Buffer.from('{}').toString('base64') });
    if (/\/contents\/catalog(?:\.ts)?\.yaml$/.test(path)) return json({ encoding: 'base64', content: Buffer.from(catalog).toString('base64') });
    if (path.endsWith(`/git/trees/${baseSha}`)) return json({ tree: opts.collide ? [{ path: 'skills/taken/SKILL.md', type: 'blob', mode: '100644', size: 1, sha: '1' }] : [] });
    return json({ message: 'unexpected request' }, 500);
  };
  return { fetcher, writes };
}
const mail = { 'cf-access-authenticated-user-email': 'test@example.com' };
const post = (app: App, path: string, body: unknown, headers: Record<string, string> = mail) => raw(app, { method: 'POST', path, body, headers, auth: false });
const req = (over: Record<string, unknown> = {}) => ({ ...archive([{ path: 'new-skill/SKILL.md', data: md() }, { path: 'new-skill/scripts/go.sh', data: '#!/bin/sh\n', mode: 0o100755 }]), category: 'engineering', tags: ['up'], ...over });

describe('single .md upload', () => {
  const b64 = (s: string): string => Buffer.from(s).toString('base64');
  it('stores a bare foo.md as SKILL.md, via files and via archive, with the id from the frontmatter name', () => {
    for (const body of [{ name: 'foo.md', files: [{ path: 'foo.md', content: b64(md('Cool Thing')) }] }, { name: 'foo.md', archive: b64(md('Cool Thing')) }]) {
      const s = parseUpload(body);
      expect(s.files.map(f => f.path)).toEqual(['SKILL.md']);
      expect(s.id).toBe('cool-thing');
      expect(s.description).toBe('Does a demo thing.');
    }
  });
  it('rejects a folder upload holding only a non-SKILL .md', () => {
    expect(() => parseUpload({ name: 'myfolder', files: [{ path: 'myfolder/readme.md', content: b64(md()) }] })).toThrow(/No SKILL.md found/);
  });
  it('falls back to the file name for the id of a bare .md', () => {
    const s = parseUpload({ name: 'My_Notes.MD', files: [{ path: 'My_Notes.MD', content: b64('---\nname: "!!!"\ndescription: d\n---\n') }] });
    expect(s.files.map(f => f.path)).toEqual(['SKILL.md']);
    expect(s.id).toBe('my-notes');
    expect(() => parseUpload({ name: 'x.md', archive: b64('# no frontmatter') })).toThrow(/frontmatter/);
  });
  it('rejects a bare .md without frontmatter', () => {
    expect(() => parseUpload({ name: 'foo.md', files: [{ path: 'foo.md', content: b64('# nothing') }] })).toThrow(/frontmatter/);
  });
  it('still rejects a .md plus other loose files without SKILL.md', () => {
    expect(() => parseUpload(files({ 'foo.md': md(), 'notes.txt': 'x' }))).toThrow(/No SKILL.md/);
  });
  it('keeps a bare SKILL.md working', () => {
    expect(parseUpload(files({ 'SKILL.md': md('Bare One') })).id).toBe('bare-one');
  });
});

describe('upload API', () => {
  let app: App, gh: ReturnType<typeof fake>, noToken: App;
  beforeAll(async () => { gh = fake(); app = await startFixtureApp({ githubToken: 'test' }, { fetch: gh.fetcher }); noToken = await startFixtureApp({}, { fetch: gh.fetcher }); });
  afterAll(async () => { await app.close(); await noToken.close(); });

  it('previews without writing anything', async () => {
    const r = await post(app, '/api/upload/preview', req());
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ id: 'new-skill', name: 'Demo Skill', exists: false, scripts: ['scripts/go.sh'] });
    expect(gh.writes).toHaveLength(0);
  });
  it('flags an id that is already in the library and refuses to overwrite it', async () => {
    const r = await post(app, '/api/upload/preview', { ...req(), id: 'alpha' });
    expect(r.body.exists).toBe(true);
    const w = await post(app, '/api/upload/pr', { ...req(), id: 'alpha' });
    expect(w.status).toBe(409);
    expect(gh.writes).toHaveLength(0);
  });
  it('opens a PR that adds the files and one catalog entry, keeping every existing entry and leaving skill-sources alone', async () => {
    const r = await post(app, '/api/upload/pr', req());
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ url: 'https://github.com/o/r/pull/9', number: 9, files: 3 });
    const tree = gh.writes.find(w => w.path.endsWith('/git/trees'))!.body.tree as { path: string; mode: string; content?: string }[];
    expect(tree.map(t => t.path).sort()).toEqual(['catalog.ts.yaml', 'skills/new-skill/SKILL.md', 'skills/new-skill/scripts/go.sh']);
    expect(tree.find(t => t.path.endsWith('go.sh'))!.mode).toBe('100755');
    const cat = tree.find(t => t.path === 'catalog.ts.yaml')!.content!;
    expect(cat).toBe(insertCatalogEntries(catalog, [{ id: 'new-skill', category: 'engineering', tags: ['up'] }]));
    for (const k of ['# keep me', 'alpha: {category: engineering, tags: [a]}', 'zed: {category: product, tags: []}']) expect(cat).toContain(k);
    expect(gh.writes.some(w => JSON.stringify(w.body).includes('skill-sources'))).toBe(false);
    expect(gh.writes.find(w => w.path.endsWith('/pulls'))!.body.body).toContain('scripts/go.sh');
  });
  // Ported from #45: checks #46's suite did not cover.
  it('rejects a tag that would break the catalog line, before any write', async () => {
    const n = gh.writes.length;
    const r = await post(app, '/api/upload/pr', req({ tags: ['a]\nb'] }));
    expect(r.status).toBe(400);
    expect(gh.writes).toHaveLength(n);
  });
  it('refuses an id that is already a catalog key on main, even when no library entry or folder shows it', async () => {
    const n = gh.writes.length;
    const r = await post(app, '/api/upload/pr', req({ id: 'zed' }));
    expect(r.status).toBe(409);
    expect(gh.writes).toHaveLength(n);
  });
  it('refuses a cross-site request and writes nothing', async () => {
    const n = gh.writes.length;
    const r = await raw(app, { method: 'POST', path: '/api/upload/pr', body: req(), headers: { ...mail, 'sec-fetch-site': 'cross-site' }, auth: false });
    expect(r.status).toBe(403);
    expect(gh.writes).toHaveLength(n);
  });
  it('opens the PR on a new branch and never writes to the base branch', async () => {
    const g = fake(); const a = await startFixtureApp({ githubToken: 'test' }, { fetch: g.fetcher });
    expect((await post(a, '/api/upload/pr', req())).status).toBe(200);
    const ref = g.writes.find(w => w.path.endsWith('/git/refs'))!.body;
    expect(ref.ref).toMatch(/^refs\/heads\/(?!main$).+/);
    const tree = g.writes.find(w => w.path.endsWith('/git/trees'))!.body;
    expect(tree.base_tree).toBe('e'.repeat(40));
    expect(g.writes.every(w => !w.path.includes('/refs/heads/main'))).toBe(true);
    await a.close();
  });
  it('refuses a folder that already exists in the target repository', async () => {
    const g = fake({ collide: true }); const a = await startFixtureApp({ githubToken: 'test' }, { fetch: g.fetcher });
    const r = await post(a, '/api/upload/pr', req({ id: 'taken' }));
    expect(r.status).toBe(409); expect(g.writes).toHaveLength(0);
    await a.close();
  });
  it('validates category, tags, id, auth, content type, token and body size', async () => {
    expect((await post(app, '/api/upload/pr', req({ category: 'nope' }))).status).toBe(400);
    expect((await post(app, '/api/upload/pr', req({ tags: ['bad tag'] }))).status).toBe(400);
    expect((await post(app, '/api/upload/pr', req({ id: 'Bad_ID' }))).status).toBe(400);
    expect((await post(app, '/api/upload/pr', req(), {})).status).toBe(401);
    expect((await raw(app, { method: 'POST', path: '/api/upload/pr', body: req(), headers: { ...mail, origin: 'https://evil.example' }, auth: false })).status).toBe(403);
    expect((await post(noToken, '/api/upload/pr', req())).status).toBe(503);
    const res = await fetch(app.url.replace(/\/mcp$/, '/api/upload/preview'), { method: 'POST', headers: { 'content-type': 'text/plain', ...mail }, body: '{}' });
    expect(res.status).toBe(415);
    const big = await post(app, '/api/upload/preview', { name: 'a.zip', archive: 'A'.repeat(11 * 1024 * 1024) });
    expect(big.status).toBe(413);
  });
});
