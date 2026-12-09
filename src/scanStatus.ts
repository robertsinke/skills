import type { GitHub } from './github.js';
import { HttpError } from './skillssh.js';
import type { ClassifiedUnit } from './updates.js';

/** Long-lived branch that holds scan results. It is not main, so updating it does not deploy. */
export const SCAN_BRANCH = 'skills-scan';
export const SCAN_FILE = 'scan.json';

export const NO_SCAN_MESSAGE =
  'No successful scan is recorded. The daily job stores results on the skills-scan branch and does not write main. ' +
  'Scheduled runs on 7 and 8 Dec 2026 failed before saving a scan: SKILLS_UPDATE_TOKEN is not set, and the default GITHUB_TOKEN cannot open pull requests.';

export type UpdateStatus = 'up_to_date' | 'update_available' | 'source_gone' | 'error';

export interface SkillScanRecord {
  lastCheckedAt: string;
  updateStatus: UpdateStatus;
  lastCheckError: string | null;
  detail: string | null;
}

export interface ScanDocument {
  version: 1;
  scannedAt: string;
  tokenSource: string;
  prError: string | null;
  skills: Record<string, SkillScanRecord>;
}

const record = (scannedAt: string, updateStatus: UpdateStatus, lastCheckError: string | null, detail: string | null): SkillScanRecord =>
  ({ lastCheckedAt: scannedAt, updateStatus, lastCheckError, detail });

/** One row per sourced skill. Skills with no source are omitted; the UI calls those local-only. */
export function recordsFromRun(sourceIds: readonly string[], units: readonly ClassifiedUnit[], scannedAt: string): Record<string, SkillScanRecord> {
  const byId = new Map<string, ClassifiedUnit>();
  for (const unit of units) for (const id of unit.memberIds) byId.set(id, unit);
  const skills: Record<string, SkillScanRecord> = {};
  for (const id of [...sourceIds].sort()) {
    const unit = byId.get(id);
    if (!unit) {
      skills[id] = record(scannedAt, 'error', 'This skill was not included in the scan.', null);
      continue;
    }
    const mine = unit.reason.split('; ').map(part => part.trim()).find(part => part.startsWith(`${id}:`)) ?? null;
    if (unit.action === 'blocked') {
      const gone = (mine ?? unit.reason).includes('upstream path missing');
      skills[id] = gone
        ? record(scannedAt, 'source_gone', mine ?? unit.reason, null)
        : record(scannedAt, 'error', mine ?? unit.reason, null);
      continue;
    }
    if ((unit.action === 'stale' && unit.contentIds.includes(id)) || unit.action === 'unpinned') {
      skills[id] = record(scannedAt, 'update_available', null, unit.reason || null);
      continue;
    }
    skills[id] = record(scannedAt, 'up_to_date', null, unit.action === 'current' ? null : (unit.reason || null));
  }
  return skills;
}

export function assertScanWrite(branch: string, paths: readonly string[]): void {
  if (branch === 'main' || branch === 'master') throw new Error(`Refusing to write the base branch (${branch}).`);
  if (branch !== SCAN_BRANCH) throw new Error(`Refusing to write scan results to ${branch}. Only ${SCAN_BRANCH} is allowed.`);
  if (paths.length !== 1 || paths[0] !== SCAN_FILE) throw new Error(`Scan results can only write ${SCAN_FILE}.`);
}

export function parseScanDocument(value: unknown): ScanDocument {
  const doc = value as Partial<ScanDocument> | null;
  if (!doc || doc.version !== 1 || typeof doc.scannedAt !== 'string' || !doc.skills || typeof doc.skills !== 'object' || Array.isArray(doc.skills)) {
    throw new Error('scan.json is not a scan document.');
  }
  return doc as ScanDocument;
}

/** Commit scan.json on skills-scan. Creates the branch when it is missing. Never updates main. */
export async function publishScan(gh: GitHub, repo: string, doc: ScanDocument): Promise<void> {
  assertScanWrite(SCAN_BRANCH, [SCAN_FILE]);
  const content = JSON.stringify(doc, null, 2) + '\n';
  let parent: string | undefined;
  let baseTree: string | undefined;
  try {
    const ref = await gh.api<{ object: { sha: string } }>(`/repos/${repo}/git/ref/heads/${SCAN_BRANCH}`, 'Scan branch');
    parent = ref.object.sha;
    const commit = await gh.api<{ tree: { sha: string } }>(`/repos/${repo}/git/commits/${parent}`, 'Scan commit');
    baseTree = commit.tree.sha;
  } catch (error) {
    if (!(error instanceof HttpError) || error.status !== 404) throw error;
  }
  const post = <T>(path: string, data: unknown): Promise<T> => gh.api<T>(`/repos/${repo}${path}`, 'Scan status', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(data),
  });
  const tree = await post<{ sha: string }>('/git/trees', {
    ...(baseTree ? { base_tree: baseTree } : {}),
    tree: [{ path: SCAN_FILE, mode: '100644', type: 'blob', content }],
  });
  const commit = await post<{ sha: string }>('/git/commits', {
    message: `Record skill scan ${doc.scannedAt}`,
    tree: tree.sha,
    parents: parent ? [parent] : [],
  });
  if (parent) {
    await gh.api(`/repos/${repo}/git/refs/heads/${SCAN_BRANCH}`, 'Update scan branch', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sha: commit.sha }),
    });
  } else {
    await post('/git/refs', { ref: `refs/heads/${SCAN_BRANCH}`, sha: commit.sha });
  }
}

