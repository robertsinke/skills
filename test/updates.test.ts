import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { GitHub } from '../src/github.js';
import type { Source } from '../src/manage.js';
import {
  UPDATE_CAP,
  assertUpdateBranch,
  assertUpdateEntries,
  branchMatchesUnit,
  classifyUnit,
  folderBlobs,
  formatPlan,
  gitBlobList,
  groupUnits,
  publishUpdate,
  recentUpdatePrCount,
  sameFiles,
  scheduleUnits,
  updateBranch,
  updatePrBody,
  type BlobFile,
  type ClassifiedUnit,
  type MemberView,
  type PullRef,
  type UnitGroup,
} from '../src/updates.js';

const sha = (ch: string) => ch.repeat(40);
const source = (repo: string, path = 'skills/a', pin: string | null = sha('a')): Source => ({
  repo, path, ref: 'main', sha: pin as string, importedAt: '2026-01-01T00:00:00.000Z',
});
const file = (path: string, blob = '1', mode = '100644'): BlobFile => ({ path, mode, sha: blob });
const view = (id: string, over: Partial<MemberView> = {}): MemberView => ({
  id,
  source: source('o/r'),
  upstreamSha: sha('b'),
  upstreamFiles: [file('SKILL.md', 'new')],
  pinnedFiles: [file('SKILL.md', 'old')],
  pinUnreadable: false,
  localFiles: [file('SKILL.md', 'old')],
  ...over,
});
const group = (slug: string, ids: string[], pack = false, repo = 'o/r'): UnitGroup => ({
  slug, pack, repo, ref: 'main',
  members: ids.map(id => ({ id, source: source(repo) })),
});
const classified = (slug: string, action: ClassifiedUnit['action'] = 'stale', ids = [slug]): ClassifiedUnit => ({
  slug, pack: ids.length > 1, repo: 'o/r', ref: 'main', upstreamSha: sha('b'), memberIds: ids,
  action, reason: slug, contentIds: action === 'stale' ? [ids[0]!] : [], fileChanges: [], scripts: [], localChanges: [],
});
const pr = (over: Partial<PullRef>): PullRef => ({
  number: 1, title: 'other', head: 'feature', createdAt: '2026-12-01T00:00:00.000Z', state: 'open', ...over,
});

