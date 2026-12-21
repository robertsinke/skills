import { renderSkillMarkdown } from './markdown.js';
import {
  SEARCH_DEBOUNCE_MS, MIN_SEARCH_LENGTH, MAX_UPLOAD_FILE_BYTES,
  detectIntent, intentLabel, shortSha, pluralize, sourceText, scriptFlagLabel, formatBytes, formatInstalls,
  githubSummary, searchSummary, searchHitDescription,
  hasMultipleSources, moveIndex, canToggleRow, isBlocked, toggleResult, selectedRows, uniqueKey, isValidSkillId, parseTags,
  selectionIssue, defaultCategory, categoryOptions, barLabel, namesSummary, groupBySource, buildGithubPrBody, buildUploadPrBody,
  pickPreviewSkill, isSingleArchive, dragHasFiles, isTypingTarget,
} from './addv5.js';

const make = (tag, text, className) => {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
};

async function api(path, body) {
  const response = await fetch(path, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : undefined);
  let data = null;
  try { data = await response.json(); } catch { /* keep null */ }
  if (!response.ok) throw new Error(data?.message || `Request failed (${response.status})`);
  return data;
}

const toBase64 = (buffer) => {
  let out = '';
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < bytes.length; i += 0x8000) out += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(out);
};
const readEntryFile = (entry) => new Promise((resolve, reject) => entry.file(resolve, reject));

async function readDirEntries(dir) {
  const reader = dir.createReader();
  const all = [];
  for (;;) {
    const batch = await new Promise((resolve, reject) => reader.readEntries(resolve, reject));
    if (!batch.length) return all;
    all.push(...batch);
  }
}

async function walkEntry(entry, prefix, out) {
  if (entry.isFile) { out.push({ path: prefix + entry.name, file: await readEntryFile(entry) }); return; }
  if (entry.isDirectory) for (const child of await readDirEntries(entry)) await walkEntry(child, `${prefix}${entry.name}/`, out);
}

const EXAMPLES = [
  { text: 'anthropics/skills', mono: true },
  { text: 'EveryInc/compound-engineering-plugin', mono: true },
  { text: 'release notes', mono: false },
  { text: 'frontend design', mono: false },
];

const TEMPLATE = `
<div class="add-pane is-empty" id="add-pane">
  <div class="add-header" id="add-header">
    <div class="add-header-inner">
      <h1 class="add-page-title" id="add-title">Add skills</h1>
      <div class="add-input-row">
        <div class="add-input-box">
          <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/></svg>
          <input id="add-input" type="text" placeholder="Paste a GitHub link or search skills.sh" aria-label="Paste a GitHub link or search skills.sh" autocomplete="off" spellcheck="false">
          <kbd id="add-kbd">/</kbd>
          <span class="intent-pill" id="add-intent" hidden></span>
          <button type="button" class="input-clear-btn" id="add-clear" aria-label="Clear" hidden>&times;</button>
        </div>
        <button type="button" class="drop-link" id="add-drop-link">or drop a <span>.zip</span></button>
      </div>
      <p class="add-helper" id="add-helper">Every addition opens a pull request. Nothing publishes until merged.</p>
      <div class="add-examples" id="add-examples"><span class="add-examples-label">Try:</span></div>
      <div class="note warn add-write-note" id="add-write-note" hidden></div>
    </div>
  </div>
  <div class="add-results" id="add-results" hidden>
    <div class="add-meta-row" id="add-meta">
      <div class="add-meta-source" id="add-summary"></div>
      <div class="add-meta-actions">
        <button type="button" class="quiet-link-btn" id="add-select-all">Select all</button>
        <button type="button" class="quiet-link-btn" id="add-clear-selection">Clear</button>
      </div>
    </div>
    <div class="add-notice" id="add-notice" hidden></div>
    <div class="add-list-scroll" id="add-list-scroll">
      <div class="add-state-msg" id="add-state" role="status" hidden></div>
      <div class="add-grid" id="add-grid" role="table" aria-label="Skills found">
        <div class="add-grid-head" id="add-grid-head" role="row"></div>
        <div id="add-rows" role="rowgroup"></div>
      </div>
    </div>
  </div>
  <div class="add-bottom-bar" id="add-pr-bar" role="status" hidden></div>
</div>
<aside class="detail-panel" id="add-panel" aria-label="Skill preview" hidden></aside>
<div class="drop-overlay" id="add-drop-overlay" role="dialog" aria-label="Drop archive to preview" hidden>
  <div class="drop-overlay-frame">
    <div class="drop-overlay-icon" aria-hidden="true">
      <svg viewBox="0 0 24 24"><path d="M12 16V4m0 0l-5 5m5-5l5 5"/><path d="M4 17v2a1 1 0 001 1h14a1 1 0 001-1v-2"/></svg>
    </div>
    <h2 class="drop-overlay-title">Drop archive to preview</h2>
    <p class="drop-overlay-sub">Accepts <code>.zip</code>, <code>.skill</code>, a skill folder, or a single <code>SKILL.md</code> file. Nothing runs during preview.</p>
  </div>
</div>
<input type="file" id="add-file-input" accept=".zip,.skill,.md,text/markdown" multiple hidden>
`;

