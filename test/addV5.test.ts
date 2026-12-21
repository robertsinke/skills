import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { JSDOM } from 'jsdom';
import type { App } from '../src/app.js';
import { raw, startFixtureApp } from './helpers.js';

const CSP = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'";

/* eslint-disable @typescript-eslint/no-explicit-any */
let H: any;
let mountAddView: (root: HTMLElement) => { focus: () => void };
let app: App;

const SHA = 'a91c4e2' + '0'.repeat(33);
const preview = (overrides: Record<string, unknown> = {}) => ({
  owner: 'acme', repo: 'skills', ref: 'HEAD', sha: SHA, subpath: '', truncated: false,
  skills: [
    {
      path: 'skills/release-notes', id: 'release-notes', name: 'release-notes', description: 'Drafts release notes.',
      skillMd: '# Release Notes\n\nCollects merged pull requests.\n\n<script>alert(1)</script>', skillMdTruncated: false,
      files: [{ path: 'SKILL.md', size: 120, executable: false }, { path: 'scripts/collect.sh', size: 1900, executable: true }],
      totalBytes: 2020, flags: { scripts: ['scripts/collect.sh'], tooBig: false, tooManyFiles: false }, exists: false,
    },
    {
      path: 'skills/perf-audit', id: 'perf-audit', name: 'perf-audit', description: 'Profiles bottlenecks.',
      skillMd: '# Perf', skillMdTruncated: false, files: [{ path: 'SKILL.md', size: 80, executable: false }],
      totalBytes: 80, flags: { scripts: [], tooBig: false, tooManyFiles: false }, exists: false,
    },
    {
      path: 'skills/code-review', id: 'code-review', name: 'code-review', description: 'Reviews code.',
      skillMd: '# Review', skillMdTruncated: false, files: [{ path: 'SKILL.md', size: 90, executable: false }],
      totalBytes: 90, flags: { scripts: [], tooBig: false, tooManyFiles: false }, exists: true,
    },
  ],
  ...overrides,
});

beforeAll(async () => {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/#add' });
  const { window } = dom;
  Object.assign(globalThis, {
    window, document: window.document, DOMParser: window.DOMParser, Node: window.Node, Element: window.Element,
    HTMLElement: window.HTMLElement, HTMLTemplateElement: window.HTMLTemplateElement, DocumentFragment: window.DocumentFragment,
    NodeFilter: window.NodeFilter, KeyboardEvent: window.KeyboardEvent, Event: window.Event,
  });
  H = await import(new URL('../ui/v2/addv5.js', import.meta.url).href);
  ({ mountAddView } = await import(new URL('../ui/v2/add.js', import.meta.url).href) as { mountAddView: (root: HTMLElement) => { focus: () => void } });
  app = await startFixtureApp();
});
afterAll(async () => { await app.close(); });

describe('detectIntent', () => {
  it('treats github.com URLs, ssh remotes and bare owner/repo as GitHub', () => {
    for (const text of [
      'https://github.com/anthropics/skills',
      'http://github.com/anthropics/skills',
      'https://www.github.com/anthropics/skills/',
      'https://github.com/anthropics/skills.git',
      'https://github.com/anthropics/skills/tree/main/skills/pdf',
      'https://github.com/anthropics/skills/blob/main/skills/pdf/SKILL.md',
      'github.com/anthropics/skills',
      'git@github.com:anthropics/skills.git',
      'git@github.com:anthropics/skills',
      'git+https://github.com/anthropics/skills.git',
      'ssh://git@github.com/anthropics/skills.git',
      'anthropics/skills',
      'EveryInc/compound-engineering-plugin',
      'a.b/c_d-e.f',
      '  anthropics/skills  ',
    ]) expect(H.detectIntent(text), text).toBe('github');
  });

  it('treats other text as a skills.sh search', () => {
    for (const text of ['release notes', 'frontend design', 'pdf', 'frontend-design', 'anthropics/skills extra', 'a/b/c', 'https://gitlab.com/a/b', 'https://github.com.evil.example/a/b', 'notgithub.com/a/b', 'git@gitlab.com:a/b.git', 'owner/']) {
      expect(H.detectIntent(text), text).toBe('skillssh');
    }
  });

  it('reports empty input and handles non-strings', () => {
    for (const text of ['', '   ', '\n', null, undefined, 42]) expect(H.detectIntent(text)).toBe('empty');
    expect(H.intentLabel('github')).toBe('GitHub');
    expect(H.intentLabel('skillssh')).toBe('skills.sh');
    expect(H.intentLabel('empty')).toBe('');
  });
});

describe('hasMultipleSources', () => {
  it('is false for no rows, one row or one repeated source', () => {
    expect(H.hasMultipleSources([])).toBe(false);
    expect(H.hasMultipleSources(undefined)).toBe(false);
    expect(H.hasMultipleSources([{ source: 'acme/skills@a91c4e2' }])).toBe(false);
    expect(H.hasMultipleSources([{ source: 'acme/skills@a91c4e2' }, { source: 'acme/skills@a91c4e2' }, { source: '' }])).toBe(false);
  });
  it('is true once two distinct sources appear', () => {
    expect(H.hasMultipleSources([{ source: 'skills.sh · a/b' }, { source: 'skills.sh · a/b' }, { source: 'skills.sh · c/d' }])).toBe(true);
  });
});

describe('moveIndex', () => {
  it('starts at the first row on ArrowDown and the last row on ArrowUp when nothing is highlighted', () => {
    expect(H.moveIndex(-1, 1, 5)).toBe(0);
    expect(H.moveIndex(-1, -1, 5)).toBe(4);
    expect(H.moveIndex(null, 1, 5)).toBe(0);
  });
  it('moves by one and clamps at both ends', () => {
    expect(H.moveIndex(1, 1, 5)).toBe(2);
    expect(H.moveIndex(2, -1, 5)).toBe(1);
    expect(H.moveIndex(4, 1, 5)).toBe(4);
    expect(H.moveIndex(0, -1, 5)).toBe(0);
  });
  it('returns -1 for an empty list and recovers from an out-of-range index', () => {
    expect(H.moveIndex(0, 1, 0)).toBe(-1);
    expect(H.moveIndex(9, 1, 3)).toBe(0);
    expect(H.moveIndex(9, -1, 3)).toBe(2);
  });
});

