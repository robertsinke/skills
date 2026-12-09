const viewSkills = document.querySelector('#view-skills');
const view = document.querySelector('#view-add');
const navSkills = document.querySelector('#nav-skills');
const navAdd = document.querySelector('#nav-add');
const make = (tag, text, className) => { const node = document.createElement(tag); if (text) node.textContent = text; if (className) node.className = className; return node; };
const state = { status: null, categories: [], known: new Set(), tab: 'github', preview: null, rows: [], results: null, busy: false };
let built = false;
let githubInput, skillsshInput, githubPane, skillsshPane, uploadPane, uploadResult, resultBox, listBox, prBox, tabButtons;

function route() {
  const add = location.hash === '#add';
  viewSkills.hidden = add; view.hidden = !add;
  if (add) { navAdd.setAttribute('aria-current', 'page'); navSkills.removeAttribute('aria-current'); } else { navSkills.setAttribute('aria-current', 'page'); navAdd.removeAttribute('aria-current'); }
  if (add && !built) build();
}
window.addEventListener('hashchange', route);

async function api(path, body) {
  const response = await fetch(path, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : undefined);
  let data = null; try { data = await response.json(); } catch {}
  if (!response.ok) throw new Error(data?.message || `Request failed (${response.status})`);
  return data;
}
const kb = bytes => bytes < 1024 ? `${bytes} B` : bytes < 1048576 ? `${(bytes / 1024).toFixed(1)} KiB` : `${(bytes / 1048576).toFixed(1)} MiB`;

function build() {
  built = true;
  const head = make('div', '', 'head');
  const title = make('div'); title.append(make('h1', 'Add skills'), make('p', 'Find skills on GitHub or skills.sh, preview them, and open a pull request to add them to the library. Nothing is published until the pull request is merged.', 'sub'));
  head.append(title);
  const tabs = make('div', '', 'tabs'); tabs.setAttribute('role', 'tablist');
  tabButtons = {};
  for (const [key, label] of [['github', 'From GitHub'], ['skillssh', 'skills.sh'], ['upload', 'Upload']]) {
    const tab = make('button', label, 'tab'); tab.type = 'button'; tab.setAttribute('role', 'tab');
    tab.addEventListener('click', () => { state.tab = key; renderTabs(); });
    tabButtons[key] = tab; tabs.append(tab);
  }
  githubPane = make('div'); skillsshPane = make('div'); uploadPane = buildUpload();
  const form = make('form', '', 'bar');
  const label = make('label', '', 'search'); label.append(make('span', 'GitHub repository or folder URL', 'sr-only'));
  githubInput = document.createElement('input'); githubInput.type = 'text'; githubInput.placeholder = 'owner/repo or https://github.com/owner/repo/tree/main/skills'; githubInput.autocomplete = 'off'; githubInput.spellcheck = false;
  label.append(githubInput);
  const go = make('button', 'Fetch and preview', 'btn primary'); go.type = 'submit';
  form.append(label, go);
  form.addEventListener('submit', event => { event.preventDefault(); previewSource({ source: githubInput.value }); });
  githubPane.append(form, make('p', 'Accepted: owner/repo, a github.com URL, a .git URL, or a /tree/<branch>/<folder> URL. Every folder with a SKILL.md is listed.', 'meta'));
  githubPane.lastChild.style.marginTop = '8px';
  const sform = make('form', '', 'bar');
  const slabel = make('label', '', 'search'); slabel.append(make('span', 'Search skills.sh', 'sr-only'));
  skillsshInput = document.createElement('input'); skillsshInput.type = 'search'; skillsshInput.placeholder = 'Search skills.sh market...'; skillsshInput.autocomplete = 'off';
  slabel.append(skillsshInput);
  const sgo = make('button', 'Search', 'btn primary'); sgo.type = 'submit';
  sform.append(slabel, sgo);
  sform.addEventListener('submit', event => { event.preventDefault(); searchSkillsSh(); });
  const sresults = make('div'); sresults.id = 'ssh-results';
  skillsshPane.append(sform, sresults);
  resultBox = make('div'); resultBox.setAttribute('aria-live', 'polite');
  const banner = make('div'); banner.id = 'write-note';
  view.append(head, banner, tabs, githubPane, skillsshPane, uploadPane, resultBox);
  renderTabs();
  loadContext();
}

