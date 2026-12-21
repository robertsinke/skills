import { readFileSync } from 'node:fs';
import { request } from 'node:http';
import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { JSDOM } from 'jsdom';
import type { App } from '../src/app.js';
import { raw, startFixtureApp } from './helpers.js';

const CSP = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'";

let app: App;
let renderSkillMarkdown: (markdown: string, allowedFiles?: string[]) => string;
let stripCommitPrefix: (subject: string) => string;
let whyCareHeadline: (commits: Array<{ subject?: string }>) => string;
let recentCommitSubjects: (commits: Array<{ subject?: string }>, limit?: number) => string[];
let hasDiffStats: (staleness: { filesChanged?: number; additions?: number; deletions?: number } | null | undefined) => boolean;
let whyCareSummaryText: (commits: Array<{ subject?: string }>, filesChanged?: number, additions?: number, deletions?: number) => string;
let confirmMatchesSkillId: (typed: unknown, skillId: unknown) => boolean;
let removeSkillId: (skill: { id?: string; folder?: string } | null | undefined) => string;
let removePrBody: (skillId: string, typed: string) => { id: string; confirm: string };
let removeExplainText: (skillId: string) => string;
let goneReasonLabel: (reason: string | undefined) => string;
let goneStatusText: (skill: unknown, candidates?: unknown[]) => string;
let gonePanelNote: (skill: unknown, candidates?: unknown[]) => string;
let visibleReattachCandidates: (candidates: unknown[], sourceRepo?: string, renamedRepo?: string) => unknown[];
let thirdPartyLabel: (owner: string) => string;
let reattachExplainText: (repo: string, path: string, ref: string) => string;
let onlyThirdPartyCopies: (candidates: unknown[], sourceRepo?: string) => boolean;
let candidateQuietLine: (candidate: unknown, sourceRepo?: string, renamedRepo?: string, skillFolder?: string) => string;
let candidateEvidenceLabel: (candidate: unknown, skillFolder?: string) => string;
let reattachSuggestionsNote: (candidates: unknown[], sourceRepo?: string, renamedRepo?: string) => string;
let matchReasonLabel: (reason: string | undefined) => string;
let focusPickedReattachRadio: (root?: Document) => Element | null;
let reattachRadioChecked: (picked: boolean) => string;
let reattachRadioTabIndex: (picked: boolean) => number;
let nextReattachRadioIndex: (index: number, key: string, count: number) => number;
let isReattachRadioMoveKey: (key: string) => boolean;
let isReattachRadioPickKey: (key: string) => boolean;
let REATTACH_RADIO_GROUP_LABEL: string;
let bulkUpdateExplain: (count: number) => string;
let combinedDiffSummary: (skills: unknown[]) => { count: number; filesChanged: number; additions: number; deletions: number; withStats: number; rows: Array<{ id: string; pin: string; delta: string; truncated: boolean }> };
let combinedDiffSummaryText: (summary: { count: number; filesChanged: number; additions: number; deletions: number; withStats: number }) => string;
let bulkUpdatePrBody: (ids: string[]) => { ids: string[] };

