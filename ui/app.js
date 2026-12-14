const list = document.querySelector('#list');
const columns = document.querySelector('#columns');
const preview = document.querySelector('#preview');
const search = document.querySelector('#skill-search');
const fields = [['name', 'Name'], ['description', 'Description'], ['category', 'Category'], ['tags', 'Tags'], ['scan', 'Scan']];
let skills = [];
let staleness = { skills: {} };
const staleOnly = document.querySelector('#stale-only');
let scanState = { skills: {}, scannedAt: null, message: null, prError: null };
let selected = '';
let sortKey = 'name';
let descending = false;
let request = 0;
const element = (tag, text, className) => { const node = document.createElement(tag); node.textContent = text; if (className) node.className = className; return node; };
function renderList() {
  columns.replaceChildren();
  for (const [key, label] of fields) {
    const th = document.createElement('th');
    if (key === sortKey) th.setAttribute('aria-sort', descending ? 'descending' : 'ascending');
    const button = element('button', label, 'sort'); button.type = 'button';
    const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); icon.setAttribute('viewBox', '0 0 16 16'); icon.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path'); path.setAttribute('d', 'M4 6l4 4 4-4'); icon.append(path); button.append(icon);
    button.addEventListener('click', () => { if (sortKey === key) descending = !descending; else { sortKey = key; descending = false; } renderList(); columns.querySelectorAll('button')[fields.findIndex(([field]) => field === key)].focus(); });
    th.append(button); columns.append(th);
  }
  const query = search.value.trim().toLowerCase();
  const visible = skills.filter(skill => (!staleOnly.checked || staleness.skills[skill.id]?.stale) && [skill.name, skill.description, skill.category, ...skill.tags, scanText(scanState.skills[skill.id])].join(' ').toLowerCase().includes(query));
  const value = skill => sortKey === 'scan' ? scanText(scanState.skills[skill.id]) : String(skill[sortKey]);
  visible.sort((a, b) => value(a).localeCompare(value(b), undefined, { sensitivity: 'base' }) * (descending ? -1 : 1) || a.name.localeCompare(b.name));
  list.replaceChildren();
  if (!visible.length) { const row = document.createElement('tr'); const cell = element('td', 'No skill matches.'); cell.colSpan = 5; row.append(cell); list.append(row); }
  for (const skill of visible) {
    const row = element('tr', '', 'skill'); row.tabIndex = 0; row.setAttribute('aria-selected', String(selected === skill.id));
    const description = element('td', '', 'desc'); const span = element('span', skill.description); span.title = skill.description; description.append(span);
    const scan = scanState.skills[skill.id];
    const scanCell = element('td', scanText(scan), scan?.updateStatus === 'update_available' ? 'needs' : 'clip');
    const name = element('td', skill.name, 'name');
    const status = staleness.skills[skill.id];
    if (status?.stale) name.append(element('span', ` Stale: ${status.pinnedSha.slice(0, 7)} → ${status.upstreamSha.slice(0, 7)} (${status.behind} commits behind)`, 'stale-badge'));
    row.append(name, description, element('td', skill.category, 'clip'), element('td', skill.tags.join(', '), 'clip'), scanCell);
    row.addEventListener('click', () => openSkill(skill));
    row.addEventListener('keydown', event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); openSkill(skill); } });
    list.append(row);
  }
}
async function openSkill(skill) {
  selected = skill.id; const current = ++request; renderList();
  list.querySelector('[aria-selected="true"]')?.focus();
  preview.replaceChildren(element('p', 'Loading skill...', 'sub'));
  try {
    const response = await fetch(`/api/skills/${encodeURIComponent(skill.id)}`);
    if (!response.ok) throw new Error();
    const data = await response.json(); if (current !== request) return;
    const files = element('ul', ''); for (const file of data.files) files.append(element('li', file));
    preview.replaceChildren(element('h2', data.name), element('p', data.description, 'sub'), element('p', [data.category, ...data.tags].join(' · '), 'sub'), element('h3', 'SKILL.md'), element('pre', data.content), element('h3', 'Supporting files'), data.files.length ? files : element('p', 'No supporting files.', 'sub'));
    void manageSkill(data, current);
    preview.scrollIntoView({ behavior: 'smooth', block: 'start' });
  } catch { if (current === request) preview.replaceChildren(element('p', 'Could not load this skill. Try again.', 'sub')); }
}
function scanText(scan) {
  if (!scan) return 'No scan';
  const label = scan.localOnly || scan.updateStatus === 'local_only' ? 'Local only'
    : scan.updateStatus === 'update_available' ? 'Needs update'
    : scan.updateStatus === 'source_gone' ? 'Source gone'
    : scan.updateStatus === 'error' ? 'Scan error'
    : scan.updateStatus === 'not_scanned' ? 'No successful scan'
    : 'Up to date';
  const when = scan.lastCheckedAt ? ` · ${scan.lastCheckedAt.replace('T', ' ').slice(0, 16)} UTC` : '';
  return label + when;
}
function renderScanNote() {
  let note = document.querySelector('#scan-note');
  if (!note) { note = element('p', '', 'note'); note.id = 'scan-note'; document.querySelector('#subtitle').after(note); }
  note.hidden = !scanState.message;
  note.textContent = scanState.message || '';
}
search.addEventListener('input', renderList);
staleOnly.addEventListener('change', renderList);
document.addEventListener('keydown', event => { if (event.key !== '/' || event.metaKey || event.ctrlKey || event.altKey || ['INPUT', 'TEXTAREA'].includes(document.activeElement?.tagName) || document.activeElement?.isContentEditable) return; event.preventDefault(); search.focus(); });
Promise.all([
  fetch('/api/skills').then(response => { if (!response.ok) throw new Error(); return response.json(); }),
  fetch('/api/scans').then(response => response.ok ? response.json() : null).catch(() => null),
  fetch('/api/staleness').then(response => response.ok ? response.json() : null).catch(() => null),
]).then(([data, scans, status]) => {
  skills = data;
  if (scans) scanState = scans;
  if (status) staleness = status;
  document.querySelector('#staleness-note').textContent = status?.generatedAt ? `Staleness checked ${status.generatedAt}${status.message ? '. ' + status.message : ''}` : 'Staleness data is unavailable.';
  document.querySelector('#subtitle').textContent = `You have ${skills.length} ${skills.length === 1 ? 'skill' : 'skills'}.`;
  renderScanNote();
  renderList();
}).catch(() => { document.querySelector('#subtitle').textContent = 'Could not load skills. Reload the page to try again.'; list.replaceChildren(); });

