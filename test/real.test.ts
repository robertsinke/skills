import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { SkillsClient } from '@modelcontextprotocol/client/ext/skills';
import type { App } from '../src/app.js';
import { flattenMetadata, parseFrontmatter, rewriteName } from '../src/frontmatter.js';
import { startApp } from '../src/app.js';
import { KEY, REAL_CATALOG, REAL_REPO, REAL_SKILLS, connect, cfg } from './helpers.js';

const have = existsSync(join(REAL_SKILLS)) && existsSync(join(REAL_REPO, '.git'));
const ARCHIFY_EXCLUDED = [
  'examples/subscription-billing-rendered.html',
  'examples/tree-archify-repository-rendered.html',
  'examples/class-payment-processors-rendered.html',
  'examples/timeline-archify-dev-activity-rendered.html',
  'examples/waterfall-example-rebuild-rendered.html',
];
const FLATTENED = ['baoyu-article-illustrator', 'i-have-adhd', 'imessage', 'macos-computer-use'];

/** `category/name/SKILL.md: … (skill skipped)` — kept on the compat tools, omitted from skills/list. */
const skippedByExtension = (warnings: readonly string[]): string[] => warnings
  .filter((w) => w.includes('(skill skipped)'))
  .map((w) => {
    const parts = w.slice(0, w.indexOf(':')).split('/').filter((p) => p !== 'SKILL.md');
    return parts[parts.length - 1]!;
  })
  .sort();

let app: App;
beforeAll(async () => {
  if (have) app = await startApp(cfg({ skillsDir: REAL_SKILLS, catalogFile: REAL_CATALOG }), () => {});
});
afterAll(async () => { await app?.close(); });

describe.skipIf(!have)('real library', () => {
  it('catalogues every folder and serves every non-excluded entry', async () => {
    expect(await app.library.uncataloged()).toEqual([]);
    const served = app.library.catalog.served.map((e) => e.name).sort();
    const expected = app.library.catalog.entries.filter((e) => !e.exclude).map((e) => e.name).sort();
    expect(served).toEqual(expected);
    expect(served.length).toBeGreaterThan(0);
  });

  it('excluded catalog entries are unreachable on every surface', async () => {
    const c = await connect(app, { ext: false, era: '2025-11-25' });
    const ext = await connect(app, { ext: true, era: '2025-11-25' });
    const listed = new Set(((await c.callTool({ name: 'list_skills', arguments: {} })).structuredContent as { result: { id: string }[] }).result.map((s) => s.id));
    const skills = new SkillsClient(ext);
    const extUris = (await skills.list()).skills.map((s) => s.uri);
    for (const e of app.library.catalog.entries.filter((x) => x.exclude)) {
      expect(listed.has(e.name)).toBe(false);
      expect(extUris.some((u) => u.includes(`/${e.name}/`))).toBe(false);
      for (const ref of [e.name, e.folder, `${e.category}/${e.name}`]) {
        expect((await c.callTool({ name: 'load_skill', arguments: { skill_id: ref } })).isError).toBe(true);
        expect((await c.callTool({ name: 'read_skill_file', arguments: { skill_id: ref, relative_path: 'SKILL.md' } })).isError).toBe(true);
      }
      for (const uri of [`skill://${e.name}`, `skill://${e.name}/SKILL.md`, `skill://${e.category}/${e.name}`, `skill://${e.category}/${e.name}/SKILL.md`]) {
        await expect(c.readResource({ uri })).rejects.toThrow();
        await expect(ext.readResource({ uri })).rejects.toThrow();
      }
    }
    await c.close(); await ext.close();
  });

  it('kw- aliases: served names, folder ids and category URIs all resolve', async () => {
    const c = await connect(app, { ext: false, era: '2025-11-25' });
    for (const n of ['brainstorm', 'compound', 'confidence', 'plan', 'review', 'work']) {
      const a = await c.callTool({ name: 'load_skill', arguments: { skill_id: `kw-${n}` } });
      const b = await c.callTool({ name: 'load_skill', arguments: { skill_id: `kw_${n}` } });
      expect(a.isError).not.toBe(true);
      expect(a.content).toEqual(b.content);
      for (const uri of [`skill://kw-${n}`, `skill://knowledge/kw-${n}/SKILL.md`, `skill://kw_${n}`]) expect((await c.readResource({ uri })).contents[0]).toBeDefined();
    }
    await c.close();
  });

  it('list_skills returns every served skill with category, tags and uri', async () => {
    const c = await connect(app, { ext: false, era: '2025-11-25' });
    const res = ((await c.callTool({ name: 'list_skills', arguments: {} })).structuredContent as { result: { id: string; category: string; tags: string[]; uri: string }[] }).result;
    expect(res).toHaveLength(app.library.catalog.served.length);
    expect(res.every((s) => s.category && Array.isArray(s.tags))).toBe(true);
    expect(res.map((s) => s.id)).toContain('domain-model');
    expect(res.every((s) => s.uri === `skill://${s.category}/${s.id}/SKILL.md`)).toBe(true);
    await c.close();
  });
});

