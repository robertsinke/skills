import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';

const bulkHref = new URL('../ui/v2/bulk.js', import.meta.url).href;
const prHref = new URL('../ui/v2/pr.js', import.meta.url).href;
const reattachHref = new URL('../ui/v2/reattach.js', import.meta.url).href;

const {
  bulkReattachRows,
  highMatchReattachSkills,
  optedInBulkReattachItems,
  bulkReattachJobId,
  bulkReattachSubmitLabel,
  bulkReattachSharedRepo,
  bulkReattachRepoGroups,
  bulkReattachExplain,
} = await import(bulkHref) as {
  bulkReattachRows: (skills: unknown[], options?: Record<string, unknown>) => Array<{
    id: string;
    oldSource: string;
    newSource: string;
    confidence: string;
    evidence: string;
    reason: string;
    title: string;
    repo: string;
    checked: boolean;
    optIn: boolean;
  }>;
  highMatchReattachSkills: (skills: unknown[], options?: Record<string, unknown>) => unknown[];
  optedInBulkReattachItems: (rows: unknown[], checkedIds: Set<string>) => Array<{ id: string }>;
  bulkReattachJobId: (items: Array<{ id: string; repo: string; path: string }>) => Promise<string>;
  bulkReattachSubmitLabel: (count: number) => string;
  bulkReattachSharedRepo: (rows: unknown[]) => string;
  bulkReattachRepoGroups: (rows: unknown[]) => Array<{ repo: string; rows: unknown[] }>;
  bulkReattachExplain: (count: number) => string;
};

const {
  autoReattachedNote,
  formatCheckDuration,
  mergeButtonState,
  pendingPrRowLabel,
  canMergePr,
  openPrStatusLine,
  mergedPrStatusLine,
  formatFailedCheckSummary,
  AUTO_REATTACH_NOTE,
  skillStatusDotClass,
  skillRowPrSubtitle,
  skillRowShowsGoneReason,
} = await import(prHref) as {
  autoReattachedNote: (skill: unknown) => string;
  formatCheckDuration: (seconds: number | null) => string;
  mergeButtonState: (pr: unknown) => { enabled: boolean; hint: string };
  pendingPrRowLabel: (pr: unknown) => string;
  canMergePr: (pr: unknown) => boolean;
  openPrStatusLine: (pr: unknown) => string;
  mergedPrStatusLine: (skill: unknown, pr: unknown, mergeState?: unknown) => string;
  formatFailedCheckSummary: (summary: string, options?: { skillId?: string; pr?: unknown }) => string;
  AUTO_REATTACH_NOTE: string;
  skillStatusDotClass: (skill: unknown, prs?: unknown[], mergeState?: unknown) => string;
  skillRowPrSubtitle: (skill: unknown, prs?: unknown[], mergeState?: unknown) => string;
  skillRowShowsGoneReason: (skill: unknown, prs?: unknown[], mergeState?: unknown) => boolean;
};

const { bulkReattachEvidence, bulkReattachQuietReason } = await import(reattachHref) as {
  bulkReattachEvidence: (candidate: unknown) => string;
  bulkReattachQuietReason: (candidate: unknown) => string;
};

const highGone = {
  id: 'alpha',
  folder: 'alpha',
  status: 'source_gone',
  source: { repo: 'EveryInc/plugin', path: 'skills/old-alpha' },
  staleness: {
    reattachCandidates: [{ repo: 'EveryInc/plugin', path: 'skills/alpha', ref: 'main', confidence: 'high', matchReason: 'same_repo_moved', sameNameMove: true }],
  },
};
const mediumGone = {
  id: 'beta',
  folder: 'beta',
  status: 'source_gone',
  source: { repo: 'EveryInc/plugin', path: 'skills/old-beta' },
  staleness: {
    reattachCandidates: [{ repo: 'EveryInc/plugin', path: 'skills/beta', ref: 'main', confidence: 'medium', matchReason: 'same_repo_similar_name' }],
  },
};
const noneGone = {
  id: 'gamma',
  folder: 'gamma',
  status: 'source_gone',
  source: { repo: 'EveryInc/plugin', path: 'skills/gamma' },
  staleness: { reattachCandidates: [] },
};

function openPr(over: Record<string, unknown> = {}) {
  return {
    number: 12,
    state: 'open',
    draft: false,
    mergeable: true,
    mergeableState: 'clean',
    checks: { total: 1, passed: 1, failed: 0, pending: 0, requiredPassed: true, runs: [] },
    ...over,
  };
}