function renderTabs() {
  for (const [key, tab] of Object.entries(tabButtons)) tab.setAttribute('aria-selected', String(state.tab === key));
  githubPane.hidden = state.tab !== 'github'; skillsshPane.hidden = state.tab !== 'skillssh'; uploadPane.hidden = state.tab !== 'upload';
}

async function loadContext() {
  try { state.status = await api('/api/github/status'); } catch { state.status = { canWrite: false, reason: 'Could not check whether adding is enabled.' }; }
  const banner = view.querySelector('#write-note');
  banner.replaceChildren();
  if (!state.status.canWrite) {
    const note = make('div', '', 'note warn');
    note.append(make('strong', 'Adding is turned off. '), document.createTextNode('Adding needs a GitHub token on the server (env var SKILLS_GITHUB_TOKEN). Search and preview still work.'));
    banner.append(note);
  }
  state.categories = state.status.categories || [];
  state.known = new Set(state.status.existingIds || []);
  if (state.preview) renderPreview();
}

async function previewSource(body) {
  if (state.busy) return;
  state.busy = true; state.preview = null; state.rows = []; state.tab = body.skillId ? state.tab : 'github'; renderTabs();
  resultBox.replaceChildren(make('p', 'Reading the repository...', 'sub'));
  try {
    state.preview = await api('/api/github/preview', body);
    const cats = state.categories;
    state.rows = state.preview.skills.map(skill => ({ skill, checked: false, id: skill.id, category: cats.includes('engineering') ? 'engineering' : cats[0] || '', tags: '', open: false }));
    if (state.rows.length === 1 && !state.rows[0].skill.exists) state.rows[0].checked = true;
    renderPreview();
  } catch (error) {
    resultBox.replaceChildren(make('div', error.message, 'note warn'));
  } finally { state.busy = false; }
}

