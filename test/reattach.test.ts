import { cpSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { startApp, type App } from '../src/app.js';
import { GitHub } from '../src/github.js';
import {
  capDiffPreview,
  confidenceFor,
  fetchRawSkillMd,
  folderNamesAreCloseVariants,
  keepVisibleCandidates,
  lookupReattachCandidates,
  resetReattachCache,
  scoreReattachCandidate,
  searchReattachCandidates,
  skillNamesMatch,
} from '../src/reattach.js';
import { raw } from './helpers.js';
import { cfg, FIXTURE_CATALOG, FIXTURE_SKILLS } from './helpers.js';

const sha = (ch: string) => ch.repeat(40);
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
const localMd = '---\nname: alpha\ndescription: Plain skill used by tests.\n---\n# Alpha\nHello.\n';
const source = { repo: 'o/r', path: 'skills/alpha', ref: 'main', sha: sha('a'), importedAt: '2026-01-01T00:00:00.000Z' };

function headerValue(headers: HeadersInit | undefined, name: string): string | undefined {
  if (!headers) return undefined;
  if (headers instanceof Headers) return headers.get(name) ?? undefined;
  if (Array.isArray(headers)) return headers.find(([k]) => k.toLowerCase() === name.toLowerCase())?.[1];
  const key = Object.keys(headers).find((k) => k.toLowerCase() === name.toLowerCase());
  return key ? (headers as Record<string, string>)[key] : undefined;
}

afterEach(() => { resetReattachCache(); });

describe('reattach scoring', () => {
  it('lets a same-repo move outrank a stale third-party fork', () => {
    const moved = scoreReattachCandidate({
      skillId: 'ce-brainstorm',
      sourceRepo: 'EveryInc/compound-engineering-plugin',
      localMd: '---\nname: ce-brainstorm\ndescription: Brainstorm.\n---\n# Local\n',
      candidateRepo: 'EveryInc/compound-engineering-plugin',
      candidatePath: 'skills/ce-brainstorm',
      candidateMd: '---\nname: ce-brainstorm\ndescription: Brainstorm.\n---\n# Moved\n',
    });
    const fork = scoreReattachCandidate({
      skillId: 'ce-brainstorm',
      sourceRepo: 'EveryInc/compound-engineering-plugin',
      localMd: '---\nname: ce-brainstorm\ndescription: Brainstorm.\n---\n# Local\n',
      candidateRepo: 'royalaid/compound-engineering-plugin',
      candidatePath: 'skills/ce-brainstorm',
      candidateMd: '---\nname: ce-brainstorm\ndescription: Brainstorm.\n---\n# Local\n',
    });
    expect(moved.sameRepo).toBe(true);
    expect(fork.sameRepo).toBe(false);
    expect(moved.score).toBeGreaterThan(fork.score);
  });

  it('caps a different-owner identical copy at medium and flags it as third-party', async () => {
    const identical = localMd;
    const scored = scoreReattachCandidate({
      skillId: 'alpha',
      sourceRepo: 'o/r',
      localMd: identical,
      candidateRepo: 'royalaid/skills',
      candidatePath: 'skills/alpha',
      candidateMd: identical,
    });
    expect(scored.identical).toBe(true);
    expect(scored.sameOwner).toBe(false);
    expect(confidenceFor({ sameOwner: false, sameRepo: false, identical: true, score: scored.score })).toBe('medium');
    expect(confidenceFor({ sameOwner: false, sameRepo: false, identical: true, score: 1 })).not.toBe('high');

    const fetcher: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes('skills.sh')) return json({ skills: [{ id: 'royalaid/skills/alpha', source: 'royalaid/skills', skillId: 'alpha', name: 'alpha', installs: 9 }] });
      if (url.includes('raw.githubusercontent.com/royalaid/skills')) return new Response(identical);
      if (/\/repos\/o\/r$/.test(url)) return json({ full_name: 'o/r', default_branch: 'main' });
      if (url.includes('/commits/main')) return json({ sha: sha('b') });
      if (url.includes('/git/trees/')) return json({ tree: [{ path: 'other/SKILL.md', type: 'blob' }] });
      if (url.includes('raw.githubusercontent.com/o/r')) return new Response('---\nname: other\ndescription: Other.\n---\n# Other\n');
      return json({}, 404);
    };
    const result = await lookupReattachCandidates({
      skillId: 'alpha',
      folder: 'alpha',
      source,
      localMd: identical,
      gh: new GitHub(fetcher, 'secret-token'),
      doFetch: fetcher,
    });
    const fork = result.candidates.find((item) => item.repo === 'royalaid/skills');
    expect(fork).toBeTruthy();
    expect(fork!.identical).toBe(true);
    expect(fork!.confidence).toBe('medium');
    expect(fork!.thirdParty).toBe(true);
    expect(fork!.sameOwner).toBe(false);
    expect(fork!.authorNote).toBe('from royalaid, not your original source');
  });

  it('hides a low-confidence third-party candidate', async () => {
    const weakMd = '---\nname: alpha\ndescription: Unrelated notes.\n---\n# Other\nCompletely different words about gardening.\n';
    const scored = scoreReattachCandidate({
      skillId: 'alpha',
      sourceRepo: 'o/r',
      localMd,
      candidateRepo: 'other/skills',
      candidatePath: 'notes',
      candidateMd: weakMd,
    });
    expect(scored.sameOwner).toBe(false);
    expect(confidenceFor({ sameOwner: false, sameRepo: false, identical: false, score: scored.score })).toBe('low');

    const fetcher: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes('skills.sh')) return json({ skills: [{ id: 'other/skills/alpha', source: 'other/skills', skillId: 'alpha', name: 'alpha', installs: 1 }] });
      if (url.includes('raw.githubusercontent.com/other/skills')) return new Response(weakMd);
      if (/\/repos\/o\/r$/.test(url)) return json({ full_name: 'o/r', default_branch: 'main' });
      if (url.includes('/commits/main')) return json({ sha: sha('b') });
      if (url.includes('/git/trees/')) return json({ tree: [{ path: 'other/SKILL.md', type: 'blob' }] });
      if (url.includes('raw.githubusercontent.com/o/r')) return new Response('---\nname: other\ndescription: Other.\n---\n# Other\n');
      return json({}, 404);
    };
    const found = await searchReattachCandidates({
      skillId: 'alpha',
      folder: 'alpha',
      source,
      localMd,
      gh: new GitHub(fetcher, 'tok'),
      doFetch: fetcher,
    });
    expect(found.find((item) => item.repo === 'other/skills')).toBeUndefined();
    expect(keepVisibleCandidates([{ confidence: 'low' as const, sameOwner: false, repo: 'other/skills' }])).toEqual([]);
  });
});

