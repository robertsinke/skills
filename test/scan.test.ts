import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { GitHub } from '../src/github.js';
import { HttpError } from '../src/skillssh.js';
import {
  NO_SCAN_MESSAGE,
  SCAN_BRANCH,
  assertScanWrite,
  parseScanDocument,
  publishScan,
  recordsFromRun,
  scanForUi,
  type ScanDocument,
} from '../src/scanStatus.js';
import type { ClassifiedUnit } from '../src/updates.js';
import { raw, startFixtureApp } from './helpers.js';

const sha = (ch: string) => ch.repeat(40);
const unit = (id: string, action: ClassifiedUnit['action'], reason: string, contentIds: string[] = []): ClassifiedUnit => ({
  slug: id, pack: false, repo: 'o/r', ref: 'main', upstreamSha: sha('b'), memberIds: [id],
  action, reason, contentIds, fileChanges: [], scripts: [], localChanges: [],
});

describe('scan records', () => {
  const at = '2026-12-06T06:00:00.000Z';
  const rows = recordsFromRun(
    ['alpha', 'gone', 'blocked', 'drift', 'plain', 'loose'],
    [
      unit('alpha', 'stale', 'upstream files changed for alpha', ['alpha']),
      unit('gone', 'blocked', 'gone: upstream path missing (skills/gone at abc)'),
      unit('blocked', 'blocked', 'GitHub returned HTTP 422 for Ref "main".'),
      unit('drift', 'drift', 'pin moved but upstream files are unchanged for drift'),
      unit('plain', 'current', 'up to date'),
      unit('loose', 'unpinned', 'loose: unpinned and local files differ from upstream'),
    ],
    at,
  );

  it('marks content changes, missing upstream paths, errors, and leaves pin-only drift up to date', () => {
    expect(rows.alpha).toMatchObject({ updateStatus: 'update_available', lastCheckedAt: at, lastCheckError: null });
    expect(rows.gone).toMatchObject({ updateStatus: 'source_gone', lastCheckError: expect.stringContaining('upstream path missing') });
    expect(rows.blocked).toMatchObject({ updateStatus: 'error', lastCheckError: expect.stringContaining('HTTP 422') });
    expect(rows.drift?.updateStatus).toBe('up_to_date');
    expect(rows.plain).toMatchObject({ updateStatus: 'up_to_date', detail: null });
    expect(rows.loose?.updateStatus).toBe('update_available');
    expect(rows.missing).toBeUndefined();
  });

  it('refuses to write main or any file other than scan.json', () => {
    expect(() => assertScanWrite('main', ['scan.json'])).toThrow(/base branch/);
    expect(() => assertScanWrite('master', ['scan.json'])).toThrow(/base branch/);
    expect(() => assertScanWrite('skills-update/alpha', ['scan.json'])).toThrow(/skills-scan/);
    expect(() => assertScanWrite(SCAN_BRANCH, ['catalog.ts.yaml'])).toThrow(/scan.json/);
    expect(() => parseScanDocument({ version: 2 })).toThrow(/scan document/);
  });

  it('publishes only the skills-scan branch and does not open a pull request', async () => {
    const calls: string[] = [];
    const gh = { api: async (path: string, _what: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      calls.push(`${method} ${path} ${String(init?.body ?? '')}`);
      if (path.includes('/heads/main') || path.includes('/heads/master') || path.endsWith('/pulls')) throw new Error(`wrote ${path}`);
      if (method === 'GET' && path.endsWith(`/git/ref/heads/${SCAN_BRANCH}`)) throw new HttpError(404, 'missing');
      return { sha: sha('d'), object: { sha: sha('d') }, tree: { sha: sha('e') } };
    } } as unknown as GitHub;
    const doc: ScanDocument = { version: 1, scannedAt: at, tokenSource: 'GITHUB_TOKEN', prError: 'GitHub refused access to Update skill: grill-me.', skills: rows };
    await publishScan(gh, 'o/r', doc);
    expect(calls.some(call => call.startsWith('POST') && call.includes('/git/trees') && call.includes('scan.json'))).toBe(true);
    expect(calls.some(call => call.includes('refs/heads/skills-scan'))).toBe(true);
    expect(calls.some(call => call.includes('/heads/main'))).toBe(false);
    expect(calls.some(call => call.includes('/pulls'))).toBe(false);
  });
});