function renderPreview() {
  const { preview } = state;
  if (!preview) return;
  const canWrite = !!state.status?.canWrite;
  const box = make('div');
  box.append(make('h2', 'Select skills to add'));
  box.append(make('p', `${preview.owner}/${preview.repo} at ${preview.ref === 'HEAD' ? 'default branch' : preview.ref} (${preview.sha.slice(0, 7)})${preview.subpath ? `, folder ${preview.subpath}` : ''}. ${preview.skills.length} ${preview.skills.length === 1 ? 'skill' : 'skills'} found.`, 'sub'));
  if (preview.notice) box.append(make('div', preview.notice, 'note'));
  const tools = make('div', '', 'actions');
  const all = make('button', 'Select all', 'btn small'); all.type = 'button';
  const none = make('button', 'Deselect all', 'btn small'); none.type = 'button';
  all.addEventListener('click', () => { for (const row of state.rows) if (!row.skill.exists && !blocked(row)) row.checked = true; renderPreview(); });
  none.addEventListener('click', () => { for (const row of state.rows) row.checked = false; renderPreview(); });
  tools.append(all, none); box.append(tools);
  const wrap = make('div', '', 'sheet-scroll'); const table = make('table', '', 'sheet add');
  const headRow = document.createElement('tr');
  for (const name of ['', 'Id', 'Category', 'Tags', 'Details']) headRow.append(make('th', name));
  const thead = document.createElement('thead'); thead.append(headRow); table.append(thead);
  const tbody = document.createElement('tbody');
  state.rows.forEach((row, index) => {
    const skill = row.skill; const off = skill.exists || blocked(row);
    const tr = make('tr', '', off ? 'off' : '');
    const pick = make('td', '', 'pick'); const box1 = document.createElement('input'); box1.type = 'checkbox'; box1.checked = row.checked && !off; box1.disabled = off; box1.setAttribute('aria-label', `Add ${skill.name}`);
    box1.addEventListener('change', () => { row.checked = box1.checked; updateAction(); }); pick.append(box1);
    const idCell = make('td'); const id = document.createElement('input'); id.className = 'field'; id.value = row.id; id.setAttribute('aria-label', `Id for ${skill.name}`); id.disabled = skill.exists;
    id.addEventListener('input', () => { row.id = id.value.trim(); const taken = state.known.has(row.id); if (taken) id.setAttribute('aria-invalid', 'true'); else id.removeAttribute('aria-invalid'); updateAction(); });
    idCell.append(id);
    const catCell = make('td'); const select = document.createElement('select'); select.className = 'field'; select.setAttribute('aria-label', `Category for ${skill.name}`);
    for (const cat of state.categories) { const option = make('option', cat); option.value = cat; select.append(option); }
    select.value = row.category; select.addEventListener('change', () => { row.category = select.value; }); catCell.append(select);
    const tagCell = make('td'); const tags = document.createElement('input'); tags.className = 'field'; tags.placeholder = 'comma, separated'; tags.value = row.tags; tags.setAttribute('aria-label', `Tags for ${skill.name}`);
    tags.addEventListener('input', () => { row.tags = tags.value; }); tagCell.append(tags);
    const info = make('td');
    if (skill.exists) info.append(make('span', 'Already in library', 'tag'));
    if (skill.flags.scripts.length) info.append(make('span', `${skill.flags.scripts.length} script${skill.flags.scripts.length === 1 ? '' : 's'}`, 'tag warn'));
    if (skill.flags.tooBig) info.append(make('span', 'Too big', 'tag warn'));
    if (skill.flags.tooManyFiles) info.append(make('span', 'Too many files', 'tag warn'));
    const toggle = make('button', row.open ? 'Hide' : 'View', 'link'); toggle.type = 'button'; toggle.addEventListener('click', () => { row.open = !row.open; renderPreview(); });
    info.append(toggle);
    tr.append(pick, idCell, catCell, tagCell, info); tbody.append(tr);
    if (row.open) {
      const dtr = make('tr', '', 'detail'); const td = make('td'); td.colSpan = 5;
      td.append(make('p', skill.description || skill.name, 'sub'));
      if (skill.flags.scripts.length) td.append(make('div', `Contains scripts that run on the machine of whoever uses this skill. Read them before merging: ${skill.flags.scripts.slice(0, 8).join(', ')}${skill.flags.scripts.length > 8 ? ', ...' : ''}`, 'note warn'));
      if (skill.flags.tooBig) td.append(make('div', 'This skill is over 5 MiB, so it cannot be added.', 'note warn'));
      if (skill.flags.tooManyFiles) td.append(make('div', 'This skill has more than 200 files, so it cannot be added.', 'note warn'));
      td.append(make('h3', 'SKILL.md'), make('pre', skill.skillMd + (skill.skillMdTruncated ? '\n\n[truncated]' : '')));
      td.append(make('h3', `Files (${skill.files.length}, ${kb(skill.totalBytes)})`));
      const ul = make('ul'); for (const file of skill.files.slice(0, 200)) ul.append(make('li', `${file.path}  ${kb(file.size)}${file.executable ? '  [script]' : ''}`)); td.append(ul);
      dtr.append(td); tbody.append(dtr);
    }
  });
  table.append(tbody); wrap.append(table); box.append(wrap);
  const actions = make('div', '', 'actions'); prBox = make('span', '', 'meta'); prBox.setAttribute('aria-live', 'polite');
  const open = make('button', 'Open pull request', 'btn primary'); open.type = 'button'; open.id = 'open-pr'; open.disabled = true;
  open.addEventListener('click', openPullRequest);
  actions.append(open, prBox); box.append(actions);
  if (!canWrite) box.append(make('p', 'Adding is disabled until the server has SKILLS_GITHUB_TOKEN. You can still read everything above.', 'meta'));
  resultBox.replaceChildren(box);
  state.listBox = box; updateAction();
}
const blocked = row => row.skill.flags.tooBig || row.skill.flags.tooManyFiles;
function problems() {
  const picked = state.rows.filter(row => row.checked && !row.skill.exists && !blocked(row));
  const seen = new Set(); let issue = '';
  for (const row of picked) {
    if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(row.id)) issue = `"${row.id}" is not a valid id (lowercase letters, digits, hyphens).`;
    else if (state.known.has(row.id)) issue = `"${row.id}" is already in the library.`;
    else if (seen.has(row.id)) issue = `"${row.id}" is used twice.`;
    seen.add(row.id);
  }
  return { picked, issue };
}
function updateAction() {
  const button = document.querySelector('#open-pr'); if (!button) return;
  const { picked, issue } = problems();
  const canWrite = !!state.status?.canWrite;
  button.disabled = !canWrite || !picked.length || !!issue;
  prBox.textContent = !canWrite ? '' : issue || (picked.length ? `${picked.length} selected` : 'Select at least one skill.');
}