async function managementApi(path, body) {
  const response = await fetch(path, body === undefined ? undefined : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const data = await response.json();
  if (!response.ok) throw new Error(data.message || `Request failed (${response.status})`);
  return data;
}
async function manageSkill(skill, current) {
  const id = skill.folder;
  const panel = element('section', ''); panel.append(element('h3', 'Manage skill'));
  const output = element('div', ''); output.setAttribute('aria-live', 'polite');
  const actions = element('div', '', 'actions'); panel.append(actions, output); preview.append(panel);
  let status;
  try { status = await managementApi('/api/github/status'); } catch { status = { canWrite: false, categories: [], reason: 'Could not check whether changes are enabled.' }; }
  if (current !== request) return;
  if (!status.canWrite) panel.append(element('p', status.reason || 'Changes need SKILLS_GITHUB_TOKEN on the server.', 'note warn'));
  const showPr = result => { const link = element('a', 'View pull request', 'link'); link.href = result.url; link.target = '_blank'; link.rel = 'noopener noreferrer'; output.replaceChildren(link); };
  const submit = async (button, path, body) => {
    button.disabled = true; output.textContent = 'Opening pull request...';
    try { showPr(await managementApi(path, body)); } catch (error) { output.textContent = error.message; button.disabled = !status.canWrite; }
  };
  try {
    const source = await managementApi(`/api/skills/${encodeURIComponent(id)}/source`);
    if (current !== request) return;
    const recorded = scanState.skills[skill.id];
    if (recorded && !recorded.localOnly) {
      const detail = recorded.lastCheckError || recorded.detail;
      actions.append(element('span', detail ? `${scanText(recorded)} — ${detail}` : scanText(recorded), 'meta'));
    }
    if (source.localOnly) actions.append(element('span', 'Local only, no upstream source recorded', 'meta'));
    else {
      const check = element('button', 'Check for updates', 'btn'); check.type = 'button';
      check.addEventListener('click', async () => {
        check.disabled = true; output.textContent = 'Checking upstream...';
        try {
          const result = await managementApi('/api/github/updates/check', { id });
          output.replaceChildren(element('p', result.unknownCommit ? result.message : result.upToDate ? 'Up to date.' : `Update available: ${result.fromSha.slice(0, 7)} to ${result.toSha.slice(0, 7)}`, 'sub'));
          if (result.unknownCommit) output.append(element('p', 'Opening an update PR will replace this skill with the selected upstream commit.', 'note warn'));
          if (result.localChanges.length) output.append(element('p', `Local changes will be overwritten: ${result.localChanges.join(', ')}`, 'note warn'));
          for (const file of result.files) { const detail = document.createElement('details'); const summary = element('summary', `${file.status}: ${file.path}`); detail.append(summary); if (file.diff) detail.append(element('pre', file.diff)); output.append(detail); }
          const open = element('button', 'Open update PR', 'btn primary'); open.type = 'button'; open.disabled = !status.canWrite || (result.upToDate && !result.localChanges.length);
          open.addEventListener('click', () => submit(open, '/api/github/updates/pr', { id, toSha: result.toSha })); output.append(open);
        } catch (error) { output.textContent = error.message; } finally { check.disabled = false; }
      }); actions.append(check);
    }
  } catch (error) { actions.append(element('span', `Source unavailable: ${error.message}`, 'meta')); }
  const edit = element('details', ''); edit.append(element('summary', 'Edit'));
  const form = document.createElement('form');
  const mdLabel = element('label', 'SKILL.md'); const md = document.createElement('textarea'); md.className = 'field edit-md'; md.value = skill.content; mdLabel.append(md);
  const catLabel = element('label', 'Category'); const cat = document.createElement('select'); cat.className = 'field';
  for (const value of status.categories || []) { const option = element('option', value); option.value = value; cat.append(option); } cat.value = skill.category; catLabel.append(cat);
  const tagsLabel = element('label', 'Tags, comma separated'); const tags = document.createElement('input'); tags.className = 'field'; tags.value = skill.tags.join(', '); tagsLabel.append(tags);
  const save = element('button', 'Open edit PR', 'btn primary'); save.type = 'submit'; save.disabled = !status.canWrite;
  form.append(mdLabel, catLabel, tagsLabel, save); form.addEventListener('submit', event => {
    event.preventDefault(); const body = { id };
    if (md.value !== skill.content) body.skillMd = md.value;
    if (cat.value && cat.value !== skill.category) body.category = cat.value;
    const nextTags = tags.value.split(',').map(x => x.trim()).filter(Boolean); if (JSON.stringify(nextTags) !== JSON.stringify(skill.tags)) body.tags = nextTags;
    if (Object.keys(body).length === 1) { output.textContent = 'Make a change first.'; return; }
    submit(save, '/api/github/edit/pr', body);
  }); edit.append(form); panel.append(edit);
  const remove = element('button', 'Remove', 'btn'); remove.type = 'button'; remove.disabled = !status.canWrite; remove.addEventListener('click', () => dialog.showModal()); actions.append(remove);
  const dialog = document.createElement('dialog'); const removeForm = document.createElement('form');
  const label = element('label', `Type ${id} to confirm removal`); const input = document.createElement('input'); input.className = 'field'; input.autocomplete = 'off'; label.append(input);
  const confirm = element('button', 'Open remove PR', 'btn primary'); confirm.type = 'submit'; confirm.disabled = true;
  input.addEventListener('input', () => { confirm.disabled = !status.canWrite || input.value !== id; });
  const cancel = element('button', 'Cancel', 'btn'); cancel.type = 'button'; cancel.addEventListener('click', () => dialog.close());
  removeForm.append(label, confirm, cancel); removeForm.addEventListener('submit', event => { event.preventDefault(); dialog.close(); submit(confirm, '/api/github/remove/pr', { id, confirm: input.value }); }); dialog.append(removeForm); panel.append(dialog);
}