describe('skill update units', () => {
  it('groups packs by upstream repo and leaves other skills alone', () => {
    const sources: Record<string, Source> = {
      'ce-debug': source('EveryInc/compound-engineering-plugin', 'plugins/ce-debug', null),
      lfg: source('EveryInc/compound-engineering-plugin', 'plugins/lfg', null),
      'ce-elsewhere': source('other/repo', 'ce-elsewhere', null),
      kw_plan: source('EveryInc/compound-knowledge-plugin', 'kw-plan', sha('c')),
      ponytail: source('DietrichGebert/ponytail', 'skills/ponytail', sha('d')),
      'ponytail-audit': source('DietrichGebert/ponytail', 'skills/ponytail-audit', sha('d')),
      'clean-transcript': source('MonologueInc/monologue-toolkit', 'skills/clean-transcript', sha('e')),
      'voice-inbox': source('MonologueInc/monologue-toolkit', 'skills/voice-inbox', sha('e')),
      caveman: source('mattpocock/skills', 'skills/productivity/caveman', null),
    };
    const units = groupUnits(sources);
    const bySlug = Object.fromEntries(units.map(unit => [unit.slug, unit.members.map(member => member.id)]));
    expect(bySlug['ce-EveryInc-compound-engineering-plugin']).toEqual(['ce-debug', 'lfg']);
    expect(bySlug['ce-other-repo']).toEqual(['ce-elsewhere']);
    expect(bySlug.kw).toEqual(['kw_plan']);
    expect(bySlug.ponytail).toEqual(['ponytail', 'ponytail-audit']);
    expect(bySlug.monologue).toEqual(['clean-transcript', 'voice-inbox']);
    expect(bySlug.caveman).toEqual(['caveman']);
    expect(units.map(unit => unit.slug)).toEqual([...units.map(unit => unit.slug)].sort());
  });

  it('detects content drift, pin-only matches, and unpinned local edits', () => {
    expect(classifyUnit(group('alpha', ['alpha']), [view('alpha')]).action).toBe('stale');
    expect(classifyUnit(group('alpha', ['alpha']), [view('alpha', { pinnedFiles: [file('SKILL.md', 'new')] })]).action).toBe('drift');
    expect(classifyUnit(group('alpha', ['alpha']), [view('alpha', { source: source('o/r', 'skills/a', null), localFiles: [file('SKILL.md', 'local')] })]).action).toBe('unpinned');
    expect(classifyUnit(group('alpha', ['alpha']), [view('alpha', { source: source('o/r', 'skills/a', null), localFiles: [file('SKILL.md', 'new')] })]).action).toBe('pin');
    expect(classifyUnit(group('alpha', ['alpha']), [view('alpha', { source: source('o/r', 'skills/a', sha('b')) })]).action).toBe('current');
  });

  it('blocks a pack when any unpinned member does not match, and updates pins together when it does', () => {
    const pack = group('ce', ['ce-debug', 'lfg'], true);
    const blocked = classifyUnit(pack, [
      view('ce-debug'),
      view('lfg', { source: source('o/r', 'skills/a', null), localFiles: [file('SKILL.md', 'local')] }),
    ]);
    expect(blocked.action).toBe('unpinned');
    const ready = classifyUnit(pack, [
      view('ce-debug', { upstreamFiles: [file('SKILL.md', 'new'), file('scripts/run.sh', 's', '100755')], pinnedFiles: [file('SKILL.md', 'old')], localFiles: [file('SKILL.md', 'edited')] }),
      view('lfg', { source: source('o/r', 'skills/a', null), upstreamFiles: [file('SKILL.md', 'same')], localFiles: [file('SKILL.md', 'same')] }),
    ]);
    expect(ready.action).toBe('stale');
    expect(ready.contentIds).toEqual(['ce-debug']);
    expect(ready.scripts).toEqual(['skills/ce-debug/scripts/run.sh']);
    expect(ready.localChanges).toEqual(['skills/ce-debug/SKILL.md']);
    expect(ready.fileChanges.map(change => change.status)).toEqual(['modified', 'added']);
  });

  it('treats a missing folder and a mode change as different files', () => {
    expect(folderBlobs([{ path: 'other/SKILL.md', type: 'blob', sha: '1', mode: '100644' }], 'skills/a')).toBeNull();
    expect(sameFiles([file('SKILL.md', '1', '100644')], [file('SKILL.md', '1', '100755')])).toBe(false);
    expect(sameFiles([file('SKILL.md', '1')], [file('SKILL.md', '1'), file('extra.md', '2')])).toBe(false);
  });
});