async function openPullRequest() {
  const { picked } = problems(); const { preview } = state;
  const button = document.querySelector('#open-pr'); button.disabled = true; prBox.textContent = 'Opening pull request...';
  try {
    const result = await api('/api/github/pr', { owner: preview.owner, repo: preview.repo, sha: preview.sha, ref: preview.ref, skills: picked.map(row => ({ path: row.skill.path, id: row.id, category: row.category, tags: row.tags.split(',').map(tag => tag.trim()).filter(Boolean) })) });
    const link = make('a', result.url, 'link'); link.href = result.url; link.target = '_blank'; link.rel = 'noreferrer noopener';
    const done = make('div', '', 'note'); done.append(make('strong', 'Pull request opened: '), link, document.createTextNode('. Review and merge it on GitHub to publish the skills.'));
    state.listBox.append(done); prBox.textContent = '';
  } catch (error) { prBox.textContent = error.message; button.disabled = false; }
}

async function searchSkillsSh() {
  const box = document.querySelector('#ssh-results'); const q = skillsshInput.value.trim();
  if (q.length < 2) { box.replaceChildren(make('div', 'Type at least 2 characters.', 'note')); return; }
  box.replaceChildren(make('p', 'Searching...', 'sub'));
  try {
    const data = await api(`/api/skillssh/search?q=${encodeURIComponent(q)}&limit=30`);
    if (!data.skills.length) { box.replaceChildren(make('p', 'No skills found.', 'sub')); return; }
    const wrap = make('div', '', 'sheet-scroll'); const table = make('table', '', 'sheet');
    const headRow = document.createElement('tr'); for (const name of ['Name', 'Source', 'Installs', 'skills.sh', '']) headRow.append(make('th', name));
    const thead = document.createElement('thead'); thead.append(headRow); table.append(thead);
    const tbody = document.createElement('tbody');
    for (const item of data.skills) {
      const tr = document.createElement('tr');
      const link = make('a', 'View on skills.sh', 'link'); link.href = item.url; link.target = '_blank'; link.rel = 'noreferrer noopener';
      const action = make('td'); const add = make('button', 'Preview', 'btn small'); add.type = 'button';
      if (item.github) add.addEventListener('click', () => { document.querySelector('#view-add').scrollIntoView(); state.tab = 'skillssh'; previewSource({ source: item.source, skillId: item.skillId }).then(() => resultBox.scrollIntoView({ behavior: 'smooth' })); });
      else { add.disabled = true; add.title = 'This skill is not hosted on GitHub, so it cannot be added here.'; action.append(make('span', 'Not on GitHub, cannot be added', 'meta')); action.firstChild.style.marginRight = '8px'; }
      action.append(add);
      const linkCell = make('td'); linkCell.append(link);
      tr.append(make('td', item.name, 'name clip'), make('td', item.source, 'clip'), make('td', item.installs.toLocaleString('en-US'), 'num'), linkCell, action);
      tbody.append(tr);
    }
    table.append(tbody); wrap.append(table); box.replaceChildren(wrap);
  } catch (error) { box.replaceChildren(make('div', error.message, 'note warn')); }
}