describe('bulk reattach row building', () => {
  it('checks high matches, leaves medium unchecked, and drops skills with no suggestion', () => {
    const rows = bulkReattachRows([highGone, mediumGone, noneGone], { mode: 'selected' });
    expect(rows.map((row) => row.id)).toEqual(['alpha', 'beta']);
    expect(rows[0]).toMatchObject({
      id: 'alpha',
      oldSource: 'EveryInc/plugin/skills/old-alpha',
      newSource: 'EveryInc/plugin/skills/alpha',
      confidence: 'high',
      checked: true,
      optIn: false,
    });
    expect(rows[0]?.oldSource + ' → ' + rows[0]?.newSource).toContain('\u2192');
    expect(rows[0]?.evidence).toBe('High match · moved in repo');
    expect(rows[0]?.reason).toBe('moved in repo');
    expect(rows[0]?.title).toBe('EveryInc/plugin/skills/alpha');
    expect(rows[1]).toMatchObject({ id: 'beta', confidence: 'medium', checked: false, optIn: true });
    expect(optedInBulkReattachItems(rows, new Set(rows.filter((row) => row.checked).map((row) => row.id))).map((item) => item.id)).toEqual(['alpha']);
  });

  it('excludes medium matches from reattach all high matches and skips skills already on an open PR', () => {
    const covered = { ...highGone, id: 'delta', folder: 'delta', pendingPrs: [9] };
    const rows = bulkReattachRows([highGone, mediumGone, covered], { mode: 'all-high', prs: [{ number: 9, state: 'open', skillIds: ['delta'] }] });
    expect(rows.map((row) => row.id)).toEqual(['alpha']);
    const open = bulkReattachRows([highGone, mediumGone], { mode: 'all-high' });
    expect(open.map((row) => row.id)).toEqual(['alpha']);
    expect(highMatchReattachSkills([highGone, mediumGone, noneGone])).toHaveLength(1);
    expect(bulkReattachEvidence({ confidence: 'high', matchReason: 'same_repo_moved' })).toBe('High match · moved in repo');
    expect(bulkReattachQuietReason({ matchReason: 'same_repo_renamed' })).toBe('renamed in repo');
  });

  it('labels the submit button from the checked count and groups rows by repo', () => {
    expect(bulkReattachSubmitLabel(1)).toBe('Open 1 PR for 1 skill');
    expect(bulkReattachSubmitLabel(10)).toBe('Open 1 PR for 10 skills');
    expect(bulkReattachSubmitLabel(0)).toBe('Open 1 PR for 0 skills');
    expect(bulkReattachExplain(1)).toBe('Opens 1 pull request reattaching 1 skill to its new source so everything deploys in one merge.');
    expect(bulkReattachExplain(10)).toBe('Opens 1 pull request reattaching 10 skills to their new sources so everything deploys in one merge.');
    expect(bulkReattachExplain(1)).not.toMatch(/—/);
    expect(bulkReattachExplain(10)).not.toContain('a new source');
    const same = bulkReattachRows([highGone, mediumGone], { mode: 'selected' });
    expect(bulkReattachSharedRepo(same)).toBe('EveryInc/plugin');
    const other = {
      ...highGone,
      id: 'omega',
      folder: 'omega',
      source: { repo: 'Other/repo', path: 'skills/old-omega' },
      staleness: { reattachCandidates: [{ repo: 'Other/repo', path: 'skills/omega', ref: 'main', confidence: 'high', matchReason: 'same_repo_moved' }] },
    };
    const mixed = bulkReattachRows([highGone, other], { mode: 'selected' });
    expect(bulkReattachSharedRepo(mixed)).toBe('');
    expect(bulkReattachRepoGroups(mixed).map((group) => group.repo)).toEqual(['EveryInc/plugin', 'Other/repo']);
  });

  it('hashes bulk reattach jobs the same way as the server', async () => {
    const { bulkReattachJobId: serverId } = await import('../src/bulkId.js') as { bulkReattachJobId: (items: Array<{ id: string; repo: string; path: string }>) => string };
    const items = [
      { id: 'beta', repo: 'EveryInc/plugin', path: 'skills/beta' },
      { id: 'alpha', repo: 'EveryInc/plugin', path: 'skills/alpha' },
    ];
    expect(await bulkReattachJobId(items)).toBe(serverId(items));
  });
});

