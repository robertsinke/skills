import { describe, expect, it } from 'vitest';
import { isCategoryOnly } from '../src/categoryOnly.js';

const base = 'version: 1\ncategories: [engineering, design]\nskills:\n  example: {category: engineering, tags: []}\n';
const edit = base.replace('category: engineering', 'category: design');
const check = (head: string, files = ['catalog.ts.yaml']) => isCategoryOnly(files, base, head);
const blockBase = 'version: 1\ncategories:\n  - engineering\n  - design\nskills:\n  example: {category: engineering, tags: []}\n  other: {category: design, tags: [x]}\n';
const blockNew = 'version: 1\ncategories:\n  - engineering\n  - design\n  - research\nskills:\n  example: {category: research, tags: []}\n  other: {category: design, tags: [x]}\n';

describe('category-only changes', () => {
  it('accepts a category change', () => expect(check(edit)).toBe(true));
  it('accepts a new category slug plus a skill moving onto it', () => expect(isCategoryOnly(['catalog.ts.yaml'], blockBase, blockNew)).toBe(true));
  it('accepts an existing category change in block form', () => {
    expect(isCategoryOnly(['catalog.ts.yaml'], blockBase, blockBase.replace('example: {category: engineering', 'example: {category: design'))).toBe(true);
  });
  it.each([
    ['unchanged', base],
    ['tags', edit.replace('tags: []', 'tags: [new]')],
    ['new entry', edit + '  other: {category: design, tags: []}\n'],
    ['removed entry', 'version: 1\ncategories: [engineering, design]\nskills: {}\n'],
    ['renamed entry', edit.replace('example:', 'other:')],
    ['invalid category', base.replace('category: engineering', 'category: unknown')],
    ['comment', edit + '# comment\n'],
    ['inline comment', edit.replace('tags: []}', 'tags: []} # changed')],
    ['category list rewrite', edit.replace('[engineering, design]', '[engineering, design, other]')],
    ['invalid YAML', edit + ': invalid: ['],
    ['formatting', edit.replace('tags: []', 'tags: [ ]')],
  ])('rejects %s', (_name, text) => expect(check(text)).toBe(false));
  it('rejects a change that propagates through a YAML alias', () => {
    const aliased = base.replace('example: {', 'example: &entry {') + '  other: *entry\n';
    expect(isCategoryOnly(['catalog.ts.yaml'], aliased, aliased.replace('category: engineering', 'category: design'))).toBe(false);
  });
  it.each([['catalog.ts.yaml', 'other'], ['catalog.ts.yaml', '.github/workflows/ci.yml'], []])('rejects file set %s', (...files) => expect(check(edit, files)).toBe(false));
  it.each([
    ['removed category', blockNew.replace('  - design\n', '')],
    ['reordered categories', 'version: 1\ncategories:\n  - design\n  - engineering\n  - research\nskills:\n  example: {category: research, tags: []}\n  other: {category: design, tags: [x]}\n'],
    ['invalid slug', blockNew.replace('research', 'Research')],
    ['duplicate category', blockNew.replace('  - research\n', '  - design\n')],
    ['tag edit', blockNew.replace('tags: []', 'tags: [new]')],
    ['extra lines', `${blockNew}# extra\n`],
    ['new category without a skill change', blockBase.replace('  - design\n', '  - design\n  - research\n')],
  ])('rejects adversarial new-category diff: %s', (_name, text) => expect(isCategoryOnly(['catalog.ts.yaml'], blockBase, text)).toBe(false));
  it('rejects an extra file even when a new category is valid', () => {
    expect(isCategoryOnly(['catalog.ts.yaml', 'skill-sources.json'], blockBase, blockNew)).toBe(false);
  });
});