describe('toggle guard', () => {
  const base = { checked: false, exists: false, prNumber: 0, unavailable: '', flags: { scripts: [], tooBig: false, tooManyFiles: false } };
  it('allows ordinary rows and refuses in-library, in-PR, blocked and unavailable rows', () => {
    expect(H.canToggleRow(base)).toBe(true);
    expect(H.canToggleRow({ ...base, exists: true })).toBe(false);
    expect(H.canToggleRow({ ...base, prNumber: 42 })).toBe(false);
    expect(H.canToggleRow({ ...base, unavailable: 'Not on GitHub' })).toBe(false);
    expect(H.canToggleRow({ ...base, flags: { ...base.flags, tooBig: true } })).toBe(false);
    expect(H.canToggleRow({ ...base, flags: { ...base.flags, tooManyFiles: true } })).toBe(false);
    expect(H.canToggleRow(undefined)).toBe(false);
  });
  it('toggles, honours an explicit target and never changes a locked row', () => {
    expect(H.toggleResult(base)).toBe(true);
    expect(H.toggleResult({ ...base, checked: true })).toBe(false);
    expect(H.toggleResult(base, false)).toBe(false);
    expect(H.toggleResult({ ...base, exists: true }, true)).toBe(false);
    expect(H.toggleResult({ ...base, prNumber: 7, checked: true }, false)).toBe(true);
  });
  it('selectedRows skips checked rows that are locked', () => {
    const rows = [{ ...base, skillId: 'a', checked: true }, { ...base, skillId: 'b', checked: true, prNumber: 3 }, { ...base, skillId: 'c' }, { ...base, skillId: 'd', checked: true, exists: true }];
    expect(H.selectedRows(rows).map((r: { skillId: string }) => r.skillId)).toEqual(['a']);
  });
});

describe('formatting and validation helpers', () => {
  it('formats sources, summaries and flags', () => {
    const src = { owner: 'acme', repo: 'skills', sha: SHA, ref: 'main', subpath: '' };
    expect(H.sourceText(src)).toBe('acme/skills @ a91c4e2 · main');
    expect(H.sourceText({ ...src, ref: 'HEAD' })).toBe('acme/skills @ a91c4e2 · default branch');
    expect(H.githubSummary(src, 4)).toBe('acme/skills @ a91c4e2 · main · 4 skills found');
    expect(H.githubSummary(src, 1)).toBe('acme/skills @ a91c4e2 · main · 1 skill found');
    expect(H.githubSummary({ ...src, subpath: 'skills' }, 2)).toBe('acme/skills @ a91c4e2 · main · folder skills · 2 skills found');
    expect(H.searchSummary(3, 'release notes')).toBe('3 results · skills.sh · release notes');
    expect(H.searchSummary(1, 'pdf')).toBe('1 result · skills.sh · pdf');
    expect(H.formatInstalls(1840)).toBe('1.8k installs');
    expect(H.formatInstalls(920)).toBe('920 installs');
    expect(H.formatInstalls(1250000)).toBe('1.3M installs');
    expect(H.formatInstalls(1)).toBe('1 install');
    expect(H.formatInstalls(0)).toBe('0 installs');
    expect(H.formatInstalls(1000)).toBe('1k installs');
    expect(H.searchHitDescription({ description: '  Drafts release notes.  ' })).toBe('Drafts release notes.');
    expect(H.searchHitDescription({ installs: 12 })).toBe('');
    expect(H.searchHitDescription(null)).toBe('');
    expect(H.scriptFlagLabel(0)).toBe('');
    expect(H.scriptFlagLabel(1)).toBe('1 script');
    expect(H.scriptFlagLabel(3)).toBe('3 scripts');
    expect(H.formatBytes(12)).toBe('12 B');
    expect(H.formatBytes(1900)).toBe('1.9 KB');
    expect(H.formatBytes(3 * 1048576)).toBe('3.0 MB');
    expect(H.barLabel(2)).toBe('2 selected · Open pull request');
    expect(H.namesSummary(['a', 'b'])).toBe('a, b');
    expect(H.namesSummary(['a', 'b', 'c', 'd', 'e', 'f'])).toBe('a, b, c, d and 2 more');
  });

  it('validates ids and parses tags like the server does', () => {
    for (const ok of ['a', 'release-notes', '0day', 'a'.repeat(64)]) expect(H.isValidSkillId(ok), ok).toBe(true);
    for (const bad of ['', '-a', 'A', 'a_b', 'a b', 'a'.repeat(65)]) expect(H.isValidSkillId(bad), bad).toBe(false);
    expect(H.parseTags(' a, b ,,c ')).toEqual(['a', 'b', 'c']);
    expect(H.parseTags('')).toEqual([]);
  });

  it('selectionIssue reports bad, duplicate, known ids, missing categories and bad tags', () => {
    const row = (skillId: string, extra: Record<string, unknown> = {}) => ({ skillId, checked: true, exists: false, prNumber: 0, unavailable: '', category: 'engineering', tags: '', flags: { scripts: [], tooBig: false, tooManyFiles: false }, ...extra });
    const cats = ['engineering', 'shipping'];
    expect(H.selectionIssue([row('ok')], new Set(), cats)).toBe('');
    expect(H.selectionIssue([row('Bad_Id')], new Set(), cats)).toContain('not a valid id');
    expect(H.selectionIssue([row('taken')], new Set(['taken']), cats)).toContain('already in the library');
    expect(H.selectionIssue([row('twice'), row('twice')], new Set(), cats)).toContain('used twice');
    expect(H.selectionIssue([row('ok', { category: '' })], new Set(), cats)).toContain('Choose a category');
    expect(H.selectionIssue([row('ok', { tags: 'fine, bad tag!' })], new Set(), cats)).toContain('not valid');
    expect(H.selectionIssue([row('Bad_Id', { checked: false })], new Set(), cats)).toBe('');
    expect(H.selectionIssue([row('Bad_Id', { prNumber: 4 })], new Set(), cats)).toBe('');
  });

  it('picks the default category and filters category options', () => {
    expect(H.defaultCategory(['shipping', 'engineering'])).toBe('engineering');
    expect(H.defaultCategory(['shipping', 'product'])).toBe('shipping');
    expect(H.defaultCategory([])).toBe('');
    expect(H.categoryOptions(['engineering', 'shipping', 'product'], '')).toEqual(['engineering', 'shipping', 'product']);
    expect(H.categoryOptions(['engineering', 'shipping', 'product'], 'ship')).toEqual(['shipping']);
    expect(H.categoryOptions(['engineering'], 'zzz')).toEqual([]);
  });

  it('builds unique row keys', () => {
    expect(H.uniqueKey('a', new Set())).toBe('a');
    expect(H.uniqueKey('a', new Set(['a']), 'x/y')).toBe('a@x/y');
    expect(H.uniqueKey('a', new Set(['a', 'a@x/y']), 'x/y')).toBe('a@x/y-2');
    expect(H.uniqueKey('a', new Set(['a']))).toBe('a-2');
  });
});