beforeAll(async () => {
  const dom = new JSDOM('<!doctype html><html><body></body></html>');
  const { window } = dom;
  Object.assign(globalThis, {
    window,
    document: window.document,
    DOMParser: window.DOMParser,
    Node: window.Node,
    Element: window.Element,
    HTMLElement: window.HTMLElement,
    HTMLTemplateElement: window.HTMLTemplateElement,
    DocumentFragment: window.DocumentFragment,
    NodeFilter: window.NodeFilter,
  });
  const markdownHref = new URL('../ui/v2/markdown.js', import.meta.url).href;
  ({ renderSkillMarkdown } = await import(markdownHref) as { renderSkillMarkdown: (markdown: string, allowedFiles?: string[]) => string });
  const whyCareHref = new URL('../ui/v2/whycare.js', import.meta.url).href;
  ({ stripCommitPrefix, whyCareHeadline, recentCommitSubjects, hasDiffStats, whyCareSummaryText } = await import(whyCareHref) as {
    stripCommitPrefix: (subject: string) => string;
    whyCareHeadline: (commits: Array<{ subject?: string }>) => string;
    recentCommitSubjects: (commits: Array<{ subject?: string }>, limit?: number) => string[];
    hasDiffStats: (staleness: { filesChanged?: number; additions?: number; deletions?: number } | null | undefined) => boolean;
    whyCareSummaryText: (commits: Array<{ subject?: string }>, filesChanged?: number, additions?: number, deletions?: number) => string;
  });
  const removeHref = new URL('../ui/v2/remove.js', import.meta.url).href;
  ({ confirmMatchesSkillId, removeSkillId, removePrBody, removeExplainText } = await import(removeHref) as {
    confirmMatchesSkillId: (typed: unknown, skillId: unknown) => boolean;
    removeSkillId: (skill: { id?: string; folder?: string } | null | undefined) => string;
    removePrBody: (skillId: string, typed: string) => { id: string; confirm: string };
    removeExplainText: (skillId: string) => string;
  });
  const reattachHref = new URL('../ui/v2/reattach.js', import.meta.url).href;
  ({ goneReasonLabel, goneStatusText, gonePanelNote, thirdPartyLabel, reattachExplainText, onlyThirdPartyCopies, candidateQuietLine, candidateEvidenceLabel, reattachSuggestionsNote, matchReasonLabel, visibleReattachCandidates, reattachRadioChecked, reattachRadioTabIndex, nextReattachRadioIndex, isReattachRadioMoveKey, isReattachRadioPickKey, REATTACH_RADIO_GROUP_LABEL, focusPickedReattachRadio } = await import(reattachHref) as {
    goneReasonLabel: (reason: string | undefined) => string;
    goneStatusText: (skill: unknown, candidates?: unknown[]) => string;
    gonePanelNote: (skill: unknown, candidates?: unknown[]) => string;
    visibleReattachCandidates: (candidates: unknown[], sourceRepo?: string, renamedRepo?: string) => unknown[];
    thirdPartyLabel: (owner: string) => string;
    reattachExplainText: (repo: string, path: string, ref: string) => string;
    onlyThirdPartyCopies: (candidates: unknown[], sourceRepo?: string) => boolean;
    candidateQuietLine: (candidate: unknown, sourceRepo?: string, renamedRepo?: string, skillFolder?: string) => string;
    candidateEvidenceLabel: (candidate: unknown, skillFolder?: string) => string;
    reattachSuggestionsNote: (candidates: unknown[], sourceRepo?: string, renamedRepo?: string) => string;
    matchReasonLabel: (reason: string | undefined) => string;
    reattachRadioChecked: (picked: boolean) => string;
    reattachRadioTabIndex: (picked: boolean) => number;
    nextReattachRadioIndex: (index: number, key: string, count: number) => number;
    isReattachRadioMoveKey: (key: string) => boolean;
    isReattachRadioPickKey: (key: string) => boolean;
    REATTACH_RADIO_GROUP_LABEL: string;
    focusPickedReattachRadio: (root?: Document) => Element | null;
  });
  const bulkHref = new URL('../ui/v2/bulk.js', import.meta.url).href;
  ({ bulkUpdateExplain, combinedDiffSummary, combinedDiffSummaryText, bulkUpdatePrBody } = await import(bulkHref) as {
    bulkUpdateExplain: (count: number) => string;
    combinedDiffSummary: (skills: unknown[]) => { count: number; filesChanged: number; additions: number; deletions: number; withStats: number; rows: Array<{ id: string; pin: string; delta: string; truncated: boolean }> };
    combinedDiffSummaryText: (summary: { count: number; filesChanged: number; additions: number; deletions: number; withStats: number }) => string;
    bulkUpdatePrBody: (ids: string[]) => { ids: string[] };
  });
  app = await startFixtureApp();
});

function rawPath(path: string): Promise<{ status: number; type: string | undefined; body: Buffer }> {
  const url = new URL(app.url);
  return new Promise((resolve, reject) => {
    const req = request({ hostname: url.hostname, port: url.port, path, method: 'GET' }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk) => chunks.push(chunk as Buffer));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, type: res.headers['content-type'], body: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    req.end();
  });
}
afterAll(async () => { await app.close(); });

