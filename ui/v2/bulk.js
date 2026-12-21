import { hasDiffStats } from './whycare.js';
import { bestReattachCandidate, bulkReattachEvidence, bulkReattachQuietReason, sourcePathLabel, visibleReattachCandidates } from './reattach.js';
import { openPrForSkill } from './pr.js';

export function bulkUpdateExplain(count) {
  const n = Number.isInteger(count) && count > 0 ? count : 0;
  const noun = n === 1 ? 'skill' : 'skills';
  return `Opens 1 pull request updating ${n} ${noun} (files and skill-sources.json) so everything deploys in one merge.`;
}

export function bulkUpdatePrBody(ids) {
  return { ids: Array.isArray(ids) ? ids.filter((id) => typeof id === 'string' && id) : [] };
}

/** True when the current pin and the upstream sha are the same commit, including a 7-character label. */
export function pinsMatch(from, to) {
  if (typeof from !== 'string' || typeof to !== 'string') return false;
  const left = from.trim().toLowerCase();
  const right = to.trim().toLowerCase();
  if (!left || !right) return false;
  if (left === right) return true;
  const n = Math.min(left.length, right.length);
  return n >= 7 && left.slice(0, n) === right.slice(0, n);
}

function withoutStaleDiff(staleness) {
  if (!staleness || typeof staleness !== 'object') return staleness;
  const next = { ...staleness };
  delete next.summary;
  delete next.filesChanged;
  delete next.additions;
  delete next.deletions;
  delete next.commits;
  delete next.skillMdDiff;
  delete next.diffTruncated;
  return next;
}

/** Drop a same-sha "update" and hide diff stats that belong to an older pin. */
export function guardSkill(skill) {
  if (!skill || typeof skill !== 'object') return skill;
  const same = skill.status === 'update_available' && pinsMatch(skill.source?.sha, skill.staleness?.upstreamSha);
  if (!same && !skill.staleness?.diffPending) return skill;
  const staleness = skill.staleness ? withoutStaleDiff(skill.staleness) : skill.staleness;
  if (!same) return { ...skill, staleness };
  return { ...skill, status: 'up_to_date', daysBehind: null, behind: null, staleness };
}

/** Skills that can go into Update all or a bulk update pull request. */
export function actionableUpdates(skills) {
  return (Array.isArray(skills) ? skills : []).map(guardSkill).filter((skill) => skill.status === 'update_available');
}

export function skillPinLabel(skill) {
  const from = skill?.source?.sha ? String(skill.source.sha).slice(0, 7) : 'unknown';
  const to = skill?.staleness?.upstreamSha ? String(skill.staleness.upstreamSha).slice(0, 7) : 'latest';
  return `${from} → ${to}`;
}

export function skillHasCompleteStats(skill) {
  if (skill?.staleness?.diffTruncated) return false;
  return hasDiffStats(skill?.staleness);
}

export function skillDeltaLabel(skill) {
  if (!skillHasCompleteStats(skill)) return '';
  const add = skill.staleness.additions ?? 0;
  const del = skill.staleness.deletions ?? 0;
  return `+${add} / −${del}`;
}

export function combinedDiffSummary(skills) {
  const list = Array.isArray(skills) ? skills : [];
  let filesChanged = 0;
  let additions = 0;
  let deletions = 0;
  let withStats = 0;
  const rows = list.map((skill) => {
    const complete = skillHasCompleteStats(skill);
    if (complete) {
      filesChanged += skill.staleness.filesChanged ?? 0;
      additions += skill.staleness.additions ?? 0;
      deletions += skill.staleness.deletions ?? 0;
      withStats += 1;
    }
    return {
      id: typeof skill?.folder === 'string' && skill.folder ? skill.folder : (skill?.id || ''),
      pin: skillPinLabel(skill),
      delta: skillDeltaLabel(skill),
      truncated: !complete,
      additions: complete ? (skill.staleness.additions ?? 0) : null,
      deletions: complete ? (skill.staleness.deletions ?? 0) : null,
      filesChanged: complete ? (skill.staleness.filesChanged ?? 0) : null,
    };
  });
  return { count: list.length, filesChanged, additions, deletions, withStats, rows };
}