describe('request helpers', () => {
  const src = { owner: 'acme', repo: 'skills', sha: SHA, ref: 'HEAD' };
  it('groups selected rows by source commit and builds the exact /api/github/pr body', () => {
    const rows = [
      { skillId: 'a', path: 'skills/a', category: 'engineering', tags: 'x, y', repoSource: src },
      { skillId: 'b', path: 'skills/b', category: 'shipping', tags: '', repoSource: { ...src } },
      { skillId: 'c', path: '', category: 'product', tags: '', repoSource: { ...src, repo: 'other' } },
      { skillId: 'd', path: 'd', category: 'product', tags: '', repoSource: null },
    ];
    const groups = H.groupBySource(rows);
    expect(groups).toHaveLength(2);
    expect(H.buildGithubPrBody(groups[0])).toEqual({
      owner: 'acme', repo: 'skills', sha: SHA, ref: 'HEAD',
      skills: [{ path: 'skills/a', id: 'a', category: 'engineering', tags: ['x', 'y'] }, { path: 'skills/b', id: 'b', category: 'shipping', tags: [] }],
    });
    expect(H.buildGithubPrBody(groups[1]).skills).toEqual([{ path: '', id: 'c', category: 'product', tags: [] }]);
  });

  it('builds the /api/upload/pr body from the preview payload', () => {
    const payload = { name: 'demo.skill', archive: 'QUJD' };
    expect(H.buildUploadPrBody(payload, { skillId: 'demo', category: 'engineering', tags: 'a, b' })).toEqual({ name: 'demo.skill', archive: 'QUJD', id: 'demo', category: 'engineering', tags: ['a', 'b'] });
  });

  it('picks the matching skill from a preview and rejects a "not found" notice', () => {
    const p = preview();
    expect(H.pickPreviewSkill(p, 'perf-audit').id).toBe('perf-audit');
    expect(H.pickPreviewSkill({ skills: [p.skills[1]] }, 'whatever').id).toBe('perf-audit');
    expect(H.pickPreviewSkill({ ...p, notice: 'No skill named "x" was found in this repository, so every skill in it is listed.' }, 'x')).toBeNull();
    expect(H.pickPreviewSkill({ skills: [] }, 'x')).toBeNull();
    expect(H.pickPreviewSkill(null, 'x')).toBeNull();
  });

  it('recognises archives, drag types and typing targets', () => {
    expect(H.isArchiveName('a.zip')).toBe(true);
    expect(H.isArchiveName('a.SKILL')).toBe(true);
    expect(H.isArchiveName('SKILL.md')).toBe(false);
    const file = (name: string) => ({ path: name, file: { name } });
    expect(H.isSingleArchive([file('a.zip')])).toBe(true);
    expect(H.isSingleArchive([{ path: 'dir/a.zip', file: { name: 'a.zip' } }])).toBe(false);
    expect(H.isSingleArchive([file('a.zip'), file('b.md')])).toBe(false);
    expect(H.dragHasFiles(['text/plain', 'Files'])).toBe(true);
    expect(H.dragHasFiles(['text/uri-list'])).toBe(false);
    expect(H.dragHasFiles(undefined)).toBe(false);
    expect(H.isTypingTarget('INPUT', false, 'text')).toBe(true);
    expect(H.isTypingTarget('textarea')).toBe(true);
    expect(H.isTypingTarget('SELECT')).toBe(true);
    expect(H.isTypingTarget('DIV', true)).toBe(true);
    expect(H.isTypingTarget('INPUT', false, 'checkbox')).toBe(false);
    expect(H.isTypingTarget('BUTTON')).toBe(false);
    expect(H.isTypingTarget(undefined)).toBe(false);
  });

  it('has no em dashes in the helper module, the view, or the new CSS', () => {
    for (const file of ['ui/v2/addv5.js', 'ui/v2/add.js', 'ui/v2/app.css']) expect(readFileSync(resolve(file), 'utf8'), file).not.toContain('—');
  });
});

