import { renderSkillMarkdown } from './markdown.js';
import { mountAddView } from './add.js';
import { hasDiffStats, recentCommitSubjects, whyCareHeadline } from './whycare.js';
import { confirmMatchesSkillId, removeExplainText, removePrBody, removeSkillId } from './remove.js';
import { autoReattachedNote, candidateQuietLine, focusPickedReattachRadio, gonePanelNote, goneReasonLabel, goneStatusText, isReattachRadioMoveKey, isReattachRadioPickKey, nextReattachRadioIndex, REATTACH_RADIO_GROUP_LABEL, reattachExplainText, reattachPrBody, reattachRadioChecked, reattachRadioTabIndex, visibleReattachCandidates } from './reattach.js';
import { actionableUpdates, bulkFailureState, bulkReattachExplain, bulkReattachRepoGroups, bulkReattachRows, bulkReattachSharedRepo, bulkReattachSubmitLabel, bulkUpdateExplain, combinedDiffSummary, combinedDiffSummaryText, guardSkill, highMatchReattachSkills, optedInBulkReattachItems, runBulkReattach, runBulkUpdate } from './bulk.js';
import { applyPrList, canMergePr, checkRunLabel, formatCheckDuration, formatFailedCheckSummary, mergedPrStatusLine, openPrForSkill, openPrStatusLine, PR_POLL_MS, prLooksMerged, prStateLabel, skillHasOpenPr, skillRowPrSubtitle, skillStatusDotClass, trackedPrForSkill } from './pr.js';

const STATUS_ORDER = ['update_available', 'source_gone', 'up_to_date', 'local_only'];
const STATUS_LABEL = {
  update_available: 'Update available',
  source_gone: 'Source gone',
  up_to_date: 'Up to date',
  local_only: 'Standalone',
  needs_attention: 'Needs attention',
  open_prs: 'Pending PR',
};
const DOT = {
  update_available: 'dot-update',
  source_gone: 'dot-gone',
  up_to_date: 'dot-ok',
  local_only: 'dot-local',
  needs_attention: 'dot-update',
};

const $ = (id) => document.getElementById(id);
const el = (tag, text, className) => {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
};

const state = {
  data: null,
  scans: null,
  usage: null,
  write: null,
  query: '',
  statusFilter: 'needs_attention',
  categoryFilter: '',
  sortKey: 'status',
  descending: false,
  selected: new Set(),
  openId: '',
  focusId: '',
  detail: null,
  fileView: null,
  catEdit: null,
  remove: null,
  reattach: null,
  reattachById: {},
  reattachTarget: {},
  reattachRadioFocus: false,
  addMounted: false,
  bulkBusy: false,
  prs: [],
  prWatch: null,
  merge: null,
};

async function api(path, body) {
  const response = await fetch(path, body === undefined ? undefined : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  let data = null;
  try { data = await response.json(); } catch { /* keep null */ }
  if (!response.ok) throw new Error(data?.message || `Request failed (${response.status})`);
  return data;
}

function toast(message, href, label) {
  const box = $('toast');
  box.replaceChildren(el('span', '', 'toast-dot'), el('span', message));
  if (href) {
    const link = el('a', label || 'Open');
    link.href = href; link.target = '_blank'; link.rel = 'noopener noreferrer';
    box.append(link);
  }
  box.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { box.hidden = true; }, 6000);
}

function formatChecked(iso) {
  if (!iso) return 'Checked time unavailable';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return 'Checked time unavailable';
  const time = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Oslo', hour: '2-digit', minute: '2-digit', hour12: false }).format(date);
  return `Checked ${time} Oslo`;
}

