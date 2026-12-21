import { beforeAll, describe, expect, it } from 'vitest';

type Intent = { kind: string; source: string };
type Row = {
  key: string;
  id: string;
  sourceKey?: string;
  checked?: boolean;
  exists?: boolean;
  submitted?: boolean;
};

let detectIntent: (raw: unknown) => Intent;
let isGithubIntent: (raw: unknown) => boolean;
let intentLabel: (kind: string) => string;
let distinctSources: (rows: Row[]) => string[];
let showSourceColumn: (rows: Row[]) => boolean;
let nextRowIndex: (rows: Row[], currentId: string, delta: number) => number;
let canSelect: (row: Row) => boolean;
let toggleSelection: (row: Row) => boolean;
let selectedRows: (rows: Row[]) => Row[];
let validSkillId: (id: unknown) => boolean;
let selectionIssue: (rows: Row[], known: Set<string>) => string;

beforeAll(async () => {
  const intentHref = new URL('../ui/v2/addIntent.js', import.meta.url).href;
  ({ detectIntent, isGithubIntent, intentLabel } = await import(intentHref) as {
    detectIntent: (raw: unknown) => Intent;
    isGithubIntent: (raw: unknown) => boolean;
    intentLabel: (kind: string) => string;
  });
  const helpersHref = new URL('../ui/v2/addHelpers.js', import.meta.url).href;
  ({ distinctSources, showSourceColumn, nextRowIndex, canSelect, toggleSelection, selectedRows, validSkillId, selectionIssue } = await import(helpersHref) as {
    distinctSources: (rows: Row[]) => string[];
    showSourceColumn: (rows: Row[]) => boolean;
    nextRowIndex: (rows: Row[], currentId: string, delta: number) => number;
    canSelect: (row: Row) => boolean;
    toggleSelection: (row: Row) => boolean;
    selectedRows: (rows: Row[]) => Row[];
    validSkillId: (id: unknown) => boolean;
    selectionIssue: (rows: Row[], known: Set<string>) => string;
  });
});

describe('add intent detection', () => {
  it('treats GitHub URLs, SSH remotes and bare owner/repo as GitHub', () => {
    expect(detectIntent('https://github.com/owner/repo')).toEqual({ kind: 'github', source: 'https://github.com/owner/repo' });
    expect(detectIntent('https://github.com/owner/repo/tree/main/skills')).toMatchObject({ kind: 'github' });
    expect(detectIntent('https://github.com/owner/repo/blob/main/skills/x/SKILL.md')).toMatchObject({ kind: 'github' });
    expect(detectIntent('https://github.com/owner/repo.git')).toMatchObject({ kind: 'github' });
    expect(detectIntent('git@github.com:owner/repo.git')).toMatchObject({ kind: 'github' });
    expect(detectIntent('owner/repo')).toEqual({ kind: 'github', source: 'owner/repo' });
    expect(isGithubIntent('  anthropics/skills  ')).toBe(true);
  });

  it('treats keywords and empty input as skills.sh search or empty', () => {
    expect(detectIntent('release notes')).toEqual({ kind: 'skillssh', source: 'release notes' });
    expect(detectIntent('frontend design')).toMatchObject({ kind: 'skillssh' });
    expect(detectIntent('react')).toMatchObject({ kind: 'skillssh' });
    expect(detectIntent('')).toEqual({ kind: 'empty', source: '' });
    expect(detectIntent('   ')).toEqual({ kind: 'empty', source: '' });
    expect(intentLabel('github')).toBe('GitHub');
    expect(intentLabel('skillssh')).toBe('skills.sh');
  });
});

describe('add list helpers', () => {
  const githubRows: Row[] = [
    { key: 'a', id: 'ce-release-notes', sourceKey: 'EveryInc/plugin@abc', checked: true, exists: false },
    { key: 'b', id: 'ce-perf-audit', sourceKey: 'EveryInc/plugin@abc', checked: false, exists: false },
    { key: 'c', id: 'ce-code-review', sourceKey: 'EveryInc/plugin@abc', checked: false, exists: true },
  ];
  const searchRows: Row[] = [
    { key: 's1', id: 'release-notes-writer', sourceKey: 'skills.sh:linear/skills', checked: true, exists: false },
    { key: 's2', id: 'ce-release-notes', sourceKey: 'skills.sh:EveryInc/plugin', checked: false, exists: false },
  ];

  it('shows the Source column only when results have more than one source', () => {
    expect(distinctSources(githubRows)).toEqual(['EveryInc/plugin@abc']);
    expect(showSourceColumn(githubRows)).toBe(false);
    expect(showSourceColumn(searchRows)).toBe(true);
    expect(showSourceColumn([])).toBe(false);
  });

  it('moves the previewed row with arrow navigation and clamps at the ends', () => {
    expect(nextRowIndex(githubRows, 'a', 1)).toBe(1);
    expect(nextRowIndex(githubRows, 'b', 1)).toBe(2);
    expect(nextRowIndex(githubRows, 'c', 1)).toBe(2);
    expect(nextRowIndex(githubRows, 'a', -1)).toBe(0);
    expect(nextRowIndex(githubRows, '', 1)).toBe(0);
    expect(nextRowIndex([], 'a', 1)).toBe(-1);
  });

  it('skips in-library and submitted rows when toggling selection', () => {
    const open: Row = { key: 'a', id: 'new-skill', checked: false, exists: false };
    const library: Row = { key: 'c', id: 'ce-code-review', checked: false, exists: true };
    const submitted: Row = { key: 'd', id: 'done', checked: true, submitted: true };
    expect(canSelect(open)).toBe(true);
    expect(canSelect(library)).toBe(false);
    expect(canSelect(submitted)).toBe(false);
    expect(toggleSelection(open)).toBe(true);
    expect(open.checked).toBe(true);
    expect(toggleSelection(library)).toBe(false);
    expect(library.checked).toBe(false);
    expect(selectedRows([open, library, submitted]).map((row) => row.id)).toEqual(['new-skill']);
  });

  it('validates skill ids the same way as the add pull request route', () => {
    expect(validSkillId('ce-release-notes')).toBe(true);
    expect(validSkillId('Bad_Id')).toBe(false);
    expect(selectionIssue([{ key: 'a', id: 'Bad_Id', checked: true }], new Set())).toMatch(/not a valid id/);
    expect(selectionIssue([{ key: 'a', id: 'alpha', checked: true }], new Set(['alpha']))).toMatch(/already in the library/);
    expect(selectionIssue([
      { key: 'a', id: 'dup', checked: true },
      { key: 'b', id: 'dup', checked: true },
    ], new Set())).toMatch(/used twice/);
  });
});
