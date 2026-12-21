export const ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;

export function validSkillId(id) {
  return ID_RE.test(String(id ?? ''));
}

export function formatBytes(size) {
  if (typeof size !== 'number' || !Number.isFinite(size)) return '';
  if (size < 1024) return `${size} B`;
  if (size < 1048576) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / 1048576).toFixed(1)} MB`;
}

export function distinctSources(rows) {
  const keys = new Set();
  for (const row of rows || []) {
    const key = row?.sourceKey || row?.sourceLabel || '';
    if (key) keys.add(key);
  }
  return [...keys];
}

export function showSourceColumn(rows) {
  return distinctSources(rows).length > 1;
}

export function rowBlocked(row) {
  return !!(row?.exists || row?.tooBig || row?.tooManyFiles || row?.submitted || row?.unavailable);
}

export function canSelect(row) {
  return !!row && !rowBlocked(row);
}

export function nextRowIndex(rows, currentId, delta) {
  const list = rows || [];
  if (!list.length) return -1;
  const index = list.findIndex((row) => row.key === currentId || row.id === currentId);
  if (index < 0) return delta >= 0 ? 0 : list.length - 1;
  return Math.max(0, Math.min(list.length - 1, index + delta));
}

export function toggleSelection(row) {
  if (!canSelect(row)) return false;
  row.checked = !row.checked;
  return true;
}

export function selectedRows(rows) {
  return (rows || []).filter((row) => row.checked && canSelect(row));
}

export function selectionIssue(rows, known) {
  const picked = selectedRows(rows);
  const seen = new Set();
  const library = known instanceof Set ? known : new Set(known || []);
  for (const row of picked) {
    if (!validSkillId(row.id)) return `"${row.id}" is not a valid id (lowercase letters, digits, hyphens).`;
    if (library.has(row.id)) return `"${row.id}" is already in the library.`;
    if (seen.has(row.id)) return `"${row.id}" is used twice.`;
    seen.add(row.id);
  }
  return '';
}

export function parseTags(value) {
  return String(value ?? '').split(',').map((tag) => tag.trim()).filter(Boolean);
}

export function githubSummary(preview, skillCount, newCount) {
  if (!preview) return '';
  const ref = preview.ref === 'HEAD' ? 'default branch' : preview.ref;
  const sha = String(preview.sha || '').slice(0, 7);
  const found = `${skillCount} ${skillCount === 1 ? 'skill' : 'skills'} found`;
  const extra = typeof newCount === 'number' && newCount !== skillCount ? ` (${newCount} new)` : '';
  const folder = preview.subpath ? ` · folder ${preview.subpath}` : '';
  return { title: `${preview.owner}/${preview.repo}`, meta: `${ref} · ${sha}`, rest: `· ${found}${extra}${folder}` };
}

export function scriptFlag(count) {
  if (!count) return '';
  return count === 1 ? '1 script' : `${count} scripts`;
}

export function defaultCategory(categories) {
  const list = categories || [];
  return list.includes('engineering') ? 'engineering' : list[0] || '';
}