describe.skipIf(!have)('archify: exclude_glob keeps it inside the Skills extension limits', () => {
  it('skills/list includes archify and omits only skills the extension skips', async () => {
    const ext = await connect(app, { ext: true, era: '2025-11-25' });
    const { skills } = await new SkillsClient(ext).list();
    const skipped = skippedByExtension(app.warnings);
    const served = app.library.catalog.served;
    expect(skipped, 'every served skill must be valid for skills/list').toEqual([]);
    expect(skills).toHaveLength(served.length - skipped.length);
    expect(skills.map((s) => s.uri)).toContain('skill://communication/archify/SKILL.md');
    for (const name of skipped) {
      const entry = served.find((e) => e.name === name);
      expect(entry, name).toBeDefined();
      expect(skills.some((s) => s.uri === `skill://${entry!.category}/${name}/SKILL.md`)).toBe(false);
    }
    await ext.close();
  });

  it('serves ~13,458 KiB in <= 512 files, under 16 MiB, without exactly the 5 excluded examples', async () => {
    const entry = app.library.catalog.resolve('archify');
    expect(entry.excludeGlob).toEqual(ARCHIFY_EXCLUDED);
    const served = await app.library.allFiles(entry);
    const onDisk = walk(join(REAL_SKILLS, 'archify'));
    expect(onDisk.filter((f) => !served.includes(f)).sort()).toEqual([...ARCHIFY_EXCLUDED].sort());
    expect(served.length).toBeLessThanOrEqual(512);
    expect(served).toHaveLength(onDisk.length - 5);
    let bytes = 0;
    for (const f of served) bytes += (await app.files.read(`communication/archify/${f}`)).byteLength;
    const kib = bytes / 1024;
    console.log(`archify served: ${served.length} files, ${kib.toFixed(0)} KiB (before exclude_glob: ${onDisk.length} files, ${(onDisk.reduce((n, f) => n + statSync(join(REAL_SKILLS, 'archify', f)).size, 0) / 1024).toFixed(0)} KiB)`);
    expect(kib).toBeGreaterThan(13_000);
    expect(kib).toBeLessThan(13_900);
    expect(bytes).toBeLessThan(16 * 1024 * 1024);
    // ...and the SDK agrees: the entry is published with a digest for every served file
    const ext = await connect(app, { ext: true, era: '2026-07-28' });
    const sc = new SkillsClient(ext);
    const archify = (await sc.list()).skills.find((s) => s.frontmatter.name === 'archify')!;
    const resources = archify.resources === 'dynamic' ? [] : archify.resources;
    expect(resources.length).toBe(served.length);
    for (const e of ARCHIFY_EXCLUDED) expect(resources.some((r) => r.uri.endsWith(`/${e}`))).toBe(false);
    await ext.close();
  });

  it('the excluded files are gone from list_skills, read_skill_file and the category URIs', async () => {
    const c = await connect(app, { ext: false, era: '2025-11-25' });
    const list = ((await c.callTool({ name: 'list_skills', arguments: {} })).structuredContent as { result: { id: string; files: string[] }[] }).result;
    const files = list.find((s) => s.id === 'archify')!.files;
    for (const e of ARCHIFY_EXCLUDED) {
      expect(files).not.toContain(e);
      expect((await c.callTool({ name: 'read_skill_file', arguments: { skill_id: 'archify', relative_path: e } })).isError).toBe(true);
      await expect(c.readResource({ uri: `skill://communication/archify/${e}` })).rejects.toThrow();
    }
    expect(files).toContain('examples/class-payments-rendered.html'); // neighbours stay
    await c.close();
  });
});

function walk(dir: string): string[] {
  const out: string[] = [];
  const rec = (d: string): void => {
    for (const n of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, n.name);
      if (n.isDirectory()) rec(p); else out.push(relative(dir, p).split('\\').join('/'));
    }
  };
  rec(dir);
  return out.sort();
}