function formatBytes(size) {
  if (typeof size !== 'number') return '';
  if (size < 1024) return `${size} B`;
  if (size < 1048576) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / 1048576).toFixed(1)} MB`;
}

function hasLoadData() {
  return (state.data?.skills || []).some((skill) => skill.loads30d > 0);
}

function loadsLabel(skill) {
  if (!state.data?.usage?.hasData || !skill.loads30d) return '--';
  return String(skill.loads30d);
}

function matchesStatus(skill) {
  const shown = guardSkill(skill);
  if (state.statusFilter === 'all') return true;
  if (state.statusFilter === 'needs_attention') return shown.status === 'update_available' || shown.status === 'source_gone';
  if (state.statusFilter === 'open_prs') return skillHasOpenPr(skill, state.prs);
  return shown.status === state.statusFilter;
}

function visibleSkills() {
  const query = state.query.trim().toLowerCase();
  const skills = (state.data?.skills || []).filter((skill) => {
    if (!matchesStatus(skill)) return false;
    if (state.categoryFilter && skill.category !== state.categoryFilter) return false;
    if (!query) return true;
    return [skill.name, skill.description, skill.category, ...(skill.tags || [])].join(' ').toLowerCase().includes(query);
  });
  const dir = state.descending ? -1 : 1;
  skills.sort((a, b) => {
    let cmp = 0;
    if (state.sortKey === 'status') cmp = STATUS_ORDER.indexOf(a.status) - STATUS_ORDER.indexOf(b.status);
    else if (state.sortKey === 'loads') cmp = (a.loads30d || 0) - (b.loads30d || 0);
    else if (state.sortKey === 'category') cmp = a.category.localeCompare(b.category);
    else cmp = a.name.localeCompare(b.name);
    return cmp * dir || a.name.localeCompare(b.name);
  });
  return skills;
}

function counts() {
  const skills = state.data?.skills || [];
  const by = { update_available: 0, source_gone: 0, up_to_date: 0, local_only: 0, total: skills.length, needs_attention: 0, open_prs: 0 };
  for (const skill of skills) {
    const status = guardSkill(skill).status;
    by[status] += 1;
    if (status === 'update_available' || status === 'source_gone') by.needs_attention += 1;
    if (skillHasOpenPr(skill, state.prs)) by.open_prs += 1;
  }
  return by;
}

function candidatesByFolder() {
  const map = {};
  for (const skill of state.data?.skills || []) {
    const cached = state.reattachById[skill.folder];
    if (cached?.status === 'ready') map[skill.folder] = cached.candidates || [];
  }
  return map;
}

function highMatchSkills() {
  return highMatchReattachSkills(state.data?.skills || [], { prs: state.prs, candidatesById: candidatesByFolder() });
}

function selectedReattachRows() {
  return bulkReattachRows(selectedSkills(), { mode: 'selected', prs: state.prs, candidatesById: candidatesByFolder() });
}

function closePopovers() {
  $('filter-popover').hidden = true;
  $('filter-btn').classList.remove('is-open');
  $('filter-btn').setAttribute('aria-expanded', 'false');
  $('update-all-popover').hidden = true;
  $('reattach-all-popover').hidden = true;
  $('confirm-overlay').hidden = true;
  state.catEdit = null;
}

function setHash(hash) {
  if (location.hash !== hash) history.replaceState(null, '', hash);
}

function routeFromHash() {
  const hash = location.hash || '#skills';
  if (hash === '#add') return { view: 'add' };
  const skill = /^#skill\/([a-z0-9]+(?:-[a-z0-9]+)*)$/.exec(hash);
  if (skill) return { view: 'skills', skill: skill[1] };
  return { view: 'skills' };
}

function renderChrome() {
  const route = routeFromHash();
  const add = route.view === 'add';
  $('nav-add').toggleAttribute('aria-current', add);
  if (add) $('nav-add').setAttribute('aria-current', 'page'); else $('nav-add').removeAttribute('aria-current');
  if (!add) $('nav-skills').setAttribute('aria-current', 'page'); else $('nav-skills').removeAttribute('aria-current');
  $('topbar-center').hidden = add;
  $('view-skills').hidden = add;
  $('view-add').hidden = !add;
  $('detail-panel').hidden = add || !state.openId;
  $('workspace').classList.toggle('has-panel', !add && !!state.openId);
  if (add && !state.addMounted) {
    state.addApi = mountAddView($('view-add'));
    state.addMounted = true;
  }
  const updates = counts().update_available;
  $('update-all-anchor').hidden = add || updates < 1;
  $('update-all-btn').textContent = `${updates} update${updates === 1 ? '' : 's'} · Update all`;
  const highMatches = highMatchSkills().length;
  $('reattach-all-anchor').hidden = add || highMatches < 1;
  $('reattach-all-btn').textContent = `${highMatches} high match${highMatches === 1 ? '' : 'es'} · Reattach all`;
  $('refresh-btn').title = `${formatChecked(state.data?.generatedAt)} · Click to refresh`;
}

function token(label, onRemove, dot) {
  const wrap = el('span', '', 'filter-token');
  if (dot) wrap.append(el('span', '', `status-dot ${dot}`));
  wrap.append(document.createTextNode(label));
  const btn = el('button', '×');
  btn.type = 'button';
  btn.setAttribute('aria-label', `Remove ${label} filter`);
  btn.addEventListener('click', onRemove);
  wrap.append(btn);
  return wrap;
}

function renderTokens() {
  const box = $('filter-tokens');
  box.replaceChildren();
  const c = counts();
  if (state.statusFilter !== 'all') {
    const n = state.statusFilter === 'needs_attention' ? c.needs_attention : c[state.statusFilter];
    const label = state.statusFilter === 'needs_attention' ? `Needs attention · ${n}` : (state.statusFilter === 'open_prs' ? `Pending PR · ${n}` : STATUS_LABEL[state.statusFilter]);
    box.append(token(label, () => { state.statusFilter = 'all'; render(); }, DOT[state.statusFilter]));
  }
  if (state.categoryFilter) box.append(token(state.categoryFilter, () => { state.categoryFilter = ''; render(); }));
}

function renderFilterPopover() {
  const pop = $('filter-popover');
  pop.replaceChildren();
  const c = counts();
  const status = el('div', '', 'fp-section');
  status.append(el('p', 'Status', 'fp-label'));
  const list = el('div', '', 'fp-list');
  const options = [
    ['needs_attention', 'Needs attention', c.needs_attention, 'dot-update'],
    ['all', 'All skills', c.total, ''],
    ['update_available', 'Update available', c.update_available, 'dot-update'],
    ['source_gone', 'Source gone', c.source_gone, 'dot-gone'],
    ['up_to_date', 'Up to date', c.up_to_date, 'dot-ok'],
    ['local_only', 'Standalone', c.local_only, 'dot-local'],
    ['open_prs', 'Pending PR', c.open_prs, ''],
  ];
  for (const [key, label, count, dot] of options) {
    const btn = el('button', '', `fp-opt${state.statusFilter === key ? ' is-selected' : ''}`);
    btn.type = 'button';
    const left = el('span', '', 'fp-opt-left');
    if (dot) left.append(el('span', '', `status-dot ${dot}`));
    left.append(document.createTextNode(label));
    btn.append(left, el('span', String(count), 'fp-count'));
    btn.addEventListener('click', () => { state.statusFilter = key; render(); });
    list.append(btn);
  }
  status.append(list);
  const cats = el('div', '', 'fp-section');
  cats.append(el('p', 'Category', 'fp-label'));
  const chips = el('div', '', 'fp-cats');
  const all = el('button', 'All', `fp-cat-chip${!state.categoryFilter ? ' is-selected' : ''}`);
  all.type = 'button';
  all.addEventListener('click', () => { state.categoryFilter = ''; render(); });
  chips.append(all);
  const catCounts = {};
  for (const skill of state.data?.skills || []) catCounts[skill.category] = (catCounts[skill.category] || 0) + 1;
  for (const cat of state.data?.categories || Object.keys(catCounts)) {
    const chip = el('button', cat, `fp-cat-chip${state.categoryFilter === cat ? ' is-selected' : ''}`);
    chip.type = 'button';
    chip.addEventListener('click', () => { state.categoryFilter = cat; render(); });
    chips.append(chip);
  }
  cats.append(chips);
  const foot = el('div', '', 'fp-foot');
  const reset = el('button', 'Reset filters', 'reset-filters');
  reset.type = 'button';
  reset.addEventListener('click', () => { state.statusFilter = 'all'; state.categoryFilter = ''; render(); });
  foot.append(reset, el('span', `Showing ${visibleSkills().length} of ${c.total}`, 'fp-count'));
  pop.append(status, cats, foot);
}

function sortHeader(label, key) {
  const span = el('span', '', `sort-hdr${state.sortKey === key ? ' is-sorted' : ''}`);
  span.append(document.createTextNode(label), el('span', state.sortKey === key && state.descending ? '▴' : '▾', 'sort-caret'));
  span.addEventListener('click', (event) => {
    event.stopPropagation();
    if (state.sortKey === key) state.descending = !state.descending;
    else { state.sortKey = key; state.descending = key === 'loads'; }
    renderList();
  });
  return span;
}

function renderHead() {
  const head = $('grid-head');
  head.replaceChildren();
  const grid = $('skills-grid');
  grid.classList.toggle('with-select', state.selected.size > 0);
  const check = el('div', '', 'cell-check');
  check.setAttribute('role', 'columnheader');
  const box = document.createElement('input');
  box.type = 'checkbox';
  box.setAttribute('aria-label', 'Select all');
  const vis = visibleSkills();
  const showLoads = hasLoadData();
  grid.classList.toggle('no-loads', !showLoads);
  if (!showLoads && state.sortKey === 'loads') state.sortKey = 'status';
  box.checked = vis.length > 0 && vis.every((skill) => state.selected.has(skill.id));
  box.addEventListener('change', () => {
    if (box.checked) for (const skill of vis) state.selected.add(skill.id);
    else state.selected.clear();
    render();
  });
  check.append(box);
  head.append(check);
  const name = el('div', '', 'col-name'); name.setAttribute('role', 'columnheader'); name.append(sortHeader('Name', 'name'));
  const desc = el('div', '', 'col-desc'); desc.setAttribute('role', 'columnheader'); desc.textContent = 'Description';
  const cat = el('div', '', 'col-cat'); cat.setAttribute('role', 'columnheader'); cat.append(sortHeader('Category', 'category'));
  head.append(name, desc, cat);
  if (showLoads) {
    const loads = el('div', '', 'col-loads'); loads.setAttribute('role', 'columnheader'); loads.append(sortHeader('30d loads', 'loads'));
    head.append(loads);
  }
}

function categoryCell(skill) {
  const cell = el('div', '', 'cell-cat');
  cell.setAttribute('role', 'cell');
  const edit = state.catEdit;
  if (edit && edit.id === skill.id && edit.where === 'table') {
    renderCombo(cell, skill, edit);
    return cell;
  }
  if (edit && edit.id === skill.id && edit.status === 'saving') {
    cell.append(el('span', 'Opening PR…', 'cat-saving'));
    return cell;
  }
  if (edit && edit.id === skill.id && edit.status === 'error') {
    const err = el('span', '', 'cat-error');
    err.append(document.createTextNode('PR failed · '));
    const retry = el('button', 'Retry'); retry.type = 'button';
    retry.addEventListener('click', (event) => { event.stopPropagation(); saveCategory(skill, edit.next, edit.create); });
    err.append(retry);
    cell.append(err);
    return cell;
  }
  const btn = el('span', skill.category, 'cat-editable');
  btn.title = 'Click to change category';
  btn.addEventListener('click', (event) => {
    event.stopPropagation();
    state.catEdit = { id: skill.id, where: 'table', value: skill.category, highlight: 0 };
    renderList();
    cell.querySelector('input')?.focus();
  });
  cell.append(btn);
  return cell;
}

function validSlug(value) {
  return /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value) && value.length <= 40;
}

function renderCombo(host, skill, edit) {
  const input = document.createElement('input');
  input.className = 'cat-combo-input';
  input.value = edit.value;
  input.setAttribute('aria-label', `Edit category for ${skill.name}`);
  const menu = el('div', '', 'cat-combo-menu');
  menu.setAttribute('role', 'listbox');
  const cats = state.data?.categories || [];
  const q = edit.value.trim().toLowerCase();
  const shown = cats.filter((cat) => !q || cat.includes(q));
  const create = q && validSlug(q) && !cats.includes(q);
  const options = [...shown.map((cat) => ({ cat, create: false })), ...(create ? [{ cat: q, create: true }] : [])];
  options.forEach((opt, index) => {
    const row = el('button', '', `cat-combo-opt${index === edit.highlight ? ' is-highlighted' : ''}${opt.create ? ' is-create' : ''}`);
    row.type = 'button';
    row.append(el('span', opt.create ? `+ Create "${opt.cat}"` : opt.cat), el('span', opt.create ? 'Enter' : opt.cat === skill.category ? 'current' : ''));
    row.addEventListener('mousedown', (event) => { event.preventDefault(); chooseCategory(skill, opt.cat, opt.create); });
    menu.append(row);
  });
  input.addEventListener('input', () => { state.catEdit.value = input.value; state.catEdit.highlight = 0; render(); restoreComboFocus(); });
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') { event.preventDefault(); state.catEdit = null; render(); }
    if (event.key === 'ArrowDown') { event.preventDefault(); state.catEdit.highlight = Math.min(options.length - 1, edit.highlight + 1); render(); restoreComboFocus(); }
    if (event.key === 'ArrowUp') { event.preventDefault(); state.catEdit.highlight = Math.max(0, edit.highlight - 1); render(); restoreComboFocus(); }
    if (event.key === 'Enter') {
      event.preventDefault();
      const opt = options[edit.highlight] || options[0];
      if (opt) chooseCategory(skill, opt.cat, opt.create);
    }
  });
  input.addEventListener('blur', () => { setTimeout(() => { if (state.catEdit?.id === skill.id && state.catEdit.status !== 'saving') { state.catEdit = null; render(); } }, 120); });
  host.append(input, menu);
}

function restoreComboFocus() {
  const input = document.querySelector('.cat-combo-input');
  if (input) { input.focus(); input.setSelectionRange(input.value.length, input.value.length); }
}

function chooseCategory(skill, category, create) {
  if (!category || category === skill.category) { state.catEdit = null; render(); return; }
  saveCategory(skill, category, create);
}

async function saveCategory(skill, category, create) {
  const bulk = !!state.catEdit?.bulk;
  const targets = bulk ? selectedSkills() : [skill];
  state.catEdit = { id: skill.id, where: state.catEdit?.where || 'table', status: 'saving', next: category, create, bulk };
  render();
  try {
    let last = null;
    for (const target of targets) {
      const body = { id: target.folder, category };
      if (create) body.createCategory = true;
      last = await api('/api/github/edit/pr', body);
      target.category = category;
    }
    if (create && state.data && !state.data.categories.includes(category)) state.data.categories.push(category);
    state.catEdit = null;
    if (last) toast(`PR #${last.number} opened`, last.url, `PR #${last.number}`);
    render();
  } catch {
    state.catEdit = { id: skill.id, where: 'table', status: 'error', next: category, create, bulk };
    render();
  }
}