describe('update pull request guard', () => {
  const now = Date.parse('2026-12-03T00:00:00.000Z');
  it('skips an open pull request by branch prefix or title and caps new ones at 5 per 7 days', () => {
    expect(branchMatchesUnit('skills-update/ce-abc1234', 'ce')).toBe(true);
    expect(branchMatchesUnit('skills-update/ce-debug-abc1234', 'ce')).toBe(false);
    const units = ['a', 'b', 'c', 'd', 'e', 'f'].map(slug => classified(slug));
    const open = pr({ title: 'Update skill: a', head: 'skills-ui/a', createdAt: '2026-11-01T00:00:00.000Z' });
    const scheduled = scheduleUnits(units, [open], now);
    expect(scheduled.skipped.map(row => row.unit.slug)).toEqual(['a']);
    expect(scheduled.open.map(unit => unit.slug)).toEqual(['b', 'c', 'd', 'e', 'f']);
    expect(scheduled.deferred).toEqual([]);
    const recent = Array.from({ length: UPDATE_CAP }, (_, i) => pr({
      state: 'closed', head: `skills-update/old-${i}-abc1234`, createdAt: '2026-12-02T00:00:00.000Z', number: i + 1,
    }));
    expect(recentUpdatePrCount(recent, now)).toBe(5);
    const capped = scheduleUnits(units.slice(0, 3), recent, now);
    expect(capped.open).toEqual([]);
    expect(capped.deferred.map(unit => unit.slug)).toEqual(['a', 'b', 'c']);
    expect(formatPlan(capped)).toContain('Stale units:');
    expect(formatPlan(capped)).toContain('Skipped because open PR:');
    expect(formatPlan(capped)).toContain('Deferred by cap:');
    expect(formatPlan(capped)).toContain('Unpinned:');
  });

  it('refuses to write the base branch and builds the review body', () => {
    expect(() => assertUpdateBranch('main', 'main')).toThrow(/base branch/);
    expect(() => assertUpdateBranch('refs/heads/main', 'main')).toThrow(/base branch/);
    expect(() => assertUpdateBranch('add-skill/alpha', 'main')).toThrow(/skills-update/);
    expect(updateBranch('ce', sha('b'))).toBe('skills-update/ce-bbbbbbb');
    expect(() => assertUpdateBranch(updateBranch('ce', sha('b')), 'main')).not.toThrow();
    const body = updatePrBody(classifyUnit(group('alpha', ['alpha']), [view('alpha')]), { alpha: source('o/r') });
    expect(body).toContain('Source: https://github.com/o/r/tree/');
    expect(body).toContain('From: ' + sha('a'));
    expect(body).toContain('To: ' + sha('b'));
    expect(body).toContain('Scripts to review:');
    expect(body).toContain('Local changes that will be overwritten:');
    expect(body).toContain('Tests must pass.');
    expect(body).toContain('no new HIGH or CRITICAL');
    expect(body).toContain('NO auto-merge.');
    expect(body).not.toContain('catalog.ts.yaml');
  });

  it('does not call GitHub when the branch or the paths are unsafe', async () => {
    const calls: string[] = [];
    const gh = { api: async (path: string, _what: string, init?: RequestInit) => {
      calls.push(`${init?.method ?? 'GET'} ${path} ${String(init?.body ?? '')}`);
      if (String(init?.body ?? '').includes('refs/heads/main')) throw new Error('wrote main');
      return { sha: sha('d'), html_url: 'https://github.com/o/r/pull/9', number: 9 };
    } } as unknown as GitHub;
    const common = { gh, targetRepo: 'o/r', base: 'main', baseSha: sha('c'), baseTree: sha('e'), title: 'Update skill: alpha', body: 'x', entries: [{ path: 'skill-sources.json', mode: '100644', type: 'blob' as const, content: '{}\n' }] };
    await expect(publishUpdate({ ...common, branch: 'main' })).rejects.toThrow(/base branch/);
    await expect(publishUpdate({ ...common, branch: 'skills-update/alpha-bbbbbbb', entries: [{ path: 'catalog.ts.yaml', mode: '100644', type: 'blob', content: 'x' }] })).rejects.toThrow(/catalog.ts.yaml/);
    expect(calls).toEqual([]);
    expect(() => assertUpdateEntries([{ path: '.github/workflows/skillspector.yml', mode: '100644', type: 'blob', content: 'x' }])).toThrow(/skillspector.yml/);
    const opened = await publishUpdate({ ...common, branch: 'skills-update/alpha-bbbbbbb' });
    expect(opened.url).toContain('/pull/9');
    expect(calls.some(call => call.includes('refs/heads/skills-update/alpha-bbbbbbb'))).toBe(true);
    expect(calls.some(call => call.includes('refs/heads/main'))).toBe(false);
  });

  it('hashes committed fixture files with git hash-object', () => {
    const files = gitBlobList(process.cwd(), 'test/fixtures/skills/alpha');
    const skill = files.find(item => item.path === 'SKILL.md');
    const expected = execFileSync('git', ['hash-object', '--', 'test/fixtures/skills/alpha/SKILL.md'], { encoding: 'utf8' }).trim();
    expect(skill?.sha).toBe(expected);
    expect(files.some(item => item.path === 'scripts/run.sh')).toBe(true);
  });

  it('keeps the workflow from pushing to main', () => {
    const yml = readFileSync('.github/workflows/update-skills.yml', 'utf8');
    expect(yml).not.toContain('git push');
    expect(yml).not.toContain('HEAD:main');
    expect(yml).toContain('persist-credentials: false');
    expect(yml).toContain('SKILLS_UPDATE_TOKEN');
    expect(yml).toContain('pull-requests: write');
    expect(yml).not.toContain('update_skills.sh');
    expect(readFileSync('package.json', 'utf8')).toContain('"update-skills"');
  });
});