export function mountAddView(root) {
  root.innerHTML = TEMPLATE;
  const $ = (id) => root.querySelector(`#${id}`);
  const pane = $('add-pane');
  const input = $('add-input');
  const kbd = $('add-kbd');
  const pill = $('add-intent');
  const clearBtn = $('add-clear');
  const results = $('add-results');
  const summary = $('add-summary');
  const notice = $('add-notice');
  const stateMsg = $('add-state');
  const grid = $('add-grid');
  const gridHead = $('add-grid-head');
  const rowsBox = $('add-rows');
  const bar = $('add-pr-bar');
  const panel = $('add-panel');
  const overlay = $('add-drop-overlay');
  const fileInput = $('add-file-input');

  const state = {
    status: null, categories: [], known: new Set(),
    phase: 'empty', // empty | loading | error | ready
    kind: null, // github | skillssh | upload
    message: '', notice: '', source: null, query: '', uploadPayload: null,
    rows: [], previewKey: null, navKey: null, catEdit: null,
    pr: { status: 'idle', message: '', prs: [] },
    detailsOpen: false, scriptsOpen: false,
    seq: 0, searched: false, panelKey: null,
  };
  let debounceTimer = 0;
  let dragDepth = 0;

  const rowOf = (key) => state.rows.find((row) => row.key === key);
  const currentRow = () => (state.previewKey ? rowOf(state.previewKey) : undefined);
  const rowEl = (key) => [...rowsBox.children].find((el) => el.dataset.id === key);
  const canWrite = () => !!state.status?.canWrite;
  const active = () => !root.hidden;

  // ---------- context ----------

  async function loadContext() {
    try { state.status = await api('/api/github/status'); }
    catch { state.status = { canWrite: false, reason: 'Could not check whether adding is enabled.' }; }
    const note = $('add-write-note');
    note.replaceChildren();
    if (!canWrite()) {
      note.append(make('strong', 'Adding is turned off. '), document.createTextNode(state.status.reason || 'Adding needs a GitHub token on the server.'));
    }
    state.categories = state.status.categories || [];
    state.known = new Set(state.status.existingIds || []);
    for (const row of state.rows) if (!row.category) row.category = defaultCategory(state.categories);
    renderAll();
  }

  // ---------- result rows ----------

  function newRow(fields) {
    return {
      key: '', skillId: '', name: '', description: '', category: defaultCategory(state.categories), tags: '', path: '',
      source: '', repoSource: null, searchSource: '', wantedId: '', kind: 'github', installs: 0,
      loaded: true, loading: false, error: '', detail: null,
      flags: { scripts: [], tooBig: false, tooManyFiles: false },
      exists: false, unavailable: '', checked: false, prNumber: 0, prUrl: '', loadPromise: null,
      ...fields,
    };
  }

  function rowFromPreviewSkill(skill) {
    return {
      skillId: skill.id, name: skill.name, description: skill.description || '', path: skill.path,
      flags: { scripts: skill.flags.scripts || [], tooBig: !!skill.flags.tooBig, tooManyFiles: !!skill.flags.tooManyFiles },
      exists: !!skill.exists,
      detail: { skillMd: skill.skillMd || '', skillMdTruncated: !!skill.skillMdTruncated, files: skill.files || [], totalBytes: skill.totalBytes || 0 },
    };
  }

  function resetResults(kind) {
    state.seq += 1;
    window.clearTimeout(debounceTimer);
    state.kind = kind;
    state.rows = [];
    state.previewKey = null;
    state.navKey = null;
    state.catEdit = null;
    state.notice = '';
    state.source = null;
    state.pr = { status: 'idle', message: '', prs: [] };
    state.panelKey = null;
  }

  function fail(seq, error) {
    if (seq !== state.seq) return;
    state.phase = 'error';
    state.message = error.message || 'Something went wrong.';
    renderAll();
  }

  async function runGithub(text) {
    resetResults('github');
    const seq = state.seq;
    state.phase = 'loading';
    state.message = 'Reading the repository...';
    renderAll();
    try {
      const preview = await api('/api/github/preview', { source: text });
      if (seq !== state.seq) return;
      const taken = new Set();
      state.source = { owner: preview.owner, repo: preview.repo, sha: preview.sha, ref: preview.ref, subpath: preview.subpath || '' };
      state.rows = preview.skills.map((skill) => {
        const key = uniqueKey(skill.id, taken, skill.path);
        taken.add(key);
        return newRow({
          ...rowFromPreviewSkill(skill), key, kind: 'github',
          source: `${preview.owner}/${preview.repo}@${shortSha(preview.sha)}`, repoSource: state.source,
        });
      });
      state.notice = preview.notice || '';
      if (state.rows.length === 1 && canToggleRow(state.rows[0])) state.rows[0].checked = true;
      state.phase = 'ready';
      renderAll();
    } catch (error) { fail(seq, error); }
  }

  async function runSearch(query) {
    resetResults('skillssh');
    state.searched = true;
    state.query = query;
    const seq = state.seq;
    if (query.length < MIN_SEARCH_LENGTH) {
      state.phase = 'error';
      state.message = `Type at least ${MIN_SEARCH_LENGTH} characters to search skills.sh.`;
      renderAll();
      return;
    }
    state.phase = 'loading';
    state.message = 'Searching skills.sh...';
    renderAll();
    try {
      const data = await api(`/api/skillssh/search?q=${encodeURIComponent(query)}&limit=30`);
      if (seq !== state.seq) return;
      const taken = new Set();
      state.rows = data.skills.map((item) => {
        const key = uniqueKey(item.skillId, taken, item.source);
        taken.add(key);
        return newRow({
          key, skillId: item.skillId, name: item.name, kind: 'search', searchSource: item.source, wantedId: item.skillId,
          description: searchHitDescription(item), installs: Number(item.installs) || 0,
          source: item.source, loaded: false,
          exists: state.known.has(item.skillId),
          unavailable: item.github ? '' : 'Not on GitHub',
        });
      });
      state.phase = 'ready';
      renderAll();
    } catch (error) { fail(seq, error); }
  }

  let active3 = 0;
  const waiting = [];
  const limited = (task) => new Promise((resolve, reject) => {
    const run = async () => {
      active3 += 1;
      try { resolve(await task()); } catch (error) { reject(error); } finally { active3 -= 1; waiting.shift()?.(); }
    };
    if (active3 < 3) run(); else waiting.push(run);
  });

  /** Resolves a skills.sh hit through the same preview route a GitHub link uses. */
  function loadRow(row) {
    if (row.loaded) return Promise.resolve(row);
    if (row.loadPromise) return row.loadPromise;
    row.loading = true;
    softRefresh(row);
    row.loadPromise = limited(async () => {
      try {
        const preview = await api('/api/github/preview', { source: row.searchSource, skillId: row.wantedId });
        const skill = pickPreviewSkill(preview, row.wantedId);
        if (!skill) throw new Error(`Could not find this skill in ${row.searchSource}.`);
        Object.assign(row, rowFromPreviewSkill(skill), {
          repoSource: { owner: preview.owner, repo: preview.repo, sha: preview.sha, ref: preview.ref, subpath: preview.subpath || '' },
          loaded: true,
        });
        row.exists = row.exists || state.known.has(row.skillId);
      } catch (error) {
        row.error = error.message || 'Could not read this skill.';
        row.unavailable = 'Unavailable';
        row.checked = false;
      } finally {
        row.loading = false;
        row.loadPromise = null;
      }
      softRefresh(row);
      return row;
    });
    return row.loadPromise;
  }

  function softRefresh(row) {
    if (!state.rows.includes(row)) return;
    renderRows();
    renderBar();
    if (state.previewKey === row.key) renderPanel();
    if (state.catEdit) focusCombo(false);
  }

  // ---------- uploads ----------

  async function sendUpload(items, name) {
    if (!items.length) return;
    const total = items.reduce((n, it) => n + it.file.size, 0);
    if (total > MAX_UPLOAD_FILE_BYTES) {
      resetResults('upload');
      state.phase = 'error';
      state.message = `That upload is ${formatBytes(total)}. The limit is about ${formatBytes(MAX_UPLOAD_FILE_BYTES)}.`;
      renderAll();
      return;
    }
    resetResults('upload');
    const seq = state.seq;
    state.phase = 'loading';
    state.message = 'Reading the upload...';
    input.value = '';
    renderAll();
    try {
      let payload;
      if (isSingleArchive(items)) {
        const file = items[0].file;
        payload = { name: file.name, archive: toBase64(await file.arrayBuffer()) };
      } else {
        const files = await Promise.all(items.map(async (it) => ({ path: it.path, content: toBase64(await it.file.arrayBuffer()) })));
        payload = { name: name || items[0].path.split('/')[0] || 'upload', files };
      }
      const p = await api('/api/upload/preview', payload);
      if (seq !== state.seq) return;
      state.uploadPayload = payload;
      state.source = { upload: payload.name };
      const row = newRow({
        key: p.id, skillId: p.id, name: p.name, description: p.description || '', kind: 'upload', source: payload.name, path: '',
        flags: { scripts: p.scripts || [], tooBig: false, tooManyFiles: false }, exists: !!p.exists,
        detail: { skillMd: p.skillMd || '', skillMdTruncated: !!p.skillMdTruncated, files: p.files || [], totalBytes: p.totalBytes || 0 },
      });
      row.checked = canToggleRow(row);
      state.rows = [row];
      state.phase = 'ready';
      renderAll();
    } catch (error) { fail(seq, error); }
  }

  // ---------- selection ----------

  function toggleRow(key, wanted) {
    const row = rowOf(key);
    if (!row) return;
    const next = toggleResult(row, wanted);
    if (next !== row.checked) {
      row.checked = next;
      if (state.pr.status !== 'submitting') state.pr = { status: 'idle', message: '', prs: [] };
      if (next && !row.loaded) loadRow(row);
    }
    updateRowStates();
    renderBar();
    syncPanelToggle();
  }

  function setAll(checked) {
    for (const row of state.rows) {
      if (!canToggleRow(row)) continue;
      row.checked = checked;
      if (checked && !row.loaded) loadRow(row);
    }
    if (state.pr.status !== 'submitting') state.pr = { status: 'idle', message: '', prs: [] };
    updateRowStates();
    renderBar();
    syncPanelToggle();
  }

  // ---------- preview panel ----------

  function openPreview(key, { focusRow = false } = {}) {
    const row = rowOf(key);
    if (!row) return;
    state.previewKey = key;
    state.navKey = key;
    if (!row.loaded) loadRow(row);
    renderChrome();
    updateRowStates();
    renderPanel();
    const el = rowEl(key);
    el?.scrollIntoView?.({ block: 'nearest' });
    if (focusRow) el?.focus({ preventScroll: true });
  }

  function closePanel() {
    state.previewKey = null;
    if (state.catEdit && state.catEdit.where !== 'row') state.catEdit = null;
    renderChrome();
    updateRowStates();
    renderPanel();
  }

  function moveHighlight(delta) {
    if (!state.rows.length) return;
    const from = state.rows.findIndex((row) => row.key === (state.previewKey || state.navKey));
    const next = moveIndex(from, delta, state.rows.length);
    if (next < 0) return;
    openPreview(state.rows[next].key, { focusRow: true });
  }

  // ---------- category combobox ----------

  function openCatEdit(key, where) {
    const row = rowOf(key);
    if (!row) return;
    state.catEdit = { key, where, value: row.category, typed: false, highlight: 0 };
    renderRows();
    renderPanel();
    focusCombo(true);
  }

  function focusCombo(selectAll) {
    const field = root.querySelector('.cat-combo-input');
    if (!field) return;
    field.focus();
    if (selectAll) field.select(); else field.setSelectionRange(field.value.length, field.value.length);
  }

  function endCatEdit() {
    state.catEdit = null;
    renderRows();
    renderPanel();
  }

  function chooseCategory(row, category) {
    if (category) row.category = category;
    state.catEdit = null;
    renderRows();
    renderPanel();
    renderBar();
  }

  function categoryControl(row, where) {
    const edit = state.catEdit;
    if (edit && edit.key === row.key && edit.where === where) return categoryCombo(row, edit);
    const btn = make('button', '', where === 'row' ? 'inline-cat-btn' : 'panel-cat-btn');
    btn.type = 'button';
    btn.append(document.createTextNode(row.category || 'Choose category'), document.createTextNode(' '), make('span', '▾', 'inline-cat-caret'));
    btn.title = 'Click to change category';
    btn.setAttribute('aria-label', `Category for ${row.skillId}: ${row.category || 'none'}`);
    btn.addEventListener('click', (event) => { event.stopPropagation(); openCatEdit(row.key, where); });
    return btn;
  }

  function categoryCombo(row, edit) {
    const wrap = make('span', '', 'cat-combo');
    const field = document.createElement('input');
    field.className = 'cat-combo-input';
    field.value = edit.value;
    field.setAttribute('aria-label', `Edit category for ${row.skillId}`);
    field.setAttribute('role', 'combobox');
    field.setAttribute('aria-expanded', 'true');
    const menu = make('div', '', 'cat-combo-menu');
    menu.setAttribute('role', 'listbox');
    const options = categoryOptions(state.categories, edit.typed ? edit.value : '');
    if (!options.length) menu.append(make('div', 'No matching category', 'cat-combo-empty'));
    options.forEach((cat, index) => {
      const opt = make('button', '', `cat-combo-opt${index === edit.highlight ? ' is-highlighted' : ''}`);
      opt.type = 'button';
      opt.append(make('span', cat), make('span', cat === row.category ? 'current' : ''));
      opt.addEventListener('mousedown', (event) => { event.preventDefault(); chooseCategory(row, cat); });
      menu.append(opt);
    });
    field.addEventListener('click', (event) => event.stopPropagation());
    field.addEventListener('input', () => {
      Object.assign(state.catEdit, { value: field.value, typed: true, highlight: 0 });
      renderRows();
      renderPanel();
      focusCombo(false);
    });
    field.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); endCatEdit(); return; }
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault(); event.stopPropagation();
        const delta = event.key === 'ArrowDown' ? 1 : -1;
        state.catEdit.highlight = Math.min(Math.max(0, options.length - 1), Math.max(0, edit.highlight + delta));
        renderRows(); renderPanel(); focusCombo(false);
        return;
      }
      if (event.key === 'Enter') {
        event.preventDefault(); event.stopPropagation();
        const choice = options[edit.highlight] ?? options[0];
        if (choice) chooseCategory(row, choice); else endCatEdit();
        return;
      }
      event.stopPropagation();
    });
    field.addEventListener('blur', () => {
      setTimeout(() => {
        if (state.catEdit === edit && !document.activeElement?.classList?.contains('cat-combo-input')) endCatEdit();
      }, 120);
    });
    wrap.append(field, menu);
    return wrap;
  }

  // ---------- rendering ----------

  function renderAll() {
    renderChrome();
    renderSummary();
    renderRows();
    renderBar();
    renderPanel();
  }

  function renderChrome() {
    const empty = state.phase === 'empty';
    pane.classList.toggle('is-empty', empty);
    pane.classList.toggle('is-results', !empty);
    $('add-title').hidden = !empty;
    $('add-helper').hidden = !empty;
    $('add-examples').hidden = !empty;
    results.hidden = empty;
    const text = input.value.trim();
    const intent = detectIntent(text);
    pill.hidden = intent === 'empty';
    pill.textContent = intentLabel(intent);
    kbd.hidden = !!text;
    clearBtn.hidden = !text && empty;
    $('add-write-note').hidden = !state.status || canWrite() || !empty;
    const open = !!currentRow();
    panel.hidden = !open;
    root.classList.toggle('has-panel', open);
  }

  function renderSummary() {
    summary.replaceChildren();
    const ready = state.phase === 'ready';
    $('add-select-all').hidden = !ready || !state.rows.some(canToggleRow);
    $('add-clear-selection').hidden = !ready || !state.rows.some((row) => row.checked && canToggleRow(row));
    notice.hidden = !state.notice;
    notice.textContent = state.notice;
    if (state.phase === 'loading' || state.phase === 'error') {
      summary.append(make('span', state.phase === 'loading' ? state.message : 'Could not load results', state.phase === 'error' ? 'add-meta-error' : ''));
      return;
    }
    if (!ready) return;
    if (state.kind === 'github' && state.source) {
      const s = state.source;
      const text = githubSummary(s, state.rows.length);
      const head = `${s.owner}/${s.repo}`;
      summary.append(make('strong', head), make('span', text.slice(head.length), 'add-meta-sha'));
    } else if (state.kind === 'skillssh') {
      const text = searchSummary(state.rows.length, state.query);
      const head = pluralize(state.rows.length, 'result');
      summary.append(make('strong', head), document.createTextNode(text.slice(head.length)));
    } else if (state.kind === 'upload') {
      summary.append(make('strong', state.source.upload), document.createTextNode(` · ${pluralize(state.rows.length, 'skill')} found`));
    }
  }

  function flagFor(row) {
    if (row.prNumber) return { text: `In PR #${row.prNumber}`, cls: 'flag-in-pr' };
    if (row.exists) return { text: 'In library', cls: 'flag-in-lib' };
    if (row.unavailable) return { text: row.unavailable, cls: 'flag-in-lib', title: row.error };
    if (row.flags.tooBig) return { text: 'Too big', cls: 'flag-script', title: 'This skill is over 5 MiB, so it cannot be added.' };
    if (row.flags.tooManyFiles) return { text: 'Too many files', cls: 'flag-script', title: 'This skill has more than 200 files, so it cannot be added.' };
    if (row.loading) return { text: 'Reading...', cls: 'flag-in-lib' };
    const scripts = scriptFlagLabel(row.flags.scripts.length);
    if (scripts) return { text: scripts, cls: 'flag-script' };
    return null;
  }

  function buildRow(row) {
    const el = make('div', '', 'add-row');
    el.dataset.id = row.key;
    el.setAttribute('role', 'row');
    el.tabIndex = -1;
    const off = !canToggleRow(row);
    if (row.exists || row.unavailable || isBlocked(row)) el.classList.add('is-disabled');
    if (row.key === state.previewKey) el.classList.add('is-selected');

    const check = make('div', '', 'cell-check');
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.checked = row.checked || !!row.prNumber;
    box.disabled = off;
    box.setAttribute('aria-label', row.exists ? `${row.skillId} already in library` : `Select ${row.skillId}`);
    box.addEventListener('click', (event) => event.stopPropagation());
    box.addEventListener('change', () => toggleRow(row.key, box.checked));
    check.append(box);

    const cat = make('div', '', 'cell-cat');
    if (!row.exists && !row.unavailable) {
      if (row.prNumber) cat.append(make('span', row.category, 'add-cat-static'));
      else cat.append(categoryControl(row, 'row'));
    }

    const cells = [check, make('div', row.skillId, 'add-cell-name'), make('div', row.description, 'add-cell-desc'), cat];
    cells[1].title = row.skillId;
    cells[2].title = row.description;
    if (hasMultipleSources(state.rows)) cells.push(make('div', row.source, 'add-cell-source'));
    const flag = make('div', '', 'add-cell-flag');
    const f = flagFor(row);
    if (f) { const span = make('span', f.text, f.cls); if (f.title) span.title = f.title; flag.append(span); }
    else if (row.kind === 'search') flag.append(make('span', formatInstalls(row.installs), 'flag-installs'));
    cells.push(flag);
    el.append(...cells);

    el.addEventListener('click', () => openPreview(row.key));
    el.addEventListener('focus', () => { state.navKey = row.key; });
    el.addEventListener('keydown', (event) => {
      if (event.target === el && event.key === 'Enter') { event.preventDefault(); openPreview(row.key); }
    });
    return el;
  }

  function renderRows() {
    const focused = document.activeElement?.closest?.('.add-row')?.dataset.id;
    const ready = state.phase === 'ready';
    stateMsg.hidden = !(state.phase === 'loading' || state.phase === 'error' || (ready && !state.rows.length));
    stateMsg.textContent = state.phase === 'ready' ? 'No skills found.' : state.message;
    stateMsg.classList.toggle('is-error', state.phase === 'error');
    grid.hidden = !ready || !state.rows.length;
    const multi = hasMultipleSources(state.rows);
    grid.classList.toggle('has-source', multi);
    const heads = ['', 'Skill', 'Description', 'Category', ...(multi ? ['Source'] : []), 'Flags'];
    gridHead.replaceChildren(...heads.map((label) => {
      const cell = make('div', label);
      cell.setAttribute('role', 'columnheader');
      if (label === 'Description') cell.className = 'add-col-desc';
      if (label === 'Source') cell.className = 'add-col-source';
      return cell;
    }));
    rowsBox.replaceChildren(...state.rows.map(buildRow));
    if (focused && !state.catEdit) rowEl(focused)?.focus({ preventScroll: true });
    renderSummary();
  }

  function updateRowStates() {
    for (const el of rowsBox.children) {
      const row = rowOf(el.dataset.id);
      if (!row) continue;
      el.classList.toggle('is-selected', row.key === state.previewKey);
      const box = el.querySelector('input[type="checkbox"]');
      if (box) { box.checked = row.checked || !!row.prNumber; box.disabled = !canToggleRow(row); }
    }
    renderSummary();
  }

  function syncPanelToggle() {
    const box = panel.querySelector('.p-select-toggle input');
    const row = currentRow();
    if (box && row) { box.checked = row.checked || !!row.prNumber; box.disabled = !canToggleRow(row); }
  }

  function barIssue() {
    if (!canWrite()) return state.status?.reason || 'Adding needs a GitHub token on the server.';
    return selectionIssue(state.rows, state.known, state.categories);
  }

  function renderBar() {
    const picked = selectedRows(state.rows);
    const pr = state.pr;
    const showSuccess = pr.status === 'success' && picked.length === 0;
    const visible = state.phase === 'ready' && (picked.length > 0 || showSuccess);
    bar.hidden = !visible;
    bar.classList.toggle('is-success', showSuccess);
    bar.replaceChildren();
    if (!visible) return;
    if (showSuccess) {
      const left = make('div', '', 'pr-confirm-left');
      const ids = pr.prs.flatMap((p) => p.ids);
      const numbers = pr.prs.map((p) => `#${p.number}`);
      left.append(
        make('span', '', 'status-dot dot-ok'),
        make('strong', pr.prs.length === 1 ? `Pull request ${numbers[0]} opened` : `${pr.prs.length} pull requests opened (${numbers.join(', ')})`),
        make('span', `${ids.join(', ')} · Merge on GitHub to publish.`, 'pr-confirm-muted'),
      );
      left.firstChild.setAttribute('aria-hidden', 'true');
      const actions = make('div', '', 'pr-confirm-actions');
      const more = make('button', 'Add more', 'quiet-link-btn'); more.type = 'button'; more.id = 'add-more-btn';
      more.addEventListener('click', resetAll);
      actions.append(more);
      for (const p of pr.prs) {
        const link = make('a', `Review PR #${p.number} ↗`, 'btn-pr-link');
        link.href = p.url; link.target = '_blank'; link.rel = 'noopener noreferrer';
        actions.append(link);
      }
      bar.append(left, actions);
      return;
    }
    const left = make('div', '', 'add-bottom-summary');
    const issue = barIssue();
    if (pr.status === 'error') {
      const err = make('span', '', 'add-bar-error');
      err.append(document.createTextNode('PR failed · '));
      const retry = make('button', 'Retry', 'quiet-link-btn'); retry.type = 'button'; retry.id = 'add-retry-btn';
      retry.addEventListener('click', submitPr);
      err.append(retry);
      left.append(err, make('span', pr.message, 'add-bar-message'));
    } else if (issue) {
      left.append(make('span', issue, 'add-bar-issue'));
    } else {
      left.append(make('span', namesSummary(picked.map((row) => row.skillId)), 'add-bottom-names'));
      const clear = make('button', 'Clear selection', 'quiet-link-btn'); clear.type = 'button'; clear.id = 'add-bar-clear';
      clear.addEventListener('click', () => setAll(false));
      left.append(clear);
    }
    const button = make('button', pr.status === 'submitting' ? 'Opening pull request...' : barLabel(picked.length), 'btn-pr');
    button.type = 'button'; button.id = 'add-pr-btn';
    button.disabled = pr.status === 'submitting' || !!issue;
    button.addEventListener('click', submitPr);
    bar.append(left, button);
  }

  function inspectLink(row, path) {
    const src = row.repoSource;
    if (!src) return null;
    const full = [row.path, path].filter(Boolean).join('/').split('/').map(encodeURIComponent).join('/');
    return `https://github.com/${src.owner}/${src.repo}/blob/${src.sha}/${full}`;
  }

  function scriptWarning(row) {
    const scripts = row.flags.scripts;
    const box = make('div', '', 'script-warn-box');
    const title = make('p', '', 'script-warn-title');
    title.append(document.createTextNode(`Contains ${scripts.length} executable script${scripts.length === 1 ? '' : 's'}`));
    if (scripts.length === 1) title.append(document.createTextNode(': '), make('code', scripts[0]));
    box.append(title, make('p', 'Review scripts carefully before merging the pull request. Nothing runs during preview.', 'script-warn-body'));
    const sizes = new Map((row.detail?.files || []).map((file) => [file.path, file.size]));
    const total = scripts.reduce((n, path) => n + (sizes.get(path) || 0), 0);
    const toggle = make('button', '', 'script-warn-link'); toggle.type = 'button';
    const label = `${scripts.length === 1 ? 'Inspect script' : 'Inspect scripts'}${total ? ` (${formatBytes(total)})` : ''}`;
    const list = make('ul', '', 'script-list');
    for (const path of scripts.slice(0, 40)) {
      const li = make('li');
      li.append(make('code', path));
      if (sizes.has(path)) li.append(make('span', formatBytes(sizes.get(path)), 'file-size'));
      const href = inspectLink(row, path);
      if (href) { const a = make('a', 'View source'); a.href = href; a.target = '_blank'; a.rel = 'noopener noreferrer'; li.append(a); }
      list.append(li);
    }
    if (scripts.length > 40) list.append(make('li', `and ${scripts.length - 40} more`));
    const sync = () => {
      toggle.textContent = `${state.scriptsOpen ? '▾' : '▸'} ${label}`;
      toggle.setAttribute('aria-expanded', String(state.scriptsOpen));
      list.hidden = !state.scriptsOpen;
    };
    toggle.addEventListener('click', () => { state.scriptsOpen = !state.scriptsOpen; sync(); });
    sync();
    box.append(toggle, list);
    return box;
  }

  function updateRowText(row) {
    const el = rowEl(row.key);
    const name = el?.querySelector('.add-cell-name');
    if (name) { name.textContent = row.skillId; name.title = row.skillId; }
  }

  function detailsBlock(row) {
    const locked = !!row.prNumber;
    const files = row.detail?.files || [];
    const details = document.createElement('details');
    details.className = 'details-native details-block';
    details.open = state.detailsOpen;
    details.addEventListener('toggle', () => { state.detailsOpen = details.open; });
    const tagCount = parseTags(row.tags).length;
    const summary = document.createElement('summary');
    summary.append(
      make('span', 'Details & files'),
      make('span', `${row.category || 'no category'} · ${pluralize(tagCount, 'tag')} · ${pluralize(files.length, 'file')} (${formatBytes(row.detail?.totalBytes || 0)})`, 'details-summary-right'),
    );
    details.append(summary);
    const body = make('div', '', 'details-body');
    const dl = make('dl', '', 'meta-dl');

    dl.append(make('dt', 'Skill id'));
    const idDd = make('dd');
    const idField = document.createElement('input');
    idField.className = 'field-sm detail-field'; idField.value = row.skillId; idField.id = 'add-detail-id';
    idField.setAttribute('aria-label', 'Skill id');
    idField.disabled = locked || (row.exists && row.kind !== 'upload');
    const idNote = make('span', '', 'detail-note');
    const checkId = () => {
      const id = idField.value.trim();
      idNote.textContent = !isValidSkillId(id) ? 'Lowercase letters, digits and hyphens.' : state.known.has(id) ? `"${id}" is already in the library.` : '';
    };
    idField.addEventListener('input', () => {
      row.skillId = idField.value.trim();
      if (row.kind === 'upload') {
        const was = row.exists;
        row.exists = state.known.has(row.skillId);
        if (was !== row.exists) { renderRows(); syncPanelToggle(); }
      }
      checkId();
      updateRowText(row);
      panel.querySelector('.p-title').textContent = row.skillId;
      renderBar();
    });
    checkId();
    idDd.append(idField, idNote);
    dl.append(idDd);

    dl.append(make('dt', 'Category'));
    const catDd = make('dd');
    if (locked || row.exists) catDd.append(document.createTextNode(row.category || 'None'));
    else catDd.append(categoryControl(row, 'details'));
    dl.append(catDd);

    dl.append(make('dt', 'Tags'));
    const tagDd = make('dd');
    const tagField = document.createElement('input');
    tagField.className = 'field-sm detail-field'; tagField.value = row.tags; tagField.placeholder = 'comma, separated';
    tagField.setAttribute('aria-label', 'Tags (comma separated)');
    tagField.disabled = locked || row.exists;
    tagField.addEventListener('input', () => {
      row.tags = tagField.value;
      summary.lastChild.textContent = `${row.category || 'no category'} · ${pluralize(parseTags(row.tags).length, 'tag')} · ${pluralize(files.length, 'file')} (${formatBytes(row.detail?.totalBytes || 0)})`;
      renderBar();
    });
    tagDd.append(tagField);
    dl.append(tagDd);
    body.append(dl);

    const list = make('ul', '', 'files-list');
    for (const file of files.slice(0, 200)) {
      const li = make('li', '', 'file-row');
      li.append(make('span', file.path), make('span', file.size ? formatBytes(file.size) : '', 'file-size'));
      list.append(li);
    }
    if (!files.length) list.append(make('li', 'No file list available.', 'file-row'));
    body.append(list);
    details.append(body);
    const block = make('section', '', 'details-section');
    block.append(details);
    return block;
  }

  function panelSourceText(row) {
    if (row.repoSource) return sourceText(row.repoSource);
    if (row.kind === 'search') return `skills.sh · ${row.searchSource}`;
    return row.source;
  }

  function renderPanel() {
    const row = currentRow();
    if (!row) { panel.replaceChildren(); state.panelKey = null; return; }
    const previous = panel.querySelector('.panel-scroll');
    const keepScroll = state.panelKey === row.key && previous ? previous.scrollTop : 0;
    state.panelKey = row.key;
    const scroll = make('div', '', 'panel-scroll add-panel-scroll');
    const head = make('div', '', 'p-head');
    const close = make('button', '×', 'p-close'); close.type = 'button'; close.id = 'add-panel-close';
    close.setAttribute('aria-label', 'Close panel');
    close.addEventListener('click', closePanel);
    head.append(make('h1', row.skillId, 'p-title'), close);
    scroll.append(head);
    const sourceLine = make('div', '', 'p-source-line');
    sourceLine.append(make('span', panelSourceText(row)));
    scroll.append(sourceLine);

    const status = make('div', '', 'p-status-row');
    const label = make('label', '', 'p-select-toggle');
    const box = document.createElement('input'); box.type = 'checkbox';
    box.checked = row.checked || !!row.prNumber; box.disabled = !canToggleRow(row);
    box.addEventListener('change', () => toggleRow(row.key, box.checked));
    const labelText = row.prNumber ? `In PR #${row.prNumber}` : row.exists ? 'Already in library' : 'Selected for pull request';
    label.append(box, make('span', labelText));
    const actions = make('div', '', 'p-actions');
    if (!row.exists && !row.unavailable && !row.prNumber) actions.append(categoryControl(row, 'panel'));
    status.append(label, actions);
    scroll.append(status);

    if (row.loading || (!row.loaded && !row.error)) {
      scroll.append(make('p', 'Reading the skill...', 'add-sub'));
    } else if (row.error) {
      scroll.append(make('div', row.error, 'note warn'));
    } else {
      if (isBlocked(row)) scroll.append(make('div', row.flags.tooBig ? 'This skill is over 5 MiB, so it cannot be added.' : 'This skill has more than 200 files, so it cannot be added.', 'note warn'));
      if (row.flags.scripts.length) scroll.append(scriptWarning(row));
      const article = make('article', '', 'md-body');
      const md = (row.detail?.skillMd || '') + (row.detail?.skillMdTruncated ? '\n\n[truncated]' : '');
      article.innerHTML = renderSkillMarkdown(md, (row.detail?.files || []).map((file) => file.path));
      scroll.append(article);
      scroll.append(detailsBlock(row));
    }
    panel.replaceChildren(scroll);
    scroll.scrollTop = keepScroll;
  }

  // ---------- pull request ----------

  async function submitPr() {
    if (state.pr.status === 'submitting') return;
    if (barIssue()) return;
    state.pr = { status: 'submitting', message: '', prs: [] };
    renderBar();
    const done = [];
    try {
      await Promise.all(selectedRows(state.rows).map(loadRow));
      const picked = selectedRows(state.rows);
      if (!picked.length) throw new Error('None of the selected skills could be read.');
      const issue = selectionIssue(state.rows, state.known, state.categories);
      if (issue) throw new Error(issue);
      if (state.kind === 'upload') {
        const result = await api('/api/upload/pr', buildUploadPrBody(state.uploadPayload, picked[0]));
        done.push({ number: result.number, url: result.url, ids: [picked[0].skillId] });
        lockRows([picked[0]], result);
      } else {
        for (const group of groupBySource(picked)) {
          const result = await api('/api/github/pr', buildGithubPrBody(group));
          done.push({ number: result.number, url: result.url, ids: group.rows.map((row) => row.skillId) });
          lockRows(group.rows, result);
        }
      }
      state.pr = { status: 'success', message: '', prs: done };
    } catch (error) {
      state.pr = { status: 'error', message: error.message || 'Could not open the pull request.', prs: done };
    }
    renderRows();
    renderBar();
    renderPanel();
  }

  function lockRows(rows, result) {
    for (const row of rows) { row.prNumber = result.number; row.prUrl = result.url; row.checked = true; }
  }

  // ---------- input ----------

  function submitInput() {
    const text = input.value.trim();
    const intent = detectIntent(text);
    window.clearTimeout(debounceTimer);
    if (intent === 'empty') return;
    input.value = text;
    if (intent === 'github') runGithub(text); else runSearch(text);
  }

  function resetAll() {
    resetResults(null);
    state.phase = 'empty';
    state.searched = false;
    state.uploadPayload = null;
    state.query = '';
    input.value = '';
    renderAll();
    input.focus();
  }

  input.addEventListener('input', () => {
    renderChrome();
    window.clearTimeout(debounceTimer);
    const text = input.value.trim();
    if (state.searched && state.kind === 'skillssh' && detectIntent(text) === 'skillssh' && text.length >= MIN_SEARCH_LENGTH) {
      debounceTimer = window.setTimeout(() => runSearch(text), SEARCH_DEBOUNCE_MS);
    }
  });
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); submitInput(); }
  });
  input.addEventListener('paste', (event) => {
    const pasted = event.clipboardData?.getData('text') ?? '';
    if (detectIntent(pasted) !== 'github') return;
    event.preventDefault();
    input.value = pasted.trim();
    renderChrome();
    submitInput();
  });
  clearBtn.addEventListener('click', resetAll);
  $('add-select-all').addEventListener('click', () => setAll(true));
  $('add-clear-selection').addEventListener('click', () => setAll(false));
  for (const example of EXAMPLES) {
    const chip = make('button', example.text, `add-example${example.mono ? ' is-mono' : ''}`);
    chip.type = 'button';
    chip.addEventListener('click', () => { input.value = example.text; renderChrome(); submitInput(); });
    $('add-examples').append(chip);
  }

  // ---------- upload entry points ----------

  $('add-drop-link').addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', async () => {
    const list = [...fileInput.files];
    fileInput.value = '';
    await sendUpload(list.map((file) => ({ path: file.name, file })), list[0]?.name);
  });

  const hideOverlay = () => { dragDepth = 0; overlay.hidden = true; };
  window.addEventListener('dragenter', (event) => {
    if (!active() || !dragHasFiles(event.dataTransfer?.types)) return;
    event.preventDefault();
    dragDepth += 1;
    overlay.hidden = false;
  });
  window.addEventListener('dragover', (event) => {
    if (!active() || !dragHasFiles(event.dataTransfer?.types)) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
    overlay.hidden = false;
  });
  window.addEventListener('dragleave', (event) => {
    if (!active()) return;
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0 || event.relatedTarget === null) hideOverlay();
  });
  window.addEventListener('dragend', hideOverlay);
  window.addEventListener('drop', (event) => {
    if (!active() || !dragHasFiles(event.dataTransfer?.types)) return;
    event.preventDefault();
    hideOverlay();
    // Entries must be read synchronously, before the first await.
    const dt = event.dataTransfer;
    const entries = [...dt.items].filter((item) => item.kind === 'file').map((item) => item.webkitGetAsEntry?.());
    const plain = [...dt.files];
    (async () => {
      try {
        const out = [];
        if (entries.length && entries.every(Boolean)) for (const entry of entries) await walkEntry(entry, '', out);
        else for (const file of plain) out.push({ path: file.name, file });
        const folders = entries.filter((entry) => entry?.isDirectory);
        await sendUpload(out, folders.length === 1 && entries.length === 1 ? folders[0].name : out[0]?.file.name);
      } catch (error) {
        resetResults('upload');
        state.phase = 'error';
        state.message = error.message || 'Could not read the dropped items.';
        renderAll();
      }
    })();
  });

  // ---------- keyboard ----------

  document.addEventListener('keydown', (event) => {
    if (!active() || event.metaKey || event.ctrlKey || event.altKey) return;
    const target = document.activeElement;
    const typing = isTypingTarget(target?.tagName, target?.isContentEditable, target?.type);
    if (event.key === '/') {
      if (typing) return;
      event.preventDefault();
      input.focus();
      return;
    }
    if (event.key === 'Escape') {
      if (!overlay.hidden) { hideOverlay(); return; }
      if (state.previewKey) { event.preventDefault(); closePanel(); return; }
      if (state.catEdit) { event.preventDefault(); endCatEdit(); return; }
      if (target === input) input.blur();
      return;
    }
    if (typing) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (!state.rows.length || state.phase !== 'ready') return;
      event.preventDefault();
      moveHighlight(event.key === 'ArrowDown' ? 1 : -1);
      return;
    }
    if (event.key === ' ' || event.key === 'Spacebar') {
      if (target && target !== document.body && !target.classList?.contains('add-row')) return;
      const key = target?.closest?.('.add-row')?.dataset.id ?? state.previewKey;
      if (!key) return;
      event.preventDefault();
      toggleRow(key);
    }
  });

  renderAll();
  loadContext();
  input.focus();
  return { focus: () => input.focus() };
}