function renderList() {
  renderHead();
  const rows = $('skill-rows');
  rows.replaceChildren();
  const vis = visibleSkills();
  const showLoads = hasLoadData();
  if (!vis.length) {
    rows.append(el('div', state.data ? 'No skills match these filters.' : 'Loading skills...', 'empty-row'));
  }
  let lastStatus = '';
  for (const skill of vis) {
    if (state.sortKey === 'status' && lastStatus && lastStatus !== skill.status) {
      rows.append(el('div', '', 'status-run-gap'));
    }
    lastStatus = skill.status;
    const shown = guardSkill(skill);
    const rowStatus = shown.status;
    const tracked = trackedPrForSkill(skill, state.prs);
    const mergedLine = mergedPrStatusLine(shown, tracked, state.merge);
    const prSubtitle = skillRowPrSubtitle(shown, state.prs, state.merge);
    const rowDot = skillStatusDotClass(shown, state.prs, state.merge) || DOT[rowStatus];
    const row = el('div', '', `skill-row${state.openId === skill.id ? ' is-selected' : ''}${state.focusId === skill.id ? ' is-focused' : ''}${rowStatus === 'update_available' ? ' is-updatable' : ''}`);
    row.setAttribute('role', 'row');
    row.tabIndex = 0;
    row.dataset.id = skill.id;
    const check = el('div', '', 'cell-check');
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.checked = state.selected.has(skill.id);
    box.setAttribute('aria-label', `Select ${skill.name}`);
    box.addEventListener('click', (event) => event.stopPropagation());
    box.addEventListener('change', () => {
      if (box.checked) state.selected.add(skill.id); else state.selected.delete(skill.id);
      render();
    });
    check.append(box);
    row.append(check);
    const name = el('div', '', 'cell-name');
    const nameLine = el('div', '', 'cell-name-line');
    nameLine.append(el('span', '', `status-dot ${rowDot}`), el('span', skill.name, 'name-text'));
    if (skill.daysBehind != null) nameLine.append(el('span', `${skill.daysBehind}d`, 'behind-meta'));
    name.append(nameLine);
    if (mergedLine) {
      name.append(el('span', prSubtitle, 'pending-pr-badge'));
      row.classList.add('has-pending-pr');
    } else {
      if (skill.status === 'source_gone') {
        name.append(el('span', goneReasonLabel(skill.staleness?.goneReason), 'gone-reason-badge'));
        row.classList.add('has-gone-reason');
      }
      if (prSubtitle) {
        name.append(el('span', prSubtitle, 'pending-pr-badge'));
        row.classList.add('has-pending-pr');
      }
    }
    const desc = el('div', skill.description, 'cell-desc');
    desc.title = skill.description;
    row.append(name, desc, categoryCell(skill));
    if (showLoads) {
      const loads = el('div', loadsLabel(skill), `cell-loads${loadsLabel(skill) === '--' ? ' loads-empty' : ''}`);
      row.append(loads);
    }
    row.addEventListener('click', () => openSkill(skill.id));
    row.addEventListener('focus', () => { state.focusId = skill.id; });
    rows.append(row);
  }
  renderFooter(vis.length);
  renderBulk();
}

function renderFooter(shown) {
  const foot = $('list-footer');
  foot.replaceChildren();
  const total = counts().total;
  const left = el('span');
  if (state.statusFilter === 'needs_attention' && !state.categoryFilter && !state.query) {
    left.append(document.createTextNode(`Showing ${shown} skills needing attention · `));
    const all = el('button', `Show all ${total} skills`, 'footer-link');
    all.type = 'button';
    all.addEventListener('click', () => { state.statusFilter = 'all'; render(); });
    left.append(all);
  } else if (state.statusFilter !== 'all' || state.categoryFilter || state.query) {
    left.append(document.createTextNode(`Showing ${shown} matching skills · `));
    const clear = el('button', 'Clear filters', 'footer-link');
    clear.type = 'button';
    clear.addEventListener('click', () => { state.statusFilter = 'all'; state.categoryFilter = ''; state.query = ''; $('skill-search').value = ''; render(); });
    left.append(clear);
  } else {
    left.textContent = `Showing all ${total} skills`;
  }
  foot.append(left);
}

function selectedSkills() {
  return (state.data?.skills || []).filter((skill) => state.selected.has(skill.id));
}

function renderBulk() {
  const bar = $('bulk-bar');
  const picked = selectedSkills();
  bar.hidden = picked.length === 0;
  if (!picked.length) return;
  $('bulk-count').textContent = `${picked.length} selected`;
  $('bulk-names').textContent = picked.map((skill) => skill.name).slice(0, 4).join(', ') + (picked.length > 4 ? ', ...' : '');
  const stale = actionableUpdates(picked);
  const gone = picked.filter((skill) => skill.status === 'source_gone');
  $('bulk-update').hidden = stale.length === 0;
  $('bulk-update').textContent = `Update selected (${stale.length})`;
  const reattachRows = selectedReattachRows();
  $('bulk-reattach').hidden = reattachRows.length === 0;
  $('bulk-reattach').textContent = 'Reattach selected';
  $('bulk-keep').hidden = gone.length === 0;
}

function renderDiff(diff) {
  const box = el('div', '', 'diff-box');
  box.setAttribute('role', 'region');
  box.setAttribute('aria-label', 'Unified diff of SKILL.md');
  const lines = String(diff || '').split('\n');
  let oldLn = 0;
  let newLn = 0;
  for (const line of lines) {
    if (line.startsWith('@@')) {
      const match = /@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(line);
      if (match) { oldLn = Number(match[1]); newLn = Number(match[2]); }
      box.append(el('div', line, 'diff-hunk'));
      continue;
    }
    if (line.startsWith('+++') || line.startsWith('---') || line.startsWith('diff ') || line.startsWith('index ')) continue;
    const row = el('div', '', 'diff-line');
    let sig = ' ';
    let text = line;
    let cls = '';
    if (line.startsWith('+')) { sig = '+'; text = line.slice(1); cls = ' is-add'; row.className += cls; }
    else if (line.startsWith('-')) { sig = '-'; text = line.slice(1); cls = ' is-del'; row.className += cls; }
    const ln = sig === '-' ? oldLn : newLn;
    row.append(el('span', String(ln || ''), 'diff-ln'), el('span', sig, 'diff-sig'), el('span', text));
    box.append(row);
    if (sig !== '+') oldLn += 1;
    if (sig !== '-') newLn += 1;
  }
  return box;
}

function scanText(skill) {
  const scan = state.scans?.skills?.[skill.id];
  if (!scan) return 'Scan status unavailable';
  if (scan.localOnly || scan.updateStatus === 'local_only') return 'Standalone';
  if (scan.updateStatus === 'not_scanned') return 'No successful scan';
  if (scan.updateStatus === 'error') return scan.lastCheckError || 'Scan error';
  if (scan.updateStatus === 'source_gone') return 'Source gone';
  if (scan.updateStatus === 'update_available') return 'Needs update';
  return 'Clean (SkillSpector)';
}

