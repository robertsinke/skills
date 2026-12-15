import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CatalogError, SkillError, loadCatalog } from '../src/catalog.js';
import { Library } from '../src/library.js';
import { globToRegExp } from '../src/glob.js';
import { flattenMetadata, parseFrontmatter, rewriteName } from '../src/frontmatter.js';
import { FIXTURE_CATALOG, FIXTURE_SKILLS } from './helpers.js';

async function lib(): Promise<Library> {
  return Library.load(FIXTURE_SKILLS, FIXTURE_CATALOG);
}

async function tmpCatalog(yaml: string, folders: Record<string, string> = { a: '---\nname: a\ndescription: d\n---\n' }) {
  const dir = await mkdtemp(join(tmpdir(), 'skills-cat-'));
  for (const [f, md] of Object.entries(folders)) {
    await mkdir(join(dir, 'skills', f), { recursive: true });
    await writeFile(join(dir, 'skills', f, 'SKILL.md'), md);
  }
  await writeFile(join(dir, 'catalog.yaml'), yaml);
  return { skills: join(dir, 'skills'), catalog: join(dir, 'catalog.yaml') };
}

describe('catalog loader', () => {
  it('parses categories, tags, names, exclusions and exclude_glob', async () => {
    const c = await loadCatalog(FIXTURE_CATALOG, FIXTURE_SKILLS);
    expect(c.categories).toEqual(['engineering', 'product', 'knowledge', 'modes']);
    expect(c.served.map((e) => e.name)).toEqual(['alpha', 'blockdesc', 'bulky', 'crlf', 'kw-plan', 'nest', 'nested']);
    expect(c.entries.find((e) => e.folder === 'hidden')?.exclude).toBe(true);
    expect(c.entries.find((e) => e.folder === 'bulky')?.excludeGlob).toEqual(['big/*.html', 'examples/**/*-rendered.html']);
  });

  it('resolves served name, folder id and category path; never an excluded skill', async () => {
    const c = await loadCatalog(FIXTURE_CATALOG, FIXTURE_SKILLS);
    for (const ref of ['kw-plan', 'kw_plan', 'knowledge/kw-plan']) expect(c.resolve(ref).folder).toBe('kw_plan');
    expect(c.resolve('deep/nest').name).toBe('nest');
    for (const ref of ['hidden', 'modes/hidden', 'orphan', '', '../x']) expect(() => c.resolve(ref)).toThrow(SkillError);
  });

  it('splits skill:// paths by longest known prefix', async () => {
    const c = await loadCatalog(FIXTURE_CATALOG, FIXTURE_SKILLS);
    expect(c.splitUriPath('kw-plan').rel).toBeUndefined();
    expect(c.splitUriPath('knowledge/kw-plan/SKILL.md')).toMatchObject({ rel: 'SKILL.md' });
    expect(c.splitUriPath('deep/nest/references/x.md')).toMatchObject({ entry: { folder: 'deep/nest' }, rel: 'references/x.md' });
    expect(c.splitUriPath('alpha/')).toMatchObject({ entry: { name: 'alpha' } });
    expect(() => c.splitUriPath('hidden/SKILL.md')).toThrow('No skill matches resource path');
  });

  it.each([
    ['version: 2\ncategories: [a]\nskills: {a: {category: a}}', 'catalog must be a mapping with `version: 1`'],
    ['version: 1\ncategories: []\nskills: {a: {category: a}}', '`categories` must be a non-empty list'],
    ['version: 1\ncategories: [Bad_Id]\nskills: {a: {category: Bad_Id}}', 'invalid category ids'],
    ['version: 1\ncategories: [c]\nskills: {a: {category: nope}}', 'is not one of'],
    ['version: 1\ncategories: [c]\nskills: {a: {category: c, wat: 1}}', 'unknown keys'],
    ['version: 1\ncategories: [c]\nskills: {a: {category: c, exclude_glob: "x"}}', 'exclude_glob must be a list'],
    ['version: 1\ncategories: [c]\nskills: {a: {category: c, exclude_glob: ["../x"]}}', 'exclude_glob must be a list'],
    ['version: 1\ncategories: [c]\nskills: {a: {category: c, exclude: "yes please"}}', 'exclude must be true or false'],
    ['version: 1\ncategories: [c]\nskills: {a: {category: c}, b: {category: c, name: a}}', 'used by both'],
    ['version: 1\ncategories: [c]\nskills: {missing: {category: c}}', 'no folder skills/missing/SKILL.md'],
  ])('rejects an invalid catalog (%#)', async (yaml, message) => {
    const t = await tmpCatalog(yaml, { a: '---\nname: a\n---\n', b: '---\nname: b\n---\n' });
    await expect(loadCatalog(t.catalog, t.skills)).rejects.toThrow(CatalogError);
    await expect(loadCatalog(t.catalog, t.skills)).rejects.toThrow(message);
  });

  it('rejects a served name that is not a valid spec name unless `name:` is given', async () => {
    const t = await tmpCatalog('version: 1\ncategories: [c]\nskills: {kw_x: {category: c}}', { kw_x: '---\nname: kw:x\n---\n' });
    await expect(loadCatalog(t.catalog, t.skills)).rejects.toThrow('is not a valid spec name');
  });
});