describe('v2 UI serving', () => {
  it('serves / and /v2 HTML with strict CSP, no-store headers, hashed assets, and no inline handlers', async () => {
    for (const path of ['/', '/v2', '/v2/']) {
      const page = await raw(app, { method: 'GET', path, auth: false });
      expect(page.status, path).toBe(200);
      expect(page.headers.get('content-type')).toContain('text/html');
      expect(page.headers.get('content-security-policy')).toBe(CSP);
      expect(page.headers.get('content-security-policy')).toContain("font-src 'self'");
      expect(page.headers.get('content-security-policy')).not.toContain('unsafe-inline');
      expect(page.headers.get('cache-control')).toBe('no-store, no-cache, must-revalidate');
      expect(page.headers.get('cdn-cache-control')).toBe('no-store');
      expect(page.headers.get('x-content-type-options')).toBe('nosniff');
      expect(page.text).toMatch(/src="\/v2\/app\.js\?v=[0-9a-f]{12}"/);
      expect(page.text).toMatch(/href="\/v2\/app\.css\?v=[0-9a-f]{12}"/);
      expect(page.text).toContain('src="/v2/inhouse-emblem.svg"');
      expect(page.text).not.toMatch(/<script(?![^>]*\bsrc=)/i);
      expect(page.text).not.toMatch(/\son[a-z]+=/i);
      expect(page.text).not.toMatch(/\sstyle="/i);
      expect(page.text).not.toContain('<style');
      expect(page.text).not.toContain('select-all-updates-btn');
      expect(page.text).not.toContain('Select all updates');
      expect(page.text).toContain('id="update-all-btn"');
      expect(page.text).toContain('id="bulk-update"');
    }
  });

  it('keeps v2 module imports and fetches absolute or module-relative so / and /v2 both work', async () => {
    const appJs = await raw(app, { method: 'GET', path: '/v2/app.js', auth: false });
    expect(appJs.text).toContain("from './markdown.js'");
    expect(appJs.text).toContain("from './add.js'");
    expect(appJs.text).toContain("from './whycare.js'");
    expect(appJs.text).toContain("from './remove.js'");
    expect(appJs.text).toContain("from './reattach.js'");
    expect(appJs.text).toContain("from './bulk.js'");
    expect(appJs.text).toContain("from './pr.js'");
    expect(appJs.text).toContain('runBulkUpdate(');
    expect(appJs.text).toContain("api('/api/github/updates/pr'");
    expect(appJs.text).not.toContain('select-all-updates-btn');
    expect(appJs.text).toContain('bulk-confirm-submit');
    expect(appJs.text).toContain('Open 1 update PR');
    expect(appJs.text).toContain('Opening PR…');
    expect(appJs.text).toContain('PR failed · ');
    expect(appJs.text).toContain('gone-reason-badge');
    expect(appJs.text).toContain('cell-name-line');
    expect(appJs.text).toContain('gone-note');
    expect(appJs.text).toContain('No upstream source');
    expect(appJs.text).toContain('p-status-muted');
    expect(appJs.text).not.toContain('reattach-third-party');
    expect(appJs.text).not.toContain('thirdPartyLabel');
    expect(appJs.text).not.toContain('not your original source');
    expect(appJs.text).toContain('reattach-section');
    expect(appJs.text).toContain('reattach-radios');
    expect(appJs.text).toContain("role', 'radiogroup'");
    expect(appJs.text).toContain("role', 'radio'");
    expect(appJs.text).toContain('aria-checked');
    expect(appJs.text).not.toContain('reattach-open-btn');
    expect(appJs.text).not.toContain('confidence-pill');
    expect(appJs.text).toContain('reattach-confirm-btn');
    expect(appJs.text).toContain('popover-list-shell');
    expect(appJs.text).toContain('popover-more');
    expect(appJs.text).toContain("api('/api/github/remove/pr'");
    expect(appJs.text).toContain('Remove skill…');
    expect(appJs.text).toContain('Open remove PR');
    expect(appJs.text).toContain('Opening PR…');
    expect(appJs.text).toContain('PR failed · ');
    expect(appJs.text).toContain("api('/api/v2/skills')");
    const markdownJs = await raw(app, { method: 'GET', path: '/v2/markdown.js', auth: false });
    expect(markdownJs.text).toContain("from './vendor/marked.esm.js'");
    expect(markdownJs.text).toContain("from './vendor/purify.es.mjs'");
    const css = await raw(app, { method: 'GET', path: '/v2/app.css', auth: false });
    expect(css.text).toContain("url('/v2/fonts/Geist-Regular.woff2')");
    expect(css.text).toContain('.remove-skill-btn');
    expect(css.text).toContain('color: var(--inhouse-grey-500)');
    expect(css.text).toContain('.btn-remove-confirm');
    expect(css.text).toContain('#8C4F37');
    expect(css.text).toContain('.gone-note');
    expect(appJs.text).toContain('p-status-row is-source-gone');
    expect(css.text).toContain('.p-status-row.is-source-gone .p-status-left,\n.p-status-row.is-source-gone .p-status-muted { white-space: nowrap; }');
    expect(css.text).toContain('.p-status-row.is-source-gone {\n    flex-wrap: wrap;\n    justify-content: flex-start;\n    row-gap: 8px;\n  }');
    expect(css.text).toContain('.p-status-row.is-source-gone .p-actions { gap: 8px; }');
    expect(css.text).toContain('color: #6E7180');
    expect(css.text).toContain('.skill-row:hover .cell-check');
    expect(css.text).toContain('.skill-row:focus-within .cell-check');
    expect(css.text).toContain('.skills-grid.with-select .cell-check');
    expect(css.text).not.toContain('.skill-row.is-updatable .cell-check');
    expect(css.text).not.toContain('.reattach-third-party');
    expect(css.text).toContain('.reattach-confirm-error { margin: 0 0 10px 0; font-size: 12.5px; color: #6E7180; }');
    expect(css.text).toContain('.script-warn-title');
    expect(css.text).toContain('.reattach-radio');
    expect(css.text).toContain('.reattach-candidate.is-target');
    expect(css.text).toContain('#2463EB');
    expect(css.text).toContain('.popover-list-shell.has-more::after');
    expect(css.text).not.toContain('.select-all-updates');
    expect(css.text).not.toContain('.confidence-pill');
  });

  it('serves the previous UI at /legacy with hashed assets, no-store, and nosniff', async () => {
    for (const path of ['/legacy', '/legacy/']) {
      const page = await raw(app, { method: 'GET', path, auth: false });
      expect(page.status, path).toBe(200);
      expect(page.headers.get('content-type')).toContain('text/html');
      expect(page.headers.get('cache-control')).toBe('no-store, no-cache, must-revalidate');
      expect(page.headers.get('cdn-cache-control')).toBe('no-store');
      expect(page.headers.get('x-content-type-options')).toBe('nosniff');
      expect(page.text).toContain('href="/app.css?v=');
      expect(page.text).toContain('src="/app.js?v=');
      expect(page.text).toContain('src="/add.js?v=');
      expect(page.text).toContain('id="nav-skills"');
      expect(page.text).not.toMatch(/<script(?![^>]*\bsrc=)/i);
    }
    const disk = readFileSync(resolve('ui/index.html'), 'utf8');
    expect(disk).toContain('src="/app.js"');
    expect(disk).toContain('href="/app.css"');
    for (const path of ['/app.js', '/add.js', '/app.css']) {
      const asset = await raw(app, { method: 'GET', path, auth: false });
      expect(asset.status, path).toBe(200);
      expect(asset.headers.get('cache-control'), path).toContain('no-store');
      expect(asset.headers.get('x-content-type-options'), path).toBe('nosniff');
    }
    const js = await raw(app, { method: 'GET', path: '/app.js', auth: false });
    expect(js.text).toContain('Needs update');
    expect(js.text).toContain('Check for updates');
  });

  it('leaves /mcp gated and unchanged', async () => {
    const denied = await raw(app, { method: 'GET', path: '/mcp', auth: false });
    expect(denied.status).toBe(401);
    expect(denied.body).toEqual({ error: 'unauthorized', error_description: 'Missing or invalid Bearer token' });
  });

  it('serves every /v2 asset with the expected content type', async () => {
    const assets: Array<[string, string]> = [
      ['/v2/app.css', 'text/css'],
      ['/v2/app.js', 'text/javascript'],
      ['/v2/add.js', 'text/javascript'],
      ['/v2/markdown.js', 'text/javascript'],
      ['/v2/whycare.js', 'text/javascript'],
      ['/v2/remove.js', 'text/javascript'],
      ['/v2/reattach.js', 'text/javascript'],
      ['/v2/bulk.js', 'text/javascript'],
      ['/v2/pr.js', 'text/javascript'],
      ['/v2/inhouse-emblem.svg', 'image/svg+xml'],
      ['/v2/vendor/marked.esm.js', 'text/javascript'],
      ['/v2/vendor/purify.es.mjs', 'text/javascript'],
    ];
    for (const [path, type] of assets) {
      const result = await raw(app, { method: 'GET', path, auth: false });
      expect(result.status, path).toBe(200);
      expect(result.headers.get('content-type'), path).toContain(type);
      expect(result.headers.get('content-security-policy'), path).toBe(CSP);
      expect(result.text.length, path).toBeGreaterThan(20);
    }
  });

  it('serves whitelisted /v2 fonts and rejects traversal or unknown files', async () => {
    const font = await rawPath('/v2/fonts/Geist-Regular.woff2');
    expect(font.status).toBe(200);
    expect(font.type).toContain('font/woff2');
    expect(font.body.subarray(0, 4).toString()).toBe('wOF2');
    const page = await raw(app, { method: 'GET', path: '/v2/fonts/InstrumentSerif-Regular.woff2', auth: false });
    expect(page.status).toBe(200);
    expect(page.headers.get('content-type')).toContain('font/woff2');
    expect(page.headers.get('content-security-policy')).toBe(CSP);
    expect(page.headers.get('x-content-type-options')).toBe('nosniff');
    for (const path of ['/v2/fonts/../package.json', '/v2/fonts/%2e%2e/package.json', '/v2/fonts/Unknown.woff2', '/v2/fonts/OFL-Geist.txt']) {
      const blocked = await rawPath(path);
      expect(blocked.status, path).toBe(404);
      expect(blocked.body.toString(), path).not.toContain('skills-mcp-ts');
    }
  });
});

describe('renderSkillMarkdown XSS sanitizer', () => {
  it('strips script tags, event handlers, and javascript links', () => {
    const html = renderSkillMarkdown('Hello\n\n<script>alert(1)</script>\n\n<img src=x onerror=alert(1)>\n\n<svg onload=alert(1)></svg>\n\n[click](javascript:alert(1))', []);
    expect(html.toLowerCase()).not.toContain('<script');
    expect(html.toLowerCase()).not.toContain('onerror');
    expect(html.toLowerCase()).not.toContain('onload');
    expect(html.toLowerCase()).not.toContain('javascript:');
    expect(html).toContain('Hello');
  });

  it('blocks external images and keeps skill-local images', () => {
    const blocked = renderSkillMarkdown('![tracker](https://evil.example/x.png)\n\n![data](data:image/png;base64,aaaa)\n\n![proto](//evil.example/x.png)', ['logo.png']);
    expect(blocked).not.toMatch(/<img/i);
    expect(blocked).toContain('tracker');
    const local = renderSkillMarkdown('![Logo](logo.png)', ['logo.png']);
    expect(local).toMatch(/<img[^>]*src="logo\.png"/);
    expect(local).toContain('alt="Logo"');
    const missing = renderSkillMarkdown('![Logo](logo.png)', []);
    expect(missing).not.toMatch(/<img/i);
    expect(missing).toContain('Logo');
  });

  it('adds noopener noreferrer and a new tab for external links, and keeps safe markdown', () => {
    const html = renderSkillMarkdown('---\nname: demo\ndescription: x\n---\n\n# Title\n\nSee [docs](https://example.com/docs) and [mail](mailto:hi@example.com).\n\n- one\n- two\n', []);
    expect(html).toContain('<h1>Title</h1>');
    expect(html).toContain('<li>one</li>');
    expect(html).toMatch(/<a[^>]*href="https:\/\/example.com\/docs"[^>]*target="_blank"[^>]*rel="noopener noreferrer"/);
    expect(html).toContain('href="mailto:hi@example.com"');
    expect(html).not.toContain('name: demo');
  });

  it('renders a first heading that sits inside a custom HTML wrapper after frontmatter', () => {
    const html = renderSkillMarkdown('---\nname: ce-agent-native-architecture\ndescription: x\n---\n\n<overview>\n## Agent-Native Architecture\n\nAgent-native applications treat agents as first-class citizens.\n</overview>\n', []);
    expect(html).toContain('<h2>Agent-Native Architecture</h2>');
    expect(html).not.toContain('## Agent-Native Architecture');
    const bare = renderSkillMarkdown('## Agent-Native Architecture\n\nBody\n', []);
    expect(bare).toContain('<h2>Agent-Native Architecture</h2>');
    const tight = renderSkillMarkdown('---\nname: demo\ndescription: x\n---\n## Agent-Native Architecture\n', []);
    expect(tight).toContain('<h2>Agent-Native Architecture</h2>');
  });
});

describe('remove confirm helper', () => {
  it('enables confirm only when the typed value exactly matches the skill id', () => {
    expect(confirmMatchesSkillId('alpha', 'alpha')).toBe(true);
    expect(confirmMatchesSkillId('alpha ', 'alpha')).toBe(false);
    expect(confirmMatchesSkillId('Alpha', 'alpha')).toBe(false);
    expect(confirmMatchesSkillId('', 'alpha')).toBe(false);
    expect(confirmMatchesSkillId('alpha', '')).toBe(false);
    expect(confirmMatchesSkillId(null, 'alpha')).toBe(false);
  });

  it('uses the folder id for the remove PR body and explanation', () => {
    expect(removeSkillId({ id: 'ce-debug', folder: 'kw_plan' })).toBe('kw_plan');
    expect(removeSkillId({ id: 'alpha' })).toBe('alpha');
    expect(removePrBody('alpha', 'alpha')).toEqual({ id: 'alpha', confirm: 'alpha' });
    expect(removeExplainText('alpha')).toBe('Opens a pull request that deletes skills/alpha and its catalog entry. Nothing is removed until the PR is merged.');
    expect(removeExplainText('alpha')).not.toMatch(/—/);
  });
});

describe('why-care summary helper', () => {
  it('strips conventional-commit prefixes and builds the pin summary', () => {
    expect(stripCommitPrefix('fix(scratch): Keep the pin')).toBe('Keep the pin');
    expect(stripCommitPrefix('feat: Add note')).toBe('Add note');
    expect(stripCommitPrefix('chore(deps)!: Bump marked (#2185)')).toBe('Bump marked (#2185)');
    expect(stripCommitPrefix('Plain subject')).toBe('Plain subject');
    const commits = [
      { subject: 'fix(scratch): Keep the pin' },
      { subject: 'feat: Add note' },
      { subject: 'chore(deps)!: Bump marked (#2185)' },
      { subject: 'docs: Later' },
    ];
    expect(whyCareHeadline(commits)).toBe('4 upstream commits since your pin');
    expect(recentCommitSubjects(commits)).toEqual(['Keep the pin', 'Add note', 'Bump marked (#2185)']);
    expect(hasDiffStats({ filesChanged: 0, additions: 0, deletions: 0 })).toBe(false);
    expect(hasDiffStats({})).toBe(false);
    expect(hasDiffStats({ filesChanged: 2, additions: 6, deletions: 1 })).toBe(true);
    expect(whyCareSummaryText(commits, 0, 0, 0)).toBe('4 upstream commits since your pin: Keep the pin; Add note; Bump marked (#2185).');
    expect(whyCareSummaryText(commits, 0, 0, 0)).not.toMatch(/0 files|\+0 \/ -0/);
    expect(whyCareSummaryText([{ subject: 'One' }], 1, 3, 0)).toContain('1 file (+3 / -0 lines)');
  });
});

describe('bulk update helper', () => {
  it('formats one-PR copy and a single combined diff summary line', () => {
    expect(bulkUpdateExplain(3)).toBe('Opens 1 pull request updating 3 skills (files and skill-sources.json) so everything deploys in one merge.');
    expect(bulkUpdateExplain(1)).toBe('Opens 1 pull request updating 1 skill (files and skill-sources.json) so everything deploys in one merge.');
    expect(bulkUpdateExplain(3)).not.toMatch(/—/);
    const skills = [
      { id: 'alpha', folder: 'alpha', source: { sha: 'a'.repeat(40) }, staleness: { upstreamSha: 'b'.repeat(40), filesChanged: 2, additions: 6, deletions: 1 } },
      { id: 'bulky', folder: 'bulky', source: { sha: 'c'.repeat(40) }, staleness: { upstreamSha: 'd'.repeat(40), filesChanged: 1, additions: 2, deletions: 0 } },
      { id: 'crlf', folder: 'crlf', source: { sha: 'e'.repeat(40) }, staleness: { upstreamSha: 'f'.repeat(40), diffTruncated: true, filesChanged: 9, additions: 9, deletions: 9 } },
    ];
    const summary = combinedDiffSummary(skills);
    expect(summary.count).toBe(3);
    expect(summary.withStats).toBe(2);
    expect(summary.filesChanged).toBe(3);
    expect(summary.additions).toBe(8);
    expect(summary.deletions).toBe(1);
    expect(summary.rows.map((row) => row.id)).toEqual(['alpha', 'bulky', 'crlf']);
    expect(summary.rows[0]).toMatchObject({ pin: 'aaaaaaa → bbbbbbb', delta: '+6 / −1', truncated: false });
    expect(summary.rows[0]?.pin).toContain('\u2192');
    expect(summary.rows[0]?.delta).toContain('\u2212');
    expect(summary.rows[2]).toMatchObject({ delta: '', truncated: true });
    expect(summary.rows[2]?.delta).not.toMatch(/[-–—]/);
    expect(combinedDiffSummaryText(summary)).toBe('3 skills · 3 files changed (+8 / −1)');
    expect(combinedDiffSummaryText(summary)).toContain('\u2212');
    expect(combinedDiffSummaryText(summary)).not.toMatch(/to update/);
    expect(combinedDiffSummaryText(summary)).not.toMatch(/—/);
    expect(combinedDiffSummaryText({ count: 1, filesChanged: 0, additions: 0, deletions: 0, withStats: 0 })).toBe('1 skill · Diff stats unavailable');
    expect(bulkUpdatePrBody(['alpha', 'bulky'])).toEqual({ ids: ['alpha', 'bulky'] });
    const appJs = readFileSync(resolve('ui/v2/app.js'), 'utf8');
    expect(appJs).toContain("combinedDiffSummaryText(summary), 'bulk-diff-summary'");
    expect(appJs).not.toContain('bulk-count-line');
    expect(appJs).not.toContain('skills to update');
  });
});

describe('reattach helper labels', () => {
  it('maps gone reasons to plain words and flags third-party copies', () => {
    expect(goneReasonLabel('path_moved')).toBe('Moved in repo');
    expect(goneReasonLabel('path_renamed')).toBe('Renamed in repo');
    expect(goneReasonLabel('path_removed')).toBe('Removed upstream');
    expect(goneReasonLabel('repo_deleted_or_private')).toBe('Repo deleted');
    expect(goneReasonLabel('repo_renamed')).toBe('Repo renamed');
    expect(goneReasonLabel('branch_gone')).toBe('Branch gone');
    expect(thirdPartyLabel('royalaid')).toBe('from royalaid, not your original source');
    expect(matchReasonLabel('same_repo_moved')).toBe('moved within the same repo');
    expect(matchReasonLabel('same_repo_renamed')).toBe('renamed within the same repo');
    expect(matchReasonLabel('same_repo_same_name')).toBe('same name in the same repo');
    expect(matchReasonLabel('same_repo_similar_name')).toBe('similar name in the same repo');
    expect(matchReasonLabel('same_repo_similar')).toBe('similar content in the same repo');
    expect(matchReasonLabel('repo_renamed')).toBe('found in the renamed repo');
    expect(candidateEvidenceLabel({ matchReason: 'same_repo_same_name' })).toBe('same name');
    expect(candidateEvidenceLabel({ matchReason: 'same_repo_similar_name' })).toBe('close folder variant');
    expect(candidateEvidenceLabel({ matchReason: 'same_repo_renamed' })).toBe('renamed in git history');
    expect(candidateEvidenceLabel({ matchReason: 'same_repo_moved' })).toBe('same-name move');
    expect(candidateEvidenceLabel({ matchReason: 'repo_renamed' })).toBe('');
    expect(candidateEvidenceLabel({ path: 'skills/alpha', matchReason: 'skills_sh' }, 'alpha')).toBe('same name');
    expect(candidateQuietLine({ repo: 'EveryInc/plugin', confidence: 'high', score: 0.81, matchReason: 'repo_renamed', sameOwner: true }, 'EveryInc/plugin')).toBe('High match · 81% similar · found in the renamed repo');
    expect(candidateQuietLine({ repo: 'EveryInc/plugin', confidence: 'high', score: 0.9, matchReason: 'same_repo_moved', sameOwner: true, sameRepo: true }, 'EveryInc/plugin')).toBe('High match · same-name move · 90% similar');
    expect(candidateQuietLine({ repo: 'EveryInc/plugin', confidence: 'high', score: 0.81, matchReason: 'same_repo_renamed', sameOwner: true }, 'EveryInc/plugin')).toBe('High match · renamed in git history · 81% similar');
    expect(candidateQuietLine({ repo: 'EveryInc/plugin', confidence: 'medium', score: 0.36, matchReason: 'same_repo_same_name', sameOwner: true }, 'EveryInc/plugin')).toBe('Medium match · same name · 36% similar');
    expect(candidateQuietLine({ repo: 'royalaid/plugin', confidence: 'medium', identical: true, matchReason: 'skills_sh', sameOwner: false }, 'EveryInc/plugin')).toBe('Medium match · Identical');
    expect(candidateQuietLine({ repo: 'royalaid/plugin', path: 'plugin', confidence: 'medium', score: 0.36, matchReason: 'skills_sh', sameOwner: false }, 'EveryInc/plugin', undefined, 'plugin')).toBe('Medium match · same name · 36% similar');
    expect(candidateQuietLine({ repo: 'royalaid/plugin', confidence: 'medium', identical: true, matchReason: 'skills_sh', sameOwner: false }, 'EveryInc/plugin')).not.toContain('not your original source');
    expect(reattachExplainText('EveryInc/plugin', 'skills/ce-brainstorm', 'main')).toBe('Opens a pull request updating skill-sources.json to EveryInc/plugin/skills/ce-brainstorm (main). Nothing changes until merged.');
    expect(reattachExplainText('EveryInc/plugin', 'skills/ce-brainstorm', 'main')).not.toMatch(/—/);
    const forks = [{ repo: 'royalaid/plugin', sameOwner: false, thirdParty: true }];
    expect(onlyThirdPartyCopies(forks, 'EveryInc/plugin')).toBe(true);
    expect(reattachSuggestionsNote(forks, 'EveryInc/plugin')).toBe('These come from other owners. Check the diff before you reattach.');
    expect(reattachSuggestionsNote([{ repo: 'EveryInc/plugin', sameOwner: true }], 'EveryInc/plugin')).toBe('');
    expect(goneStatusText({ staleness: { goneReason: 'path_removed' }, source: { repo: 'EveryInc/plugin' } }, forks)).toBe('Removed upstream');
    expect(gonePanelNote({ staleness: { goneReason: 'path_removed' }, source: { repo: 'EveryInc/plugin' } }, forks)).toBe('These come from other owners. Check the diff before you reattach.');
    expect(gonePanelNote({ staleness: { goneReason: 'path_removed' }, source: { repo: 'EveryInc/plugin' } }, forks)).not.toContain('not your original source');
    expect(gonePanelNote({ folder: 'alpha', source: { repo: 'EveryInc/plugin', path: 'skills/alpha' } })).toBe('skills/alpha was removed or renamed in EveryInc/plugin. Your pinned copy continues to be served until you keep it as standalone.');
    expect(gonePanelNote({ folder: 'alpha', source: { repo: 'EveryInc/plugin', path: 'skills/alpha' }, staleness: { goneReason: 'path_moved', goneDetail: 'Moved to skills/nested in EveryInc/plugin' } }, [{ repo: 'EveryInc/plugin', sameOwner: true }])).toBe('Moved to skills/nested in EveryInc/plugin');
    expect(visibleReattachCandidates([
      { repo: 'other/skills', confidence: 'low', sameOwner: false },
      { repo: 'royalaid/plugin', confidence: 'medium', sameOwner: false },
    ], 'EveryInc/plugin')).toEqual([{ repo: 'royalaid/plugin', confidence: 'medium', sameOwner: false }]);
    const js = readFileSync(resolve('ui/v2/reattach.js'), 'utf8');
    const appJs = readFileSync(resolve('ui/v2/app.js'), 'utf8');
    expect(js).not.toContain('—');
    expect(appJs).toContain('reattach-candidate');
    expect(js).not.toMatch(/innerHTML/);
    expect(appJs).toContain('textContent');
  });
});

describe('reattach radio helpers', () => {
  it('exposes aria-checked and roving tabindex for the picked card', () => {
    expect(REATTACH_RADIO_GROUP_LABEL).toBe('Suggested new source');
    expect(reattachRadioChecked(true)).toBe('true');
    expect(reattachRadioChecked(false)).toBe('false');
    expect(reattachRadioTabIndex(true)).toBe(0);
    expect(reattachRadioTabIndex(false)).toBe(-1);
  });

  it('moves and wraps with arrow keys', () => {
    expect(isReattachRadioMoveKey('ArrowDown')).toBe(true);
    expect(isReattachRadioMoveKey('ArrowUp')).toBe(true);
    expect(isReattachRadioMoveKey('ArrowLeft')).toBe(true);
    expect(isReattachRadioMoveKey('ArrowRight')).toBe(true);
    expect(isReattachRadioMoveKey('Enter')).toBe(false);
    expect(isReattachRadioPickKey('Enter')).toBe(true);
    expect(isReattachRadioPickKey(' ')).toBe(true);
    expect(nextReattachRadioIndex(0, 'ArrowDown', 3)).toBe(1);
    expect(nextReattachRadioIndex(0, 'ArrowRight', 3)).toBe(1);
    expect(nextReattachRadioIndex(2, 'ArrowDown', 3)).toBe(0);
    expect(nextReattachRadioIndex(0, 'ArrowUp', 3)).toBe(2);
    expect(nextReattachRadioIndex(0, 'ArrowLeft', 3)).toBe(2);
    expect(nextReattachRadioIndex(1, 'ArrowUp', 3)).toBe(0);
    expect(nextReattachRadioIndex(1, 'Tab', 3)).toBe(1);
    expect(nextReattachRadioIndex(0, 'ArrowDown', 0)).toBe(-1);
  });

  it('moves keyboard focus to the newly picked radio card', () => {
    const group = document.createElement('div');
    group.id = 'reattach-radios';
    const first = document.createElement('div');
    first.setAttribute('role', 'radio');
    first.setAttribute('aria-checked', 'false');
    first.tabIndex = -1;
    const second = document.createElement('div');
    second.setAttribute('role', 'radio');
    second.setAttribute('aria-checked', 'true');
    second.tabIndex = 0;
    group.append(first, second);
    document.body.append(group);
    first.focus();
    const next = nextReattachRadioIndex(0, 'ArrowDown', 2);
    expect(next).toBe(1);
    first.setAttribute('aria-checked', 'false');
    second.setAttribute('aria-checked', 'true');
    const picked = focusPickedReattachRadio(document);
    expect(picked).toBe(second);
    expect(document.activeElement).toBe(second);
    group.remove();
  });

  it('wires the v2 reattach cards as a radiogroup with a preview-diff stop', () => {
    const appJs = readFileSync(resolve('ui/v2/app.js'), 'utf8');
    const css = readFileSync(resolve('ui/v2/app.css'), 'utf8');
    const js = readFileSync(resolve('ui/v2/reattach.js'), 'utf8');
    expect(appJs).toContain("setAttribute('role', 'radiogroup')");
    expect(appJs).toContain("setAttribute('aria-label', REATTACH_RADIO_GROUP_LABEL)");
    expect(appJs).toContain("setAttribute('role', 'radio')");
    expect(appJs).toContain("setAttribute('aria-checked', reattachRadioChecked(!!isTarget))");
    expect(appJs).toContain('card.tabIndex = reattachRadioTabIndex(!!isTarget)');
    expect(appJs).toContain("el('span', '', 'reattach-radio')");
    expect(appJs).toContain("details.addEventListener('keydown', (event) => event.stopPropagation())");
    expect(appJs).toContain("event.target.closest('details, summary, a, button')");
    expect(appJs).toContain('focusPickedReattachRadio()');
    expect(appJs).toContain('if (!candidates.length) return null;');
    expect(appJs).not.toContain("role', 'button'");
    expect(appJs).not.toContain('aria-pressed');
    expect(css).toContain('.reattach-candidate:focus-visible');
    expect(css).toContain('border: 1.5px solid var(--inhouse-grey-500)');
    expect(css).toContain('background: #2463EB');
    expect(css).toContain('border: 1px solid #2463EB');
    expect(js).not.toContain('—');
    expect(appJs).not.toContain('—');
    expect(css).not.toContain('—');
  });
});