describe('tight reattach candidate rules', () => {
  const cavemanMd = '---\nname: caveman\ndescription: Ultra compressed communication.\n---\nRespond terse like smart caveman. Drop filler words.\n';
  const protoMd = '---\nname: prototype\ndescription: Build a throwaway prototype.\n---\n# Prototype\nExplore a design with a tiny throwaway program.\n';
  const diagnoseMd = '---\nname: diagnose\ndescription: Diagnosis loop for hard bugs.\n---\n# Diagnose\nBuild a feedback loop then reproduce the bug.\n';
  const diagnosingMd = '---\nname: diagnosing-bugs\ndescription: Diagnosis loop for hard bugs.\n---\n# Diagnosing Bugs\nBuild a feedback loop then reproduce the bug.\n';
  const domainMd = '---\nname: domain-model\ndescription: Grill a plan against the domain model.\n---\n# Domain\nChallenge terms and update CONTEXT.md.\n';
  const modelingMd = '---\nname: domain-modeling\ndescription: Build and sharpen a domain model.\n---\n# Domain Modeling\nChallenge terms and update GLOSSARY.md.\n';
  const issuesMd = '---\nname: to-issues\ndescription: Break a plan into issues.\n---\n# To Issues\nDraft tracer bullet issues and publish them.\n';
  const ticketsMd = '---\nname: to-tickets\ndescription: Break a plan into tickets with blocking edges.\n---\n# To Tickets\nDraft tracer bullet tickets and publish them.\n';
  const prdMd = '---\nname: to-prd\ndescription: Turn conversation context into a PRD.\n---\n# PRD\nSynthesize a PRD from the current conversation.\n';
  const specMd = '---\nname: to-spec\ndescription: Turn conversation context into a spec.\n---\n# Spec\nSynthesize a spec from the current conversation.\n';

  it('treats diagnose and domain-model as close folder variants and rejects to-prd vs to-spec', () => {
    expect(skillNamesMatch('Domain_Model', 'domain-model')).toBe(true);
    expect(folderNamesAreCloseVariants('diagnose', 'diagnosing-bugs')).toBe(true);
    expect(folderNamesAreCloseVariants('domain-model', 'domain-modeling')).toBe(true);
    expect(folderNamesAreCloseVariants('to-prd', 'to-spec')).toBe(false);
    expect(folderNamesAreCloseVariants('to-issues', 'to-tickets')).toBe(false);
    expect(folderNamesAreCloseVariants('caveman', 'prototype')).toBe(false);
  });

  it('drops unrelated same-repo caveman neighbours around 50% similarity', async () => {
    const fetcher: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes('skills.sh')) return json({ skills: [] });
      if (url.includes('raw.githubusercontent.com/mattpocock/skills/') && url.includes('/prototype/')) return new Response(protoMd);
      if (url.includes('raw.githubusercontent.com/mattpocock/skills/') && url.includes('/diagnosing-bugs/')) return new Response(diagnosingMd);
      if (url.includes('raw.githubusercontent.com/mattpocock/skills/') && url.includes('/tdd/')) return new Response('---\nname: tdd\ndescription: Test driven development.\n---\n# TDD\nRed green refactor.\n');
      if (/\/repos\/mattpocock\/skills$/.test(url)) return json({ full_name: 'mattpocock/skills', default_branch: 'main' });
      if (url.includes('/commits/main')) return json({ sha: sha('b') });
      if (url.includes('/git/trees/')) return json({ tree: [
        { path: 'skills/engineering/prototype/SKILL.md', type: 'blob' },
        { path: 'skills/engineering/diagnosing-bugs/SKILL.md', type: 'blob' },
        { path: 'skills/engineering/tdd/SKILL.md', type: 'blob' },
      ] });
      if (url.includes('/commits?path=')) return json([{ sha: sha('c') }]);
      if (url.includes(`/commits/${sha('c')}`)) return json({ sha: sha('c'), files: [{ filename: 'skills/productivity/caveman/SKILL.md', status: 'removed' }] });
      return json({}, 404);
    };
    const found = await searchReattachCandidates({
      skillId: 'caveman',
      folder: 'caveman',
      source: { repo: 'mattpocock/skills', path: 'skills/productivity/caveman', ref: 'main', sha: sha('a'), importedAt: '2026-01-01T00:00:00.000Z' },
      localMd: cavemanMd,
      gh: new GitHub(fetcher, 'tok'),
      doFetch: fetcher,
    });
    expect(found).toEqual([]);
  });

  it('keeps the four Matt Pocock renames with accurate labels', async () => {
    const cases = [
      { id: 'diagnose', path: 'skills/engineering/diagnose', next: 'skills/engineering/diagnosing-bugs', local: diagnoseMd, remote: diagnosingMd, reason: 'same_repo_renamed', renamed: true },
      { id: 'domain-model', path: 'domain-model', next: 'skills/engineering/domain-modeling', local: domainMd, remote: modelingMd, reason: 'same_repo_similar_name', renamed: false },
      { id: 'to-issues', path: 'skills/engineering/to-issues', next: 'skills/engineering/to-tickets', local: issuesMd, remote: ticketsMd, reason: 'same_repo_renamed', renamed: true },
      { id: 'to-prd', path: 'skills/engineering/to-prd', next: 'skills/engineering/to-spec', local: prdMd, remote: specMd, reason: 'same_repo_renamed', renamed: true },
    ];
    for (const item of cases) {
      const fetcher: typeof fetch = async (input) => {
        const url = String(input);
        if (url.includes('skills.sh')) return json({ skills: [] });
        if (url.includes(`raw.githubusercontent.com/mattpocock/skills/`) && url.includes(`/${item.next}/`)) return new Response(item.remote);
        if (/\/repos\/mattpocock\/skills$/.test(url)) return json({ full_name: 'mattpocock/skills', default_branch: 'main' });
        if (url.includes('/commits/main')) return json({ sha: sha('b') });
        if (url.includes('/git/trees/')) return json({ tree: [{ path: `${item.next}/SKILL.md`, type: 'blob' }] });
        if (url.includes('/commits?path=')) return json([{ sha: sha('c') }]);
        if (url.includes(`/commits/${sha('c')}`)) {
          if (item.id === 'to-issues') return json({ sha: sha('c'), files: [
            { filename: 'skills/engineering/to-issues/SKILL.md', status: 'removed' },
            { filename: 'skills/engineering/to-tickets/SKILL.md', status: 'added' },
          ] });
          if (item.id === 'domain-model') return json({ sha: sha('c'), files: [
            { filename: 'domain-model/SKILL.md', status: 'removed' },
          ] });
          return json({ sha: sha('c'), files: [
            { filename: `${item.next}/SKILL.md`, previous_filename: `${item.path}/SKILL.md`, status: 'renamed' },
          ] });
        }
        return json({}, 404);
      };
      const found = await searchReattachCandidates({
        skillId: item.id,
        folder: item.id,
        source: { repo: 'mattpocock/skills', path: item.path, ref: 'main', sha: sha('a'), importedAt: '2026-01-01T00:00:00.000Z' },
        localMd: item.local,
        gh: new GitHub(fetcher, 'tok'),
        doFetch: fetcher,
      });
      expect(found.map((row) => row.path), item.id).toEqual([item.next]);
      expect(found[0]!.matchReason, item.id).toBe(item.reason);
      if (item.renamed) {
        expect(found[0]!.matchReason).toBe('same_repo_renamed');
        expect(found[0]!.confidence, item.id).toBe('high');
      } else {
        expect(found[0]!.confidence, item.id).toBe('medium');
        expect(found[0]!.matchReason).toBe('same_repo_similar_name');
      }
    }
  });

  it('still qualifies an EveryInc same-owner move', async () => {
    const movedMd = '---\nname: ce-brainstorm\ndescription: Brainstorm.\n---\n# Moved\n';
    const fetcher: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes('skills.sh')) return json({ skills: [] });
      if (url.includes('raw.githubusercontent.com/EveryInc/compound-engineering-plugin')) return new Response(movedMd);
      if (/\/repos\/EveryInc\/compound-engineering-plugin$/.test(url)) return json({ full_name: 'EveryInc/compound-engineering-plugin', default_branch: 'main' });
      if (url.includes('/commits/main')) return json({ sha: sha('b') });
      if (url.includes('/git/trees/')) return json({ tree: [{ path: 'skills/ce-brainstorm/SKILL.md', type: 'blob' }] });
      if (url.includes('/commits?path=')) return json([]);
      return json({}, 404);
    };
    const found = await searchReattachCandidates({
      skillId: 'ce-brainstorm',
      folder: 'ce-brainstorm',
      source: { repo: 'EveryInc/compound-engineering-plugin', path: 'plugins/compound-engineering/skills/ce-brainstorm', ref: 'main', sha: sha('a'), importedAt: '2026-01-01T00:00:00.000Z' },
      localMd: '---\nname: ce-brainstorm\ndescription: Brainstorm.\n---\n# Local\n',
      gh: new GitHub(fetcher, 'tok'),
      doFetch: fetcher,
    });
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ repo: 'EveryInc/compound-engineering-plugin', path: 'skills/ce-brainstorm', matchReason: 'same_repo_moved', sameOwner: true, confidence: 'high' });
  });

  it('shows a medium third-party caveman copy with the source label', async () => {
    const fetcher: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes('skills.sh')) return json({ skills: [{ id: 'royalaid/skills/caveman', source: 'royalaid/skills', skillId: 'caveman', name: 'caveman', installs: 4 }] });
      if (url.includes('raw.githubusercontent.com/royalaid/skills')) return new Response(cavemanMd);
      if (url.includes('raw.githubusercontent.com/mattpocock/skills/') && url.includes('/prototype/')) return new Response(protoMd);
      if (/\/repos\/mattpocock\/skills$/.test(url)) return json({ full_name: 'mattpocock/skills', default_branch: 'main' });
      if (url.includes('/commits/main')) return json({ sha: sha('b') });
      if (url.includes('/git/trees/')) return json({ tree: [
        { path: 'skills/engineering/prototype/SKILL.md', type: 'blob' },
      ] });
      if (url.includes('/commits?path=')) return json([{ sha: sha('c') }]);
      if (url.includes(`/commits/${sha('c')}`)) return json({ sha: sha('c'), files: [{ filename: 'skills/productivity/caveman/SKILL.md', status: 'removed' }] });
      return json({}, 404);
    };
    const found = await searchReattachCandidates({
      skillId: 'caveman',
      folder: 'caveman',
      source: { repo: 'mattpocock/skills', path: 'skills/productivity/caveman', ref: 'main', sha: sha('a'), importedAt: '2026-01-01T00:00:00.000Z' },
      localMd: cavemanMd,
      gh: new GitHub(fetcher, 'tok'),
      doFetch: fetcher,
    });
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({
      repo: 'royalaid/skills',
      confidence: 'medium',
      sameOwner: false,
      thirdPartyLabel: 'from royalaid, not your original source',
    });
  });
});