async function openSkill(id) {
  state.openId = id;
  state.fileView = null;
  state.remove = null;
  if (!state.reattach || state.reattach.id !== id) state.reattach = null;
  setHash(`#skill/${id}`);
  renderChrome();
  renderList();
  const panel = $('detail-panel');
  panel.hidden = false;
  panel.replaceChildren(el('div', 'Loading skill...', 'panel-scroll'));
  try {
    const [detail] = await Promise.all([
      api(`/api/skills/${encodeURIComponent(id)}`),
      state.usage ? Promise.resolve(state.usage) : api('/api/usage?days=30').then((data) => { state.usage = data; return data; }),
      state.scans ? Promise.resolve(state.scans) : api('/api/scans').then((data) => { state.scans = data; return data; }).catch(() => null),
    ]);
    if (state.openId !== id) return;
    state.detail = detail;
    renderPanel();
  } catch {
    if (state.openId === id) panel.replaceChildren(el('div', 'Could not load this skill.', 'panel-scroll'));
  }
}

function closePanel() {
  state.openId = '';
  state.detail = null;
  state.fileView = null;
  state.remove = null;
  state.reattach = null;
  $('detail-panel').hidden = true;
  $('workspace').classList.remove('has-panel');
  if (location.hash.startsWith('#skill/')) setHash('#skills');
  renderList();
}

function knownCandidates(skill) {
  const cached = state.reattachById[skill.folder];
  const list = cached?.status === 'ready' ? (cached.candidates || []) : (skill.staleness?.reattachCandidates || []);
  return visibleReattachCandidates(list, skill.source?.repo, skill.staleness?.suggestedRepo);
}

function candidateKey(candidate) {
  return `${candidate?.repo || ''}\0${candidate?.path || ''}\0${candidate?.ref || ''}`;
}

function selectedReattachCandidate(skill, candidates = knownCandidates(skill)) {
  const list = Array.isArray(candidates) ? candidates.filter(Boolean) : [];
  if (!list.length) return null;
  const key = state.reattachTarget[skill.folder];
  return list.find((item) => candidateKey(item) === key) || list[0];
}

function whyCareGoneText(skill) {
  return gonePanelNote(skill, knownCandidates(skill));
}

function appendWhyCareSummary(care, skill) {
  const commits = skill.staleness?.commits || [];
  if (!commits.length) {
    const waiting = skill.staleness?.diffPending
      ? 'Diff stats are waiting for the next staleness refresh.'
      : 'An upstream update is available. A plain-language summary has not been generated yet. Open the commits and diff to review the change.';
    care.append(el('p', waiting, 'why-care-text'));
    return;
  }
  let headline = whyCareHeadline(commits);
  if (hasDiffStats(skill.staleness)) {
    const files = skill.staleness.filesChanged ?? 0;
    const add = skill.staleness.additions ?? 0;
    const del = skill.staleness.deletions ?? 0;
    headline = `${headline}, ${files} file${files === 1 ? '' : 's'} (+${add} / -${del} lines)`;
  }
  care.append(el('p', headline, 'why-care-text'));
  const subjects = recentCommitSubjects(commits);
  if (subjects.length) {
    const list = el('ul', '', 'why-care-subjects');
    for (const subject of subjects) list.append(el('li', subject));
    care.append(list);
  }
}

function renderPanel() {
  const skill = guardSkill((state.data?.skills || []).find((item) => item.id === state.openId));
  const detail = state.detail;
  const panel = $('detail-panel');
  if (!skill || !detail) return;
  const scroll = el('div', '', 'panel-scroll');
  const head = el('div', '', 'p-head');
  head.append(el('h1', skill.name, 'p-title'));
  const close = el('button', '×', 'p-close'); close.type = 'button'; close.setAttribute('aria-label', 'Close panel');
  close.addEventListener('click', closePanel);
  head.append(close);
  scroll.append(head, el('p', skill.description, 'p-desc'));

  const tracked = trackedPrForSkill(skill, state.prs);
  const openPr = openPrForSkill(skill, state.prs);
  const mergedLine = mergedPrStatusLine(skill, tracked, state.merge);
  const openLine = mergedLine ? '' : (openPr ? openPrStatusLine(openPr) : '');
  const prBusy = !!(openLine || mergedLine);
  const statusDot = skillStatusDotClass(skill, state.prs, state.merge) || DOT[skill.status];
  const status = el('div', '', skill.status === 'source_gone' && !prBusy ? 'p-status-row is-source-gone' : 'p-status-row');
  const left = el('span', '', 'p-status-left');
  if (prBusy) {
    left.append(el('span', '', `status-dot ${statusDot}`), document.createTextNode(openLine || mergedLine));
  } else {
    left.append(el('span', '', `status-dot ${statusDot}`), document.createTextNode(STATUS_LABEL[skill.status]));
    if (skill.status === 'update_available' && skill.daysBehind != null) left.append(el('span', ` · ${skill.daysBehind}d behind`, 'p-status-muted'));
    if (skill.status === 'source_gone') left.append(el('span', ` · ${goneStatusText(skill, knownCandidates(skill))}`, 'p-status-muted'));
    if (skill.status === 'local_only') left.append(el('span', ' · No upstream source', 'p-status-muted'));
    if (skill.status === 'up_to_date' && skill.source?.pinnedAt) {
      const days = Math.max(0, Math.floor((Date.now() - Date.parse(skill.source.pinnedAt)) / 86400000));
      left.append(el('span', ` · pinned ${days} days ago`, 'p-status-muted'));
    }
  }
  status.append(left);
  if (!prBusy && skill.status === 'update_available') {
    const btn = el('button', 'Update', 'btn btn-primary'); btn.type = 'button';
    btn.addEventListener('click', () => updateSkills([skill]));
    status.append(btn);
  } else if (!prBusy && skill.status === 'source_gone') {
    const actions = el('div', '', 'p-actions');
    const btn = el('button', 'Keep as standalone', 'btn btn-secondary'); btn.type = 'button';
    btn.addEventListener('click', () => keepLocal([skill]));
    actions.append(btn);
    const target = selectedReattachCandidate(skill);
    if (target) {
      const reattach = el('button', 'Reattach', 'btn btn-primary'); reattach.type = 'button';
      reattach.addEventListener('click', () => openReattachConfirm(skill, selectedReattachCandidate(skill) || target));
      actions.append(reattach);
    }
    status.append(actions);
  }
  scroll.append(status);

  const autoNote = autoReattachedNote(skill);
  if (autoNote) scroll.append(el('p', autoNote, 'auto-reattach-note'));

  if (tracked && !(prLooksMerged(tracked, state.merge) && (skill.status === 'up_to_date' || skill.status === 'local_only'))) {
    scroll.append(renderPrTrack(skill, tracked));
  }

  if (skill.status === 'source_gone') {
    scroll.append(el('p', whyCareGoneText(skill), 'gone-note'));
  }

  if (skill.status === 'update_available') {
    const care = el('div', '', 'why-care');
    appendWhyCareSummary(care, skill);
    const commits = skill.staleness?.commits || [];
    const details = document.createElement('details');
    details.className = 'why-care-details';
    const see = `See ${commits.length} commit${commits.length === 1 ? '' : 's'}`;
    let label = see;
    if (hasDiffStats(skill.staleness)) {
      const files = skill.staleness?.filesChanged ?? 0;
      const add = skill.staleness?.additions ?? 0;
      const del = skill.staleness?.deletions ?? 0;
      label = `${see} · diff (+${add} / -${del}, ${files} file${files === 1 ? '' : 's'})`;
    }
    details.append(el('summary', label));
    if (commits.length) {
      const list = el('ul', '', 'commit-list');
      for (const commit of commits) {
        const item = el('li', '', 'commit-item');
        const sha = skill.source?.repo ? el('a', (commit.sha || '').slice(0, 7), 'commit-sha') : el('span', (commit.sha || '').slice(0, 7), 'commit-sha');
        if (sha.tagName === 'A') {
          sha.href = `https://github.com/${skill.source.repo}/commit/${commit.sha}`;
          sha.target = '_blank'; sha.rel = 'noopener noreferrer';
        }
        item.append(sha, el('span', commit.subject || '', 'commit-msg'), el('span', (commit.date || '').slice(0, 10), 'commit-date'));
        list.append(item);
      }
      details.append(list);
    }
    if (skill.source?.repo && skill.source.sha && skill.staleness?.upstreamSha) {
      const compare = el('a', 'View compare on GitHub');
      compare.href = `https://github.com/${skill.source.repo}/compare/${skill.source.sha}...${skill.staleness.upstreamSha}`;
      compare.target = '_blank'; compare.rel = 'noopener noreferrer';
      details.append(compare);
    }
    if (skill.staleness?.skillMdDiff) details.append(renderDiff(skill.staleness.skillMdDiff));
    else details.append(el('p', 'No SKILL.md diff is available for this update.', 'muted'));
    if (skill.staleness?.diffTruncated) details.append(el('p', 'Diff truncated.', 'muted'));
    care.append(details);
    scroll.append(care);
  }

  if (skill.status === 'source_gone' && !prBusy) {
    const reattachSection = renderReattachSection(skill);
    if (reattachSection) scroll.append(reattachSection);
  }

  const article = el('article', '', 'md-body');
  const files = (detail.fileSizes || []).map((file) => file.path);
  article.innerHTML = renderSkillMarkdown(detail.content || '', files);
  scroll.append(article);

  const details = document.createElement('details');
  details.className = 'details-native details-block';
  const fileCount = (detail.fileSizes || []).filter((file) => file.path !== 'SKILL.md').length;
  const loads = !state.data?.usage?.hasData || !skill.loads30d ? 'No load data yet' : `${skill.loads30d} loads`;
  const summary = document.createElement('summary');
  summary.append(el('span', 'Details & files'), el('span', `${skill.category} · ${loads} · ${fileCount} files`, 'details-summary-right'));
  details.append(summary);
  const body = el('div', '', 'details-body');
  const dl = el('dl', '', 'meta-dl');
  dl.append(el('dt', 'Category'));
  const catDd = el('dd');
  if (state.catEdit && state.catEdit.id === skill.id && state.catEdit.where === 'panel') renderCombo(catDd, skill, state.catEdit);
  else {
    const catBtn = el('button', `${skill.category} ▾`, 'panel-cat-btn'); catBtn.type = 'button';
    catBtn.addEventListener('click', () => { state.catEdit = { id: skill.id, where: 'panel', value: skill.category, highlight: 0 }; renderPanel(); });
    catDd.append(catBtn);
  }
  dl.append(catDd);
  dl.append(el('dt', 'Source'));
  const src = el('dd');
  if (skill.source) {
    const link = el('a', skill.source.repo, 'meta-mono');
    link.href = `https://github.com/${skill.source.repo}/tree/${skill.source.sha}/${skill.source.path}`;
    link.target = '_blank'; link.rel = 'noopener noreferrer';
    src.append(link, el('span', `@${skill.source.sha.slice(0, 7)}`, 'meta-mono'));
  } else src.append(document.createTextNode('Standalone'));
  dl.append(src);
  if (autoNote) {
    dl.append(el('dt', 'Reattach'));
    dl.append(el('dd', autoNote, 'auto-reattach-detail'));
  }
  dl.append(el('dt', 'Tags'));
  const tags = el('dd');
  for (const tag of skill.tags || []) tags.append(el('span', tag, 'tag-chip'));
  if (!(skill.tags || []).length) tags.append(document.createTextNode('None'));
  dl.append(tags);
  dl.append(el('dt', 'Security'), Object.assign(el('dd'), { textContent: scanText(skill) }));
  body.append(dl);

  const usage = state.usage?.skills?.[skill.id];
  const totalLoads = usage?.loads ?? skill.loads30d ?? 0;
  const mini = el('div', '', 'mini-usage');
  if (!state.usage || totalLoads === 0) mini.append(el('div', 'No load data yet', 'usage-empty'));
  else {
    const headU = el('div', '', 'mini-usage-head');
    headU.append(el('strong', `${totalLoads} loads in 30 days`));
    mini.append(headU);
    const split = el('div', '', 'client-split');
    for (const [client, count] of Object.entries(usage.byClient || {})) {
      const span = el('span');
      span.append(document.createTextNode(`${client} `), el('strong', String(count)));
      split.append(span);
    }
    mini.append(split);
  }
  body.append(mini);

  const list = el('ul', '', 'files-list');
  for (const file of detail.fileSizes || []) {
    const row = el('li', '', `file-row${state.fileView?.path === file.path ? ' is-selected' : ''}`);
    row.append(el('span', file.path), el('span', formatBytes(file.size), 'file-size'));
    row.addEventListener('click', () => loadFile(skill.id, file.path));
    list.append(row);
  }
  body.append(list);
  if (state.fileView) {
    const pre = el('pre', state.fileView.text, 'file-preview');
    body.append(pre);
  }
  details.append(body);
  scroll.append(details);
  panel.replaceChildren(scroll, renderRemoveFooter(skill));
  restoreRemoveFocus();
  restoreReattachRadioFocus();
  if (skill.status === 'source_gone') loadReattachCandidates(skill);
}

