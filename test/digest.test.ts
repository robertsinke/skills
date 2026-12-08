import { describe, expect, it } from 'vitest';
import { buildDigest, extractSpectorLines, formatDigest, packName } from '../scripts/skill-digest.mjs';

const now = Date.parse('2026-12-03T00:00:00.000Z');
const pin = 'a'.repeat(40);
const upstream = 'b'.repeat(40);

describe('skill digest', () => {
  it('formats stale packs, null pins, open update PRs, and SkillSpector lines', () => {
    expect(packName('lfg')).toBe('ce');
    expect(packName('kw_plan')).toBe('kw');
    expect(packName('caveman')).toBeNull();
    const comment = ['<!-- skillspector-report -->', 'ok', '[HIGH] network call in scripts/run.sh', 'scan error: timed out', '[CRITICAL] exec'].join('\n');
    expect(extractSpectorLines(comment)).toEqual(['[HIGH] network call in scripts/run.sh', 'scan error: timed out', '[CRITICAL] exec']);
    const report = buildDigest({
      sources: {
        kw_plan: { repo: 'EveryInc/compound-knowledge-plugin', path: 'kw-plan', ref: 'main', sha: pin },
        kw_work: { repo: 'EveryInc/compound-knowledge-plugin', path: 'kw-work', ref: 'main', sha: pin },
        caveman: { repo: 'mattpocock/skills', path: 'caveman', ref: 'main', sha: null },
        alpha: { repo: 'o/r', path: 'alpha', ref: 'main', sha: upstream },
      },
      upstream: {
        'EveryInc/compound-knowledge-plugin\nmain': { sha: upstream, date: '2026-11-01T00:00:00.000Z' },
        'mattpocock/skills\nmain': { sha: upstream, date: '2026-11-01T00:00:00.000Z' },
        'o/r\nmain': { sha: upstream, date: '2026-11-01T00:00:00.000Z' },
      },
      openPrs: [
        { number: 4, title: 'Update skill: alpha', head: 'skills-ui/alpha', url: 'https://github.com/o/r/pull/4', createdAt: '2026-12-01T00:00:00.000Z' },
        { number: 5, title: 'Add skill: beta', head: 'add-skill/beta', url: 'https://github.com/o/r/pull/5', createdAt: '2026-12-01T00:00:00.000Z' },
      ],
      comments: [comment, 'no marker [HIGH] ignore'],
      runs: [{ name: 'SkillSpector', conclusion: 'timed_out', url: 'https://github.com/o/r/actions/runs/1', createdAt: '2026-12-02T00:00:00.000Z' }],
      now,
    });
    expect(report.stale.map(row => row.label)).toEqual(['pack kw']);
    const stale = report.stale[0];
    if (!stale) throw new Error('expected one stale row');
    expect(stale.pin).toBe('aaaaaaa');
    expect(stale.upstream).toBe('bbbbbbb');
    expect(report.unpinned.map(row => row.id)).toEqual(['caveman']);
    expect(report.openPrs.map(row => row.number)).toEqual([4]);
    expect(report.flags.some(line => line.includes('[HIGH]'))).toBe(true);
    expect(report.flags.some(line => line.includes('timed_out'))).toBe(true);
    const text = formatDigest(report, now);
    expect(text).toContain('## Stale pins');
    expect(text).toContain('pack kw');
    expect(text).toContain('## Unpinned (sha null)');
    expect(text).toContain('caveman');
    expect(text).toContain('#4');
    expect(text).toContain('## Totals');
    expect(text).toContain('1 stale, 1 unpinned, 1 open update PRs,');
  });

  it('says when nothing SkillSpector-shaped was parsed', () => {
    const report = buildDigest({
      sources: { alpha: { repo: 'o/r', path: 'a', ref: 'main', sha: pin } },
      upstream: { 'o/r\nmain': { sha: pin, date: '2026-12-01T00:00:00.000Z' } },
      openPrs: [],
      comments: ['<!-- skillspector-report -->\nall clear'],
      runs: [],
      now,
    });
    expect(formatDigest(report, now)).toContain('No HIGH, CRITICAL, or scan error lines parsed.');
    expect(report.stale).toEqual([]);
  });
});