describe('reattach lookup cache, diffs, and raw fetches', () => {
  it('caps diff previews at 8000 chars and 120 lines', () => {
    const long = Array.from({ length: 140 }, (_, i) => `+line ${i} ${'x'.repeat(80)}`).join('\n');
    const capped = capDiffPreview(long);
    expect(capped.truncated).toBe(true);
    expect(capped.text.split('\n').length).toBeLessThanOrEqual(120);
    expect(capDiffPreview('y'.repeat(8001)).text.length).toBeLessThanOrEqual(8000);
  });

  it('does not send a GitHub token to raw.githubusercontent.com', async () => {
    const seen: Array<{ url: string; authorization?: string }> = [];
    const fetcher: typeof fetch = async (input, init) => {
      const url = String(input);
      seen.push({ url, authorization: headerValue(init?.headers, 'authorization') });
      if (url.includes('raw.githubusercontent.com')) return new Response(localMd);
      return json({}, 404);
    };
    await fetchRawSkillMd(fetcher, 'o/r', 'main', 'skills/alpha');
    expect(seen).toHaveLength(1);
    expect(seen[0]!.url).toContain('raw.githubusercontent.com');
    expect(seen[0]!.authorization).toBeUndefined();
  });

  it('caches candidate lookups for an hour so repeats cost zero GitHub requests', async () => {
    let calls = 0;
    const fetcher: typeof fetch = async (input) => {
      calls++;
      const url = String(input);
      if (url.includes('skills.sh')) return json({ skills: [] });
      if (url.includes('raw.githubusercontent.com')) return new Response(localMd);
      if (/\/repos\/o\/r$/.test(url)) return json({ full_name: 'o/r', default_branch: 'main' });
      if (url.includes('/commits/main')) return json({ sha: sha('b') });
      if (url.includes('/git/trees/')) return json({ tree: [{ path: 'alpha/SKILL.md', type: 'blob' }] });
      return json({}, 404);
    };
    const opts = { skillId: 'alpha', folder: 'alpha', source, localMd, gh: new GitHub(fetcher, 'tok'), doFetch: fetcher, now: 1_000 };
    const first = await lookupReattachCandidates(opts);
    const afterFirst = calls;
    expect(afterFirst).toBeGreaterThan(0);
    const second = await lookupReattachCandidates({ ...opts, now: 1_000 + 30 * 60_000 });
    expect(calls).toBe(afterFirst);
    expect(second).toEqual(first);
  });

  it('hydrates precomputed staleness candidates with raw SKILL.md diffs and skips live discovery', async () => {
    const calls: string[] = [];
    const fetcher: typeof fetch = async (input) => {
      const url = String(input); calls.push(url);
      if (url.includes('raw.githubusercontent.com')) return new Response(localMd);
      return json({ message: 'should not discover' }, 500);
    };
    const result = await lookupReattachCandidates({
      skillId: 'alpha',
      folder: 'alpha',
      source,
      localMd,
      gh: new GitHub(fetcher, 'tok'),
      doFetch: fetcher,
      report: {
        generatedAt: '2026-12-01T00:00:00.000Z',
        skills: {
          alpha: {
            pinnedSha: sha('a'),
            error: 'Upstream path missing.',
            goneReason: 'path_moved',
            goneDetail: 'Moved to alpha in o/r',
            reattachCandidates: [{ repo: 'o/r', path: 'alpha', ref: 'main', score: 0.9, confidence: 'high', matchReason: 'same_repo_moved', sameRepo: true, sameOwner: true }],
          },
        },
      },
    });
    expect(result.candidates).toHaveLength(1);
    expect(result.candidates[0]).toMatchObject({ repo: 'o/r', path: 'alpha', identical: true, confidence: 'high' });
    expect(result.candidates[0]!.diffPreview).toContain('SKILL.md');
    expect(calls.every((url) => url.includes('raw.githubusercontent.com'))).toBe(true);
    expect(calls.some((url) => url.includes('api.github.com') || url.includes('skills.sh'))).toBe(false);
  });
});