describe('exclude_glob', () => {
  it('matches * within a segment, ** across segments, ? for one char', () => {
    const m = (g: string, p: string) => globToRegExp(g).test(p);
    expect(m('examples/a.html', 'examples/a.html')).toBe(true);
    expect(m('examples/a.html', 'examples/b.html')).toBe(false);
    expect(m('big/*.html', 'big/a.html')).toBe(true);
    expect(m('big/*.html', 'big/sub/a.html')).toBe(false);
    expect(m('examples/**/*-rendered.html', 'examples/x-rendered.html')).toBe(true);
    expect(m('examples/**/*-rendered.html', 'examples/a/b/x-rendered.html')).toBe(true);
    expect(m('**', 'any/deep/path.md')).toBe(true);
    expect(m('a?c.md', 'abc.md')).toBe(true);
    expect(m('a.b', 'aXb')).toBe(false); // dot is literal
  });

  it('hides matching files from list_skills, read_skill_file and the extension view', async () => {
    const l = await lib();
    const bulky = l.catalog.resolve('bulky');
    expect(await l.supportingFiles(bulky)).toEqual(['big/keep.md']);
    await expect(l.readSkillFile('bulky', 'big/a.html')).rejects.toThrow("File 'big/a.html' not found in skill 'bulky'");
    await expect(l.readSkillFile('bulky', 'examples/x-rendered.html')).rejects.toThrow('not found');
    expect(await l.readSkillFile('bulky', 'big/keep.md')).toBe('keep');
  });
});

describe('library (Python parity of the core operations)', () => {
  it('list_skills: id, category, tags, uri, description override, files, metadata', async () => {
    const items = await (await lib()).listSkills();
    const alpha = items.find((i) => i.id === 'alpha')!;
    expect(alpha).toMatchObject({ name: 'alpha', category: 'engineering', tags: ['pack:test', 'demo'], uri: 'skill://engineering/alpha/SKILL.md', description: 'Plain skill used by tests.' });
    expect(alpha.metadata).toEqual({ version: '1.2.3' });
    // ignored: .DS_Store, __pycache__, hidden dirs. Sorted. SKILL.md not listed.
    expect(alpha.files).toEqual(['assets/beep.wav', 'assets/dot.png', 'assets/logo.bin', 'assets/mark.woff2', 'references/guide.md', 'scripts/run.sh']);
    expect(items.find((i) => i.id === 'crlf')?.description).toBe('Overridden description');
    expect(items.find((i) => i.id === 'blockdesc')?.description).toBe('A folded description at the end of the frontmatter.');
    expect(items.map((i) => i.id)).not.toContain('hidden');
  });

  it('load_skill: universal newlines like Python read_text; old folder id works', async () => {
    const l = await lib();
    expect(await l.loadSkill('crlf')).toBe('---\nname: crlf\ndescription: Windows line endings.\n---\n# crlf\nline\n');
    expect(await l.loadSkill('kw_plan')).toContain('name: kw:plan'); // disk text, not the extension rewrite
    expect(await l.loadSkill('kw-plan')).toBe(await l.loadSkill('kw_plan'));
  });

  it('error texts match the Python server', async () => {
    const l = await lib();
    await expect(l.loadSkill('nope')).rejects.toThrow("Unknown skill_id 'nope'");
    await expect(l.loadSkill('hidden')).rejects.toThrow("Unknown skill_id 'hidden'");
    await expect(l.readSkillFile('alpha', '')).rejects.toThrow('relative_path is required');
    await expect(l.readSkillFile('alpha', '../x')).rejects.toThrow("Invalid relative_path '../x': path escapes skill 'alpha'");
    await expect(l.readSkillFile('alpha', '.')).rejects.toThrow("path escapes skill 'alpha'");
    await expect(l.readSkillFile('alpha', 'references/../../kw_plan/SKILL.md')).rejects.toThrow('path escapes skill');
    await expect(l.readSkillFile('alpha', 'nope.md')).rejects.toThrow("File 'nope.md' not found in skill 'alpha'");
    await expect(l.readSkillFile('alpha', 'references')).rejects.toThrow("File 'references' not found in skill 'alpha'");
    await expect(l.readSkillFile('alpha', 'assets/logo.bin')).rejects.toThrow('alpha/assets/logo.bin is not a UTF-8 text file');
    await expect(l.readSkillUri('alpha/assets/logo.bin')).rejects.toThrow('alpha/assets/logo.bin is not a UTF-8 text file');
  });

  it('openSkillFile returns UTF-8 text and the raw bytes of a binary file', async () => {
    const l = await lib();
    const guide = await l.openSkillFile('alpha', 'references/guide.md');
    expect(guide.text).toBe('# Guide\nBody.\n');
    expect(await l.readSkillFile('alpha', 'scripts/run.sh')).toBe(readFileSync(`${FIXTURE_SKILLS}/alpha/scripts/run.sh`, 'utf8'));
    const bin = await l.openSkillFile('alpha', 'assets/logo.bin');
    expect(bin.text).toBeUndefined();
    expect(bin.bytes).toEqual(readFileSync(`${FIXTURE_SKILLS}/alpha/assets/logo.bin`));
    const uri = await l.openSkillUri('alpha/assets/dot.png');
    expect(uri.kind).toBe('binary');
    if (uri.kind === 'binary') {
      expect(uri.rel).toBe('assets/dot.png');
      expect(uri.bytes).toEqual(readFileSync(`${FIXTURE_SKILLS}/alpha/assets/dot.png`));
    }
  });

  it('skill:// paths: served name, category path, folder id, supporting files', async () => {
    const l = await lib();
    const md = await l.loadSkill('alpha');
    for (const p of ['alpha', 'alpha/', 'alpha/SKILL.md', 'engineering/alpha', 'engineering/alpha/SKILL.md']) {
      if (p.endsWith('SKILL.md')) expect(await l.readSkillUri(p)).toBe(md);
      else expect(await l.readSkillUri(p)).toBe(md);
    }
    expect(await l.readSkillUri('alpha/references/guide.md')).toBe('# Guide\nBody.\n');
    expect(await l.readSkillUri('engineering/alpha/references/guide.md')).toBe('# Guide\nBody.\n');
    expect(await l.readSkillUri('deep/nest/SKILL.md')).toContain('Nested folder id');
  });

  it('reports folders that the catalog does not mention', async () => {
    expect(await (await lib()).uncataloged()).toEqual(['orphan']);
  });
});

