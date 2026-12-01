const list = document.querySelector('#list');
const preview = document.querySelector('#preview');
const search = document.querySelector('#search');
let skills = [];
let selected = '';
let request = 0;
const element = (tag, text, className) => { const node = document.createElement(tag); node.textContent = text; if (className) node.className = className; return node; };
function renderList() {
  const query = search.value.trim().toLowerCase();
  const visible = skills.filter(skill => [skill.name, skill.description, skill.category, ...skill.tags].join(' ').toLowerCase().includes(query));
  document.querySelector('#count').textContent = `${visible.length} skills`;
  list.replaceChildren();
  if (!visible.length) list.append(element('p', 'No skills match your search.'));
  for (const skill of visible) {
    const button = element('button', '', 'skill'); button.type = 'button';
    button.setAttribute('aria-current', String(selected === skill.id));
    button.append(element('strong', skill.name), element('p', skill.description), element('span', [skill.category, ...skill.tags].join(' · '), 'meta'));
    button.addEventListener('click', () => openSkill(skill)); list.append(button);
  }
}
async function openSkill(skill) {
  selected = skill.id; const current = ++request; renderList();
  preview.replaceChildren(element('p', 'Loading skill...'));
  try {
    const response = await fetch(`/api/skills/${encodeURIComponent(skill.id)}`);
    if (!response.ok) throw new Error('Could not load skill.');
    const data = await response.json(); if (current !== request) return;
    const tags = element('div', '', 'tags');
    for (const tag of [data.category, ...data.tags]) tags.append(element('span', tag, 'tag'));
    const files = element('ul', '');
    for (const file of data.files) files.append(element('li', file));
    preview.replaceChildren(element('h2', data.name), element('p', data.description), tags, element('h3', 'SKILL.md'), element('pre', data.content), element('h3', 'Supporting files'), data.files.length ? files : element('p', 'No supporting files.'));
  } catch { if (current === request) preview.replaceChildren(element('p', 'Could not load this skill. Try again.')); }
}
search.addEventListener('input', renderList);
fetch('/api/skills').then(response => { if (!response.ok) throw new Error(); return response.json(); }).then(data => { skills = data; document.querySelector('#total').textContent = skills.length; renderList(); }).catch(() => { list.textContent = 'Could not load skills. Reload the page to try again.'; });