describe('GET /api/skills/:id/reattach/candidates and POST /api/github/reattach/pr', () => {
  const apps: App[] = [];
  afterEach(async () => { while (apps.length) await apps.pop()?.close(); });

  async function boot(fetcher: typeof fetch, token?: string): Promise<App> {
    const dir = mkdtempSync(join(tmpdir(), 'reattach-'));
    const catalogFile = join(dir, 'catalog.yaml');
    cpSync(FIXTURE_CATALOG, catalogFile);
    writeFileSync(join(dir, 'skill-sources.json'), JSON.stringify({
      alpha: source,
    }));
    const app = await startApp(cfg({ catalogFile, skillsDir: FIXTURE_SKILLS, githubRepo: 'o/r', ...(token ? { githubToken: token } : {}) }), () => {}, { fetch: fetcher });
    apps.push(app);
    return app;
  }

  it('returns 404 when the skill or source record is missing', async () => {
    const app = await boot(async () => json({}, 404));
    expect((await raw(app, { method: 'GET', path: '/api/skills/nested/reattach/candidates', auth: false })).status).toBe(404);
    expect((await raw(app, { method: 'GET', path: '/api/skills/nope/reattach/candidates', auth: false })).status).toBe(404);
  });

  it('validates reattach PR bodies and opens a PR that only updates skill-sources.json', async () => {
    const writes: { path: string; body: any }[] = [];
    const baseSha = sha('c');
    const newSha = sha('b');
    const fetcher: typeof fetch = async (input, init) => {
      const url = new URL(String(input));
      if (init?.method === 'POST') {
        const body = JSON.parse(String(init.body)); writes.push({ path: url.pathname, body });
        if (url.pathname.endsWith('/pulls')) return json({ html_url: 'https://github.com/o/r/pull/9', number: 9 });
        return json({ sha: sha('d') });
      }
      if (url.pathname.endsWith('/git/ref/heads/main')) return json({ object: { sha: baseSha } });
      if (url.pathname.endsWith(`/git/commits/${baseSha}`)) return json({ tree: { sha: sha('e') } });
      if (url.pathname.endsWith('/contents/skill-sources.json')) return json({ encoding: 'base64', content: Buffer.from(JSON.stringify({ alpha: source })).toString('base64') });
      if (/\/repos\/new\/skills$/.test(url.pathname)) return json({ full_name: 'new/skills', default_branch: 'main' });
      if (url.pathname.endsWith('/commits/main')) return json({ sha: newSha });
      if (url.pathname.endsWith(`/git/trees/${newSha}`)) return json({ tree: [{ path: 'pkg/alpha/SKILL.md', type: 'blob' }] });
      if (url.pathname.includes('/contents/staleness.json')) return json({}, 404);
      return json({ message: 'unexpected' }, 500);
    };
    const app = await boot(fetcher, 'test');
    const mail = { 'cf-access-authenticated-user-email': 'test@example.com' };
    const post = (body: unknown, headers: Record<string, string> = mail) => raw(app, { method: 'POST', path: '/api/github/reattach/pr', body, headers, auth: false });
    expect((await post({ id: 'alpha', repo: 'new/skills', path: 'pkg/alpha' }, {})).status).toBe(401);
    expect((await post({ id: 'alpha', repo: 'bad repo', path: 'pkg/alpha' })).status).toBe(400);
    expect((await post({ id: 'alpha', repo: 'new/skills', path: '../x' })).status).toBe(400);
    expect((await post({ id: 'alpha', repo: 'new/skills', path: '/abs' })).status).toBe(400);
    expect((await post({ id: 'nested', repo: 'new/skills', path: 'pkg/alpha' })).status).toBe(404);
    writes.length = 0;
    const ok = await post({ id: 'alpha', repo: 'new/skills', path: 'pkg/alpha', ref: 'main' });
    expect(ok.status).toBe(200);
    expect(ok.body.branch).toMatch(/^skills-ui\/reattach-skill-alpha-/);
    const tree = writes.find((item) => item.path.endsWith('/git/trees'))!.body.tree;
    expect(tree).toHaveLength(1);
    expect(tree[0].path).toBe('skill-sources.json');
    const next = JSON.parse(tree[0].content).alpha;
    expect(next).toMatchObject({ repo: 'new/skills', path: 'pkg/alpha', ref: 'main', sha: newSha });
    expect(writes.find((item) => item.path.endsWith('/pulls'))!.body.title).toBe('Reattach skill source: alpha');
    const prBody = writes.find((item) => item.path.endsWith('/pulls'))!.body.body as string;
    expect(prBody).toContain('skills-pr-meta');
    expect(prBody).toContain('"kind":"reattach"');
    expect(prBody).toContain('"skillIds":["alpha"]');
    expect(prBody).not.toMatch(/\u2014/);
  });
});
