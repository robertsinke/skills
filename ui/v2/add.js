import { renderSkillMarkdown } from './markdown.js';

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

const kb = (bytes) => bytes < 1024 ? `${bytes} B` : bytes < 1048576 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1048576).toFixed(1)} MB`;
const toBase64 = (buffer) => {
  let out = '';
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < bytes.length; i += 0x8000) out += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(out);
};
const isArchiveName = (name) => /\.(zip|skill)$/i.test(name);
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

export function mountAddView(root) {
  const state = { status: null, categories: [], known: new Set(), tab: 'github', preview: null, rows: [], busy: false, uploadPayload: null };
  let githubInput, skillsshInput, githubPane, skillsshPane, uploadPane, uploadResult, resultBox, tabButtons;

  function renderTabs() {
    for (const [key, tab] of Object.entries(tabButtons)) {
      const selected = state.tab === key;
      tab.classList.toggle('is-active', selected);
      tab.setAttribute('aria-selected', String(selected));
      tab.tabIndex = selected ? 0 : -1;
    }
    githubPane.hidden = state.tab !== 'github';
    skillsshPane.hidden = state.tab !== 'skillssh';
    uploadPane.hidden = state.tab !== 'upload';
  }

  async function loadContext() {
    try { state.status = await api('/api/github/status'); }
    catch { state.status = { canWrite: false, reason: 'Could not check whether adding is enabled.' }; }
    const banner = root.querySelector('#write-note');
    banner.replaceChildren();
    if (!state.status.canWrite) {
      const note = make('div', '', 'note warn');
      note.append(make('strong', 'Adding is turned off. '), document.createTextNode(state.status.reason || 'Adding needs a GitHub token on the server.'));
      banner.append(note);
    }
    state.categories = state.status.categories || [];
    state.known = new Set(state.status.existingIds || []);
    if (state.preview) renderPreview();
  }

  async function previewSource(body) {
    if (state.busy) return;
    state.busy = true;
    state.preview = null;
    state.rows = [];
    if (!body.skillId) state.tab = 'github';
    renderTabs();
    resultBox.replaceChildren(make('p', 'Reading the repository...', 'add-sub'));
    try {
      state.preview = await api('/api/github/preview', body);
      const cats = state.categories;
      state.rows = state.preview.skills.map((skill) => ({
        skill, checked: false, id: skill.id, category: cats.includes('engineering') ? 'engineering' : cats[0] || '', tags: '', open: false,
      }));
      if (state.rows.length === 1 && !state.rows[0].skill.exists) state.rows[0].checked = true;
      renderPreview();
    } catch (error) {
      resultBox.replaceChildren(make('div', error.message, 'note warn'));
    } finally { state.busy = false; }
  }

  const blocked = (row) => row.skill.flags.tooBig || row.skill.flags.tooManyFiles;

  function problems() {
    const picked = state.rows.filter((row) => row.checked && !row.skill.exists && !blocked(row));
    const seen = new Set();
    let issue = '';
    for (const row of picked) {
      if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(row.id)) issue = `"${row.id}" is not a valid id (lowercase letters, digits, hyphens).`;
      else if (state.known.has(row.id)) issue = `"${row.id}" is already in the library.`;
      else if (seen.has(row.id)) issue = `"${row.id}" is used twice.`;
      seen.add(row.id);
    }
    return { picked, issue };
  }

  function updateAction() {
    const button = root.querySelector('#open-pr');
    if (!button) return;
    const { picked, issue } = problems();
    const canWrite = !!state.status?.canWrite;
    button.disabled = !canWrite || !picked.length || !!issue;
    const box = root.querySelector('#pr-status');
    if (box) box.textContent = !canWrite ? '' : issue || (picked.length ? `${picked.length} selected` : 'Select at least one skill.');
  }

  function renderPreview() {
    const { preview } = state;
    if (!preview) return;
    const canWrite = !!state.status?.canWrite;
    const box = make('div');
    const importBar = make('div', '', 'import-bar');
    importBar.append(make('div', `${preview.owner}/${preview.repo} at ${preview.ref === 'HEAD' ? 'default branch' : preview.ref} (${preview.sha.slice(0, 7)})${preview.subpath ? `, folder ${preview.subpath}` : ''} · ${preview.skills.length} ${preview.skills.length === 1 ? 'skill' : 'skills'} found`));
    const tools = make('div', '', 'bulk-bar-actions');
    const all = make('button', 'Select all', 'btn btn-secondary'); all.type = 'button';
    const none = make('button', 'Deselect all', 'btn btn-secondary'); none.type = 'button';
    all.addEventListener('click', () => { for (const row of state.rows) if (!row.skill.exists && !blocked(row)) row.checked = true; renderPreview(); });
    none.addEventListener('click', () => { for (const row of state.rows) row.checked = false; renderPreview(); });
    tools.append(all, none);
    importBar.append(tools);
    box.append(importBar);
    if (preview.notice) box.append(make('div', preview.notice, 'note'));
    const table = make('table', '', 'import-table');
    const headRow = document.createElement('tr');
    for (const name of ['', 'Skill id', 'Category', 'Tags', 'Flags and preview']) headRow.append(make('th', name));
    const thead = document.createElement('thead'); thead.append(headRow); table.append(thead);
    const tbody = document.createElement('tbody');
    state.rows.forEach((row) => {
      const skill = row.skill;
      const off = skill.exists || blocked(row);
      const tr = make('tr', '', off ? 'is-off' : '');
      const pick = make('td');
      const box1 = document.createElement('input'); box1.type = 'checkbox'; box1.checked = row.checked && !off; box1.disabled = off; box1.setAttribute('aria-label', `Add ${skill.name}`);
      box1.addEventListener('change', () => { row.checked = box1.checked; updateAction(); });
      pick.append(box1);
      const idCell = make('td');
      const id = document.createElement('input'); id.className = 'field-sm'; id.value = row.id; id.setAttribute('aria-label', `Id for ${skill.name}`); id.disabled = skill.exists;
      id.addEventListener('input', () => { row.id = id.value.trim(); updateAction(); });
      idCell.append(id);
      const catCell = make('td');
      const select = document.createElement('select'); select.className = 'field-sm'; select.setAttribute('aria-label', `Category for ${skill.name}`);
      for (const cat of state.categories) { const option = make('option', cat); option.value = cat; select.append(option); }
      select.value = row.category;
      select.addEventListener('change', () => { row.category = select.value; });
      catCell.append(select);
      const tagCell = make('td');
      const tags = document.createElement('input'); tags.className = 'field-sm'; tags.placeholder = 'comma, separated'; tags.value = row.tags; tags.setAttribute('aria-label', `Tags for ${skill.name}`);
      tags.addEventListener('input', () => { row.tags = tags.value; });
      tagCell.append(tags);
      const info = make('td');
      if (skill.exists) info.append(make('span', 'Already in library', 'tag-chip'));
      if (skill.flags.scripts.length) info.append(make('span', `${skill.flags.scripts.length} script${skill.flags.scripts.length === 1 ? '' : 's'}`, 'tag-warn'));
      if (skill.flags.tooBig) info.append(make('span', 'Too big', 'tag-warn'));
      if (skill.flags.tooManyFiles) info.append(make('span', 'Too many files', 'tag-warn'));
      const toggle = make('button', row.open ? 'Hide' : 'View', 'footer-link'); toggle.type = 'button';
      toggle.addEventListener('click', () => { row.open = !row.open; renderPreview(); });
      info.append(toggle);
      tr.append(pick, idCell, catCell, tagCell, info);
      tbody.append(tr);
      if (row.open) {
        const dtr = make('tr', '', 'is-expanded');
        const td = make('td'); td.colSpan = 5;
        td.append(make('p', skill.description || skill.name, 'add-sub'));
        if (skill.flags.scripts.length) td.append(make('div', `Contains scripts that run on the machine of whoever uses this skill. Read them before merging: ${skill.flags.scripts.slice(0, 8).join(', ')}${skill.flags.scripts.length > 8 ? ', ...' : ''}`, 'gone-card'));
        if (skill.flags.tooBig) td.append(make('div', 'This skill is over 5 MiB, so it cannot be added.', 'note warn'));
        if (skill.flags.tooManyFiles) td.append(make('div', 'This skill has more than 200 files, so it cannot be added.', 'note warn'));
        const split = make('div', '', 'add-split');
        const previewBox = make('div', '', 'file-preview-box');
        previewBox.append(make('div', 'SKILL.md (rendered preview)', 'file-preview-head'));
        const body = make('div', '', 'file-preview-body md-body');
        body.innerHTML = renderSkillMarkdown(skill.skillMd + (skill.skillMdTruncated ? '\n\n[truncated]' : ''), skill.files.map((file) => file.path));
        previewBox.append(body);
        const files = make('ul', '', 'files-list');
        for (const file of skill.files.slice(0, 200)) {
          const li = make('li', '', 'file-row');
          li.append(make('span', file.path), make('span', kb(file.size), 'file-size'));
          files.append(li);
        }
        split.append(previewBox, files);
        td.append(split);
        dtr.append(td);
        tbody.append(dtr);
      }
    });
    table.append(tbody);
    box.append(table);
    const actions = make('div', '', 'pr-action-bar');
    const status = make('span', '', 'muted'); status.id = 'pr-status';
    const open = make('button', 'Open pull request', 'btn btn-primary'); open.type = 'button'; open.id = 'open-pr'; open.disabled = true;
    open.addEventListener('click', openPullRequest);
    actions.append(status, open);
    box.append(actions);
    if (!canWrite) box.append(make('p', 'Adding is disabled until the server has SKILLS_GITHUB_TOKEN. You can still read everything above.', 'helper-line'));
    resultBox.replaceChildren(box);
    updateAction();
  }

  async function openPullRequest() {
    const { picked } = problems();
    const { preview } = state;
    const button = root.querySelector('#open-pr');
    button.disabled = true;
    const status = root.querySelector('#pr-status');
    status.textContent = 'Opening pull request...';
    try {
      const result = await api('/api/github/pr', {
        owner: preview.owner, repo: preview.repo, sha: preview.sha, ref: preview.ref,
        skills: picked.map((row) => ({ path: row.skill.path, id: row.id, category: row.category, tags: row.tags.split(',').map((tag) => tag.trim()).filter(Boolean) })),
      });
      const done = make('div', '', 'success-banner');
      const link = make('a', `PR #${result.number} opened`);
      link.href = result.url; link.target = '_blank'; link.rel = 'noopener noreferrer';
      done.append(make('strong', 'Pull request opened: '), link, document.createTextNode('. Review and merge on GitHub to publish.'));
      resultBox.append(done);
      status.textContent = '';
    } catch (error) {
      status.textContent = error.message;
      button.disabled = false;
    }
  }

  async function searchSkillsSh() {
    const box = root.querySelector('#ssh-results');
    const q = skillsshInput.value.trim();
    if (q.length < 2) { box.replaceChildren(make('div', 'Type at least 2 characters.', 'note')); return; }
    box.replaceChildren(make('p', 'Searching...', 'add-sub'));
    try {
      const data = await api(`/api/skillssh/search?q=${encodeURIComponent(q)}&limit=30`);
      if (!data.skills.length) { box.replaceChildren(make('p', 'No skills found.', 'add-sub')); return; }
      const table = make('table', '', 'import-table');
      const headRow = document.createElement('tr');
      for (const name of ['Name', 'Source', 'Installs', 'skills.sh', '']) headRow.append(make('th', name));
      const thead = document.createElement('thead'); thead.append(headRow); table.append(thead);
      const tbody = document.createElement('tbody');
      for (const item of data.skills) {
        const tr = document.createElement('tr');
        const link = make('a', 'View on skills.sh');
        link.href = item.url; link.target = '_blank'; link.rel = 'noopener noreferrer';
        const action = make('td');
        const add = make('button', 'Preview', 'btn btn-secondary'); add.type = 'button';
        if (item.github) add.addEventListener('click', () => { state.tab = 'skillssh'; previewSource({ source: item.source, skillId: item.skillId }); });
        else { add.disabled = true; action.append(make('span', 'Not on GitHub, cannot be added', 'muted')); }
        action.append(add);
        const linkCell = make('td'); linkCell.append(link);
        tr.append(make('td', item.name), make('td', item.source), make('td', Number(item.installs || 0).toLocaleString('en-US')), linkCell, action);
        tbody.append(tr);
      }
      table.append(tbody);
      box.replaceChildren(table);
    } catch (error) { box.replaceChildren(make('div', error.message, 'note warn')); }
  }

  async function sendUpload(items, name) {
    if (!items.length) return;
    if (items.length === 1 && isArchiveName(items[0].file.name) && items[0].path === items[0].file.name) {
      const file = items[0].file;
      return uploadPreview({ name: file.name, archive: toBase64(await file.arrayBuffer()) });
    }
    const files = await Promise.all(items.map(async (it) => ({ path: it.path, content: toBase64(await it.file.arrayBuffer()) })));
    uploadPreview({ name: name || items[0].path.split('/')[0] || 'upload', files });
  }

  function buildUpload() {
    const pane = make('div');
    uploadResult = make('div');
    uploadResult.setAttribute('aria-live', 'polite');
    pane.append(make('p', 'Drop or choose a .zip or .skill archive, a skill folder, or a single .md file. It must be one skill with SKILL.md frontmatter. Nothing in it is run. Nothing is published until the pull request is merged.', 'helper-line'));
    const fileInput = document.createElement('input'); fileInput.type = 'file'; fileInput.accept = '.zip,.skill,.md,text/markdown'; fileInput.hidden = true;
    const folderInput = document.createElement('input'); folderInput.type = 'file'; folderInput.setAttribute('webkitdirectory', ''); folderInput.hidden = true;
    fileInput.addEventListener('change', async () => {
      const list = [...fileInput.files]; fileInput.value = '';
      await sendUpload(list.map((file) => ({ path: file.name, file })), list[0]?.name);
    });
    folderInput.addEventListener('change', async () => {
      const list = [...folderInput.files]; folderInput.value = '';
      await sendUpload(list.map((file) => ({ path: file.webkitRelativePath || file.name, file })), list[0]?.webkitRelativePath.split('/')[0]);
    });
    const zone = make('button', '', 'dropzone'); zone.type = 'button';
    zone.append(make('strong', 'Drop a .zip, .skill archive, skill folder, or single .md file'), make('span', 'One skill at a time with SKILL.md frontmatter (name and description). Nothing in the upload is executed.', 'muted'));
    const actions = make('div', '', 'bulk-bar-actions');
    const fileBtn = make('button', 'Choose file', 'btn btn-secondary'); fileBtn.type = 'button';
    const folderBtn = make('button', 'Choose folder', 'btn btn-secondary'); folderBtn.type = 'button';
    fileBtn.addEventListener('click', (event) => { event.stopPropagation(); fileInput.click(); });
    folderBtn.addEventListener('click', (event) => { event.stopPropagation(); folderInput.click(); });
    actions.append(fileBtn, folderBtn);
    zone.append(actions);
    zone.addEventListener('click', () => fileInput.click());
    zone.addEventListener('dragover', (event) => { event.preventDefault(); zone.classList.add('over'); });
    zone.addEventListener('dragleave', () => zone.classList.remove('over'));
    zone.addEventListener('drop', async (event) => {
      event.preventDefault(); zone.classList.remove('over');
      const dropped = [...event.dataTransfer.items].filter((i) => i.kind === 'file');
      const entries = dropped.map((i) => i.webkitGetAsEntry?.());
      const plain = [...event.dataTransfer.files];
      try {
        const out = [];
        if (entries.length && entries.every(Boolean)) for (const entry of entries) await walkEntry(entry, '', out);
        else for (const file of plain) out.push({ path: file.name, file });
        const folders = entries.filter((e) => e?.isDirectory);
        await sendUpload(out, folders.length === 1 && entries.length === 1 ? folders[0].name : out[0]?.file.name);
      } catch (error) { uploadResult.replaceChildren(make('div', error.message || 'Could not read the dropped items.', 'note warn')); }
    });
    pane.append(zone, fileInput, folderInput, uploadResult);
    return pane;
  }

  async function uploadPreview(payload) {
    if (state.busy) return;
    state.busy = true;
    state.uploadPayload = payload;
    uploadResult.replaceChildren(make('p', 'Reading the upload...', 'add-sub'));
    try {
      const p = await api('/api/upload/preview', payload);
      const box = make('div');
      box.append(make('h2', p.name, 'add-title'), make('p', p.description, 'add-sub'));
      if (p.exists) box.append(make('div', `"${p.id}" is already in the library. Change the id: an upload never replaces a skill.`, 'note warn'));
      if (p.scripts.length) box.append(make('div', `Contains scripts. They were not run. Read them before merging: ${p.scripts.slice(0, 8).join(', ')}${p.scripts.length > 8 ? ', ...' : ''}`, 'note warn'));
      const form = make('div', '', 'add-form-strip');
      const idGroup = make('div', '', 'field-group'); idGroup.append(make('label', 'Skill id'));
      const id = document.createElement('input'); id.className = 'field-sm'; id.value = p.id; id.setAttribute('aria-label', 'Skill id');
      idGroup.append(id);
      const catGroup = make('div', '', 'field-group'); catGroup.append(make('label', 'Category'));
      const cat = document.createElement('select'); cat.className = 'field-sm'; cat.setAttribute('aria-label', 'Category');
      for (const c of state.categories) { const option = make('option', c); option.value = c; cat.append(option); }
      cat.value = state.categories.includes('engineering') ? 'engineering' : state.categories[0] || '';
      catGroup.append(cat);
      const tagGroup = make('div', '', 'field-group'); tagGroup.append(make('label', 'Tags (comma separated)'));
      const tags = document.createElement('input'); tags.className = 'field-sm'; tags.setAttribute('aria-label', 'Tags');
      tagGroup.append(tags);
      const open = make('button', 'Open pull request', 'btn btn-primary'); open.type = 'button';
      const status = make('span', '', 'muted');
      const check = () => {
        const v = id.value.trim();
        const bad = !/^[a-z0-9][a-z0-9-]{0,63}$/.test(v) ? 'Id: lowercase letters, digits and hyphens.' : state.known.has(v) ? `"${v}" is already in the library.` : '';
        open.disabled = !state.status?.canWrite || !!bad;
        status.textContent = bad;
      };
      id.addEventListener('input', check); check();
      open.addEventListener('click', async () => {
        open.disabled = true; status.textContent = 'Opening pull request...';
        try {
          const r = await api('/api/upload/pr', { ...payload, id: id.value.trim(), category: cat.value, tags: tags.value.split(',').map((t) => t.trim()).filter(Boolean) });
          const done = make('div', '', 'success-banner');
          const link = make('a', `PR #${r.number} opened`);
          link.href = r.url; link.target = '_blank'; link.rel = 'noopener noreferrer';
          done.append(make('strong', 'Pull request opened: '), link, document.createTextNode('. Review and merge it on GitHub to publish the skill.'));
          box.append(done); status.textContent = '';
        } catch (error) { status.textContent = error.message; open.disabled = false; }
      });
      form.append(idGroup, catGroup, tagGroup, open, status);
      box.append(form);
      const split = make('div', '', 'add-split');
      const previewBox = make('div', '', 'file-preview-box');
      previewBox.append(make('div', 'SKILL.md (rendered preview)', 'file-preview-head'));
      const body = make('div', '', 'file-preview-body md-body');
      body.innerHTML = renderSkillMarkdown(p.skillMd + (p.skillMdTruncated ? '\n\n[truncated]' : ''), (p.files || []).map((file) => file.path));
      previewBox.append(body);
      const files = make('ul', '', 'files-list');
      for (const file of (p.files || []).slice(0, 200)) {
        const li = make('li', '', 'file-row');
        li.append(make('span', file.path), make('span', kb(file.size), 'file-size'));
        files.append(li);
      }
      split.append(previewBox, files);
      box.append(split);
      uploadResult.replaceChildren(box);
    } catch (error) { uploadResult.replaceChildren(make('div', error.message, 'note warn')); }
    finally { state.busy = false; }
  }

  const wrap = make('div', '', 'add-container');
  const head = make('div', '', 'add-head');
  head.append(make('h1', 'Add skills', 'add-title'), make('p', 'Import from GitHub, search skills.sh, or upload a local archive. Every addition opens a pull request; nothing publishes until merged.', 'add-sub'));
  const banner = make('div'); banner.id = 'write-note';
  const tabs = make('div', '', 'sub-tabs'); tabs.setAttribute('role', 'tablist'); tabs.setAttribute('aria-label', 'Add skills source');
  tabButtons = {};
  const tabOrder = ['github', 'skillssh', 'upload'];
  for (const [key, label] of [['github', 'From GitHub'], ['skillssh', 'skills.sh'], ['upload', 'Upload']]) {
    const tab = make('button', label); tab.type = 'button'; tab.setAttribute('role', 'tab');
    tab.id = `add-tab-${key}`;
    tab.setAttribute('aria-controls', `add-panel-${key}`);
    tab.addEventListener('click', () => { state.tab = key; renderTabs(); });
    tab.addEventListener('keydown', (event) => {
      const index = tabOrder.indexOf(state.tab);
      let next = index;
      if (event.key === 'ArrowRight' || event.key === 'ArrowDown') next = (index + 1) % tabOrder.length;
      else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') next = (index - 1 + tabOrder.length) % tabOrder.length;
      else if (event.key === 'Home') next = 0;
      else if (event.key === 'End') next = tabOrder.length - 1;
      else return;
      event.preventDefault();
      state.tab = tabOrder[next];
      renderTabs();
      tabButtons[state.tab].focus();
    });
    tabButtons[key] = tab; tabs.append(tab);
  }
  githubPane = make('div'); skillsshPane = make('div'); uploadPane = buildUpload();
  githubPane.id = 'add-panel-github'; githubPane.setAttribute('role', 'tabpanel'); githubPane.setAttribute('aria-labelledby', 'add-tab-github');
  skillsshPane.id = 'add-panel-skillssh'; skillsshPane.setAttribute('role', 'tabpanel'); skillsshPane.setAttribute('aria-labelledby', 'add-tab-skillssh');
  uploadPane.id = 'add-panel-upload'; uploadPane.setAttribute('role', 'tabpanel'); uploadPane.setAttribute('aria-labelledby', 'add-tab-upload');
  const form = make('form', '', 'input-bar');
  githubInput = document.createElement('input'); githubInput.className = 'text-input'; githubInput.type = 'text'; githubInput.placeholder = 'owner/repo or https://github.com/owner/repo/tree/main/skills'; githubInput.autocomplete = 'off'; githubInput.spellcheck = false; githubInput.setAttribute('aria-label', 'GitHub repository or folder URL');
  const go = make('button', 'Fetch and preview', 'btn btn-primary'); go.type = 'submit';
  form.append(githubInput, go);
  form.addEventListener('submit', (event) => { event.preventDefault(); previewSource({ source: githubInput.value }); });
  githubPane.append(form, make('p', 'Accepted: owner/repo, github.com URL, .git URL, or /tree/<branch>/<folder>. Every folder containing a SKILL.md is listed.', 'helper-line'));
  const sform = make('form', '', 'input-bar');
  skillsshInput = document.createElement('input'); skillsshInput.className = 'text-input'; skillsshInput.type = 'search'; skillsshInput.placeholder = 'Search skills.sh...'; skillsshInput.autocomplete = 'off'; skillsshInput.setAttribute('aria-label', 'Search skills.sh');
  const sgo = make('button', 'Search', 'btn btn-primary'); sgo.type = 'submit';
  sform.append(skillsshInput, sgo);
  sform.addEventListener('submit', (event) => { event.preventDefault(); searchSkillsSh(); });
  const sresults = make('div'); sresults.id = 'ssh-results';
  skillsshPane.append(sform, sresults);
  resultBox = make('div'); resultBox.setAttribute('aria-live', 'polite');
  wrap.append(head, banner, tabs, githubPane, skillsshPane, uploadPane, resultBox);
  root.replaceChildren(wrap);
  renderTabs();
  loadContext();
}