// Upload: a .zip / .skill archive, a skill folder or a single .md file, as in Skills Manager's local install. One skill at a time.
// The file is read in the browser and sent as base64 JSON. The server only parses it and opens a pull request.
const toBase64 = buffer => { let out = ''; const bytes = new Uint8Array(buffer); for (let i = 0; i < bytes.length; i += 0x8000) out += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return btoa(out); };
const isArchiveName = name => /\.(zip|skill)$/i.test(name);
const readEntryFile = entry => new Promise((resolve, reject) => entry.file(resolve, reject));
// readEntries returns at most ~100 entries per call: call it until it returns an empty batch.
async function readDirEntries(dir) {
  const reader = dir.createReader(); const all = [];
  for (;;) { const batch = await new Promise((resolve, reject) => reader.readEntries(resolve, reject)); if (!batch.length) return all; all.push(...batch); }
}
async function walkEntry(entry, prefix, out) {
  if (entry.isFile) { out.push({ path: prefix + entry.name, file: await readEntryFile(entry) }); return; }
  if (entry.isDirectory) for (const child of await readDirEntries(entry)) await walkEntry(child, `${prefix}${entry.name}/`, out);
}
// Turns picked or dropped items ([{path, file}]) into the upload payload and previews it.
async function sendUpload(items, name) {
  if (!items.length) return;
  if (items.length === 1 && isArchiveName(items[0].file.name) && items[0].path === items[0].file.name) {
    const file = items[0].file; return uploadPreview({ name: file.name, archive: toBase64(await file.arrayBuffer()) });
  }
  const files = await Promise.all(items.map(async it => ({ path: it.path, content: toBase64(await it.file.arrayBuffer()) })));
  uploadPreview({ name: name || items[0].path.split('/')[0] || 'upload', files });
}
function buildUpload() {
  const pane = make('div'); uploadResult = make('div'); uploadResult.setAttribute('aria-live', 'polite');
  pane.append(make('p', 'Drop or choose a .zip or .skill archive, a skill folder, or a single .md file. It must be one skill: a SKILL.md (or a single .md file) with frontmatter that has a name and a description. Nothing in it is run. Nothing is published until the pull request is merged. New ids only: an upload never replaces an existing skill.', 'meta'));
  const fileInput = document.createElement('input'); fileInput.type = 'file'; fileInput.accept = '.zip,.skill,.md,text/markdown'; fileInput.hidden = true; fileInput.setAttribute('aria-label', 'Skill file (.zip, .skill or .md)');
  const folderInput = document.createElement('input'); folderInput.type = 'file'; folderInput.setAttribute('webkitdirectory', ''); folderInput.hidden = true; folderInput.setAttribute('aria-label', 'Skill folder');
  fileInput.addEventListener('change', async () => {
    const list = [...fileInput.files]; fileInput.value = '';
    await sendUpload(list.map(file => ({ path: file.name, file })), list[0]?.name);
  });
  folderInput.addEventListener('change', async () => {
    const list = [...folderInput.files]; folderInput.value = '';
    await sendUpload(list.map(file => ({ path: file.webkitRelativePath || file.name, file })), list[0]?.webkitRelativePath.split('/')[0]);
  });
  const wrap = make('div', '', 'dropwrap');
  const zone = make('button', '', 'dropzone'); zone.type = 'button';
  zone.setAttribute('aria-haspopup', 'menu'); zone.setAttribute('aria-expanded', 'false');
  zone.append(make('strong', 'Drop a skill here, or click to choose'), make('span', '.zip, .skill, .md or a folder', 'meta'));
  const menu = make('div', '', 'dropmenu'); menu.setAttribute('role', 'menu'); menu.hidden = true;
  const items = [];
  for (const [label, input] of [['File', fileInput], ['Folder', folderInput]]) {
    const item = make('button', label, 'dropitem'); item.type = 'button'; item.setAttribute('role', 'menuitem'); item.tabIndex = -1;
    item.addEventListener('click', () => { close(); input.click(); });
    items.push(item); menu.append(item);
  }
  const close = (refocus = false) => { menu.hidden = true; zone.setAttribute('aria-expanded', 'false'); document.removeEventListener('click', outside, true); document.removeEventListener('keydown', onKey, true); if (refocus) zone.focus(); };
  const outside = event => { if (!wrap.contains(event.target)) close(); };
  const onKey = event => {
    if (event.key === 'Escape') { event.preventDefault(); close(true); return; }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); const at = items.indexOf(document.activeElement); items[(at + (event.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length].focus(); }
  };
  const open = () => { menu.hidden = false; zone.setAttribute('aria-expanded', 'true'); document.addEventListener('click', outside, true); document.addEventListener('keydown', onKey, true); items[0].focus(); };
  zone.addEventListener('click', () => menu.hidden ? open() : close());
  zone.addEventListener('dragover', event => { event.preventDefault(); zone.classList.add('over'); });
  zone.addEventListener('dragleave', () => zone.classList.remove('over'));
  zone.addEventListener('drop', async event => {
    event.preventDefault(); zone.classList.remove('over'); close();
    const dropped = [...event.dataTransfer.items].filter(i => i.kind === 'file');
    const entries = dropped.map(i => i.webkitGetAsEntry?.()); // must be read synchronously, before any await
    const plain = [...event.dataTransfer.files];
    try {
      const out = [];
      if (entries.length && entries.every(Boolean)) for (const entry of entries) await walkEntry(entry, '', out);
      else for (const file of plain) out.push({ path: file.name, file });
      const folders = entries.filter(e => e?.isDirectory);
      await sendUpload(out, folders.length === 1 && entries.length === 1 ? folders[0].name : out[0]?.file.name);
    } catch (error) { uploadResult.replaceChildren(make('div', error.message || 'Could not read the dropped items.', 'note warn')); }
  });
  wrap.append(zone, menu, fileInput, folderInput);
  // Dropping outside the zone must not make the browser open the file and leave the page.
  const stray = event => { if (!zone.contains(event.target) && pane.contains(event.target) && !pane.hidden && !view.hidden) event.preventDefault(); };
  window.addEventListener('dragover', stray); window.addEventListener('drop', stray);
  pane.append(wrap, uploadResult);
  return pane;
}
async function uploadPreview(payload) {
  if (state.busy) return; state.busy = true;
  uploadResult.replaceChildren(make('p', 'Reading the upload...', 'sub'));
  try {
    const p = await api('/api/upload/preview', payload);
    const row = { id: p.id, category: state.categories.includes('engineering') ? 'engineering' : state.categories[0] || '', tags: '' };
    const box = make('div'); box.append(make('h2', p.name), make('p', p.description, 'sub'));
    if (p.exists) box.append(make('div', `"${p.id}" is already in the library. Change the id: an upload never replaces a skill.`, 'note warn'));
    if (p.scripts.length) box.append(make('div', `Contains scripts that run on the machine of whoever uses this skill. They were not run. Read them before merging: ${p.scripts.slice(0, 8).join(', ')}${p.scripts.length > 8 ? ', ...' : ''}`, 'note warn'));
    const form = make('div', '', 'actions');
    const id = document.createElement('input'); id.className = 'field'; id.value = row.id; id.setAttribute('aria-label', 'Skill id');
    const cat = document.createElement('select'); cat.className = 'field'; cat.setAttribute('aria-label', 'Category');
    for (const c of state.categories) { const option = make('option', c); option.value = c; cat.append(option); }
    cat.value = row.category;
    const tags = document.createElement('input'); tags.className = 'field'; tags.placeholder = 'comma, separated'; tags.setAttribute('aria-label', 'Tags');
    const open = make('button', 'Open pull request', 'btn primary'); open.type = 'button';
    const status = make('span', '', 'meta'); status.setAttribute('aria-live', 'polite');
    const check = () => { const v = id.value.trim(); const bad = !/^[a-z0-9][a-z0-9-]{0,63}$/.test(v) ? 'Id: lowercase letters, digits and hyphens.' : state.known.has(v) ? `"${v}" is already in the library.` : ''; open.disabled = !state.status?.canWrite || !!bad; status.textContent = bad; };
    id.addEventListener('input', check); check();
    open.addEventListener('click', async () => {
      open.disabled = true; status.textContent = 'Opening pull request...';
      try {
        const r = await api('/api/upload/pr', { ...payload, id: id.value.trim(), category: cat.value, tags: tags.value.split(',').map(t => t.trim()).filter(Boolean) });
        const link = make('a', r.url, 'link'); link.href = r.url; link.target = '_blank'; link.rel = 'noreferrer noopener';
        const done = make('div', '', 'note'); done.append(make('strong', 'Pull request opened: '), link, document.createTextNode('. Review and merge it on GitHub to publish the skill.'));
        box.append(done); status.textContent = '';
      } catch (error) { status.textContent = error.message; open.disabled = false; }
    });
    form.append(id, cat, tags, open, status); box.append(form);
    box.append(make('h3', 'SKILL.md'), make('pre', p.skillMd + (p.skillMdTruncated ? '\n\n[truncated]' : '')));
    box.append(make('h3', `Files (${p.files.length}, ${kb(p.totalBytes)})`));
    const ul = make('ul'); for (const file of p.files.slice(0, 200)) ul.append(make('li', `${file.path}  ${kb(file.size)}${file.executable ? '  [script]' : ''}`)); box.append(ul);
    uploadResult.replaceChildren(box);
  } catch (error) { uploadResult.replaceChildren(make('div', error.message, 'note warn')); }
  finally { state.busy = false; }
}
route();
