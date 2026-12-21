import { hasDiffStats } from './whycare.js';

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
