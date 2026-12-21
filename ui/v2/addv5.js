// Pure helpers for the v5 Add skills view. No DOM access, no network, so they unit test cleanly.

export const ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;
export const TAG_PATTERN = /^[A-Za-z0-9][A-Za-z0-9:_.+-]{0,39}$/;
const SLUG = '[A-Za-z0-9_.-]+';
const BARE_REPO = new RegExp(`^${SLUG}/${SLUG}$`);
const SSH_REMOTE = new RegExp(`^git@github\\.com:${SLUG}/${SLUG}`, 'i');
const GITHUB_URL = /^(?:git\+)?(?:(?:https?|ssh|git):\/\/(?:git@)?)?(?:www\.)?github\.com[/:]\S+$/i;

export const MIN_SEARCH_LENGTH = 2;
export const SEARCH_DEBOUNCE_MS = 250;
export const MAX_UPLOAD_FILE_BYTES = 7 * 1024 * 1024;

/**
 * Decides what one input string means.
 * Returns 'empty', 'github' (github.com URL, ssh remote, or bare owner/repo) or 'skillssh' (anything else).
 */
export function detectIntent(input) {
  const text = typeof input === 'string' ? input.trim() : '';
  if (!text) return 'empty';
  if (/\s/.test(text)) return 'skillssh';
  if (SSH_REMOTE.test(text) || GITHUB_URL.test(text) || BARE_REPO.test(text)) return 'github';
  return 'skillssh';
}

export const intentLabel = (intent) => (intent === 'github' ? 'GitHub' : intent === 'skillssh' ? 'skills.sh' : '');

export const shortSha = (sha) => String(sha ?? '').slice(0, 7);
export const refLabel = (ref) => (!ref || ref === 'HEAD' ? 'default branch' : ref);
export const pluralize = (count, noun) => `${count} ${noun}${count === 1 ? '' : 's'}`;

/** "owner/repo @ abc1234 · main" for the panel and the summary strip. */
export function sourceText(source) {
  if (!source) return '';
  return `${source.owner}/${source.repo} @ ${shortSha(source.sha)} · ${refLabel(source.ref)}`;
}

/** One-line summary for a single GitHub fetch. */
export function githubSummary(source, skillCount) {
  const folder = source.subpath ? ` · folder ${source.subpath}` : '';
  return `${sourceText(source)}${folder} · ${pluralize(skillCount, 'skill')} found`;
}

/** One-line summary for a skills.sh search. */
export function searchSummary(count, query) {
  return `${pluralize(count, 'result')} · skills.sh · ${query}`;
}