describe('merge button gating', () => {
  it('enables merge only when the pull request is open, mergeable, and required checks passed', () => {
    expect(canMergePr(openPr())).toBe(true);
    expect(mergeButtonState(openPr()).enabled).toBe(true);
    expect(mergeButtonState(openPr({ checks: { passed: 0, failed: 0, pending: 1, requiredPassed: false } })).enabled).toBe(false);
    expect(mergeButtonState(openPr({ checks: { passed: 0, failed: 1, pending: 0, requiredPassed: false } })).enabled).toBe(false);
    expect(mergeButtonState(openPr({ mergeable: false, mergeableState: 'dirty' })).enabled).toBe(false);
    expect(mergeButtonState(openPr({ draft: true })).enabled).toBe(false);
    expect(mergeButtonState(openPr({ state: 'merged' })).enabled).toBe(false);
    expect(mergeButtonState(openPr({ checks: { passed: 0, failed: 0, pending: 1, requiredPassed: false } })).hint).toBe('');
    expect(mergeButtonState(openPr({ checks: { passed: 0, failed: 1, pending: 0, requiredPassed: false } })).hint).toBe('');
  });
});

describe('PR status and failed check copy', () => {
  it('sets reattaching, updating, and deploying status lines', () => {
    expect(openPrStatusLine({ number: 142, state: 'open', kind: 'reattach' })).toBe('Reattaching · checks running');
    expect(openPrStatusLine({ number: 142, state: 'open', kind: 'bulk_reattach', checks: { failed: 0, pending: 2, passed: 0, requiredPassed: false } })).toBe('Reattaching · checks running');
    expect(openPrStatusLine({ number: 142, state: 'open', kind: 'auto_reattach', checks: { failed: 0, pending: 0, passed: 1, requiredPassed: true } })).toBe('Reattaching · checks passed');
    expect(openPrStatusLine({ number: 142, state: 'open', kind: 'reattach', checks: { failed: 1, pending: 0, passed: 0, requiredPassed: false } })).toBe('Reattaching · checks failed');
    expect(openPrStatusLine({ number: 9, state: 'open', kind: 'update' })).toBe('Updating · checks running');
    expect(openPrStatusLine({ number: 9, state: 'open', kind: 'bulk_update', checks: { failed: 0, pending: 0, passed: 1, requiredPassed: true } })).toBe('Updating · checks passed');
    expect(openPrStatusLine({ number: 9, state: 'open', kind: 'update', checks: { failed: 1, pending: 0, passed: 0, requiredPassed: false } })).toBe('Updating · checks failed');
    expect(mergedPrStatusLine({ status: 'source_gone' }, { number: 142, state: 'merged', kind: 'reattach' })).toBe('Reattached · deploying');
    expect(mergedPrStatusLine({ status: 'source_gone' }, { number: 142, state: 'open', kind: 'reattach' }, { status: 'done', number: 142 })).toBe('Reattached · deploying');
    expect(mergedPrStatusLine({ status: 'up_to_date' }, { number: 142, state: 'merged', kind: 'reattach' })).toBe('');
    expect(mergedPrStatusLine({ status: 'update_available' }, { number: 9, state: 'merged', kind: 'update' })).toBe('Updated · deploying');
  });

  it('uses blue dots for open reattach and update PRs, and green dots after merge', () => {
    const gone = { id: 'alpha', folder: 'alpha', status: 'source_gone' };
    const stale = { id: 'beta', folder: 'beta', status: 'update_available' };
    const reattachOpen = { number: 142, state: 'open', kind: 'reattach', skillIds: ['alpha'] };
    const updateOpen = { number: 9, state: 'open', kind: 'update', skillIds: ['beta'] };
    const reattachMerged = { number: 142, state: 'merged', kind: 'reattach', skillIds: ['alpha'] };
    const updateMerged = { number: 9, state: 'merged', kind: 'update', skillIds: ['beta'] };
    expect(skillStatusDotClass(gone, [reattachOpen])).toBe('dot-update');
    expect(skillStatusDotClass(stale, [updateOpen])).toBe('dot-update');
    expect(skillStatusDotClass(gone, [{ ...reattachOpen, checks: { failed: 1, pending: 0, passed: 0, requiredPassed: false } }])).toBe('dot-gone');
    expect(skillStatusDotClass(stale, [{ ...updateOpen, checks: { failed: 0, pending: 1, passed: 0, requiredPassed: false } }])).toBe('dot-update');
    expect(skillStatusDotClass(gone, [reattachMerged])).toBe('dot-ok');
    expect(skillStatusDotClass(stale, [updateMerged])).toBe('dot-ok');
    expect(skillStatusDotClass(gone, [{ ...reattachOpen, state: 'open' }], { status: 'done', number: 142 })).toBe('dot-ok');
    expect(skillStatusDotClass(gone)).toBe('dot-gone');
    expect(skillStatusDotClass(stale)).toBe('dot-update');
    expect(skillStatusDotClass({ status: 'up_to_date' })).toBe('dot-ok');
    expect(skillRowPrSubtitle(gone, [reattachOpen])).toBe('Reattaching · checks running');
    expect(skillRowPrSubtitle(gone, [{ ...reattachOpen, checks: { failed: 0, pending: 0, passed: 1, requiredPassed: true } }])).toBe('Reattaching · checks passed');
    expect(skillRowPrSubtitle(gone, [{ ...reattachOpen, checks: { failed: 1, pending: 0, passed: 0, requiredPassed: false } }])).toBe('Reattaching · checks failed');
    expect(skillRowPrSubtitle(stale, [updateOpen])).toBe('Updating · checks running');
    expect(skillRowPrSubtitle(gone, [reattachMerged])).toBe('Reattached · deploying');
    expect(skillRowPrSubtitle(stale, [updateMerged])).toBe('Updated · deploying');
    expect(skillRowPrSubtitle(gone)).toBe('');
    expect(skillRowShowsGoneReason(gone)).toBe(true);
    expect(skillRowShowsGoneReason(gone, [reattachOpen])).toBe(false);
    expect(skillRowShowsGoneReason(gone, [reattachMerged])).toBe(false);
    expect(skillRowPrSubtitle(gone, [reattachOpen])).not.toContain('Pending PR');
    expect(skillRowPrSubtitle(gone, [reattachOpen])).not.toContain('Removed upstream');
  });

  it('paints merged deploying dots green in the row and the panel', () => {
    const css = readFileSync(resolve('ui/v2/app.css'), 'utf8');
    const html = `<!doctype html><html><head><style>${css}</style></head><body>
      <div class="skill-row has-pending-pr"><div class="cell-name"><div class="cell-name-line"><span class="status-dot dot-ok" id="row-dot"></span></div></div></div>
      <div class="p-status-row"><span class="p-status-left"><span class="status-dot dot-ok" id="panel-dot"></span>Reattached · deploying</span></div>
    </body></html>`;
    const dom = new JSDOM(html);
    const rowDot = dom.window.document.getElementById('row-dot');
    const panelDot = dom.window.document.getElementById('panel-dot');
    expect(rowDot?.className).toBe('status-dot dot-ok');
    expect(panelDot?.className).toBe('status-dot dot-ok');
    expect(dom.window.getComputedStyle(rowDot!).backgroundColor).toBe('rgb(63, 102, 86)');
    expect(dom.window.getComputedStyle(panelDot!).backgroundColor).toBe('rgb(63, 102, 86)');
  });

  it('prefixes failed check summaries with the skill id', () => {
    expect(formatFailedCheckSummary('SKILL.md frontmatter missing required field: description (skills/ce-brainstorm/SKILL.md)')).toBe('ce-brainstorm: SKILL.md frontmatter missing required field: description');
    expect(formatFailedCheckSummary('catalog check failed', { skillId: 'alpha', pr: { skillIds: ['alpha'] } })).toBe('alpha: catalog check failed');
    expect(formatFailedCheckSummary('alpha: already prefixed', { skillId: 'alpha' })).toBe('alpha: already prefixed');
  });
});