export const BULK_FETCH_TIMEOUT_MS = 20000;
export const BULK_POLL_INTERVAL_MS = 2000;
export const BULK_MAX_POLLS = 40;

export class BulkUpdateError extends Error {
  constructor(message, code, status) {
    super(message);
    this.name = 'BulkUpdateError';
    this.code = code;
    this.status = status;
  }
}

/** Same id the server uses: sha256 of the sorted unique skill ids, first 20 hex chars. */
export async function bulkJobId(ids) {
  const seen = new Set();
  const unique = [];
  for (const id of Array.isArray(ids) ? ids : []) {
    if (typeof id !== 'string' || !id || seen.has(id)) continue;
    seen.add(id);
    unique.push(id);
  }
  unique.sort();
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(unique.join('\n')));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('').slice(0, 20);
}

export function bulkFailureState(error) {
  const timedOut = error?.code === 'timeout';
  const message = timedOut ? 'Timed out opening the pull request' : (error?.message || 'PR failed');
  return { status: 'error', message, retry: true, prefix: `${message} · ` };
}

async function bulkRequest(fetchImpl, path, body, timeoutMs) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const response = await fetchImpl(path, body === undefined
      ? { signal: ctrl.signal }
      : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: ctrl.signal });
    let data = null;
    try { data = await response.json(); } catch { /* empty body */ }
    if (!response.ok) throw new BulkUpdateError(data?.message || `Request failed (${response.status})`, 'http', response.status);
    return data;
  } catch (error) {
    if (error instanceof BulkUpdateError) throw error;
    if (error?.name === 'AbortError') throw new BulkUpdateError('The request timed out.', 'timeout');
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Open one bulk update PR. POST returns a job. Poll until it finishes.
 * A timed out POST still checks the job, and the last poll looks up an open PR for the branch.
 */
export async function runBulkUpdate(ids, options = {}) {
  const fetchImpl = options.fetchImpl || fetch;
  const timeoutMs = options.timeoutMs ?? BULK_FETCH_TIMEOUT_MS;
  const intervalMs = options.intervalMs ?? BULK_POLL_INTERVAL_MS;
  const maxPolls = options.maxPolls ?? BULK_MAX_POLLS;
  const sleep = options.sleep || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const jobId = await bulkJobId(ids);
  try {
    await bulkRequest(fetchImpl, '/api/github/updates/bulk/pr', bulkUpdatePrBody(ids), timeoutMs);
  } catch (error) {
    if (error instanceof BulkUpdateError && error.code === 'http') throw error;
  }
  for (let i = 0; i < maxPolls; i++) {
    try {
      const job = await bulkRequest(fetchImpl, `/api/github/jobs/${jobId}`, undefined, timeoutMs);
      if (job?.status === 'done' && job.url) return job;
      if (job?.status === 'error') throw new BulkUpdateError(job.message || 'PR failed', 'error');
    } catch (error) {
      if (error instanceof BulkUpdateError && error.code === 'error') throw error;
      if (error instanceof BulkUpdateError && error.code === 'http' && error.status !== 404) throw error;
    }
    if (i < maxPolls - 1) await sleep(intervalMs);
  }
  try {
    const found = await bulkRequest(fetchImpl, `/api/github/jobs/${jobId}?lookup=1`, undefined, timeoutMs);
    if (found?.url) return found;
    if (found?.status === 'error') throw new BulkUpdateError(found.message || 'PR failed', 'error');
  } catch (error) {
    if (error instanceof BulkUpdateError && (error.code === 'error' || (error.code === 'http' && error.status !== 404))) throw error;
  }
  throw new BulkUpdateError('Timed out opening the pull request.', 'timeout');
}

export function combinedDiffSummaryText(summary) {
  const count = summary?.count ?? 0;
  const noun = count === 1 ? 'skill' : 'skills';
  if (!summary?.withStats) return `${count} ${noun} · Diff stats unavailable`;
  const files = summary.filesChanged ?? 0;
  const fileWord = files === 1 ? 'file' : 'files';
  return `${count} ${noun} · ${files} ${fileWord} changed (+${summary.additions ?? 0} / −${summary.deletions ?? 0})`;
}

export function bulkReattachExplain(count) {
  const n = Number.isInteger(count) && count > 0 ? count : 0;
  if (n === 1) return 'Opens 1 pull request reattaching 1 skill to its new source so everything deploys in one merge.';
  return `Opens 1 pull request reattaching ${n} skills to their new sources so everything deploys in one merge.`;
}

export function bulkReattachSubmitLabel(count) {
  const n = Number.isInteger(count) && count > 0 ? count : 0;
  return n === 1 ? 'Open 1 PR for 1 skill' : `Open 1 PR for ${n} skills`;
}

export function bulkReattachRepoOf(row) {
  return String(row?.candidate?.repo || row?.repo || '');
}

export function bulkReattachSharedRepo(rows) {
  const repos = [];
  for (const row of Array.isArray(rows) ? rows : []) {
    const repo = bulkReattachRepoOf(row);
    if (repo && !repos.includes(repo)) repos.push(repo);
  }
  return repos.length === 1 ? repos[0] : '';
}

export function bulkReattachRepoGroups(rows) {
  const order = [];
  const grouped = new Map();
  for (const row of Array.isArray(rows) ? rows : []) {
    const repo = bulkReattachRepoOf(row);
    if (!grouped.has(repo)) {
      grouped.set(repo, []);
      order.push(repo);
    }
    grouped.get(repo).push(row);
  }
  return order.map((repo) => ({ repo, rows: grouped.get(repo) }));
}

export function bulkReattachPrBody(items) {
  const list = Array.isArray(items) ? items : [];
  return {
    items: list.filter((item) => item && typeof item.id === 'string' && item.id && item.repo && typeof item.path === 'string').map((item) => ({
      id: item.id,
      repo: item.repo,
      path: item.path,
      ...(item.ref ? { ref: item.ref } : {}),
      ...(item.sha ? { sha: item.sha } : {}),
      ...(item.confidence ? { confidence: item.confidence } : {}),
      ...(item.matchReason ? { matchReason: item.matchReason } : {}),
    })),
  };
}

function skillCandidates(skill, candidatesById) {
  const folder = skill?.folder || skill?.id;
  const cached = folder && candidatesById ? candidatesById[folder] : null;
  const list = Array.isArray(cached) ? cached : (skill?.staleness?.reattachCandidates || []);
  return visibleReattachCandidates(list, skill?.source?.repo, skill?.staleness?.suggestedRepo);
}

function skillCoveredByOpenPr(skill, prs) {
  if (openPrForSkill(skill, prs)) return true;
  return Array.isArray(skill?.pendingPrs) && skill.pendingPrs.length > 0;
}

/** High-confidence source-gone skills that are not already covered by an open PR. */
export function highMatchReattachSkills(skills, options = {}) {
  const prs = options.prs || [];
  const candidatesById = options.candidatesById || {};
  return (Array.isArray(skills) ? skills : []).filter((skill) => {
    if (skill?.status !== 'source_gone') return false;
    if (skillCoveredByOpenPr(skill, prs)) return false;
    const candidate = bestReattachCandidate(skillCandidates(skill, candidatesById));
    return candidate?.confidence === 'high';
  });
}

/**
 * Build bulk reattach dialog rows.
 * High matches start checked. Medium matches start unchecked.
 * Skills with no suggestion are excluded. Reattach all high matches excludes medium rows.
 */
export function bulkReattachRows(skills, options = {}) {
  const mode = options.mode === 'all-high' ? 'all-high' : 'selected';
  const prs = options.prs || [];
  const candidatesById = options.candidatesById || {};
  const rows = [];
  for (const skill of Array.isArray(skills) ? skills : []) {
    if (skill?.status !== 'source_gone') continue;
    if (mode === 'all-high' && skillCoveredByOpenPr(skill, prs)) continue;
    const candidate = bestReattachCandidate(skillCandidates(skill, candidatesById));
    if (!candidate) continue;
    if (candidate.confidence !== 'high' && candidate.confidence !== 'medium') continue;
    if (mode === 'all-high' && candidate.confidence !== 'high') continue;
    const id = skill.folder || skill.id;
    rows.push({
      id,
      skillId: skill.id || id,
      oldSource: sourcePathLabel(skill.source?.repo, skill.source?.path),
      newSource: sourcePathLabel(candidate.repo, candidate.path),
      repo: candidate.repo || '',
      confidence: candidate.confidence,
      evidence: bulkReattachEvidence(candidate),
      reason: bulkReattachQuietReason(candidate),
      title: sourcePathLabel(candidate.repo, candidate.path),
      checked: candidate.confidence === 'high',
      optIn: candidate.confidence === 'medium',
      candidate,
    });
  }
  return rows;
}

export function optedInBulkReattachItems(rows, checkedIds) {
  const selected = checkedIds instanceof Set ? checkedIds : new Set(Array.isArray(checkedIds) ? checkedIds : []);
  return (Array.isArray(rows) ? rows : [])
    .filter((row) => selected.has(row.id))
    .map((row) => ({
      id: row.id,
      repo: row.candidate.repo,
      path: row.candidate.path,
      ref: row.candidate.ref,
      ...(row.candidate.sha ? { sha: row.candidate.sha } : {}),
      confidence: row.confidence,
      matchReason: row.candidate.matchReason,
    }));
}

/** Same id the server uses for a bulk reattach job. */
export async function bulkReattachJobId(items) {
  const seen = new Set();
  const lines = [];
  for (const item of Array.isArray(items) ? items : []) {
    if (!item || typeof item.id !== 'string' || !item.id || seen.has(item.id)) continue;
    seen.add(item.id);
    lines.push(`${item.id} ${item.repo} ${item.path}`);
  }
  lines.sort();
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(['reattach', ...lines].join('\n')));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('').slice(0, 20);
}