export async function readScan(gh: GitHub, repo: string): Promise<ScanDocument | null> {
  try {
    const data = await gh.api<{ content: string; encoding: string }>(`/repos/${repo}/contents/${SCAN_FILE}?ref=${SCAN_BRANCH}`, 'Scan status');
    if (data.encoding !== 'base64') throw new Error('scan.json is not base64.');
    return parseScanDocument(JSON.parse(Buffer.from(data.content, 'base64').toString('utf8')));
  } catch (error) {
    if (error instanceof HttpError && error.status === 404) return null;
    throw error;
  }
}

interface WorkflowFailure { createdAt: string; url: string }

async function latestFailedRun(gh: GitHub, repo: string): Promise<WorkflowFailure | null> {
  try {
    const data = await gh.api<{ workflow_runs?: { conclusion: string | null; created_at?: string; html_url?: string; status?: string }[] }>(
      `/repos/${repo}/actions/workflows/update-skills.yml/runs?per_page=5`,
      'Update workflow runs',
    );
    const run = (data.workflow_runs ?? []).find(item => item.status === 'completed' && item.conclusion === 'failure' && item.created_at);
    if (!run?.created_at) return null;
    return { createdAt: run.created_at, url: run.html_url ?? '' };
  } catch {
    return null;
  }
}

export interface ScanUiSkill {
  folder: string;
  localOnly: boolean;
  updateStatus: UpdateStatus | 'local_only' | 'not_scanned';
  lastCheckedAt: string | null;
  lastCheckError: string | null;
  detail: string | null;
}

export interface ScanUi {
  scannedAt: string | null;
  prError: string | null;
  message: string | null;
  skills: Record<string, ScanUiSkill>;
}

const hasSource = (sources: Readonly<Record<string, unknown>>, folder: string): boolean =>
  Object.prototype.hasOwnProperty.call(sources, folder);

/** Join the saved scan with the catalog. Sourced skills with no saved row stay "not scanned", never "up to date". */
export async function scanForUi(gh: GitHub, repo: string, skills: readonly { name: string; folder: string }[], sources: Readonly<Record<string, unknown>>): Promise<ScanUi> {
  let doc: ScanDocument | null = null;
  let readError: string | null = null;
  try {
    doc = await readScan(gh, repo);
  } catch (error) {
    readError = error instanceof Error ? error.message : 'Could not read the scan branch.';
  }
  const failure = await latestFailedRun(gh, repo);
  const failureIsNewer = !!failure && (!doc || Date.parse(failure.createdAt) > Date.parse(doc.scannedAt));
  let message: string | null = null;
  if (!doc) message = readError ? `Could not read the last scan (${readError}). ${NO_SCAN_MESSAGE}` : NO_SCAN_MESSAGE;
  else if (failureIsNewer) message = `Last successful scan: ${doc.scannedAt}. A later daily run failed and did not replace it${failure?.url ? `: ${failure.url}` : ''}.`;
  else if (doc.prError) message = `Last scan saved upstream status at ${doc.scannedAt}, but opening update pull requests failed: ${doc.prError} Set the SKILLS_UPDATE_TOKEN secret. The default GITHUB_TOKEN cannot open pull requests.`;
  if (!doc && failure?.url && !readError) message = `${message} Latest failed run: ${failure.url}`;
  const rows: Record<string, ScanUiSkill> = {};
  for (const skill of skills) {
    const localOnly = !hasSource(sources, skill.folder);
    const saved = doc?.skills[skill.folder];
    if (localOnly) {
      rows[skill.name] = { folder: skill.folder, localOnly: true, updateStatus: 'local_only', lastCheckedAt: null, lastCheckError: null, detail: null };
    } else if (saved) {
      rows[skill.name] = { folder: skill.folder, localOnly: false, ...saved };
    } else {
      rows[skill.name] = { folder: skill.folder, localOnly: false, updateStatus: 'not_scanned', lastCheckedAt: null, lastCheckError: null, detail: null };
    }
  }
  return { scannedAt: doc?.scannedAt ?? null, prError: doc?.prError ?? null, message, skills: rows };
}
