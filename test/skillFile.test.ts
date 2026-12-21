import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync, cpSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startApp, type App } from '../src/app.js';
import { requireUiFilePath } from '../src/library.js';
import { HttpError } from '../src/skillssh.js';
import { FIXTURE_CATALOG, FIXTURE_SKILLS, cfg, raw } from './helpers.js';

let app: App;
let skillsDir: string;

beforeAll(async () => {
  const root = mkdtempSync(join(tmpdir(), 'skills-files-'));
  skillsDir = join(root, 'skills');
  cpSync(FIXTURE_SKILLS, skillsDir, { recursive: true });
  writeFileSync(join(skillsDir, 'alpha', 'notes.txt'), 'hello notes\n');
  writeFileSync(join(skillsDir, 'alpha', 'blob.bin'), Buffer.from([0x00, 0x01, 0x02]));
  writeFileSync(join(skillsDir, 'alpha', 'huge.txt'), 'x'.repeat(256 * 1024 + 1));
  mkdirSync(join(skillsDir, 'alpha', 'folder'));
  writeFileSync(join(root, 'outside.txt'), 'secret\n');
  symlinkSync(join(root, 'outside.txt'), join(skillsDir, 'alpha', 'escape.txt'));
  symlinkSync(join(skillsDir, 'alpha', 'notes.txt'), join(skillsDir, 'alpha', 'inside-link.txt'));
  const catalogFile = join(root, 'catalog.yaml');
  cpSync(FIXTURE_CATALOG, catalogFile);
  app = await startApp(cfg({ skillsDir, catalogFile }), () => {});
});
afterAll(async () => { await app.close(); });

const get = (path: string) => raw(app, { method: 'GET', path, auth: false });

describe('skill file listing and content', () => {
  it('lists SKILL.md first with sizes and keeps the old files string array', async () => {
    const detail = await get('/api/skills/alpha');
    expect(detail.status).toBe(200);
    expect(Array.isArray(detail.body.files)).toBe(true);
    expect(detail.body.files.every((f: unknown) => typeof f === 'string')).toBe(true);
    expect(detail.body.fileSizes[0].path).toBe('SKILL.md');
    const rest = detail.body.fileSizes.slice(1).map((f: { path: string }) => f.path);
    expect(rest).toEqual([...rest].sort());
    expect(detail.body.fileSizes.find((f: { path: string }) => f.path === 'notes.txt').size).toBe(12);
  });

  it('returns UTF-8 text and marks NUL payloads as binary', async () => {
    const text = await get('/api/skills/alpha/file?path=notes.txt');
    expect(text.status).toBe(200);
    expect(text.body).toEqual({ path: 'notes.txt', size: 12, content: 'hello notes\n', binary: false });
    const bin = await get('/api/skills/alpha/file?path=blob.bin');
    expect(bin.body).toMatchObject({ path: 'blob.bin', binary: true, content: null });
    const md = await get('/api/skills/alpha/file?path=SKILL.md');
    expect(md.body.content).toContain('# Alpha');
    const linked = await get('/api/skills/alpha/file?path=inside-link.txt');
    expect(linked.body.content).toBe('hello notes\n');
  });

  it.each([
    ['missing path', '/api/skills/alpha/file'],
    ['leading slash', '/api/skills/alpha/file?path=/SKILL.md'],
    ['dot dot', '/api/skills/alpha/file?path=../hidden/SKILL.md'],
    ['encoded dot dot', '/api/skills/alpha/file?path=%2e%2e/hidden/SKILL.md'],
    ['backslash', '/api/skills/alpha/file?path=references\\guide.md'],
    ['nul', '/api/skills/alpha/file?path=notes.txt%00.md'],
    ['.git segment', '/api/skills/alpha/file?path=.git/config'],
    ['symlink escape', '/api/skills/alpha/file?path=escape.txt'],
    ['directory', '/api/skills/alpha/file?path=folder'],
  ])('rejects %s', async (_name, path) => {
    expect((await get(path)).status).toBe(400);
  });

  it('returns 404 for unknown skills or missing files and 413 for oversized files', async () => {
    expect((await get('/api/skills/missing/file?path=SKILL.md')).status).toBe(404);
    expect((await get('/api/skills/alpha/file?path=nope.txt')).status).toBe(404);
    expect((await get('/api/skills/alpha/file?path=huge.txt')).status).toBe(413);
  });

  it('validates paths before touching disk', () => {
    expect(() => requireUiFilePath(null)).toThrow(HttpError);
    expect(() => requireUiFilePath('..')).toThrow(HttpError);
    expect(() => requireUiFilePath('a/../../b')).toThrow(HttpError);
  });
});
