import { describe, expect, it } from 'vitest';
import { explainUnmatched, pickNewestPathMatch } from '../src/backfill.js';
import type { BlobFile } from '../src/updates.js';

const sha = (ch: string) => ch.repeat(40);
const file = (path: string, blob: string, mode = '100644'): BlobFile => ({ path, mode, sha: blob });
const local = [file('SKILL.md', 'aaa')];

describe('source sha backfill', () => {
  it('picks the newest commit whose folder matches exactly', () => {
    const head = { sha: sha('h'), files: [file('SKILL.md', 'bbb')] };
    const parent = sha('p');
    const older = sha('o');
    const newer = sha('n');
    const commits = [
      { sha: newer, parentSha: parent, files: [file('SKILL.md', 'bbb')] },
      { sha: older, parentSha: sha('q'), files: local },
    ];
    expect(pickNewestPathMatch(head, local, commits, candidate => candidate === parent ? local : null)).toBe(parent);
    expect(pickNewestPathMatch(head, local, commits, () => null)).toBe(older);
    expect(pickNewestPathMatch({ sha: sha('h'), files: local }, local, commits, () => null)).toBe(sha('h'));
  });

  it('rejects a partial mismatch', () => {
    const head = { sha: sha('h'), files: [file('SKILL.md', 'aaa'), file('extra.md', 'eee')] };
    expect(pickNewestPathMatch(head, local, [], () => null)).toBeNull();
    expect(explainUnmatched({ repoMissing: false, headFiles: head.files, local, commitsChecked: 3 })).toBe('local edits');
  });

  it('explains a moved or deleted upstream path', () => {
    expect(explainUnmatched({ repoMissing: false, headFiles: null, local, commitsChecked: 0 })).toBe('path moved upstream');
    expect(explainUnmatched({ repoMissing: false, headFiles: [file('moved/SKILL.md', 'aaa')], local, commitsChecked: 1 })).toBe('path moved upstream');
    expect(explainUnmatched({ repoMissing: true, headFiles: null, local, commitsChecked: 0 })).toBe('upstream deleted');
  });
});