const trimTenth = (n) => {
  const rounded = Math.round(n * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
};

/** Abbreviated install count for the Flags column: 1840 -> "1.8k installs", 1 -> "1 install". */
export function formatInstalls(count) {
  const n = Math.max(0, Math.floor(Number(count) || 0));
  const noun = n === 1 ? 'install' : 'installs';
  if (n < 1000) return `${n} ${noun}`;
  if (n < 1_000_000) {
    const k = n / 1000;
    return `${k >= 100 ? String(Math.round(k)) : trimTenth(k)}k ${noun}`;
  }
  const m = n / 1_000_000;
  return `${m >= 100 ? String(Math.round(m)) : trimTenth(m)}M ${noun}`;
}

/** Description from a skills.sh search hit, or '' when the response has none. */
export function searchHitDescription(item) {
  return typeof item?.description === 'string' ? item.description.trim() : '';
}

export const scriptFlagLabel = (count) => (count > 0 ? (count === 1 ? '1 script' : `${count} scripts`) : '');

export function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1048576) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1048576).toFixed(1)} MB`;
}

/** The Source column is only useful when the results span more than one source. */
export function hasMultipleSources(rows) {
  const seen = new Set();
  for (const row of rows ?? []) {
    if (row && row.source) seen.add(row.source);
    if (seen.size > 1) return true;
  }
  return false;
}

/** Next highlighted index after ArrowDown (+1) or ArrowUp (-1). -1 means nothing is highlighted yet. */
export function moveIndex(current, delta, length) {
  if (!length || length < 1) return -1;
  if (!Number.isInteger(current) || current < 0 || current >= length) return delta < 0 ? length - 1 : 0;
  return Math.min(length - 1, Math.max(0, current + delta));
}

export const isBlocked = (row) => !!(row && row.flags && (row.flags.tooBig || row.flags.tooManyFiles));

/** Rows that are in the library, already in a pull request, too big, or not on GitHub can never be selected. */
export function canToggleRow(row) {
  if (!row) return false;
  return !(row.exists || row.prNumber || row.unavailable || isBlocked(row));
}

/** Next checked state for a toggle request. A row that cannot be toggled keeps its current state. */
export function toggleResult(row, wanted) {
  if (!canToggleRow(row)) return !!row?.checked;
  return typeof wanted === 'boolean' ? wanted : !row.checked;
}

export const selectedRows = (rows) => (rows ?? []).filter((row) => row.checked && canToggleRow(row));

/** Key for a result row. Keeps the skill id when it is unique, otherwise qualifies it with the source. */
export function uniqueKey(base, taken, qualifier = '') {
  if (!taken.has(base)) return base;
  const qualified = qualifier ? `${base}@${qualifier}` : base;
  if (!taken.has(qualified)) return qualified;
  let n = 2;
  while (taken.has(`${qualified}-${n}`)) n += 1;
  return `${qualified}-${n}`;
}

export const isValidSkillId = (id) => ID_PATTERN.test(String(id ?? ''));

export function parseTags(text) {
  return String(text ?? '').split(',').map((tag) => tag.trim()).filter(Boolean);
}

/** First problem with the selected rows, or '' when the pull request can be opened. */
export function selectionIssue(rows, known, categories) {
  const picked = selectedRows(rows);
  const seen = new Set();
  const cats = categories ?? [];
  for (const row of picked) {
    if (!isValidSkillId(row.skillId)) return `"${row.skillId}" is not a valid id (lowercase letters, digits, hyphens).`;
    if (known && known.has(row.skillId)) return `"${row.skillId}" is already in the library.`;
    if (seen.has(row.skillId)) return `"${row.skillId}" is used twice.`;
    seen.add(row.skillId);
    if (!cats.includes(row.category)) return `Choose a category for "${row.skillId}".`;
    for (const tag of parseTags(row.tags)) if (!TAG_PATTERN.test(tag)) return `Tag "${tag.slice(0, 40)}" is not valid (letters, digits and - _ . : +).`;
  }
  return '';
}

export function defaultCategory(categories) {
  const list = categories ?? [];
  return list.includes('engineering') ? 'engineering' : list[0] || '';
}

/** Category options for the inline combobox: existing categories only, since the server rejects unknown ones. */
export function categoryOptions(categories, query) {
  const q = String(query ?? '').trim().toLowerCase();
  return (categories ?? []).filter((cat) => !q || cat.toLowerCase().includes(q));
}

export const barLabel = (count) => `${count} selected · Open pull request`;

/** "a, b, c" or "a, b and 3 more" for the pinned bar. */
export function namesSummary(ids, max = 4) {
  if (ids.length <= max) return ids.join(', ');
  return `${ids.slice(0, max).join(', ')} and ${ids.length - max} more`;
}

/** Groups selected GitHub rows by repository commit, because one pull request comes from one source commit. */
export function groupBySource(rows) {
  const groups = new Map();
  for (const row of rows) {
    const src = row.repoSource;
    if (!src) continue;
    const key = `${src.owner}/${src.repo}@${src.sha}#${src.ref}`;
    if (!groups.has(key)) groups.set(key, { key, owner: src.owner, repo: src.repo, sha: src.sha, ref: src.ref, rows: [] });
    groups.get(key).rows.push(row);
  }
  return [...groups.values()];
}

/** Exact body POST /api/github/pr expects. */
export function buildGithubPrBody(group) {
  return {
    owner: group.owner,
    repo: group.repo,
    sha: group.sha,
    ref: group.ref,
    skills: group.rows.map((row) => ({ path: row.path, id: row.skillId, category: row.category, tags: parseTags(row.tags) })),
  };
}

/** Exact body POST /api/upload/pr expects: the original upload payload plus id, category and tags. */
export function buildUploadPrBody(payload, row) {
  return { ...payload, id: row.skillId, category: row.category, tags: parseTags(row.tags) };
}

/** Picks the skill a skills.sh hit refers to from a /api/github/preview answer, or null when the server could not find it. */
export function pickPreviewSkill(preview, wantedId) {
  const skills = Array.isArray(preview?.skills) ? preview.skills : [];
  if (typeof preview?.notice === 'string' && preview.notice.startsWith('No skill named')) return null;
  const wanted = String(wantedId ?? '').toLowerCase();
  return skills.find((skill) => skill.id === wanted || String(skill.name ?? '').toLowerCase() === wanted) ?? skills[0] ?? null;
}

export const isArchiveName = (name) => /\.(zip|skill)$/i.test(String(name ?? ''));
export const isMarkdownName = (name) => /\.md$/i.test(String(name ?? ''));

/** A single archive file at the top level is sent as `archive`; anything else is sent as loose `files`. */
export function isSingleArchive(items) {
  return items.length === 1 && isArchiveName(items[0].file.name) && items[0].path === items[0].file.name;
}

/** Whether a drag carries files (as opposed to text or a link). `types` is a DataTransfer.types list. */
export function dragHasFiles(types) {
  return Array.from(types ?? []).includes('Files');
}

/** True when the keyboard focus is somewhere the user types. Checkboxes and buttons do not count. */
export function isTypingTarget(tag, editable = false, type = '') {
  const name = String(tag ?? '').toUpperCase();
  if (name === 'INPUT' && ['checkbox', 'radio', 'button', 'submit', 'reset', 'file'].includes(String(type).toLowerCase())) return false;
  return !!editable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(name);
}