describe('frontmatter', () => {
  it('parses like PyYAML safe_load and drops the last block scalar newline at EOF', () => {
    expect(parseFrontmatter('---\nname: a\ndescription: >\n  x\n  y\n---\nbody').description).toBe('x y');
    expect(parseFrontmatter('---\nname: a\ndescription: >\n  x\n  y\nversion: 1\n---\nbody').description).toBe('x y\n');
    expect(parseFrontmatter('no frontmatter')).toEqual({});
    expect(parseFrontmatter('---\n: : bad\n  - [\n---\n')).toEqual({});
    expect(parseFrontmatter('---\nname: a\n')).toEqual({});
    expect(parseFrontmatter('---\nd: 2024-01-02\n---\n')).toEqual({ d: '2024-01-02' });
  });

  it('rewriteName changes only the first name: line in the frontmatter', () => {
    const md = '---\nname: kw:plan\ndescription: name: stays\n---\nname: body\n';
    expect(rewriteName(md, 'kw-plan')).toBe('---\nname: kw-plan\ndescription: name: stays\n---\nname: body\n');
    expect(() => rewriteName('---\ndescription: x\n---\n', 'a')).toThrow('cannot rewrite');
    expect(() => rewriteName('no frontmatter', 'a')).toThrow('cannot rewrite');
  });

  it('flattenMetadata only touches a nested metadata block', () => {
    const md = '---\nname: n\nmetadata:\n  hermes:\n    tags: [a, b]\n  plain: text\nversion: 1\n---\n# body\n';
    const out = flattenMetadata(md)!;
    expect(out).toBe('---\nname: n\nmetadata:\n  hermes: "{\\"tags\\":[\\"a\\",\\"b\\"]}"\n  plain: "text"\nversion: 1\n---\n# body\n');
    const meta = parseFrontmatter(out).metadata as Record<string, string>;
    expect(Object.values(meta).every((v) => typeof v === 'string')).toBe(true);
    expect(JSON.parse(meta.hermes as string)).toEqual({ tags: ['a', 'b'] });
    expect(flattenMetadata('---\nname: n\nmetadata:\n  a: b\n---\n')).toBeUndefined();
    expect(flattenMetadata('---\nname: n\n---\n')).toBeUndefined();
  });
});