export async function runBulkReattach(items, options = {}) {
  const fetchImpl = options.fetchImpl || fetch;
  const timeoutMs = options.timeoutMs ?? BULK_FETCH_TIMEOUT_MS;
  const intervalMs = options.intervalMs ?? BULK_POLL_INTERVAL_MS;
  const maxPolls = options.maxPolls ?? BULK_MAX_POLLS;
  const sleep = options.sleep || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const body = bulkReattachPrBody(items);
  const jobId = await bulkReattachJobId(body.items);
  try {
    await bulkRequest(fetchImpl, '/api/github/reattach/bulk/pr', body, timeoutMs);
  } catch (error) {
    if (error instanceof BulkUpdateError && error.code === 'http') throw error;
  }
  for (let i = 0; i < maxPolls; i++) {
    try {
      const job = await bulkRequest(fetchImpl, `/api/github/jobs/${jobId}`, undefined, timeoutMs);
      if (job?.status === 'done' && job.url) return job;
      if (job?.status === 'error') throw new BulkUpdateError(job.message || 'PR failed', 'error');
    } catch (error) {
      if (error instanceof BulkUpdateError && error.code === 'error') throw error;
      if (error instanceof BulkUpdateError && error.code === 'http' && error.status !== 404) throw error;
    }
    if (i < maxPolls - 1) await sleep(intervalMs);
  }
  try {
    const found = await bulkRequest(fetchImpl, `/api/github/jobs/${jobId}?lookup=1`, undefined, timeoutMs);
    if (found?.url) return found;
    if (found?.status === 'error') throw new BulkUpdateError(found.message || 'PR failed', 'error');
  } catch (error) {
    if (error instanceof BulkUpdateError && (error.code === 'error' || (error.code === 'http' && error.status !== 404))) throw error;
  }
  throw new BulkUpdateError('Timed out opening the pull request.', 'timeout');
}
