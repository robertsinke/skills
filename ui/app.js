const list = document.querySelector('#list');
const columns = document.querySelector('#columns');
const preview = document.querySelector('#preview');
const search = document.querySelector('#skill-search');
const fields = [['name', 'Name'], ['description', 'Description'], ['category', 'Category'], ['tags', 'Tags']];
let skills = [];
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
  const visible = skills.filter(skill => [skill.name, skill.description, skill.category, ...skill.tags].join(' ').toLowerCase().includes(query));
  visible.sort((a, b) => String(a[sortKey]).localeCompare(String(b[sortKey]), undefined, { sensitivity: 'base' }) * (descending ? -1 : 1) || a.name.localeCompare(b.name));
  list.replaceChildren();
  if (!visible.length) { const row = document.createElement('tr'); const cell = element('td', 'No skill matches.'); cell.colSpan = 4; row.append(cell); list.append(row); }
  for (const skill of visible) {
    const row = element('tr', '', 'skill'); row.tabIndex = 0; row.setAttribute('aria-selected', String(selected === skill.id));
    const description = element('td', '', 'desc'); const span = element('span', skill.description); span.title = skill.description; description.append(span);
    row.append(element('td', skill.name, 'name clip'), description, element('td', skill.category, 'clip'), element('td', skill.tags.join(', '), 'clip'));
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
    preview.scrollIntoView({ behavior: 'smooth', block: 'start' });
  } catch { if (current === request) preview.replaceChildren(element('p', 'Could not load this skill. Try again.', 'sub')); }
}
search.addEventListener('input', renderList);
document.addEventListener('keydown', event => { if (event.key !== '/' || event.metaKey || event.ctrlKey || event.altKey || ['INPUT', 'TEXTAREA'].includes(document.activeElement?.tagName) || document.activeElement?.isContentEditable) return; event.preventDefault(); search.focus(); });
fetch('/api/skills').then(response => { if (!response.ok) throw new Error(); return response.json(); }).then(data => { skills = data; document.querySelector('#subtitle').textContent = `You have ${skills.length} ${skills.length === 1 ? 'skill' : 'skills'}.`; renderList(); }).catch(() => { document.querySelector('#subtitle').textContent = 'Could not load skills. Reload the page to try again.'; list.replaceChildren(); });