const scannedAt = '2026-12-06T06:00:00.000Z';
const doc: ScanDocument = {
  version: 1, scannedAt, tokenSource: 'GITHUB_TOKEN', prError: null,
  skills: { alpha: { lastCheckedAt: scannedAt, updateStatus: 'update_available', lastCheckError: null, detail: 'upstream files changed for alpha' } },
};
const sourcesPath = join('test/fixtures/skill-sources.json');

describe('scan API', () => {
  afterAll(() => rmSync(sourcesPath, { force: true }));

  function fake(opts: { scan?: ScanDocument | null; failedAt?: string }) {
    const fetcher: typeof fetch = async (input) => {
      const path = new URL(String(input)).pathname + new URL(String(input)).search;
      if (path.includes('/contents/scan.json')) {
        if (!opts.scan) return new Response('no', { status: 404 });
        return Response.json({ encoding: 'base64', content: Buffer.from(JSON.stringify(opts.scan)).toString('base64') });
      }
      if (path.includes('/actions/workflows/update-skills.yml/runs')) {
        return Response.json({ workflow_runs: opts.failedAt ? [{ status: 'completed', conclusion: 'failure', created_at: opts.failedAt, html_url: 'https://github.com/o/r/actions/runs/1' }] : [] });
      }
      return new Response('unexpected', { status: 500 });
    };
    return fetcher;
  }

  it('says when no scan has been saved, and does not call sourced skills up to date', async () => {
    writeFileSync(sourcesPath, JSON.stringify({ alpha: { repo: 'o/r', path: 'a', ref: 'main', sha: sha('a'), importedAt: scannedAt } }));
    const app = await startFixtureApp({ githubRepo: 'o/r' }, { fetch: fake({}) });
    try {
      const body = (await raw(app, { method: 'GET', path: '/api/scans', auth: false })).body;
      expect(body.scannedAt).toBeNull();
      expect(body.message).toContain('SKILLS_UPDATE_TOKEN');
      expect(body.message).toContain(NO_SCAN_MESSAGE.slice(0, 40));
      expect(body.skills.alpha).toMatchObject({ localOnly: false, updateStatus: 'not_scanned', lastCheckedAt: null });
      expect(body.skills.nested).toMatchObject({ localOnly: true, updateStatus: 'local_only' });
      expect(JSON.stringify(body.skills)).not.toContain('up_to_date');
    } finally {
      await app.close();
      rmSync(sourcesPath, { force: true });
    }
  });

  it('shows the last saved scan when a later run failed, including Needs update data', async () => {
    writeFileSync(sourcesPath, JSON.stringify({ alpha: { repo: 'o/r', path: 'a', ref: 'main', sha: sha('a'), importedAt: scannedAt } }));
    const app = await startFixtureApp({ githubRepo: 'o/r' }, { fetch: fake({ scan: doc, failedAt: '2026-12-08T06:00:00.000Z' }) });
    try {
      const body = (await raw(app, { method: 'GET', path: '/api/scans', auth: false })).body;
      expect(body.scannedAt).toBe(scannedAt);
      expect(body.message).toContain('Last successful scan');
      expect(body.message).toContain('later daily run failed');
      expect(body.skills.alpha).toMatchObject({ updateStatus: 'update_available', lastCheckedAt: scannedAt, detail: expect.stringContaining('upstream files changed') });
    } finally {
      await app.close();
      rmSync(sourcesPath, { force: true });
    }
  });

  it('keeps a scan that saved status but could not open pull requests', async () => {
    writeFileSync(sourcesPath, JSON.stringify({ alpha: { repo: 'o/r', path: 'a', ref: 'main', sha: sha('a'), importedAt: scannedAt } }));
    const app = await startFixtureApp({ githubRepo: 'o/r' }, { fetch: fake({ scan: { ...doc, prError: 'GitHub refused access to Update skill: grill-me.' }, failedAt: '2026-12-06T05:00:00.000Z' }) });
    try {
      const body = (await raw(app, { method: 'GET', path: '/api/scans', auth: false })).body;
      expect(body.message).toContain('GitHub refused access');
      expect(body.message).toContain('SKILLS_UPDATE_TOKEN');
      expect(body.skills.alpha.updateStatus).toBe('update_available');
    } finally {
      await app.close();
      rmSync(sourcesPath, { force: true });
    }
  });
});