describe('PR tracking labels', () => {
  it('formats check duration, pending row labels, and the auto-reattach note', () => {
    expect(formatCheckDuration(24)).toBe('24s');
    expect(formatCheckDuration(90)).toBe('1m 30s');
    expect(formatCheckDuration(null)).toBe('');
    expect(pendingPrRowLabel({ number: 12 })).toBe('Pending PR #12');
    expect(pendingPrRowLabel(openPr({ checks: { failed: 0, pending: 2, passed: 0, requiredPassed: false } }))).toBe('Pending PR #12 · checks running');
    expect(pendingPrRowLabel(openPr())).toBe('Pending PR #12 · checks passed');
    expect(pendingPrRowLabel(openPr({ checks: { failed: 1, pending: 0, passed: 0, requiredPassed: false } }))).toBe('Pending PR #12 · checks failed');
    expect(autoReattachedNote({ source: { autoReattachedReason: 'moved_in_repo' } })).toBe('Reattached automatically, moved in repo');
    expect(autoReattachedNote({ source: { autoReattachedAt: '2026-12-21T03:00:00.000Z' } })).toBe(AUTO_REATTACH_NOTE);
    expect(autoReattachedNote({ source: { repo: 'o/r' } })).toBe('');
    expect(AUTO_REATTACH_NOTE).not.toMatch(/—/);
  });

  it('keeps source-gone, reattach, and PR tracking copy free of em dashes and warning colors', () => {
    const files = ['ui/v2/app.js', 'ui/v2/app.css', 'ui/v2/bulk.js', 'ui/v2/reattach.js', 'ui/v2/pr.js', 'ui/v2/index.html'];
    for (const file of files) {
      const text = readFileSync(resolve(file), 'utf8');
      expect(text, file).not.toContain('—');
    }
    const appJs = readFileSync(resolve('ui/v2/app.js'), 'utf8');
    const css = readFileSync(resolve('ui/v2/app.css'), 'utf8');
    const html = readFileSync(resolve('ui/v2/index.html'), 'utf8');
    expect(html).toContain('id="reattach-all-btn"');
    expect(html).toContain('id="bulk-reattach"');
    expect(html).not.toContain('id="open-prs-bar"');
    expect(appJs).not.toContain('open-prs-bar');
    expect(appJs).not.toContain('Open 1 reattach PR');
    expect(appJs).toContain('bulkReattachSubmitLabel');
    expect(appJs).toContain("'Pending PR'");
    expect(appJs).toContain("'Merge'");
    expect(appJs).not.toContain('Squash and merge');
    expect(appJs).toContain('Fix on GitHub');
    expect(appJs).toContain('openPrStatusLine');
    expect(appJs).toContain('mergedPrStatusLine');
    expect(appJs).toContain('skillStatusDotClass');
    expect(appJs).toContain('skillRowPrSubtitle');
    expect(appJs).toContain('skillRowShowsGoneReason');
    expect(appJs).toContain("mergedLine ? 'dot-ok'");
    expect(readFileSync(resolve('ui/v2/pr.js'), 'utf8')).toContain('Reattaching · checks');
    expect(readFileSync(resolve('ui/v2/pr.js'), 'utf8')).toContain('Updating · checks');
    expect(readFileSync(resolve('ui/v2/pr.js'), 'utf8')).toContain('Reattached · deploying');
    expect(appJs).toContain("document.createTextNode(' merged')");
    expect(appJs).toContain('bulk-reattach-list');
    expect(appJs).toContain('From ${sharedRepo}');
    expect(appJs).not.toContain('popover-reattach-move');
    expect(appJs).toContain("EventSource('/api/github/prs/events')");
    expect(appJs).toContain('/api/github/prs');
    expect(readFileSync(resolve('ui/v2/pr.js'), 'utf8')).toContain('Pending PR #');
    expect(appJs).toContain('autoReattachedNote(skill)');
    expect(readFileSync(resolve('ui/v2/reattach.js'), 'utf8')).toContain('Reattached automatically, moved in repo');
    expect(readFileSync(resolve('ui/v2/pr.js'), 'utf8')).toContain('Reattached automatically, moved in repo');
    expect(readFileSync(resolve('ui/v2/bulk.js'), 'utf8')).toContain('Open 1 PR for 1 skill');
    expect(css).toContain('.pending-pr-badge');
    expect(css).toContain('.skill-row .cell-name-line > .status-dot.dot-ok');
    expect(css).toContain('.p-status-row .p-status-left > .status-dot.dot-ok');
    expect(css).toContain('background-color: #3F6656');
    expect(css).toContain('.bulk-reattach-list');
    expect(css).toContain('.bulk-reattach-foot');
    expect(css).toContain('border-top: 1px solid #D3D6E0');
    expect(appJs).toContain('bulk-reattach-foot');
    expect(readFileSync(resolve('ui/v2/bulk.js'), 'utf8')).toContain('to their new sources');
    expect(readFileSync(resolve('ui/v2/bulk.js'), 'utf8')).toContain('to its new source');
    expect(css).toContain('max-height: 320px');
    expect(css).toContain('.pr-check-dot.is-fail { background: #AE6A50; }');
    expect(css).toContain('.pr-check-row:hover .pr-check-logs');
    expect(css).toContain('.pr-check-row.is-fail .pr-check-logs { opacity: 1; }');
    expect(css).toContain('.bulk-reattach-error { margin-top: 8px; font-size: 12px; color: #6E7180; }');
    expect(css).toContain('.auto-reattach-note');
    expect(css).toContain('color: #6E7180');
    expect(css).not.toContain('.open-prs-bar');
    expect(appJs).not.toMatch(/style="/);
    expect(html).not.toMatch(/\sstyle="/);
    expect(html).not.toMatch(/\son[a-z]+=/i);
  });
});
