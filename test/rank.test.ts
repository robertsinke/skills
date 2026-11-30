import { describe, expect, it } from 'vitest';
import { rank, suggestSkills, tokenize } from '../src/rank.js';

const docs = [
  { name: 'zeta', description: 'debug', uri: 'skill://zeta' },
  { name: 'debug', description: '', uri: 'skill://debug' },
  { name: 'alpha', description: 'debug', uri: 'skill://alpha' },
];

describe('BM25 skill ranking', () => {
  it('returns no results for empty or stopword-only queries', () => {
    expect(rank('', docs)).toEqual([]);
    expect(rank('the and with', docs)).toEqual([]);
  });
  it('folds, singularizes, removes URLs and tickets', () => {
    expect(tokenize('Cafés stories boxes ABC-123 #42 https://example.com')).toEqual(['cafe', 'story', 'box']);
  });
  it('weights names more than descriptions and sorts ties by name', () => {
    const hits = rank('debug', docs);
    expect(hits.map(({ document }) => document.name)).toEqual(['debug', 'alpha', 'zeta']);
    expect(hits[0]?.score).toBeCloseTo(0.255869, 5);
    expect(hits[1]?.score).toBeCloseTo(0.183391, 5);
  });
  it('limits results, clamps k and filters loaded names', () => {
    expect(suggestSkills('debug', docs, [], 1).map((s) => s.name)).toEqual(['debug']);
    expect(suggestSkills('debug', docs, ['debug']).map((s) => s.name)).toEqual(['alpha', 'zeta']);
    expect(suggestSkills('debug', docs, [], 0)).toEqual([]);
    const many = Array.from({ length: 12 }, (_, i) => ({ name: `debug item ${i}`, description: '', uri: `skill://${i}` }));
    expect(suggestSkills('debug', many, [], 100)).toHaveLength(10);
    expect(suggestSkills('debug', many)).toHaveLength(3);
  });
});