function renderPrTrack(skill, pr) {
  const section = el('section', '', 'pr-track');
  section.setAttribute('aria-label', `Pull request ${pr.number}`);
  const merged = prLooksMerged(pr, state.merge);
  if (merged) {
    const line = el('p', '', 'pr-track-merged');
    const link = el('a', `PR #${pr.number}`, 'pr-track-link');
    link.href = pr.url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    line.append(link, document.createTextNode(' merged'));
    section.append(line);
    return section;
  }

  const head = el('div', '', 'pr-track-head');
  const title = el('div', '', 'pr-track-title');
  const link = el('a', `PR #${pr.number}`, 'pr-track-link');
  link.href = pr.url;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  title.append(link, el('span', prStateLabel(pr), 'pr-track-state'));
  head.append(title);
  section.append(head);

  const runs = pr.checks?.runs || [];
  if (runs.length) {
    const list = el('ul', '', 'pr-check-list');
    for (const run of runs) {
      const bucket = checkRunLabel(run);
      const item = el('li', '', `pr-check-row${bucket === 'fail' ? ' is-fail' : ''}`);
      item.tabIndex = 0;
      item.append(el('span', '', `pr-check-dot is-${bucket}`));
      item.append(el('span', run.name || 'check', 'pr-check-name'));
      item.append(el('span', bucket, 'pr-check-meta'));
      item.append(el('span', formatCheckDuration(run.durationSec), 'pr-check-duration'));
      if (run.htmlUrl) {
        const logs = el('a', 'Logs', 'pr-check-logs');
        logs.href = run.htmlUrl;
        logs.target = '_blank';
        logs.rel = 'noopener noreferrer';
        item.append(logs);
      } else item.append(el('span', ''));
      if (bucket === 'fail' && run.summary) {
        const summary = el('div', '', 'pr-check-fail');
        summary.append(el('p', formatFailedCheckSummary(run.summary, { skillId: skill.folder || skill.id, pr }), 'pr-check-summary'));
        if (pr.url) {
          const fix = el('a', 'Fix on GitHub', 'pr-check-fix');
          fix.href = pr.url;
          fix.target = '_blank';
          fix.rel = 'noopener noreferrer';
          summary.append(fix);
        }
        item.append(summary);
      }
      list.append(item);
    }
    section.append(list);
  }

  const current = state.merge && state.merge.number === pr.number ? state.merge : null;
  if (canMergePr(pr) || current?.status === 'saving' || current?.status === 'error') {
    const mergeRow = el('div', '', 'pr-merge-row');
    if (current?.status === 'error' && current.error) mergeRow.append(el('span', current.error, 'pr-merge-hint'));
    if (canMergePr(pr) || current?.status === 'saving') {
      const merge = el('button', current?.status === 'saving' ? 'Merging...' : 'Merge', 'btn btn-primary');
      merge.type = 'button';
      merge.id = 'pr-merge-btn';
      merge.disabled = current?.status === 'saving' || !canWriteSkills();
      merge.addEventListener('click', () => submitMerge(pr));
      mergeRow.append(merge);
    }
    section.append(mergeRow);
  }
  return section;
}

async function submitMerge(pr) {
  if (!pr || !canMergePr(pr) || state.merge?.status === 'saving') return;
  state.merge = { number: pr.number, status: 'saving' };
  renderPanel();
  try {
    const result = await api(`/api/github/prs/${pr.number}/merge`, {});
    state.merge = { number: pr.number, status: 'done', sha: result.sha };
    renderPanel();
    await refreshSkillsAndPrs();
    if (state.openId) renderPanel();
  } catch (error) {
    state.merge = { number: pr.number, status: 'error', error: error.message };
    renderPanel();
  }
}

