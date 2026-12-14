import { describe, expect, it } from 'vitest';
import { isCategoryOnly } from '../src/categoryOnly.js';

const base = 'version: 1\ncategories: [engineering, design]\nskills:\n  example: {category: engineering, tags: []}\n';
const edit = base.replace('category: engineering', 'category: design');
const check = (head: string, files = ['catalog.ts.yaml']) => isCategoryOnly(files, base, head);

describe('category-only changes', () => {
  it('accepts a category change', () => expect(check(edit)).toBe(true));
  it.each([
    ['unchanged', base],
    ['tags', edit.replace('tags: []', 'tags: [new]')],
    ['new entry', edit + '  other: {category: design, tags: []}\n'],
    ['removed entry', 'version: 1\ncategories: [engineering, design]\nskills: {}\n'],
    ['renamed entry', edit.replace('example:', 'other:')],
    ['invalid category', base.replace('category: engineering', 'category: unknown')],
    ['comment', edit + '# comment\n'],
    ['inline comment', edit.replace('tags: []}', 'tags: []} # changed')],
    ['category list', edit.replace('[engineering, design]', '[engineering, design, other]')],
    ['invalid YAML', edit + ': invalid: ['],
    ['formatting', edit.replace('tags: []', 'tags: [ ]')],
  ])('rejects %s', (_name, text) => expect(check(text)).toBe(false));
  it('rejects a change that propagates through a YAML alias', () => {
    const aliased = base.replace('example: {', 'example: &entry {') + '  other: *entry\n';
    expect(isCategoryOnly(['catalog.ts.yaml'], aliased, aliased.replace('category: engineering', 'category: design'))).toBe(false);
  });
  it.each([['catalog.ts.yaml', 'other'], ['catalog.ts.yaml', '.github/workflows/ci.yml'], []])('rejects file set %s', (...files) => expect(check(edit, files)).toBe(false));
});