describe('serving and CSP', () => {
  it('serves / and /v2 with the strict CSP and a page free of inline script, handlers and styles', async () => {
    for (const path of ['/', '/v2']) {
      const page = await raw(app, { method: 'GET', path, auth: false });
      expect(page.status, path).toBe(200);
      expect(page.headers.get('content-security-policy'), path).toBe(CSP);
      expect(page.text).not.toMatch(/<script(?![^>]*\bsrc=)/i);
      expect(page.text).not.toMatch(/\son[a-z]+=/i);
      expect(page.text).not.toMatch(/\sstyle="/i);
      expect(page.text).not.toContain('<style');
      expect(page.text).toContain('id="view-add"');
    }
  });

  it('serves the new helper asset and the rebuilt view with the CSP', async () => {
    for (const path of ['/v2/addv5.js', '/v2/add.js']) {
      const asset = await raw(app, { method: 'GET', path, auth: false });
      expect(asset.status, path).toBe(200);
      expect(asset.headers.get('content-type'), path).toContain('text/javascript');
      expect(asset.headers.get('content-security-policy'), path).toBe(CSP);
      expect(asset.text, path).toContain('detectIntent');
    }
  });

  it('keeps the view and its helpers free of inline handlers, style attributes and style tags', () => {
    for (const file of ['ui/v2/add.js', 'ui/v2/addv5.js']) {
      const text = readFileSync(resolve(file), 'utf8');
      expect(text, file).not.toMatch(/\.style\b|setAttribute\(\s*['"]style|\sstyle=|\sonclick=|<style|<script/i);
      expect(text, file).not.toMatch(/\bon[a-z]+\s*=\s*["']/);
    }
    const addJs = readFileSync(resolve('ui/v2/add.js'), 'utf8');
    for (const id of ['add-input', 'add-results', 'add-panel', 'add-pr-bar', 'add-pr-btn', 'add-drop-overlay']) expect(addJs).toContain(id);
    expect(addJs).not.toMatch(/role="tab"|sub-tabs/);
  });
});

describe('Add skills view', () => {
  type Call = { method: string; path: string; body: any };
  let calls: Call[];
  let routes: Record<string, (body: any, path: string) => { status?: number; json: unknown }>;
  let root: HTMLElement;

  const defaultRoutes = () => ({
    'GET /api/github/status': () => ({ json: { canWrite: true, repo: 'robertsinke/skills', categories: ['engineering', 'shipping', 'product'], existingIds: ['code-review'] } }),
  });

  function mount(extra: typeof routes = {}) {
    calls = [];
    routes = { ...defaultRoutes(), ...extra };
    (globalThis as any).fetch = vi.fn(async (path: string, init?: { method?: string; body?: string }) => {
      const method = init?.method ?? 'GET';
      const body = init?.body ? JSON.parse(init.body) : undefined;
      calls.push({ method, path, body });
      const key = `${method} ${path.split('?')[0]}`;
      const handler = routes[key];
      if (!handler) return { ok: false, status: 404, json: async () => ({ message: `no route ${key}` }) };
      const out = handler(body, path);
      const status = out.status ?? 200;
      return { ok: status < 400, status, json: async () => out.json };
    });
    root = document.createElement('section');
    document.body.append(root);
    mountAddView(root);
    return root;
  }
  afterEach(() => { root.hidden = true; root.remove(); document.body.replaceChildren(); });

  const q = <T extends Element = HTMLElement>(sel: string) => root.querySelector(sel) as T;
  const qa = (sel: string) => [...root.querySelectorAll(sel)] as HTMLElement[];
  const input = () => q<HTMLInputElement>('#add-input');
  const key = (target: EventTarget, k: string, init: KeyboardEventInit = {}) => target.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...init }));
  const submit = (text: string) => { input().value = text; input().dispatchEvent(new Event('input', { bubbles: true })); key(input(), 'Enter'); };
  const ready = () => vi.waitFor(() => expect(calls.some((c) => c.path === '/api/github/status')).toBe(true));

  it('renders the empty state: title, one input, no tabs, helper, drop link and four example chips', async () => {
    mount();
    await ready();
    expect(q('#add-title').textContent).toBe('Add skills');
    expect(input().placeholder).toBe('Paste a GitHub link or search skills.sh');
    expect(q('.add-helper').textContent).toBe('Every addition opens a pull request. Nothing publishes until merged.');
    expect(q('#add-drop-link').textContent).toBe('or drop a .zip');
    expect(qa('.add-example').map((el) => el.textContent)).toEqual(['anthropics/skills', 'EveryInc/compound-engineering-plugin', 'release notes', 'frontend design']);
    expect(qa('[role="tab"]')).toHaveLength(0);
    expect(q('#add-results').hidden).toBe(true);
    expect(q('#add-panel').hidden).toBe(true);
    expect(q('#add-pr-bar').hidden).toBe(true);
    expect(q('#add-drop-overlay').hidden).toBe(true);
    expect(q('#add-intent').hidden).toBe(true);
  });

  it('shows the intent pill while typing and the clear button resets the view', async () => {
    mount();
    await ready();
    input().value = 'anthropics/skills';
    input().dispatchEvent(new Event('input', { bubbles: true }));
    expect(q('#add-intent').textContent).toBe('GitHub');
    expect(q('#add-clear').hidden).toBe(false);
    input().value = 'release notes';
    input().dispatchEvent(new Event('input', { bubbles: true }));
    expect(q('#add-intent').textContent).toBe('skills.sh');
    q('#add-clear').click();
    expect(input().value).toBe('');
    expect(q('#add-intent').hidden).toBe(true);
  });

  it('fetches a GitHub repo via POST /api/github/preview and hides the Source column for a single source', async () => {
    mount({ 'POST /api/github/preview': () => ({ json: preview() }) });
    await ready();
    submit('acme/skills');
    await vi.waitFor(() => expect(qa('.add-row')).toHaveLength(3));
    expect(calls.find((c) => c.path === '/api/github/preview')?.body).toEqual({ source: 'acme/skills' });
    expect(q('#add-summary').textContent).toBe('acme/skills @ a91c4e2 · default branch · 3 skills found');
    expect(q('#add-intent').textContent).toBe('GitHub');
    expect(qa('.add-row').map((r) => r.dataset.id)).toEqual(['release-notes', 'perf-audit', 'code-review']);
    expect(qa('.add-col-source')).toHaveLength(0);
    expect(qa('.add-cell-source')).toHaveLength(0);
    expect(q('#add-grid').classList.contains('has-source')).toBe(false);
    expect(qa('.add-row')[0]!.querySelector('.flag-script')?.textContent).toBe('1 script');
    expect(qa('.add-row')[2]!.querySelector('.flag-in-lib')?.textContent).toBe('In library');
    expect(qa('.add-row')[2]!.querySelector<HTMLInputElement>('input[type=checkbox]')!.disabled).toBe(true);
    expect(qa('.add-row')[0]!.querySelector('.inline-cat-btn')?.textContent).toContain('engineering');
    expect(q('#add-pr-bar').hidden).toBe(true);
    expect(q('#add-results').hidden).toBe(false);
  });

  it('opens the panel on row click with the documented order, sanitized markdown and a collapsed details block', async () => {
    mount({ 'POST /api/github/preview': () => ({ json: preview() }) });
    await ready();
    submit('acme/skills');
    await vi.waitFor(() => expect(qa('.add-row')).toHaveLength(3));
    qa('.add-row')[0]!.click();
    expect(qa('.add-row')[0]!.classList.contains('is-selected')).toBe(true);
    expect(root.classList.contains('has-panel')).toBe(true);
    expect(q('#add-panel').hidden).toBe(false);
    const order = [...q('#add-panel .panel-scroll').children].map((el) => el.className.split(' ')[0]);
    expect(order).toEqual(['p-head', 'p-source-line', 'p-status-row', 'script-warn-box', 'md-body', 'details-section']);
    expect(q('#add-panel .p-title').textContent).toBe('release-notes');
    expect(q('#add-panel .p-source-line').textContent).toBe('acme/skills @ a91c4e2 · default branch');
    expect(q('#add-panel .p-select-toggle').textContent).toBe('Selected for pull request');
    expect(q('#add-panel .script-warn-title').textContent).toBe('Contains 1 executable script: scripts/collect.sh');
    expect(q('#add-panel .md-body').innerHTML).toContain('Release Notes');
    expect(q('#add-panel .md-body').innerHTML).not.toContain('<script');
    expect(q<HTMLDetailsElement>('#add-panel details').open).toBe(false);
    expect(q('#add-panel summary').textContent).toContain('Details & files');
    expect(q('#add-panel .file-row').textContent).toContain('120 B');
    // Inspect script disclosure
    const toggle = q<HTMLButtonElement>('#add-panel .script-warn-link');
    expect(toggle.textContent).toContain('Inspect script (1.9 KB)');
    expect(q('#add-panel .script-list').hidden).toBe(true);
    toggle.click();
    expect(q('#add-panel .script-list').hidden).toBe(false);
    expect(q('#add-panel .script-list a').getAttribute('href')).toBe(`https://github.com/acme/skills/blob/${SHA}/skills/release-notes/scripts/collect.sh`);
    q('#add-panel-close').click();
    expect(q('#add-panel').hidden).toBe(true);
    expect(root.classList.contains('has-panel')).toBe(false);
  });

  it('supports keyboard navigation: arrows move the preview, Space toggles, Escape closes, / focuses', async () => {
    mount({ 'POST /api/github/preview': () => ({ json: preview() }) });
    await ready();
    submit('acme/skills');
    await vi.waitFor(() => expect(qa('.add-row')).toHaveLength(3));
    input().blur();
    key(document.body, 'ArrowDown');
    expect(qa('.is-selected').map((r) => r.dataset.id)).toEqual(['release-notes']);
    expect(q('#add-panel .p-title').textContent).toBe('release-notes');
    key(document.activeElement ?? document.body, 'ArrowDown');
    expect(q('#add-panel .p-title').textContent).toBe('perf-audit');
    key(document.activeElement ?? document.body, 'ArrowDown');
    expect(q('#add-panel .p-title').textContent).toBe('code-review');
    key(document.activeElement ?? document.body, 'ArrowDown');
    expect(q('#add-panel .p-title').textContent).toBe('code-review');
    key(document.activeElement ?? document.body, 'ArrowUp');
    expect(q('#add-panel .p-title').textContent).toBe('perf-audit');
    // Space toggles the previewed row, then refuses the in-library row
    key(document.activeElement ?? document.body, ' ');
    expect(qa('.add-row')[1]!.querySelector<HTMLInputElement>('input[type=checkbox]')!.checked).toBe(true);
    expect(q('#add-panel .p-select-toggle input').matches(':checked')).toBe(true);
    expect(q('#add-pr-btn').textContent).toBe('1 selected · Open pull request');
    key(document.activeElement ?? document.body, ' ');
    expect(qa('.add-row')[1]!.querySelector<HTMLInputElement>('input[type=checkbox]')!.checked).toBe(false);
    key(document.activeElement ?? document.body, 'ArrowDown');
    key(document.activeElement ?? document.body, ' ');
    expect(qa('.add-row')[2]!.querySelector<HTMLInputElement>('input[type=checkbox]')!.checked).toBe(false);
    expect(q('#add-pr-bar').hidden).toBe(true);
    // Escape closes the panel first, then blurs the input
    key(document.activeElement ?? document.body, 'Escape');
    expect(q('#add-panel').hidden).toBe(true);
    key(document.body, '/');
    expect(document.activeElement).toBe(input());
    key(input(), '/');
    expect(input().value).toBe('acme/skills');
    key(input(), 'ArrowDown');
    expect(q('#add-panel').hidden).toBe(true);
    key(input(), 'Escape');
    expect(document.activeElement).not.toBe(input());
  });

  it('edits the category inline without calling the server and sends it in the PR', async () => {
    mount({
      'POST /api/github/preview': () => ({ json: preview() }),
      'POST /api/github/pr': () => ({ json: { url: 'https://github.com/robertsinke/skills/pull/42', number: 42, branch: 'add/x', files: 3 } }),
    });
    await ready();
    submit('acme/skills');
    await vi.waitFor(() => expect(qa('.add-row')).toHaveLength(3));
    const before = calls.length;
    qa('.add-row')[1]!.querySelector<HTMLButtonElement>('.inline-cat-btn')!.click();
    const combo = q<HTMLInputElement>('.cat-combo-input');
    expect(document.activeElement).toBe(combo);
    expect(qa('.cat-combo-opt').map((o) => o.textContent)).toEqual(['engineeringcurrent', 'shipping', 'product']);
    combo.value = 'ship';
    combo.dispatchEvent(new Event('input', { bubbles: true }));
    expect(qa('.cat-combo-opt').map((o) => o.firstChild?.textContent)).toEqual(['shipping']);
    key(q('.cat-combo-input'), 'Enter');
    expect(qa('.add-row')[1]!.querySelector('.inline-cat-btn')?.textContent).toContain('shipping');
    expect(calls.length).toBe(before);
    // Escape closes the dropdown without closing anything else
    qa('.add-row')[1]!.querySelector<HTMLButtonElement>('.inline-cat-btn')!.click();
    key(q('.cat-combo-input'), 'Escape');
    expect(qa('.cat-combo-input')).toHaveLength(0);
    // select and submit
    qa('.add-row')[1]!.querySelector<HTMLInputElement>('input[type=checkbox]')!.click();
    expect(q('#add-pr-bar').hidden).toBe(false);
    q<HTMLButtonElement>('#add-pr-btn').click();
    await vi.waitFor(() => expect(q('#add-pr-bar').classList.contains('is-success')).toBe(true));
    expect(calls.find((c) => c.path === '/api/github/pr')?.body).toEqual({
      owner: 'acme', repo: 'skills', sha: SHA, ref: 'HEAD',
      skills: [{ path: 'skills/perf-audit', id: 'perf-audit', category: 'shipping', tags: [] }],
    });
  });

  it('opens a PR, shows the green confirmation, locks submitted rows, and Add more resets', async () => {
    mount({
      'POST /api/github/preview': () => ({ json: preview() }),
      'POST /api/github/pr': () => ({ json: { url: 'https://github.com/robertsinke/skills/pull/42', number: 42, branch: 'add/x', files: 3 } }),
    });
    await ready();
    submit('acme/skills');
    await vi.waitFor(() => expect(qa('.add-row')).toHaveLength(3));
    for (const row of qa('.add-row').slice(0, 2)) row.querySelector<HTMLInputElement>('input[type=checkbox]')!.click();
    expect(q('#add-pr-btn').textContent).toBe('2 selected · Open pull request');
    expect(q('.add-bottom-names').textContent).toBe('release-notes, perf-audit');
    qa('.add-row')[0]!.click();
    expect(q('#add-pr-bar').hidden).toBe(false);
    q<HTMLButtonElement>('#add-pr-btn').click();
    await vi.waitFor(() => expect(q('#add-pr-bar').classList.contains('is-success')).toBe(true));
    const body = calls.find((c) => c.path === '/api/github/pr')?.body;
    expect(body.skills.map((s: { id: string }) => s.id)).toEqual(['release-notes', 'perf-audit']);
    expect(q('#add-pr-bar strong').textContent).toBe('Pull request #42 opened');
    expect(q('#add-pr-bar .pr-confirm-muted').textContent).toBe('release-notes, perf-audit · Merge on GitHub to publish.');
    const link = q<HTMLAnchorElement>('#add-pr-bar .btn-pr-link');
    expect(link.textContent).toBe('Review PR #42 ↗');
    expect(link.href).toBe('https://github.com/robertsinke/skills/pull/42');
    expect(link.rel).toBe('noopener noreferrer');
    expect(qa('.add-row')[0]!.querySelector('.flag-in-pr')?.textContent).toBe('In PR #42');
    expect(qa('.add-row')[0]!.querySelector<HTMLInputElement>('input[type=checkbox]')!.disabled).toBe(true);
    expect(qa('.add-row')[0]!.querySelector<HTMLInputElement>('input[type=checkbox]')!.checked).toBe(true);
    expect(q('#add-panel .p-select-toggle').textContent).toBe('In PR #42');
    q('#add-more-btn').click();
    expect(q('#add-results').hidden).toBe(true);
    expect(q('#add-pr-bar').hidden).toBe(true);
    expect(input().value).toBe('');
  });

  it('shows "PR failed · Retry" with the server message and retries', async () => {
    let attempts = 0;
    mount({
      'POST /api/github/preview': () => ({ json: preview({ skills: [preview().skills[1]] }) }),
      'POST /api/github/pr': () => (++attempts === 1
        ? { status: 409, json: { error: 'request_failed', message: 'The source ref changed. Preview it again.' } }
        : { json: { url: 'https://github.com/robertsinke/skills/pull/9', number: 9, branch: 'b', files: 1 } }),
    });
    await ready();
    submit('acme/skills');
    await vi.waitFor(() => expect(qa('.add-row')).toHaveLength(1));
    // a single selectable skill is selected for you
    expect(q('#add-pr-btn').textContent).toBe('1 selected · Open pull request');
    q<HTMLButtonElement>('#add-pr-btn').click();
    await vi.waitFor(() => expect(q('.add-bar-error')).toBeTruthy());
    expect(q('.add-bar-error').textContent).toBe('PR failed · Retry');
    expect(q('.add-bar-message').textContent).toBe('The source ref changed. Preview it again.');
    q('#add-retry-btn').click();
    await vi.waitFor(() => expect(q('#add-pr-bar').classList.contains('is-success')).toBe(true));
    expect(attempts).toBe(2);
  });

  it('blocks the PR with a visible reason for an invalid edited id and when writing is disabled', async () => {
    mount({ 'POST /api/github/preview': () => ({ json: preview({ skills: [preview().skills[1]] }) }) });
    await ready();
    submit('acme/skills');
    await vi.waitFor(() => expect(qa('.add-row')).toHaveLength(1));
    qa('.add-row')[0]!.click();
    const id = q<HTMLInputElement>('#add-detail-id');
    id.value = 'Bad Id';
    id.dispatchEvent(new Event('input', { bubbles: true }));
    expect(q('.add-bar-issue').textContent).toContain('not a valid id');
    expect(q<HTMLButtonElement>('#add-pr-btn').disabled).toBe(true);
    id.value = 'code-review';
    id.dispatchEvent(new Event('input', { bubbles: true }));
    expect(q('.add-bar-issue').textContent).toContain('already in the library');
    id.value = 'perf-audit-2';
    id.dispatchEvent(new Event('input', { bubbles: true }));
    expect(q<HTMLButtonElement>('#add-pr-btn').disabled).toBe(false);
    expect(qa('.add-cell-name')[0]!.textContent).toBe('perf-audit-2');
  });

  it('disables adding with a reason when the server has no token', async () => {
    mount({
      'GET /api/github/status': () => ({ json: { canWrite: false, reason: 'No token.', categories: ['engineering'], existingIds: [] } }),
      'POST /api/github/preview': () => ({ json: preview({ skills: [preview().skills[1]] }) }),
    });
    await vi.waitFor(() => expect(q('#add-write-note').hidden).toBe(false));
    expect(q('#add-write-note').textContent).toContain('No token.');
    submit('acme/skills');
    await vi.waitFor(() => expect(qa('.add-row')).toHaveLength(1));
    expect(q<HTMLButtonElement>('#add-pr-btn').disabled).toBe(true);
    expect(q('.add-bar-issue').textContent).toBe('No token.');
  });

  it('searches skills.sh on Enter, shows the Source column for several sources, and previews a hit through /api/github/preview', async () => {
    const hit = (source: string, skillId: string, extra = {}) => ({ id: `${source}/${skillId}`, source, skillId, name: skillId, installs: 1234, url: `https://skills.sh/${source}/${skillId}`, github: true, ...extra });
    mount({
      'GET /api/skillssh/search': () => ({ json: { query: 'release notes', count: 3, skills: [hit('linear/skills', 'release-notes-writer'), hit('acme/skills', 'perf-audit'), hit('foo/bar', 'code-review')] } }),
      'POST /api/github/preview': (body: { source: string; skillId: string }) => ({ json: preview({ owner: body.source.split('/')[0], repo: body.source.split('/')[1], skills: [{ ...preview().skills[0], id: body.skillId, path: `skills/${body.skillId}` }] }) }),
      'POST /api/github/pr': () => ({ json: { url: 'https://github.com/robertsinke/skills/pull/5', number: 5, branch: 'b', files: 2 } }),
    });
    await ready();
    submit('release notes');
    await vi.waitFor(() => expect(qa('.add-row')).toHaveLength(3));
    const search = calls.find((c) => c.path.startsWith('/api/skillssh/search'))!;
    expect(search.method).toBe('GET');
    expect(search.path).toBe('/api/skillssh/search?q=release%20notes&limit=30');
    expect(q('#add-intent').textContent).toBe('skills.sh');
    expect(q('#add-summary').textContent).toBe('3 results · skills.sh · release notes');
    expect(qa('.add-col-source')).toHaveLength(1);
    expect(qa('.add-cell-source').map((c) => c.textContent)).toEqual(['linear/skills', 'acme/skills', 'foo/bar']);
    expect(qa('.add-cell-desc')[0]!.textContent).toBe('');
    expect(qa('.add-row')[0]!.querySelector('.flag-installs')?.textContent).toBe('1.2k installs');
    expect(qa('.add-row')[2]!.querySelector('.flag-in-lib')?.textContent).toBe('In library');
    qa('.add-row')[0]!.click();
    await vi.waitFor(() => expect(q('#add-panel .md-body')).toBeTruthy());
    expect(calls.find((c) => c.path === '/api/github/preview')?.body).toEqual({ source: 'linear/skills', skillId: 'release-notes-writer' });
    expect(qa('.add-cell-desc')[0]!.textContent).toBe('Drafts release notes.');
    expect(q('#add-panel .p-source-line').textContent).toBe('linear/skills @ a91c4e2 · default branch');
    expect(q('.panel-cat-btn')).toBeTruthy();
    // Select it and open the PR: the body uses the resolved repo, sha and path
    q('#add-panel .p-select-toggle input').click();
    qa('.add-row')[1]!.querySelector<HTMLInputElement>('input[type=checkbox]')!.click();
    q<HTMLButtonElement>('#add-pr-btn').click();
    await vi.waitFor(() => expect(calls.filter((c) => c.path === '/api/github/pr').length).toBeGreaterThan(0));
    const prBodies = calls.filter((c) => c.path === '/api/github/pr').map((c) => c.body);
    expect(prBodies.map((b) => `${b.owner}/${b.repo}`).sort()).toEqual(['acme/skills', 'linear/skills']);
    expect(prBodies.map((b) => b.skills[0].path).sort()).toEqual(['skills/perf-audit', 'skills/release-notes-writer']);
  });

  it('hides the Source column when every search hit comes from one repo', async () => {
    const hit = (skillId: string) => ({ id: `acme/skills/${skillId}`, source: 'acme/skills', skillId, name: skillId, installs: 1, url: 'https://skills.sh/x', github: true });
    mount({ 'GET /api/skillssh/search': () => ({ json: { query: 'pdf', count: 2, skills: [hit('pdf'), hit('docx')] } }) });
    await ready();
    submit('pdf');
    await vi.waitFor(() => expect(qa('.add-row')).toHaveLength(2));
    expect(qa('.add-col-source')).toHaveLength(0);
    expect(qa('.add-cell-source')).toHaveLength(0);
    expect(qa('.add-cell-desc').map((c) => c.textContent)).toEqual(['', '']);
    expect(qa('.flag-installs').map((c) => c.textContent)).toEqual(['1 install', '1 install']);
  });

  it('uses a search hit description when the skills.sh response includes one', async () => {
    const hit = (skillId: string, extra = {}) => ({ id: `acme/skills/${skillId}`, source: 'acme/skills', skillId, name: skillId, installs: 920, url: 'https://skills.sh/x', github: true, ...extra });
    mount({ 'GET /api/skillssh/search': () => ({ json: { query: 'pdf', count: 2, skills: [hit('pdf', { description: 'Fill PDF forms.' }), hit('docx')] } }) });
    await ready();
    submit('pdf');
    await vi.waitFor(() => expect(qa('.add-row')).toHaveLength(2));
    expect(qa('.add-cell-desc').map((c) => c.textContent)).toEqual(['Fill PDF forms.', '']);
    expect(qa('.flag-installs').map((c) => c.textContent)).toEqual(['920 installs', '920 installs']);
  });

  it('renders a search hit description as text, including HTML, and still lazy-fills on preview when missing', async () => {
    const hit = (skillId: string, extra = {}) => ({ id: `acme/skills/${skillId}`, source: 'acme/skills', skillId, name: skillId, installs: 3, url: 'https://skills.sh/x', github: true, ...extra });
    mount({
      'GET /api/skillssh/search': () => ({ json: { query: 'pdf', count: 2, skills: [hit('pdf', { description: '<img src=x onerror=alert(1)>' }), hit('docx')] } }),
      'POST /api/github/preview': () => ({ json: preview({ skills: [{ ...preview().skills[0], id: 'docx', description: 'Write documents.' }] }) }),
    });
    await ready();
    submit('pdf');
    await vi.waitFor(() => expect(qa('.add-row')).toHaveLength(2));
    expect(qa('.add-cell-desc')[0]!.textContent).toBe('<img src=x onerror=alert(1)>');
    expect(qa('.add-cell-desc')[0]!.querySelector('img')).toBeNull();
    expect(qa('.add-cell-desc')[1]!.textContent).toBe('');
    qa('.add-row')[1]!.click();
    await vi.waitFor(() => expect(qa('.add-cell-desc')[1]!.textContent).toBe('Write documents.'));
  });

  it('debounces re-searching by 250ms after an initial query and shows API errors inline', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      mount({ 'GET /api/skillssh/search': () => ({ status: 502, json: { message: 'skills.sh did not answer in time. Try again.' } }) });
      await vi.advanceTimersByTimeAsync(0);
      submit('pdf');
      await vi.advanceTimersByTimeAsync(0);
      expect(q('#add-state').textContent).toBe('skills.sh did not answer in time. Try again.');
      const searches = () => calls.filter((c) => c.path.startsWith('/api/skillssh/search')).length;
      expect(searches()).toBe(1);
      input().value = 'pdf forms';
      input().dispatchEvent(new Event('input', { bubbles: true }));
      await vi.advanceTimersByTimeAsync(200);
      expect(searches()).toBe(1);
      await vi.advanceTimersByTimeAsync(60);
      expect(searches()).toBe(2);
      expect(calls.at(-1)!.path).toBe('/api/skillssh/search?q=pdf%20forms&limit=30');
    } finally { vi.useRealTimers(); }
  });

  it('runs an example chip immediately and reports a one-character search without calling the server', async () => {
    mount({ 'POST /api/github/preview': () => ({ json: preview() }) });
    await ready();
    qa('.add-example')[0]!.click();
    await vi.waitFor(() => expect(qa('.add-row')).toHaveLength(3));
    expect(calls.find((c) => c.path === '/api/github/preview')?.body).toEqual({ source: 'anthropics/skills' });
    const before = calls.length;
    submit('x');
    expect(q('#add-state').textContent).toBe('Type at least 2 characters to search skills.sh.');
    expect(calls.length).toBe(before);
  });

  it('shows the full-page drop overlay on dragenter and hides it on dragleave, ignoring non-file drags', async () => {
    mount();
    await ready();
    const drag = (type: string, types: string[]) => {
      const event = new Event(type, { bubbles: true, cancelable: true });
      Object.defineProperty(event, 'dataTransfer', { value: { types, dropEffect: 'none' } });
      window.dispatchEvent(event);
      return event;
    };
    drag('dragenter', ['text/plain']);
    expect(q('#add-drop-overlay').hidden).toBe(true);
    const enter = drag('dragenter', ['Files']);
    expect(enter.defaultPrevented).toBe(true);
    expect(q('#add-drop-overlay').hidden).toBe(false);
    expect(q('#add-drop-overlay').textContent).toContain('Drop archive to preview');
    drag('dragleave', ['Files']);
    expect(q('#add-drop-overlay').hidden).toBe(true);
    drag('dragover', ['Files']);
    expect(q('#add-drop-overlay').hidden).toBe(false);
    key(document.body, 'Escape');
    expect(q('#add-drop-overlay').hidden).toBe(true);
  });

  it('uploads a dropped .skill archive through /api/upload/preview and /api/upload/pr', async () => {
    const uploadPreview = {
      id: 'workshop-facilitation', name: 'Workshop facilitation', description: 'Runs workshops.', skillMd: '# Workshop', skillMdTruncated: false,
      files: [{ path: 'SKILL.md', size: 40, executable: false }, { path: 'scripts/run.sh', size: 10, executable: true }], totalBytes: 50, scripts: ['scripts/run.sh'], exists: false,
    };
    mount({
      'POST /api/upload/preview': () => ({ json: uploadPreview }),
      'POST /api/upload/pr': () => ({ json: { url: 'https://github.com/robertsinke/skills/pull/77', number: 77, branch: 'b', files: 2 } }),
    });
    await ready();
    const bytes = new Uint8Array([80, 75, 3, 4, 1, 2, 3]);
    const file = new File([bytes], 'workshop-facilitation.skill');
    const entry = { isFile: true, isDirectory: false, name: file.name, file: (ok: (f: File) => void) => ok(file) };
    const event = new Event('drop', { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'dataTransfer', { value: { types: ['Files'], items: [{ kind: 'file', webkitGetAsEntry: () => entry }], files: [file] } });
    window.dispatchEvent(event);
    await vi.waitFor(() => expect(qa('.add-row')).toHaveLength(1));
    expect(calls.find((c) => c.path === '/api/upload/preview')?.body).toEqual({ name: 'workshop-facilitation.skill', archive: Buffer.from(bytes).toString('base64') });
    expect(q('#add-summary').textContent).toBe('workshop-facilitation.skill · 1 skill found');
    expect(qa('.add-col-source')).toHaveLength(0);
    expect(qa('.add-row')[0]!.querySelector('.flag-script')?.textContent).toBe('1 script');
    expect(q('#add-pr-btn').textContent).toBe('1 selected · Open pull request');
    q<HTMLButtonElement>('#add-pr-btn').click();
    await vi.waitFor(() => expect(q('#add-pr-bar').classList.contains('is-success')).toBe(true));
    expect(calls.find((c) => c.path === '/api/upload/pr')?.body).toEqual({
      name: 'workshop-facilitation.skill', archive: Buffer.from(bytes).toString('base64'), id: 'workshop-facilitation', category: 'engineering', tags: [],
    });
    expect(qa('.add-row')[0]!.querySelector('.flag-in-pr')?.textContent).toBe('In PR #77');
  });

  it('sends a dropped folder or a lone SKILL.md as loose files', async () => {
    mount({ 'POST /api/upload/preview': () => ({ status: 400, json: { message: 'No SKILL.md found in the upload.' } }) });
    await ready();
    const file = new File(['---\nname: x\ndescription: y\n---\n'], 'SKILL.md');
    const entry = { isFile: true, isDirectory: false, name: 'SKILL.md', file: (ok: (f: File) => void) => ok(file) };
    const event = new Event('drop', { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'dataTransfer', { value: { types: ['Files'], items: [{ kind: 'file', webkitGetAsEntry: () => entry }], files: [file] } });
    window.dispatchEvent(event);
    await vi.waitFor(() => expect(q('#add-state').textContent).toBe('No SKILL.md found in the upload.'));
    const body = calls.find((c) => c.path === '/api/upload/preview')?.body;
    expect(body.name).toBe('SKILL.md');
    expect(body.files).toEqual([{ path: 'SKILL.md', content: Buffer.from('---\nname: x\ndescription: y\n---\n').toString('base64') }]);
  });
});