function renderReattachSection(skill) {
  const candidates = knownCandidates(skill);
  if (!candidates.length) return null;
  const section = el('div', '', 'reattach-section');
  section.id = 'reattach-section';
  section.append(el('h2', 'Suggested new source', 'reattach-heading'));
  const selected = selectedReattachCandidate(skill, candidates);
  const group = el('div', '', 'reattach-radios');
  group.id = 'reattach-radios';
  group.setAttribute('role', 'radiogroup');
  group.setAttribute('aria-label', REATTACH_RADIO_GROUP_LABEL);
  candidates.forEach((candidate, index) => {
    const isTarget = selected && candidateKey(candidate) === candidateKey(selected);
    const card = el('div', '', `reattach-candidate${isTarget ? ' is-target' : ''}`);
    card.tabIndex = reattachRadioTabIndex(!!isTarget);
    card.setAttribute('role', 'radio');
    card.setAttribute('aria-checked', reattachRadioChecked(!!isTarget));
    card.setAttribute('aria-label', `Use ${candidate.repo}${candidate.path ? `/${candidate.path}` : ''} as the reattach target`);
    const selectTarget = (restoreFocus) => {
      state.reattachTarget[skill.folder] = candidateKey(candidate);
      state.reattachRadioFocus = !!restoreFocus;
      renderPanel();
    };
    const pickByIndex = (nextIndex, restoreFocus) => {
      const next = candidates[nextIndex];
      if (!next) return;
      state.reattachTarget[skill.folder] = candidateKey(next);
      state.reattachRadioFocus = !!restoreFocus;
      renderPanel();
    };
    card.addEventListener('click', (event) => {
      if (event.target.closest('details, summary, a')) return;
      selectTarget(false);
    });
    card.addEventListener('keydown', (event) => {
      if (event.target.closest('details, summary, a, button')) return;
      if (isReattachRadioMoveKey(event.key)) {
        event.preventDefault();
        pickByIndex(nextReattachRadioIndex(index, event.key, candidates.length), true);
        focusPickedReattachRadio();
        return;
      }
      if (isReattachRadioPickKey(event.key)) {
        event.preventDefault();
        selectTarget(true);
        focusPickedReattachRadio();
      }
    });
    const radio = el('span', '', 'reattach-radio');
    radio.setAttribute('aria-hidden', 'true');
    const body = el('div', '', 'reattach-candidate-body');
    const top = el('div', '', 'reattach-candidate-top');
    const loc = el('div', '', 'reattach-loc');
    loc.append(el('span', candidate.repo, 'meta-mono'), el('span', candidate.path || '/', 'meta-mono'));
    top.append(loc);
    body.append(top);
    body.append(el('p', candidateQuietLine(candidate, skill.source?.repo, skill.staleness?.suggestedRepo, skill.folder), 'reattach-meta'));
    if (candidate.diffPreview) {
      const details = document.createElement('details');
      details.className = 'reattach-diff';
      details.append(el('summary', 'Preview diff'));
      details.append(renderDiff(candidate.diffPreview));
      if (candidate.diffTruncated) details.append(el('p', 'Diff truncated.', 'muted'));
      details.addEventListener('click', (event) => event.stopPropagation());
      details.addEventListener('keydown', (event) => event.stopPropagation());
      body.append(details);
    }
    card.append(radio, body);
    group.append(card);
  });
  if (candidates.length) section.append(group);
  if (state.reattach && state.reattach.id === skill.folder && state.reattach.confirm) {
    section.append(renderReattachConfirm(skill));
  }
  return section;
}

function renderReattachConfirm(skill) {
  const current = state.reattach;
  const card = el('div', '', 'reattach-confirm');
  card.id = 'reattach-confirm';
  card.setAttribute('role', 'dialog');
  card.setAttribute('aria-label', 'Confirm reattach skill source');
  const candidate = current.candidate;
  card.append(el('p', reattachExplainText(candidate.repo, candidate.path, candidate.ref), 'reattach-confirm-copy'));
  if (current.status === 'done' && current.pr) {
    const success = el('p', '', 'reattach-confirm-success');
    success.append(document.createTextNode(`PR #${current.pr.number} opened `));
    const link = el('a', `PR #${current.pr.number}`);
    link.href = current.pr.url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    success.append(link);
    card.append(success);
    return card;
  }
  if (current.status === 'error') {
    const err = el('p', '', 'reattach-confirm-error');
    err.append(document.createTextNode('PR failed · '));
    const retry = el('button', 'Retry', 'reattach-confirm-retry');
    retry.type = 'button';
    retry.addEventListener('click', () => submitReattach(skill));
    err.append(retry);
    if (current.error) err.append(el('span', current.error, 'reattach-confirm-error-text'));
    card.append(err);
  }
  const foot = el('div', '', 'reattach-confirm-foot');
  const cancel = el('button', 'Cancel', 'btn btn-secondary');
  cancel.type = 'button';
  cancel.disabled = current.status === 'saving';
  cancel.addEventListener('click', () => { state.reattach = { id: skill.folder, confirm: false }; renderPanel(); });
  const confirm = el('button', current.status === 'saving' ? 'Opening PR…' : 'Open reattach PR', 'btn btn-primary');
  confirm.type = 'button';
  confirm.id = 'reattach-confirm-btn';
  confirm.disabled = current.status === 'saving' || !canWriteSkills();
  confirm.addEventListener('click', () => submitReattach(skill));
  foot.append(cancel, confirm);
  card.append(foot);
  return card;
}

function openReattachConfirm(skill, candidate) {
  state.reattach = { id: skill.folder, confirm: true, candidate, status: 'idle' };
  renderPanel();
}

async function submitReattach(skill) {
  if (!state.reattach || state.reattach.id !== skill.folder || !state.reattach.candidate) return;
  if (!canWriteSkills()) return;
  const candidate = state.reattach.candidate;
  state.reattach = { id: skill.folder, confirm: true, candidate, status: 'saving' };
  renderPanel();
  try {
    const result = await api('/api/github/reattach/pr', reattachPrBody(skill.folder, candidate));
    if (state.openId === skill.id) {
      state.reattach = { id: skill.folder, confirm: true, candidate, status: 'done', pr: { number: result.number, url: result.url } };
      toast(`PR #${result.number} opened`, result.url, `PR #${result.number}`);
      renderPanel();
      refreshSkillsAndPrs();
    }
  } catch (error) {
    if (state.openId === skill.id) {
      state.reattach = { id: skill.folder, confirm: true, candidate, status: 'error', error: error.message };
      renderPanel();
    }
  }
}

async function loadReattachCandidates(skill) {
  const folder = skill.folder;
  const existing = state.reattachById[folder];
  if (existing && (existing.status === 'loading' || existing.status === 'ready')) return;
  state.reattachById[folder] = { status: 'loading' };
  try {
    const data = await api(`/api/skills/${encodeURIComponent(folder)}/reattach/candidates`);
    state.reattachById[folder] = { status: 'ready', candidates: data.candidates || [], goneReason: data.goneReason, goneDetail: data.goneDetail };
    renderChrome();
    if (state.openId === skill.id) {
      if (document.activeElement?.closest?.('#reattach-radios')) state.reattachRadioFocus = true;
      renderList();
      renderPanel();
    } else {
      renderList();
    }
  } catch (error) {
    state.reattachById[folder] = { status: 'error', error: error.message, candidates: [] };
    if (state.openId === skill.id) renderPanel();
  }
}

function canWriteSkills() {
  return !!state.write?.canWrite;
}

function renderRemoveFooter(skill) {
  const skillId = removeSkillId(skill);
  const footer = el('div', '', 'panel-footer');
  const open = state.remove && state.remove.id === skillId;
  const trigger = el('button', 'Remove skill…', 'remove-skill-btn');
  trigger.type = 'button';
  trigger.id = 'remove-skill-btn';
  trigger.disabled = !canWriteSkills();
  trigger.setAttribute('aria-expanded', String(!!open));
  trigger.setAttribute('aria-controls', 'remove-confirm');
  trigger.addEventListener('click', () => {
    if (!canWriteSkills()) return;
    state.remove = { id: skillId, typed: '', status: 'idle', focus: true };
    renderPanel();
  });
  footer.append(trigger);
  if (open) footer.append(renderRemoveConfirm(skillId));
  return footer;
}

function renderRemoveConfirm(skillId) {
  const current = state.remove;
  const card = el('div', '', 'remove-confirm');
  card.id = 'remove-confirm';
  card.setAttribute('role', 'dialog');
  card.setAttribute('aria-label', 'Confirm remove skill');
  card.append(el('p', removeExplainText(skillId), 'remove-confirm-copy'));

  if (current.status === 'done' && current.pr) {
    const success = el('p', '', 'remove-confirm-success');
    success.append(document.createTextNode(`PR #${current.pr.number} opened `));
    const link = el('a', `PR #${current.pr.number}`);
    link.href = current.pr.url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    success.append(link);
    card.append(success);
    const done = el('div', '', 'remove-confirm-foot');
    const close = el('button', 'Close', 'btn btn-secondary');
    close.type = 'button';
    close.addEventListener('click', () => { state.remove = null; renderPanel(); });
    done.append(close);
    card.append(done);
    return card;
  }

  const label = el('label', '', 'remove-confirm-label');
  label.append(document.createTextNode(`Type ${skillId} to confirm`));
  const input = document.createElement('input');
  input.id = 'remove-confirm-input';
  input.className = 'remove-confirm-input';
  input.type = 'text';
  input.autocomplete = 'off';
  input.spellcheck = false;
  input.value = current.typed || '';
  input.disabled = current.status === 'saving';
  input.setAttribute('aria-label', `Type ${skillId} to confirm removal`);
  label.append(input);
  card.append(label);

  if (current.status === 'error') {
    const err = el('p', '', 'remove-confirm-error');
    err.append(document.createTextNode('PR failed · '));
    const retry = el('button', 'Retry', 'remove-confirm-retry');
    retry.type = 'button';
    retry.addEventListener('click', () => submitRemove(skillId));
    err.append(retry);
    if (current.error) err.append(el('span', current.error, 'remove-confirm-error-text'));
    card.append(err);
  }

  const foot = el('div', '', 'remove-confirm-foot');
  const cancel = el('button', 'Cancel', 'btn btn-secondary');
  cancel.type = 'button';
  cancel.id = 'remove-cancel-btn';
  cancel.disabled = current.status === 'saving';
  cancel.addEventListener('click', () => { state.remove = null; renderPanel(); });
  const confirm = el('button', current.status === 'saving' ? 'Opening PR…' : 'Open remove PR', 'btn btn-remove-confirm');
  confirm.type = 'button';
  confirm.id = 'remove-confirm-btn';
  confirm.disabled = current.status === 'saving' || !canWriteSkills() || !confirmMatchesSkillId(input.value, skillId);
  confirm.addEventListener('click', () => submitRemove(skillId));
  input.addEventListener('input', () => {
    state.remove.typed = input.value;
    if (state.remove.status === 'error') state.remove.status = 'idle';
    confirm.disabled = current.status === 'saving' || !canWriteSkills() || !confirmMatchesSkillId(input.value, skillId);
    const err = card.querySelector('.remove-confirm-error');
    if (err) err.remove();
  });
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      if (!confirm.disabled) submitRemove(skillId);
    }
  });
  foot.append(cancel, confirm);
  card.append(foot);
  return card;
}

