import { renderSkillMarkdown } from './markdown.js';
import { detectIntent, intentLabel } from './addIntent.js';
import {
  canSelect, defaultCategory, formatBytes, githubSummary, nextRowIndex, parseTags,
  scriptFlag, selectedRows, selectionIssue, showSourceColumn, toggleSelection, validSkillId,
} from './addHelpers.js';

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
const isArchiveName = (name) => /\.(zip|skill)$/i.test(name);
const isMarkdownName = (name) => /\.md$/i.test(name);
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

function decodeBase64Text(value) {
  try {
    const bin = atob(value);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return '';
  }
}

export function mountAddView(root) {
  const state = {
    status: null,
    categories: [],
    known: new Set(),
    query: '',
    submitted: false,
    intent: 'empty',
    rows: [],
    preview: null,
    uploadPayload: null,
    uploadFiles: {},
    openKey: '',
    detailsOpen: false,
    inspectOpen: false,
    catEdit: null,
    busy: false,
    error: '',
    notice: '',
    searched: false,
    pr: null,
    prError: '',
    prBusy: false,
    debounce: 0,
  };

  let input, pane, overlay, fileInput, dropDepth = 0;

  const workspace = () => document.getElementById('workspace');
  const addVisible = () => (location.hash || '#skills') === '#add';

  function defaultCat() {
    return defaultCategory(state.categories);
  }

  function rowByKey(key) {
    return state.rows.find((row) => row.key === key);
  }

  function currentRow() {
    return rowByKey(state.openKey) || null;
  }

  function syncPanelClass() {
    const open = addVisible() && !!state.openKey;
    workspace()?.classList.toggle('has-panel', open || (!addVisible() && !!document.getElementById('detail-panel') && !document.getElementById('detail-panel').hidden));
    if (addVisible()) workspace()?.classList.toggle('has-panel', !!state.openKey);
  }

  async function loadContext() {
    try { state.status = await api('/api/github/status'); }
    catch { state.status = { canWrite: false, reason: 'Could not check whether adding is enabled.' }; }
    state.categories = state.status.categories || [];
    state.known = new Set(state.status.existingIds || []);
    render();
  }

  function githubRow(preview, skill) {
    const sha = preview.sha;
    return {
      key: `gh:${preview.owner}/${preview.repo}:${skill.path || '.'}:${skill.id}`,
      kind: 'github',
      id: skill.id,
      name: skill.name || skill.id,
      description: skill.description || '',
      category: defaultCat(),
      tags: '',
      checked: false,
      submitted: false,
      exists: !!skill.exists,
      tooBig: !!skill.flags?.tooBig,
      tooManyFiles: !!skill.flags?.tooManyFiles,
      unavailable: false,
      scripts: skill.flags?.scripts || [],
      files: skill.files || [],
      skillMd: skill.skillMd || '',
      skillMdTruncated: !!skill.skillMdTruncated,
      sourceKey: `${preview.owner}/${preview.repo}@${sha}`,
      sourceLabel: `${preview.owner}/${preview.repo}@${String(sha).slice(0, 7)}`,
      panelSource: `${preview.owner}/${preview.repo}@${String(sha).slice(0, 7)}`,
      panelRef: preview.ref === 'HEAD' ? 'default branch' : preview.ref,
      github: { owner: preview.owner, repo: preview.repo, sha, ref: preview.ref, path: skill.path },
      scriptText: {},
    };
  }

  function searchPlaceholderRow(item) {
    const github = !!item.github;
    return {
      key: `ssh:${item.source}/${item.skillId}`,
      kind: 'search',
      id: item.skillId,
      name: item.name || item.skillId,
      description: github ? 'Loading preview...' : 'Not on GitHub, cannot be added',
      category: defaultCat(),
      tags: '',
      checked: false,
      submitted: false,
      exists: state.known.has(item.skillId),
      tooBig: false,
      tooManyFiles: false,
      unavailable: !github,
      scripts: [],
      files: [],
      skillMd: '',
      skillMdTruncated: false,
      sourceKey: `skills.sh:${item.source}`,
      sourceLabel: `skills.sh · ${item.source}`,
      panelSource: item.source,
      panelRef: '',
      search: item,
      github: null,
      scriptText: {},
      previewing: github,
    };
  }

  function applyPreviewToSearchRow(row, preview) {
    const skill = preview.skills[0];
    if (!skill) {
      row.previewing = false;
      row.unavailable = true;
      row.description = preview.notice || 'No matching skill found in that repository.';
      return;
    }
    const next = githubRow(preview, skill);
    Object.assign(row, {
      kind: 'github',
      id: skill.id,
      name: skill.name || skill.id,
      description: skill.description || '',
      exists: !!skill.exists,
      tooBig: next.tooBig,
      tooManyFiles: next.tooManyFiles,
      unavailable: false,
      scripts: next.scripts,
      files: next.files,
      skillMd: next.skillMd,
      skillMdTruncated: next.skillMdTruncated,
      sourceKey: `skills.sh:${preview.owner}/${preview.repo}`,
      sourceLabel: `skills.sh · ${preview.owner}/${preview.repo}`,
      panelSource: `${preview.owner}/${preview.repo}@${String(preview.sha).slice(0, 7)}`,
      panelRef: next.panelRef,
      github: next.github,
      previewing: false,
    });
    if (row.exists) row.checked = false;
  }

  function uploadRow(preview, payload, name) {
    const files = {};
    if (payload.files) {
      for (const script of preview.scripts || []) {
        const hit = payload.files.find((file) => file.path === script || file.path.endsWith(`/${script}`));
        if (hit) files[script] = decodeBase64Text(hit.content);
      }
    } else if (payload.archive && /\.md$/i.test(payload.name || '')) {
      files['SKILL.md'] = decodeBase64Text(payload.archive);
    }
    return {
      key: `up:${preview.id}`,
      kind: 'upload',
      id: preview.id,
      name: preview.name || preview.id,
      description: preview.description || '',
      category: defaultCat(),
      tags: '',
      checked: !preview.exists,
      submitted: false,
      exists: !!preview.exists,
      tooBig: false,
      tooManyFiles: false,
      unavailable: false,
      scripts: preview.scripts || [],
      files: preview.files || [],
      skillMd: preview.skillMd || '',
      skillMdTruncated: !!preview.skillMdTruncated,
      sourceKey: name,
      sourceLabel: name,
      panelSource: name,
      panelRef: 'upload',
      github: null,
      scriptText: files,
    };
  }

  async function previewGithub(source) {
    if (state.busy) return;
    state.busy = true;
    state.error = '';
    state.notice = '';
    state.pr = null;
    state.prError = '';
    state.openKey = '';
    state.intent = 'github';
    state.submitted = true;
    state.query = source;
    render();
    try {
      const preview = await api('/api/github/preview', { source });
      state.preview = preview;
      state.uploadPayload = null;
      state.rows = preview.skills.map((skill) => githubRow(preview, skill));
      if (preview.notice) state.notice = preview.notice;
      if (state.rows.length === 1 && canSelect(state.rows[0])) state.rows[0].checked = true;
    } catch (error) {
      state.rows = [];
      state.preview = null;
      state.error = error.message;
    } finally {
      state.busy = false;
      render();
    }
  }

  async function previewSearchHit(row) {
    if (!row?.search?.github || row.github) return row;
    row.previewing = true;
    try {
      const preview = await api('/api/github/preview', { source: row.search.source, skillId: row.search.skillId });
      applyPreviewToSearchRow(row, preview);
    } catch (error) {
      row.previewing = false;
      row.unavailable = true;
      row.description = error.message;
    }
    return row;
  }

  async function searchSkillsSh(query) {
    if (state.busy) return;
    const q = query.trim();
    if (q.length < 2) { state.error = 'Type at least 2 characters.'; state.submitted = true; state.intent = 'skillssh'; render(); return; }
    state.busy = true;
    state.error = '';
    state.notice = '';
    state.pr = null;
    state.prError = '';
    state.openKey = '';
    state.intent = 'skillssh';
    state.submitted = true;
    state.searched = true;
    state.query = q;
    state.preview = null;
    state.uploadPayload = null;
    render();
    try {
      const data = await api(`/api/skillssh/search?q=${encodeURIComponent(q)}&limit=30`);
      state.rows = (data.skills || []).map(searchPlaceholderRow);
      if (!state.rows.length) state.notice = 'No skills found.';
      render();
      await Promise.all(state.rows.filter((row) => row.search?.github).map((row) => previewSearchHit(row)));
    } catch (error) {
      state.rows = [];
      state.error = error.message;
    } finally {
      state.busy = false;
      render();
    }
  }

  async function uploadPreview(payload, name) {
    if (state.busy) return;
    state.busy = true;
    state.error = '';
    state.notice = '';
    state.pr = null;
    state.prError = '';
    state.openKey = '';
    state.intent = 'upload';
    state.submitted = true;
    state.query = name;
    render();
    try {
      const preview = await api('/api/upload/preview', payload);
      state.uploadPayload = payload;
      state.preview = null;
      state.rows = [uploadRow(preview, payload, name)];
      state.openKey = state.rows[0].key;
    } catch (error) {
      state.rows = [];
      state.uploadPayload = null;
      state.error = error.message;
    } finally {
      state.busy = false;
      render();
    }
  }

  async function sendUpload(items, name) {
    if (!items.length) return;
    if (items.length === 1 && (isArchiveName(items[0].file.name) || isMarkdownName(items[0].file.name)) && items[0].path === items[0].file.name) {
      const file = items[0].file;
      return uploadPreview({ name: file.name, archive: toBase64(await file.arrayBuffer()) }, file.name);
    }
    const files = await Promise.all(items.map(async (it) => ({ path: it.path, content: toBase64(await it.file.arrayBuffer()) })));
    return uploadPreview({ name: name || items[0].path.split('/')[0] || 'upload', files }, name || items[0].path.split('/')[0] || 'upload');
  }

  function submitQuery(value, fromPaste) {
    const intent = detectIntent(value);
    state.query = String(value ?? '').trim();
    if (intent.kind === 'empty') return;
    if (intent.kind === 'github') previewGithub(intent.source);
    else searchSkillsSh(intent.source);
  }

  function resetAll() {
    clearTimeout(state.debounce);
    state.query = '';
    state.submitted = false;
    state.intent = 'empty';
    state.rows = [];
    state.preview = null;
    state.uploadPayload = null;
    state.openKey = '';
    state.detailsOpen = false;
    state.inspectOpen = false;
    state.catEdit = null;
    state.error = '';
    state.notice = '';
    state.pr = null;
    state.prError = '';
    state.searched = false;
    render();
    input?.focus();
  }

  function selectAll() {
    for (const row of state.rows) if (canSelect(row)) row.checked = true;
    render();
  }

  function clearSelection() {
    for (const row of state.rows) if (!row.submitted) row.checked = false;
    render();
  }

  async function openPanel(key) {
    const row = rowByKey(key);
    if (!row) return;
    if (row.kind === 'search' && row.search?.github && !row.github) {
      state.openKey = key;
      render();
      await previewSearchHit(row);
    }
    state.openKey = key;
    state.detailsOpen = false;
    state.inspectOpen = false;
    render();
  }

  function closePanel() {
    state.openKey = '';
    state.detailsOpen = false;
    state.inspectOpen = false;
    state.catEdit = null;
    render();
  }

  function problems() {
    return { picked: selectedRows(state.rows), issue: selectionIssue(state.rows, state.known) };
  }

  async function openPullRequest() {
    const { picked, issue } = problems();
    if (!picked.length || issue || !state.status?.canWrite) return;
    state.prBusy = true;
    state.prError = '';
    render();
    try {
      const uploads = picked.filter((row) => row.kind === 'upload');
      const github = picked.filter((row) => row.kind !== 'upload');
      if (uploads.length && github.length) throw new Error('Open uploaded skills and GitHub skills in separate pull requests.');
      if (uploads.length > 1) throw new Error('Upload one skill at a time.');
      let result;
      if (uploads.length === 1) {
        const row = uploads[0];
        result = await api('/api/upload/pr', {
          ...state.uploadPayload,
          id: row.id,
          category: row.category,
          tags: parseTags(row.tags),
        });
      } else {
        const groups = new Map();
        for (const row of github) {
          if (!row.github) throw new Error(`Preview ${row.id} before opening a pull request.`);
          const key = `${row.github.owner}/${row.github.repo}@${row.github.sha}`;
          if (!groups.has(key)) groups.set(key, []);
          groups.get(key).push(row);
        }
        const opened = [];
        for (const rows of groups.values()) {
          const first = rows[0].github;
          const one = await api('/api/github/pr', {
            owner: first.owner, repo: first.repo, sha: first.sha, ref: first.ref,
            skills: rows.map((row) => ({ path: row.github.path, id: row.id, category: row.category, tags: parseTags(row.tags) })),
          });
          opened.push(one);
          for (const row of rows) { row.submitted = true; row.prNumber = one.number; row.checked = true; }
        }
        result = opened[opened.length - 1];
        result.opened = opened;
      }
      if (uploads.length === 1) {
        uploads[0].submitted = true;
        uploads[0].prNumber = result.number;
        uploads[0].checked = true;
      }
      state.pr = result;
    } catch (error) {
      state.prError = error.message;
    } finally {
      state.prBusy = false;
      render();
    }
  }

  function renderCombo(host, row) {
    const edit = state.catEdit;
    const inputEl = document.createElement('input');
    inputEl.className = 'cat-combo-input';
    inputEl.value = edit.value;
    inputEl.setAttribute('aria-label', `Edit category for ${row.id}`);
    const menu = make('div', '', 'cat-combo-menu');
    menu.setAttribute('role', 'listbox');
    const q = edit.value.trim().toLowerCase();
    const shown = state.categories.filter((cat) => !q || cat.includes(q));
    shown.forEach((cat, index) => {
      const opt = make('button', '', `cat-combo-opt${index === edit.highlight ? ' is-highlighted' : ''}`);
      opt.type = 'button';
      opt.append(make('span', cat), make('span', cat === row.category ? 'current' : ''));
      opt.addEventListener('mousedown', (event) => { event.preventDefault(); row.category = cat; state.catEdit = null; render(); });
      menu.append(opt);
    });
    inputEl.addEventListener('input', () => { state.catEdit.value = inputEl.value; state.catEdit.highlight = 0; render(); restoreComboFocus(); });
    inputEl.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') { event.preventDefault(); state.catEdit = null; render(); }
      if (event.key === 'ArrowDown') { event.preventDefault(); state.catEdit.highlight = Math.min(shown.length - 1, edit.highlight + 1); render(); restoreComboFocus(); }
      if (event.key === 'ArrowUp') { event.preventDefault(); state.catEdit.highlight = Math.max(0, edit.highlight - 1); render(); restoreComboFocus(); }
      if (event.key === 'Enter') {
        event.preventDefault();
        const cat = shown[edit.highlight] || shown[0];
        if (cat) { row.category = cat; state.catEdit = null; render(); }
      }
    });
    inputEl.addEventListener('blur', () => { setTimeout(() => { if (state.catEdit?.key === row.key) { state.catEdit = null; render(); } }, 120); });
    host.append(inputEl, menu);
  }

  function restoreComboFocus() {
    const combo = root.querySelector('.cat-combo-input') || document.querySelector('#add-panel .cat-combo-input');
    if (combo) { combo.focus(); combo.setSelectionRange(combo.value.length, combo.value.length); }
  }

  function categoryControl(row, where) {
    const wrap = make('div', where === 'row' ? 'add-cat-cell' : 'p-actions add-cat-cell');
    if (state.catEdit && state.catEdit.key === row.key && state.catEdit.where === where) {
      renderCombo(wrap, row);
      return wrap;
    }
    const btn = make('button', '', where === 'row' ? 'inline-cat-btn' : 'panel-cat-btn');
    btn.type = 'button';
    btn.disabled = row.exists || row.submitted;
    btn.append(document.createTextNode(row.category || 'category'));
    if (!btn.disabled) btn.append(make('span', '▾', 'inline-cat-caret'));
    btn.addEventListener('click', (event) => {
      event.stopPropagation();
      if (btn.disabled) return;
      state.catEdit = { key: row.key, where, value: row.category, highlight: 0 };
      render();
      restoreComboFocus();
    });
    wrap.append(btn);
    return wrap;
  }

  function inputBox(compact) {
    const box = make('div', '', 'add-input-box');
    const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    icon.setAttribute('viewBox', '0 0 24 24');
    icon.setAttribute('aria-hidden', 'true');
    icon.innerHTML = '<circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/>';
    input = document.createElement('input');
    input.id = 'add-input';
    input.type = 'text';
    input.placeholder = 'Paste a GitHub link or search skills.sh';
    input.setAttribute('aria-label', 'Paste a GitHub link or search skills.sh');
    input.autocomplete = 'off';
    input.spellcheck = false;
    input.value = state.query;
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') { event.preventDefault(); submitQuery(input.value); }
    });
    input.addEventListener('input', () => {
      state.query = input.value;
      if (state.searched && detectIntent(input.value).kind === 'skillssh') {
        clearTimeout(state.debounce);
        state.debounce = setTimeout(() => submitQuery(input.value), 250);
      }
    });
    input.addEventListener('paste', () => {
      setTimeout(() => {
        const intent = detectIntent(input.value);
        if (intent.kind === 'github') submitQuery(input.value, true);
      }, 0);
    });
    box.append(icon, input);
    if (!compact) {
      const kbd = make('kbd', '/');
      box.append(kbd);
    } else if (state.submitted && state.intent !== 'empty') {
      box.append(make('span', intentLabel(state.intent), 'intent-pill'));
      const clear = make('button', '×', 'input-clear-btn');
      clear.type = 'button';
      clear.setAttribute('aria-label', 'Clear');
      clear.addEventListener('click', resetAll);
      box.append(clear);
    }
    return box;
  }

  function dropLink() {
    const btn = make('button', '', 'drop-link');
    btn.type = 'button';
    btn.append(document.createTextNode('or drop a '), make('span', '.zip'));
    btn.addEventListener('click', () => fileInput.click());
    return btn;
  }

  function renderEmpty() {
    const wrap = make('div', '', 'add-empty-wrap');
    const inner = make('div', '', 'add-empty-inner');
    inner.append(make('h1', 'Add skills', 'add-page-title'));
    const row = make('div', '', 'add-input-row');
    row.append(inputBox(false), dropLink());
    inner.append(row);
    inner.append(make('p', 'Every addition opens a pull request. Nothing publishes until merged.', 'add-helper'));
    if (state.status && !state.status.canWrite) {
      const note = make('div', '', 'note warn');
      note.append(make('strong', 'Adding is turned off. '), document.createTextNode(state.status.reason || 'Adding needs a GitHub token on the server.'));
      inner.append(note);
    }
    if (state.error) inner.append(make('div', state.error, 'note warn'));
    const examples = make('div', '', 'add-examples');
    examples.append(make('span', 'Try:', 'add-examples-label'));
    for (const [label, mono] of [['anthropics/skills', true], ['EveryInc/compound-engineering-plugin', true], ['release notes', false], ['frontend design', false]]) {
      const chip = make('button', label, `example-chip add-example${mono ? ' is-mono' : ''}`);
      chip.type = 'button';
      chip.addEventListener('click', () => { state.query = label; submitQuery(label); });
      examples.append(chip);
    }
    inner.append(examples);
    wrap.append(inner);
    pane.append(wrap);
  }

  function renderHeader() {
    const strip = make('div', '', 'add-header-strip');
    const row = make('div', '', 'add-input-row');
    row.append(inputBox(true), dropLink());
    strip.append(row);
    const meta = make('div', '', 'add-meta-row');
    const source = make('div', '', 'add-meta-source');
    if (state.busy) source.append(make('strong', state.intent === 'skillssh' ? 'Searching...' : 'Reading...'));
    else if (state.intent === 'github' && state.preview) {
      const summary = githubSummary(state.preview, state.rows.length, state.rows.filter((item) => !item.exists).length);
      source.append(make('strong', summary.title), make('span', summary.meta, 'add-meta-sha'), make('span', summary.rest));
    } else if (state.intent === 'skillssh') {
      source.append(make('strong', `${state.rows.length} result${state.rows.length === 1 ? '' : 's'}`), make('span', `on skills.sh for "${state.query}"`));
    } else if (state.intent === 'upload' && state.rows[0]) {
      source.append(make('strong', state.rows[0].sourceLabel), make('span', '· 1 skill found'));
    }
    meta.append(source);
    const actions = make('div', '', 'add-meta-actions');
    if (state.pr) {
      const more = make('button', 'Add another source', 'quiet-link-btn'); more.type = 'button';
      more.addEventListener('click', resetAll);
      actions.append(more);
    } else if (state.rows.length) {
      const all = make('button', 'Select all', 'quiet-link-btn'); all.type = 'button';
      const clear = make('button', 'Clear', 'quiet-link-btn'); clear.type = 'button';
      all.addEventListener('click', selectAll);
      clear.addEventListener('click', clearSelection);
      actions.append(all, clear);
    }
    meta.append(actions);
    strip.append(meta);
    if (state.status && !state.status.canWrite) strip.append(make('div', state.status.reason || 'Adding is turned off.', 'note warn'));
    if (state.error) strip.append(make('div', state.error, 'note warn'));
    if (state.notice) strip.append(make('div', state.notice, 'note'));
    pane.append(strip);
  }

  function renderResults() {
    const scroll = make('div', '', 'add-list-scroll');
    const withSource = showSourceColumn(state.rows);
    const grid = make('div', '', `add-grid${withSource ? ' has-source' : ' no-source'}`);
    grid.id = 'add-results';
    grid.setAttribute('role', 'table');
    const head = make('div', '', 'add-grid-head');
    head.setAttribute('role', 'row');
    head.append(make('div'), make('div', 'Skill'), make('div', 'Description', 'add-col-desc'), make('div', 'Category'));
    if (withSource) head.append(make('div', 'Source', 'add-col-source'));
    head.append(make('div', 'Flags'));
    grid.append(head);
    for (const row of state.rows) {
      const el = make('div', '', `add-row${state.openKey === row.key ? ' is-selected' : ''}${row.exists || row.unavailable ? ' is-disabled' : ''}`);
      el.dataset.id = row.id;
      el.dataset.key = row.key;
      el.setAttribute('role', 'row');
      el.tabIndex = 0;
      const check = make('div', '', 'cell-check');
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.checked = row.checked && (canSelect(row) || row.submitted);
      box.disabled = !canSelect(row);
      box.setAttribute('aria-label', row.exists ? `${row.id} already in library` : `Select ${row.id}`);
      box.addEventListener('click', (event) => event.stopPropagation());
      box.addEventListener('change', () => { if (canSelect(row)) row.checked = box.checked; render(); });
      check.append(box);
      el.append(check, make('div', row.id, 'add-cell-name'), make('div', row.description, 'add-cell-desc'), categoryControl(row, 'row'));
      if (withSource) el.append(make('div', row.sourceLabel, 'add-cell-source'));
      const flags = make('div', '', 'add-cell-flag');
      if (row.submitted) flags.append(make('span', `In PR #${row.prNumber || state.pr?.number}`, 'flag-in-pr'));
      else if (row.exists) flags.append(make('span', 'In library', 'flag-in-lib'));
      else if (row.tooBig) flags.append(make('span', 'Too big', 'flag-script'));
      else if (row.tooManyFiles) flags.append(make('span', 'Too many files', 'flag-script'));
      else if (row.scripts.length) flags.append(make('span', scriptFlag(row.scripts.length), 'flag-script'));
      el.append(flags);
      el.addEventListener('click', (event) => {
        if (event.target.closest('button, input, .cat-combo-menu')) return;
        openPanel(row.key);
      });
      grid.append(el);
    }
    if (!state.rows.length && !state.busy && !state.error) grid.append(make('div', 'No skills to show.', 'empty-row'));
    scroll.append(grid);
    pane.append(scroll);
  }

  function renderBar() {
    const picked = selectedRows(state.rows);
    if (state.pr) {
      const bar = make('div', '', 'add-bottom-bar is-success');
      bar.id = 'add-pr-bar';
      bar.setAttribute('role', 'status');
      const left = make('div', '', 'pr-confirm-left');
      left.append(make('span', '', 'status-dot dot-ok'));
      const opened = state.pr.opened || [state.pr];
      left.append(make('strong', opened.length === 1 ? `Pull request #${state.pr.number} opened` : `Pull requests ${opened.map((item) => `#${item.number}`).join(', ')} opened`));
      const ids = state.rows.filter((row) => row.submitted).map((row) => row.id).join(', ');
      left.append(make('span', `${ids} · Merge on GitHub to publish.`, 'pr-confirm-muted'));
      const actions = make('div', '', 'pr-confirm-actions');
      const more = make('button', 'Add more', 'quiet-link-btn'); more.type = 'button';
      more.addEventListener('click', resetAll);
      actions.append(more);
      for (const item of opened) {
        const link = make('a', `Review PR #${item.number}`, 'btn-pr-link');
        link.href = item.url; link.target = '_blank'; link.rel = 'noopener noreferrer';
        actions.append(link);
      }
      bar.append(left, actions);
      pane.append(bar);
      return;
    }
    if (!picked.length && !state.prError) return;
    const bar = make('div', '', 'add-bottom-bar');
    bar.id = 'add-pr-bar';
    const summary = make('div', '', 'add-bottom-summary');
    summary.append(make('span', picked.map((row) => row.id).join(', '), 'add-bottom-names'));
    const clear = make('button', 'Clear selection', 'quiet-link-btn'); clear.type = 'button';
    clear.addEventListener('click', clearSelection);
    summary.append(clear);
    const right = make('div', '', 'pr-confirm-actions');
    if (state.prError) {
      const fail = make('span', '', 'add-pr-error');
      fail.append(document.createTextNode('PR failed · '));
      const retry = make('button', 'Retry', 'quiet-link-btn'); retry.type = 'button';
      retry.addEventListener('click', openPullRequest);
      fail.append(retry, make('span', ` ${state.prError}`));
      right.append(fail);
    }
    const issue = selectionIssue(state.rows, state.known);
    const btn = make('button', state.prBusy ? 'Opening pull request...' : `${picked.length} selected · Open pull request`, 'btn-pr');
    btn.type = 'button';
    btn.id = 'add-pr-btn';
    btn.disabled = !state.status?.canWrite || !picked.length || !!issue || state.prBusy;
    btn.addEventListener('click', openPullRequest);
    if (issue) summary.append(make('span', issue));
    right.append(btn);
    bar.append(summary, right);
    pane.append(bar);
  }

  function renderPanel() {
    let panel = document.getElementById('add-panel');
    if (!state.openKey) {
      panel?.remove();
      syncPanelClass();
      return;
    }
    const row = currentRow();
    if (!row) { state.openKey = ''; panel?.remove(); syncPanelClass(); return; }
    if (!panel) {
      panel = make('aside', '', 'detail-panel');
      panel.id = 'add-panel';
      panel.setAttribute('aria-label', 'Skill preview');
      root.append(panel);
    }
    const scroll = make('div', '', 'panel-scroll add-panel-scroll');
    const head = make('div', '', 'p-head');
    head.append(make('h1', row.id, 'p-title'));
    const close = make('button', '×', 'p-close');
    close.type = 'button';
    close.setAttribute('aria-label', 'Close panel');
    close.addEventListener('click', closePanel);
    head.append(close);
    scroll.append(head);
    const source = make('div', '', 'p-source-line');
    source.append(make('span', row.panelSource));
    if (row.panelRef) { source.append(make('span', '·'), make('span', row.panelRef)); }
    scroll.append(source);
    const status = make('div', '', 'p-status-row');
    const toggle = make('label', '', 'p-select-toggle');
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.checked = row.checked && (canSelect(row) || row.submitted);
    box.disabled = !canSelect(row);
    box.addEventListener('change', () => { if (canSelect(row)) row.checked = box.checked; render(); });
    toggle.append(box, make('span', 'Selected for pull request'));
    status.append(toggle, categoryControl(row, 'panel'));
    scroll.append(status);
    if (row.previewing) scroll.append(make('p', 'Reading the skill...', 'add-sub'));
    if (row.scripts.length) {
      const warn = make('div', '', 'script-warn-box');
      const title = make('p', '', 'script-warn-title');
      title.append(document.createTextNode(`Contains ${row.scripts.length} executable script${row.scripts.length === 1 ? '' : 's'}: `));
      row.scripts.slice(0, 4).forEach((path, index) => {
        if (index) title.append(document.createTextNode(', '));
        title.append(make('code', path));
      });
      warn.append(title, make('p', 'Review scripts carefully before merging the pull request. Nothing runs during preview.', 'script-warn-body'));
      const inspectable = row.scripts.filter((path) => row.scriptText?.[path]);
      if (inspectable.length) {
        const inspect = make('button', `${state.inspectOpen ? '▾' : '▸'} Inspect script`, 'script-warn-link');
        inspect.type = 'button';
        inspect.addEventListener('click', () => { state.inspectOpen = !state.inspectOpen; render(); });
        warn.append(inspect);
        if (state.inspectOpen) {
          for (const path of inspectable) {
            warn.append(make('div', path, 'file-preview-head'));
            warn.append(make('pre', row.scriptText[path], 'file-preview'));
          }
        }
      }
      scroll.append(warn);
    }
    if (row.tooBig) scroll.append(make('div', 'This skill is over 5 MiB, so it cannot be added.', 'note warn'));
    if (row.tooManyFiles) scroll.append(make('div', 'This skill has more than 200 files, so it cannot be added.', 'note warn'));
    if (row.skillMd) {
      const article = make('article', '', 'md-body');
      article.innerHTML = renderSkillMarkdown(row.skillMd + (row.skillMdTruncated ? '\n\n[truncated]' : ''), (row.files || []).map((file) => file.path));
      scroll.append(article);
    }
    const details = make('section', '', 'details-block');
    const total = (row.files || []).reduce((n, file) => n + (file.size || 0), 0);
    const tags = parseTags(row.tags);
    const toggleDetails = make('button', '', 'details-toggle');
    toggleDetails.type = 'button';
    toggleDetails.setAttribute('aria-expanded', String(state.detailsOpen));
    toggleDetails.append(make('span', `${state.detailsOpen ? '▾' : '▸'} Details & files`), make('span', `${row.category} · ${tags.length} tag${tags.length === 1 ? '' : 's'} · ${(row.files || []).length} files (${formatBytes(total)})`, 'details-summary-right'));
    toggleDetails.addEventListener('click', () => { state.detailsOpen = !state.detailsOpen; render(); });
    details.append(toggleDetails);
    if (state.detailsOpen) {
      const body = make('div', '', 'details-body');
      const idGroup = make('div', '', 'field-group');
      idGroup.append(make('label', 'Skill id'));
      const id = document.createElement('input');
      id.className = 'field-sm';
      id.value = row.id;
      id.disabled = row.exists || row.submitted;
      id.setAttribute('aria-label', 'Skill id');
      id.addEventListener('input', () => { row.id = id.value.trim(); renderBarOnly(); });
      idGroup.append(id);
      if (!validSkillId(row.id)) idGroup.append(make('span', 'Use lowercase letters, digits and hyphens.', 'cat-error'));
      const tagGroup = make('div', '', 'field-group');
      tagGroup.append(make('label', 'Tags (comma separated)'));
      const tagInput = document.createElement('input');
      tagInput.className = 'field-sm';
      tagInput.value = row.tags;
      tagInput.disabled = row.exists || row.submitted;
      tagInput.setAttribute('aria-label', 'Tags');
      tagInput.addEventListener('input', () => { row.tags = tagInput.value; });
      tagGroup.append(tagInput);
      body.append(idGroup, tagGroup);
      const files = make('ul', '', 'files-list');
      for (const file of (row.files || []).slice(0, 200)) {
        const li = make('li', '', 'file-row');
        li.append(make('span', file.path), make('span', formatBytes(file.size), 'file-size'));
        files.append(li);
      }
      body.append(files);
      details.append(body);
    }
    scroll.append(details);
    panel.replaceChildren(scroll);
    syncPanelClass();
  }

  function renderBarOnly() {
    const existing = document.getElementById('add-pr-bar');
    existing?.remove();
    renderBar();
  }

  function render() {
    const keepFocus = document.activeElement === input || document.activeElement?.id === 'add-input';
    const caret = keepFocus ? input.selectionStart : null;
    pane.replaceChildren();
    if (!state.submitted) renderEmpty();
    else { renderHeader(); renderResults(); renderBar(); }
    renderPanel();
    if (keepFocus && input) {
      input.focus();
      if (caret != null) input.setSelectionRange(caret, caret);
    }
  }

  function showOverlay(show) {
    overlay.hidden = !show;
  }

  pane = make('div', '', 'add-pane');
  fileInput = document.createElement('input');
  fileInput.type = 'file';
  fileInput.accept = '.zip,.skill,.md,text/markdown';
  fileInput.hidden = true;
  fileInput.addEventListener('change', async () => {
    const list = [...fileInput.files];
    fileInput.value = '';
    try { await sendUpload(list.map((file) => ({ path: file.name, file })), list[0]?.name); }
    catch (error) { state.error = error.message; state.submitted = true; render(); }
  });
  overlay = make('div', '', 'drop-overlay');
  overlay.id = 'add-drop-overlay';
  overlay.hidden = true;
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-label', 'Drop archive to preview');
  const frame = make('div', '', 'drop-overlay-frame');
  const icon = make('div', '', 'drop-overlay-icon');
  icon.setAttribute('aria-hidden', 'true');
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.innerHTML = '<path d="M12 16V4m0 0l-5 5m5-5l5 5"/><path d="M4 17v2a1 1 0 001 1h14a1 1 0 001-1v-2"/>';
  icon.append(svg);
  const sub = make('p', '', 'drop-overlay-sub');
  sub.append(document.createTextNode('Accepts '), make('code', '.zip'), document.createTextNode(', '), make('code', '.skill'), document.createTextNode(', or a single '), make('code', 'SKILL.md'), document.createTextNode(' file. Nothing runs during preview.'));
  frame.append(icon, make('h2', 'Drop archive to preview', 'drop-overlay-title'), sub);
  overlay.append(frame);

  root.replaceChildren(pane, fileInput);
  document.body.append(overlay);

  window.addEventListener('dragenter', (event) => {
    if (!addVisible()) return;
    if (![...event.dataTransfer.types].includes('Files')) return;
    dropDepth += 1;
    showOverlay(true);
  });
  window.addEventListener('dragover', (event) => {
    if (!addVisible()) return;
    if (![...event.dataTransfer.types].includes('Files')) return;
    event.preventDefault();
  });
  window.addEventListener('dragleave', () => {
    if (!addVisible()) return;
    dropDepth = Math.max(0, dropDepth - 1);
    if (!dropDepth) showOverlay(false);
  });
  window.addEventListener('drop', async (event) => {
    if (!addVisible()) return;
    event.preventDefault();
    dropDepth = 0;
    showOverlay(false);
    const dropped = [...event.dataTransfer.items].filter((item) => item.kind === 'file');
    const entries = dropped.map((item) => item.webkitGetAsEntry?.());
    const plain = [...event.dataTransfer.files];
    try {
      const out = [];
      if (entries.length && entries.every(Boolean)) for (const entry of entries) await walkEntry(entry, '', out);
      else for (const file of plain) out.push({ path: file.name, file });
      const folders = entries.filter((entry) => entry?.isDirectory);
      await sendUpload(out, folders.length === 1 && entries.length === 1 ? folders[0].name : out[0]?.file.name);
    } catch (error) {
      state.error = error.message || 'Could not read the dropped items.';
      state.submitted = true;
      render();
    }
  });

  document.addEventListener('keydown', (event) => {
    if (!addVisible()) return;
    const tag = document.activeElement?.tagName;
    const inField = tag === 'INPUT' || tag === 'TEXTAREA';
    if (event.key === '/' && !event.metaKey && !event.ctrlKey && !event.altKey && !inField) {
      event.preventDefault();
      document.getElementById('add-input')?.focus();
      return;
    }
    if (event.key === 'Escape') {
      if (state.catEdit) { event.preventDefault(); state.catEdit = null; render(); return; }
      if (state.openKey) { event.preventDefault(); closePanel(); return; }
      if (document.activeElement?.id === 'add-input') { event.preventDefault(); document.activeElement.blur(); }
      return;
    }
    if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && state.rows.length && !state.catEdit) {
      if (inField && document.activeElement?.id === 'add-input') return;
      if (inField) return;
      event.preventDefault();
      const next = nextRowIndex(state.rows, state.openKey, event.key === 'ArrowDown' ? 1 : -1);
      if (next >= 0) openPanel(state.rows[next].key);
      return;
    }
    if (event.key === ' ' && state.rows.length && !inField) {
      const row = currentRow() || state.rows[0];
      if (!row) return;
      event.preventDefault();
      toggleSelection(row);
      render();
    }
  });

  window.addEventListener('hashchange', () => {
    if (!addVisible()) {
      overlay.hidden = true;
      document.getElementById('add-panel')?.remove();
    } else syncPanelClass();
  });

  render();
  loadContext();
}