const gitBlob = (bytes: Buffer): string => createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');

describe.skipIf(!have)('upstream byte test: every skill is borrowed, nothing on disk may differ from git HEAD', () => {
  // All skills are treated as borrowed (upstream-owned): no authorship metadata separates locally written ones.
  let head: Map<string, string>;
  beforeAll(() => {
    const out = execFileSync('git', ['-C', REAL_REPO, 'ls-tree', '-r', '-z', 'HEAD', '--', 'skills'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    head = new Map(out.split('\0').filter(Boolean).map((l) => { const [meta, path] = l.split('\t') as [string, string]; return [path.slice('skills/'.length), meta.split(' ')[2] as string]; }));
  });

  it('the working tree under skills/ equals git HEAD: same files, same blob hashes (no edits, renames or additions)', () => {
    const disk = walk(REAL_SKILLS);
    expect(disk).toEqual([...head.keys()].sort());
    const changed = disk.filter((f) => gitBlob(readFileSync(join(REAL_SKILLS, f))) !== head.get(f));
    expect(changed).toEqual([]);
    expect(disk.length).toBeGreaterThan(600);
  });

  it('served bytes equal disk bytes, except: the in-memory name rewrite, the metadata flatten, and exclude_glob', async () => {
    let compared = 0;
    const renamed: string[] = [];
    const flattened: string[] = [];
    const omitted: string[] = [];
    for (const entry of app.library.catalog.served) {
      const onDisk = walk(join(REAL_SKILLS, entry.folder));
      const served = new Set(await app.library.allFiles(entry));
      for (const f of onDisk) {
        if (!served.has(f)) { omitted.push(`${entry.folder}/${f}`); continue; }
        const disk = readFileSync(join(REAL_SKILLS, entry.folder, f));
        const got = Buffer.from(await app.files.read(`${entry.path}/${f}`));
        compared += 1;
        if (f !== 'SKILL.md') { expect(got.equals(disk), `${entry.folder}/${f}`).toBe(true); continue; }
        if (got.equals(disk)) continue;
        const text = disk.toString('utf8');
        const wantName = parseFrontmatter(text).name !== entry.name;
        let want = wantName ? rewriteName(text, entry.name) : text;
        want = flattenMetadata(want) ?? want;
        expect(got.toString('utf8'), entry.folder).toBe(want);
        if (wantName) renamed.push(entry.folder);
        if (flattenMetadata(wantName ? rewriteName(text, entry.name) : text) !== undefined) flattened.push(entry.folder);
        // outside the touched lines nothing moved
        const a = text.split('\n'); const b = want.split('\n');
        const diff = a.map((l, i) => [l, b[i]] as const).filter(([x, y]) => x !== y);
        if (!flattened.includes(entry.folder)) { expect(a.length).toBe(b.length); expect(diff).toHaveLength(1); expect(diff[0]![1]).toBe(`name: ${entry.name}`); }
      }
    }
    expect(renamed.sort()).toEqual(['kw_brainstorm', 'kw_compound', 'kw_confidence', 'kw_plan', 'kw_review', 'kw_work']);
    expect(flattened.sort()).toEqual(FLATTENED);
    expect(omitted.sort()).toEqual(ARCHIFY_EXCLUDED.map((f) => `archify/${f}`).sort());
    expect(compared).toBeGreaterThan(500);
  });

  it('legacy tools return the disk text unchanged (no rewrite on the compat surface)', async () => {
    const c = await connect(app, { ext: false, era: '2025-11-25' });
    for (const folder of ['kw_plan', 'macos-computer-use', 'check-pr']) {
      const name = app.library.catalog.entries.find((e) => e.folder === folder)!.name;
      const r = await c.callTool({ name: 'load_skill', arguments: { skill_id: name } });
      expect((r.content[0] as { text: string }).text).toBe(readFileSync(join(REAL_SKILLS, folder, 'SKILL.md'), 'utf8').replace(/\r\n?/g, '\n'));
    }
    await c.close();
  });

  it('git HEAD is the commit the test ran against', () => {
    const sha = execFileSync('git', ['-C', REAL_REPO, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    console.log(`upstream byte test: skills repo HEAD ${sha}, ${head.size} files hashed`);
    expect(sha).toMatch(/^[0-9a-f]{40}$/);
  });
});

void KEY;