function restoreReattachRadioFocus() {
  if (!state.reattachRadioFocus) return;
  state.reattachRadioFocus = false;
  focusPickedReattachRadio();
}

function restoreRemoveFocus() {
  if (!state.remove?.focus || state.remove.status === 'done' || state.remove.status === 'saving') return;
  state.remove.focus = false;
  const input = $('remove-confirm-input');
  if (!input) return;
  input.focus();
  input.setSelectionRange(input.value.length, input.value.length);
}

async function submitRemove(skillId) {
  if (!state.remove || state.remove.id !== skillId) return;
  if (!canWriteSkills() || !confirmMatchesSkillId(state.remove.typed, skillId)) return;
  const typed = state.remove.typed;
  state.remove = { id: skillId, typed, status: 'saving' };
  renderPanel();
  try {
    const result = await api('/api/github/remove/pr', removePrBody(skillId, typed));
    if (state.openId && removeSkillId((state.data?.skills || []).find((item) => item.id === state.openId)) === skillId) {
      state.remove = { id: skillId, typed, status: 'done', pr: { number: result.number, url: result.url } };
      toast(`PR #${result.number} opened`, result.url, `PR #${result.number}`);
      renderPanel();
    }
  } catch (error) {
    if (state.openId && removeSkillId((state.data?.skills || []).find((item) => item.id === state.openId)) === skillId) {
      state.remove = { id: skillId, typed, status: 'error', error: error.message, focus: true };
      renderPanel();
    }
  }
}

async function loadFile(id, path) {
  try {
    const data = await api(`/api/skills/${encodeURIComponent(id)}/file?path=${encodeURIComponent(path)}`);
    state.fileView = { path, text: data.binary ? 'Binary file. Contents are not shown.' : (data.content ?? '') };
    renderPanel();
  } catch (error) {
    state.fileView = { path, text: error.message };
    renderPanel();
  }
}

async function updateSkills(skills) {
  const stale = actionableUpdates(skills);
  if (!stale.length) return;
  for (const skill of stale) {
    try {
      const check = await api('/api/github/updates/check', { id: skill.folder });
      const result = await api('/api/github/updates/pr', { id: skill.folder, toSha: check.toSha });
      toast(`PR #${result.number} opened`, result.url, `PR #${result.number}`);
    } catch (error) {
      toast(error.message);
    }
  }
}

async function submitBulkUpdate(skills, submit, errorBox) {
  const stale = actionableUpdates(skills);
  if (!stale.length || state.bulkBusy) return;
  state.bulkBusy = true;
  submit.disabled = true;
  submit.textContent = 'Opening PR…';
  if (errorBox) { errorBox.hidden = true; errorBox.replaceChildren(); }
  try {
    const result = await runBulkUpdate(stale.map((skill) => skill.folder));
    closePopovers();
    toast(`PR #${result.number} opened`, result.url, `PR #${result.number}`);
    state.selected.clear();
    render();
  } catch (error) {
    const failure = bulkFailureState(error);
    submit.disabled = false;
    submit.textContent = 'Open 1 update PR';
    if (errorBox) {
      errorBox.hidden = false;
      errorBox.replaceChildren(document.createTextNode(failure.prefix));
      const retry = el('button', 'Retry'); retry.type = 'button';
      retry.addEventListener('click', () => submitBulkUpdate(stale, submit, errorBox));
      errorBox.append(retry);
    }
    toast(`${failure.message} · Retry`);
  } finally {
    state.bulkBusy = false;
  }
}

async function keepLocal(skills) {
  for (const skill of skills.filter((item) => item.status === 'source_gone')) {
    try {
      const result = await api('/api/github/detach/pr', { id: skill.folder });
      toast(`PR #${result.number} opened`, result.url, `PR #${result.number}`);
    } catch (error) { toast(error.message); }
  }
}

async function submitBulkReattach(rows, checkedIds, submit, errorBox) {
  const items = optedInBulkReattachItems(rows, checkedIds);
  if (!items.length || state.bulkBusy) return;
  state.bulkBusy = true;
  submit.disabled = true;
  submit.textContent = 'Opening PR…';
  if (errorBox) { errorBox.hidden = true; errorBox.replaceChildren(); }
  try {
    const result = await runBulkReattach(items);
    closePopovers();
    toast(`PR #${result.number} opened`, result.url, `PR #${result.number}`);
    state.selected.clear();
    await refreshSkillsAndPrs();
  } catch (error) {
    const failure = bulkFailureState(error);
    submit.disabled = false;
    submit.textContent = bulkReattachSubmitLabel(checkedIds.size);
    if (errorBox) {
      errorBox.hidden = false;
      errorBox.replaceChildren(document.createTextNode(failure.prefix));
      const retry = el('button', 'Retry'); retry.type = 'button';
      retry.addEventListener('click', () => submitBulkReattach(rows, checkedIds, submit, errorBox));
      errorBox.append(retry);
    }
    toast(`${failure.message} · Retry`);
  } finally {
    state.bulkBusy = false;
  }
}

function fillReattachConfirm(target, rows, title, submitId) {
  target.replaceChildren();
  const checked = new Set(rows.filter((row) => row.checked).map((row) => row.id));
  const sharedRepo = bulkReattachSharedRepo(rows);
  const groups = bulkReattachRepoGroups(rows);
  const head = el('div', '', 'popover-head');
  const list = el('ul', '', 'bulk-reattach-list');
  const go = el('button', bulkReattachSubmitLabel(checked.size), 'btn btn-primary'); go.type = 'button';
  if (submitId) go.id = submitId;
  const sync = () => {
    const bits = [el('h3', title), el('p', bulkReattachExplain(checked.size))];
    if (sharedRepo) bits.push(el('p', `From ${sharedRepo}`, 'bulk-reattach-from'));
    head.replaceChildren(...bits);
    go.disabled = checked.size === 0 || state.bulkBusy;
    go.textContent = bulkReattachSubmitLabel(checked.size);
  };
  const appendRow = (row) => {
    const item = el('li', '', 'bulk-reattach-row');
    item.title = row.title || row.newSource || '';
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.checked = checked.has(row.id);
    box.setAttribute('aria-label', row.optIn ? `Include medium match ${row.id}` : `Include ${row.id}`);
    box.addEventListener('change', () => {
      if (box.checked) checked.add(row.id); else checked.delete(row.id);
      sync();
    });
    item.append(box, el('span', row.id, 'bulk-reattach-skill'), el('span', row.reason || row.evidence, 'bulk-reattach-reason'));
    list.append(item);
  };
  if (sharedRepo || groups.length <= 1) {
    for (const row of rows) appendRow(row);
  } else {
    for (const group of groups) {
      if (group.repo) list.append(el('li', group.repo, 'bulk-reattach-repo'));
      for (const row of group.rows) appendRow(row);
    }
  }
  const errorBox = el('div', '', 'bulk-reattach-error');
  errorBox.hidden = true;
  target.append(head, list, errorBox);
  const foot = el('div', '', 'popover-foot bulk-reattach-foot');
  const cancel = el('button', 'Cancel', 'btn btn-secondary'); cancel.type = 'button';
  cancel.addEventListener('click', closePopovers);
  go.addEventListener('click', () => submitBulkReattach(rows, checked, go, errorBox));
  foot.append(cancel, go);
  target.append(foot);
  sync();
}

