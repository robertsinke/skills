import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { removeCatalogEntry } from '../src/catalogEdit.js';
import { formatSources, type Source } from '../src/manage.js';
import { isRemovalOnly, type DiffFile } from '../src/removalOnly.js';

const source = (path: string): Source => ({
  repo: 'o/r',
  path,
  ref: 'main',
  sha: 'a'.repeat(40),
  importedAt: '2026-01-01T00:00:00.000Z',
});
const catalog = 'version: 1\ncategories: [engineering]\nskills:\n  alpha: {category: engineering, tags: []}\n  beta: {category: engineering, tags: [pack:x]}\n';
const sources = formatSources({ alpha: source('skills/alpha'), beta: source('skills/beta') });
const headCatalog = removeCatalogEntry(catalog, 'alpha');
const headSources = formatSources({ beta: source('skills/beta') });
const files: DiffFile[] = [
  { status: 'M', path: 'catalog.ts.yaml' },
  { status: 'M', path: 'skill-sources.json' },
  { status: 'D', path: 'skills/alpha/SKILL.md' },
];
const check = (next: DiffFile[] = files, catalogHead = headCatalog, sourcesHead = headSources) =>
  isRemovalOnly(next, catalog, catalogHead, sources, sourcesHead);

describe('removal-only changes', () => {
  it('accepts a single skill removal', () => expect(check()).toBe(true));
  it('accepts deleted supporting files', () => expect(check([...files, { status: 'D', path: 'skills/alpha/references/notes.md' }])).toBe(true));
  it('accepts a skill that has no source entry', () => {
    const local = formatSources({ beta: source('skills/beta') });
    expect(isRemovalOnly(
      files.filter(file => file.path !== 'skill-sources.json'),
      catalog,
      headCatalog,
      local,
      local,
    )).toBe(true);
  });
  it.each([
    ['unchanged catalog', files, catalog, headSources],
    ['other catalog edit', files, headCatalog.replace('pack:x', 'pack:y'), headSources],
    ['other source edit', files, headCatalog, formatSources({ beta: { ...source('skills/beta'), ref: 'other' } })],
    ['sources omitted while changed', files.filter(file => file.path !== 'skill-sources.json'), headCatalog, headSources],
    ['sources listed while unchanged', files, headCatalog, sources],
  ])('rejects %s', (_name, next, catalogHead, sourcesHead) => expect(check(next, catalogHead, sourcesHead)).toBe(false));
  it.each([
    ['no files', []],
    ['missing skill file', files.filter(file => file.path !== 'skills/alpha/SKILL.md')],
    ['modified skill file', files.map(file => file.path.endsWith('SKILL.md') ? { ...file, status: 'M' } : file)],
    ['second skill', [...files, { status: 'D', path: 'skills/beta/SKILL.md' }]],
    ['other path', [...files, { status: 'M', path: 'README.md' }]],
    ['path escape', [...files, { status: 'D', path: 'skills/alpha/../../secret' }]],
    ['deleted sources file', files.map(file => file.path === 'skill-sources.json' ? { ...file, status: 'D' } : file)],
  ])('rejects %s', (_name, next) => expect(check(next)).toBe(false));
  it('skips the test suite in CI and still runs the catalog check', () => {
    const text = readFileSync('.github/workflows/ci.yml', 'utf8');
    expect(text).toContain('scripts/removal-only.ts');
    expect(text).toContain("steps.fast.outputs.category != 'true' && steps.fast.outputs.removal != 'true'");
    expect(text).toContain('npm run check:catalog');
  });
});