function fillConfirm(target, skills, title, submitId) {
  target.replaceChildren();
  const summary = combinedDiffSummary(skills);
  const head = el('div', '', 'popover-head');
  head.append(el('h3', title), el('p', bulkUpdateExplain(skills.length)));
  head.append(el('p', combinedDiffSummaryText(summary), 'bulk-diff-summary'));
  const visibleCount = 8;
  const shell = el('div', '', `popover-list-shell${summary.rows.length > visibleCount ? ' has-more' : ''}`);
  const list = el('ul', '', 'popover-list');
  for (const row of summary.rows) {
    const item = el('li', '', 'popover-item');
    item.append(el('span', row.id, 'popover-skill'), el('span', row.pin, 'popover-sha'));
    const delta = el('span', row.delta, `popover-delta${row.truncated ? ' popover-delta-empty' : ''}`);
    item.append(delta);
    list.append(item);
  }
  shell.append(list);
  const more = summary.rows.length > visibleCount
    ? el('p', `+${summary.rows.length - visibleCount} more`, 'popover-more')
    : null;
  const errorBox = el('div', '', 'bulk-pr-error');
  errorBox.hidden = true;
  target.append(head, shell);
  if (more) target.append(more);
  target.append(errorBox);
  const foot = el('div', '', 'popover-foot');
  const cancel = el('button', 'Cancel', 'btn btn-secondary'); cancel.type = 'button';
  const go = el('button', 'Open 1 update PR', 'btn btn-primary'); go.type = 'button';
  if (submitId) go.id = submitId;
  cancel.addEventListener('click', closePopovers);
  go.addEventListener('click', () => submitBulkUpdate(skills, go, errorBox));
  foot.append(cancel, go);
  target.append(foot);
}

function render() {
  renderChrome();
  if (routeFromHash().view === 'add') return;
  renderTokens();
  renderFilterPopover();
  renderList();
  if (state.openId && state.detail) renderPanel();
}

async function refreshSkillsAndPrs() {
  const [data, listed] = await Promise.all([
    api('/api/v2/skills'),
    api('/api/github/prs').catch(() => ({ prs: [] })),
  ]);
  if (Array.isArray(data?.skills)) data.skills = data.skills.map(guardSkill);
  state.data = data;
  state.prs = applyPrList(listed).prs;
  render();
}

function applyTrackedPrs(payload) {
  state.prs = applyPrList(payload).prs;
  render();
}

function startPrPolling() {
  stopPrWatch();
  const timer = setInterval(() => {
    api('/api/github/prs').then(applyTrackedPrs).catch(() => {});
  }, PR_POLL_MS);
  state.prWatch = { kind: 'poll', timer };
}

function stopPrWatch() {
  if (!state.prWatch) return;
  if (state.prWatch.kind === 'sse') state.prWatch.source.close();
  if (state.prWatch.kind === 'poll') clearInterval(state.prWatch.timer);
  state.prWatch = null;
}

function watchTrackedPrs() {
  stopPrWatch();
  if (typeof EventSource !== 'function') {
    startPrPolling();
    return;
  }
  try {
    const source = new EventSource('/api/github/prs/events');
    state.prWatch = { kind: 'sse', source };
    source.addEventListener('prs', (event) => {
      try { applyTrackedPrs(JSON.parse(event.data)); } catch { /* keep last snapshot */ }
    });
    source.onerror = () => {
      source.close();
      startPrPolling();
    };
  } catch {
    startPrPolling();
  }
}

async function prefetchGoneCandidates() {
  const gone = (state.data?.skills || []).filter((skill) => skill.status === 'source_gone');
  await Promise.all(gone.map((skill) => loadReattachCandidates(skill)));
}

async function loadAll() {
  try {
    const [data, scans, usage, write, listed] = await Promise.all([
      api('/api/v2/skills'),
      api('/api/scans').catch(() => null),
      api('/api/usage?days=30').catch(() => null),
      api('/api/github/status').catch(() => null),
      api('/api/github/prs').catch(() => ({ prs: [] })),
    ]);
    if (Array.isArray(data?.skills)) data.skills = data.skills.map(guardSkill);
    state.data = data;
    state.scans = scans;
    state.usage = usage;
    state.write = write;
    state.prs = applyPrList(listed).prs;
    const route = routeFromHash();
    render();
    watchTrackedPrs();
    prefetchGoneCandidates();
    if (route.skill) openSkill(route.skill);
  } catch {
    $('skill-rows').replaceChildren(el('div', 'Could not load skills. Reload the page to try again.', 'empty-row'));
  }
}

$('skill-search').addEventListener('input', () => { state.query = $('skill-search').value; renderList(); renderFilterPopover(); });
$('filter-btn').addEventListener('click', () => {
  const open = $('filter-popover').hidden;
  closePopovers();
  $('filter-popover').hidden = !open;
  $('filter-btn').classList.toggle('is-open', open);
  $('filter-btn').setAttribute('aria-expanded', String(open));
});
$('update-all-btn').addEventListener('click', () => {
  const skills = actionableUpdates(state.data?.skills || []);
  fillConfirm($('update-all-popover'), skills, `Update ${skills.length} skill${skills.length === 1 ? '' : 's'}`);
  $('update-all-popover').hidden = false;
});
$('reattach-all-btn').addEventListener('click', () => {
  const rows = bulkReattachRows(highMatchSkills(), { mode: 'all-high', prs: state.prs, candidatesById: candidatesByFolder() });
  fillReattachConfirm($('reattach-all-popover'), rows, `Reattach ${rows.length} high match${rows.length === 1 ? '' : 'es'}`);
  $('reattach-all-popover').hidden = false;
});
$('refresh-btn').addEventListener('click', () => loadAll());
$('bulk-clear').addEventListener('click', () => { state.selected.clear(); render(); });
$('bulk-update').addEventListener('click', () => {
  const skills = actionableUpdates(selectedSkills());
  fillConfirm($('bulk-confirm'), skills, `Update ${skills.length} selected skill${skills.length === 1 ? '' : 's'}`, 'bulk-confirm-submit');
  $('confirm-overlay').hidden = false;
});
$('bulk-reattach').addEventListener('click', () => {
  const rows = selectedReattachRows();
  fillReattachConfirm($('bulk-confirm'), rows, `Reattach ${rows.length} selected skill${rows.length === 1 ? '' : 's'}`, 'bulk-reattach-submit');
  $('confirm-overlay').hidden = false;
});
$('bulk-keep').addEventListener('click', () => keepLocal(selectedSkills()));
$('bulk-category').addEventListener('click', () => {
  const first = selectedSkills()[0];
  if (!first) return;
  state.catEdit = { id: first.id, where: 'table', value: first.category, highlight: 0, bulk: true };
  renderList();
  restoreComboFocus();
});
$('confirm-overlay').addEventListener('click', (event) => { if (event.target === $('confirm-overlay')) closePopovers(); });

document.addEventListener('keydown', (event) => {
  // The Add skills view owns its keyboard shortcuts (see add.js).
  if (routeFromHash().view === 'add') return;
  if (event.key === '/' && !event.metaKey && !event.ctrlKey && !event.altKey && !['INPUT', 'TEXTAREA'].includes(document.activeElement?.tagName)) {
    event.preventDefault();
    $('skill-search').focus();
    return;
  }
  if (event.key === 'Escape') {
    if (!$('filter-popover').hidden || !$('update-all-popover').hidden || !$('reattach-all-popover').hidden || !$('confirm-overlay').hidden || state.catEdit) {
      closePopovers(); render(); return;
    }
    if (state.remove) { state.remove = null; renderPanel(); return; }
    if (state.openId) { closePanel(); return; }
  }
  const vis = visibleSkills();
  if (!vis.length) return;
  const index = Math.max(0, vis.findIndex((skill) => skill.id === (state.focusId || state.openId)));
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    if (['INPUT', 'TEXTAREA'].includes(document.activeElement?.tagName)) return;
    event.preventDefault();
    const next = event.key === 'ArrowDown' ? Math.min(vis.length - 1, index + 1) : Math.max(0, index - 1);
    state.focusId = vis[next].id;
    renderList();
    document.querySelector(`.skill-row[data-id="${state.focusId}"]`)?.focus();
  }
  if (event.key === 'Enter' && document.activeElement?.classList?.contains('skill-row')) {
    event.preventDefault();
    openSkill(document.activeElement.dataset.id);
  }
});

document.addEventListener('click', (event) => {
  if (!$('filter-popover').hidden && !event.target.closest('.popover-anchor')) {
    $('filter-popover').hidden = true;
    $('filter-btn').classList.remove('is-open');
  }
});

window.addEventListener('hashchange', () => {
  const route = routeFromHash();
  render();
  if (route.view === 'add') state.addApi?.focus();
  if (route.skill) openSkill(route.skill);
  else if (route.view === 'skills' && state.openId && !location.hash.startsWith('#skill/')) closePanel();
});

if (!location.hash) setHash('#skills');
loadAll();
