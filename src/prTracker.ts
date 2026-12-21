import type { IncomingMessage, ServerResponse } from 'node:http';
import { GitHub } from './github.js';
import { mapLimit } from './limit.js';
import { isSkillPrKind, readSkillPrMarker, type SkillPrKind } from './prMeta.js';
import { HttpError } from './skillssh.js';

export const POLL_PENDING_MS = 12_000;
export const POLL_SETTLED_MS = 45_000;
export const POLL_IDLE_CACHE_MS = 60_000;
export const SSE_HEARTBEAT_MS = 25_000;
const RECENT_MS = 14 * 24 * 60 * 60 * 1000;
const SHA_RE = /^[0-9a-f]{40}$/;
const BRANCH_PREFIXES = ['skills-ui/', 'skills-update/', 'add-skill/', 'skills-auto/'];
const FAILED = new Set(['failure', 'cancelled', 'timed_out', 'action_required', 'startup_failure', 'stale', 'error']);
const PASSED = new Set(['success', 'skipped', 'neutral']);
const MERGEABLE = new Set(['clean', 'has_hooks']);

export interface CheckRunView {
  name: string;
  status: string;
  conclusion: string | null;
  durationSec: number | null;
  htmlUrl: string | null;
  summary: string | null;
}

export interface TrackedChecks {
  total: number;
  passed: number;
  failed: number;
  pending: number;
  requiredPassed: boolean;
  runs: CheckRunView[];
}

export interface TrackedPr {
  number: number;
  title: string;
  url: string;
  branch: string;
  state: 'open' | 'merged' | 'closed';
  draft: boolean;
  mergeable: boolean | null;
  mergeableState: string;
  headSha: string;
  createdAt: string;
  updatedAt: string;
  mergedAt: string | null;
  skillIds: string[];
  kind: SkillPrKind;
  checks: TrackedChecks;
}

export interface PrListResponse {
  prs: TrackedPr[];
  pollingMs: number;
  updatedAt: string;
}

export function pollingIntervalMs(input: { sseClients: number; openPrs: number; pendingChecks: boolean }): number {
  if (input.sseClients <= 0 || input.openPrs <= 0) return 0;
  return input.pendingChecks ? POLL_PENDING_MS : POLL_SETTLED_MS;
}

export function heartbeatFrame(): string {
  return ': heartbeat\n\n';
}

export function isSkillPull(input: { branch: string; title: string; body?: string | null; labels?: readonly string[] }): boolean {
  if (BRANCH_PREFIXES.some((prefix) => input.branch.startsWith(prefix))) return true;
  if (readSkillPrMarker(input.body)) return true;
  if (input.labels?.some((label) => /skill/i.test(label))) return true;
  return /^(reattach|update|add|remove|keep as standalone)\b/i.test(input.title.trim());
}

export function classifyPrKind(input: { branch: string; title: string; body?: string | null }): SkillPrKind {
  const marker = readSkillPrMarker(input.body);
  if (marker) return marker.kind;
  const title = input.title.trim();
  if (input.branch.startsWith('skills-auto/')) return 'auto_reattach';
  if (input.branch.includes('bulk-reattach') || /^reattach \d+ skills\b/i.test(title)) return 'bulk_reattach';
  if (input.branch.includes('reattach-skill') || /^reattach skill source:/i.test(title)) return 'reattach';
  if (input.branch.startsWith('skills-ui/bulk-') || /^update \d+ skills\b/i.test(title)) return 'bulk_update';
  if (input.branch.startsWith('add-skill/') || /^add skills?:/i.test(title)) return 'add';
  if (/^remove skill:/i.test(title) || input.branch.includes('remove-skill')) return 'remove';
  if (input.branch.startsWith('skills-update/') || /^update skill:/i.test(title)) return 'update';
  return 'other';
}

const BRANCH_ID = /^(?:reattach-skill-|update-skill-|remove-skill-|detach-skill-)([a-z0-9][a-z0-9_-]{0,63})$/;

function skillIdFromBranch(branch: string): string | undefined {
  const leaf = branch.split('/').pop() ?? '';
  const prefixed = BRANCH_ID.exec(leaf);
  if (!prefixed?.[1]) return undefined;
  const parts = prefixed[1].split('-');
  if (parts.length >= 3) parts.splice(-2, 2);
  const id = parts.join('-');
  return /^[a-z0-9][a-z0-9_-]{0,63}$/.test(id) ? id : undefined;
}

export function skillIdsFromChange(input: { body?: string | null; branch: string; files?: readonly string[] }): string[] {
  const marker = readSkillPrMarker(input.body);
  if (marker && marker.skillIds.length > 0) return marker.skillIds;
  const ids = new Set<string>();
  for (const file of input.files ?? []) {
    const match = /^skills\/([a-z0-9][a-z0-9_-]{0,63})(?:\/|$)/.exec(file);
    if (match?.[1]) ids.add(match[1]);
  }
  if (ids.size > 0) return [...ids].sort();
  const branchId = skillIdFromBranch(input.branch);
  return branchId ? [branchId] : [];
}

function durationSec(started: unknown, completed: unknown): number | null {
  if (typeof started !== 'string' || typeof completed !== 'string') return null;
  const from = Date.parse(started);
  const to = Date.parse(completed);
  if (!Number.isFinite(from) || !Number.isFinite(to) || to < from) return null;
  return Math.round((to - from) / 1000);
}

function shortText(value: unknown): string {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, 180) : '';
}

function runBucket(conclusion: string | null, status: string): 'passed' | 'failed' | 'pending' {
  if (status !== 'completed' || conclusion === null) return 'pending';
  if (PASSED.has(conclusion)) return 'passed';
  if (FAILED.has(conclusion)) return 'failed';
  return 'pending';
}

function tally(runs: CheckRunView[]): TrackedChecks {
  let passed = 0, failed = 0, pending = 0;
  for (const run of runs) {
    const bucket = runBucket(run.conclusion, run.status);
    if (bucket === 'passed') passed += 1;
    else if (bucket === 'failed') failed += 1;
    else pending += 1;
  }
  return { total: runs.length, passed, failed, pending, requiredPassed: runs.length > 0 && failed === 0 && pending === 0, runs };
}

export function checksFromGitHub(checkRuns: unknown, statuses: unknown): TrackedChecks {
  const runs: CheckRunView[] = [];
  const payload = checkRuns && typeof checkRuns === 'object' ? checkRuns as { check_runs?: unknown } : {};
  const list = Array.isArray(payload.check_runs) ? payload.check_runs : [];
  for (const raw of list) {
    if (!raw || typeof raw !== 'object') continue;
    const run = raw as Record<string, unknown>;
    const output = run.output && typeof run.output === 'object' ? run.output as Record<string, unknown> : {};
    const conclusion = typeof run.conclusion === 'string' ? run.conclusion : null;
    const status = typeof run.status === 'string' ? run.status : 'queued';
    const name = typeof run.name === 'string' && run.name ? run.name : 'check';
    const failed = runBucket(conclusion, status) === 'failed';
    const title = shortText(output.title) || name;
    const summaryText = shortText(output.summary);
    runs.push({
      name,
      status,
      conclusion,
      durationSec: durationSec(run.started_at, run.completed_at),
      htmlUrl: typeof run.html_url === 'string' ? run.html_url : null,
      summary: failed ? (summaryText ? `${title}: ${summaryText}` : title) : null,
    });
  }
  const statusPayload = statuses && typeof statuses === 'object' ? statuses as { statuses?: unknown } : {};
  const commitStatuses = Array.isArray(statusPayload.statuses) ? statusPayload.statuses : [];
  for (const raw of commitStatuses) {
    if (!raw || typeof raw !== 'object') continue;
    const status = raw as Record<string, unknown>;
    const state = typeof status.state === 'string' ? status.state : 'pending';
    const conclusion = state === 'success' ? 'success' : state === 'pending' ? null : state === 'error' ? 'failure' : state;
    const name = typeof status.context === 'string' && status.context ? status.context : 'status';
    const description = shortText(status.description);
    const failed = runBucket(conclusion, state === 'pending' ? 'pending' : 'completed') === 'failed';
    runs.push({
      name,
      status: state === 'pending' ? 'pending' : 'completed',
      conclusion,
      durationSec: null,
      htmlUrl: typeof status.target_url === 'string' ? status.target_url : null,
      summary: failed ? (description ? `${name}: ${description}` : name) : null,
    });
  }
  return tally(runs);
}

interface LivePull {
  number: number;
  title: string;
  html_url: string;
  state?: string;
  draft?: boolean;
  merged_at?: string | null;
  mergeable?: boolean | null;
  mergeable_state?: string | null;
  body?: string | null;
  created_at?: string;
  updated_at?: string;
  labels?: { name?: string }[];
  head?: { ref?: string; sha?: string };
}

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function asPull(value: unknown): LivePull | undefined {
  const pr = record(value);
  const head = record(pr.head);
  if (typeof pr.number !== 'number' || typeof pr.title !== 'string' || typeof pr.html_url !== 'string') return undefined;
  if (typeof head.ref !== 'string' || typeof head.sha !== 'string') return undefined;
  return {
    number: pr.number,
    title: pr.title,
    html_url: pr.html_url,
    ...(typeof pr.state === 'string' ? { state: pr.state } : {}),
    ...(pr.draft === true ? { draft: true } : {}),
    ...(typeof pr.merged_at === 'string' || pr.merged_at === null ? { merged_at: pr.merged_at as string | null } : {}),
    ...(typeof pr.mergeable === 'boolean' || pr.mergeable === null ? { mergeable: pr.mergeable as boolean | null } : {}),
    ...(typeof pr.mergeable_state === 'string' ? { mergeable_state: pr.mergeable_state } : {}),
    ...(typeof pr.body === 'string' || pr.body === null ? { body: pr.body as string | null } : {}),
    ...(typeof pr.created_at === 'string' ? { created_at: pr.created_at } : {}),
    ...(typeof pr.updated_at === 'string' ? { updated_at: pr.updated_at } : {}),
    ...(Array.isArray(pr.labels) ? { labels: pr.labels as { name?: string }[] } : {}),
    head: { ref: head.ref, sha: head.sha },
  };
}

const fileCache = new Map<string, string[]>();

async function filesFor(gh: GitHub, repo: string, number: number, sha: string): Promise<string[]> {
  const cached = fileCache.get(sha);
  if (cached) return cached;
  try {
    const files = await gh.api<unknown>(`/repos/${repo}/pulls/${number}/files?per_page=100`, 'Pull request files');
    const paths = Array.isArray(files)
      ? files.map((file) => record(file).filename).filter((name): name is string => typeof name === 'string')
      : [];
    if (fileCache.size > 200) fileCache.clear();
    fileCache.set(sha, paths);
    return paths;
  } catch {
    return [];
  }
}

async function checksFor(gh: GitHub, repo: string, sha: string): Promise<TrackedChecks> {
  const runs: unknown[] = [];
  let page = 1;
  let total = 0;
  do {
    const data = await gh.api<{ check_runs?: unknown[]; total_count?: number }>(`/repos/${repo}/commits/${sha}/check-runs?per_page=100&page=${page}`, 'Check runs');
    const batch = Array.isArray(data.check_runs) ? data.check_runs : [];
    runs.push(...batch);
    total = typeof data.total_count === 'number' ? data.total_count : runs.length;
    page += 1;
    if (batch.length === 0) break;
  } while (runs.length < total && page <= 5);
  let statuses: unknown = { statuses: [] };
  try {
    statuses = await gh.api<unknown>(`/repos/${repo}/commits/${sha}/status`, 'Commit status');
  } catch (error) {
    if (!(error instanceof HttpError) || error.status !== 404) throw error;
  }
  return checksFromGitHub({ check_runs: runs }, statuses);
}

async function toTracked(gh: GitHub, repo: string, pr: LivePull): Promise<TrackedPr> {
  const branch = pr.head?.ref ?? '';
  const labels = (pr.labels ?? []).map((label) => label.name).filter((name): name is string => typeof name === 'string');
  const marked = readSkillPrMarker(pr.body);
  const files = marked && marked.skillIds.length > 0 ? [] : await filesFor(gh, repo, pr.number, pr.head?.sha ?? '');
  const merged = typeof pr.merged_at === 'string' && pr.merged_at.length > 0;
  const state: TrackedPr['state'] = merged ? 'merged' : pr.state === 'closed' ? 'closed' : 'open';
  return {
    number: pr.number,
    title: pr.title,
    url: pr.html_url,
    branch,
    state,
    draft: pr.draft === true,
    mergeable: typeof pr.mergeable === 'boolean' ? pr.mergeable : null,
    mergeableState: pr.mergeable_state ?? '',
    headSha: pr.head?.sha ?? '',
    createdAt: pr.created_at ?? '',
    updatedAt: pr.updated_at ?? '',
    mergedAt: typeof pr.merged_at === 'string' ? pr.merged_at : null,
    skillIds: skillIdsFromChange({ body: pr.body, branch, files }),
    kind: classifyPrKind({ branch, title: pr.title, body: pr.body }),
    checks: pr.head?.sha && SHA_RE.test(pr.head.sha) ? await checksFor(gh, repo, pr.head.sha) : emptyChecks(),
  };
}

function emptyChecks(): TrackedChecks {
  return { total: 0, passed: 0, failed: 0, pending: 0, requiredPassed: false, runs: [] };
}

function keepPull(pr: LivePull, now: number): boolean {
  const branch = pr.head?.ref ?? '';
  const labels = (pr.labels ?? []).map((label) => label.name).filter((name): name is string => typeof name === 'string');
  if (!isSkillPull({ branch, title: pr.title, body: pr.body, labels })) return false;
  if (pr.state === 'open' && !pr.merged_at) return true;
  const updated = Date.parse(pr.updated_at ?? pr.merged_at ?? '');
  return Number.isFinite(updated) && now - updated <= RECENT_MS;
}

interface Snapshot { payload: PrListResponse; fetchedAt: number; signature: string }
interface Client { res: ServerResponse; beat?: ReturnType<typeof setInterval> }

let snapshot: Snapshot | undefined;
let inflight: Promise<PrListResponse> | undefined;
let timer: ReturnType<typeof setTimeout> | undefined;
let clients: Client[] = [];
let stopped = false;

function signatureOf(prs: readonly TrackedPr[]): string {
  return JSON.stringify(prs.map((pr) => ({
    number: pr.number,
    state: pr.state,
    headSha: pr.headSha,
    mergeable: pr.mergeable,
    mergeableState: pr.mergeableState,
    draft: pr.draft,
    checks: pr.checks,
    skillIds: pr.skillIds,
  })));
}

function openPending(prs: readonly TrackedPr[]): { openPrs: number; pendingChecks: boolean } {
  const open = prs.filter((pr) => pr.state === 'open');
  return { openPrs: open.length, pendingChecks: open.some((pr) => pr.checks.pending > 0) };
}

function currentInterval(prs: readonly TrackedPr[]): number {
  const counts = openPending(prs);
  return pollingIntervalMs({ sseClients: clients.length, ...counts });
}

function writeEvent(payload: PrListResponse): void {
  const frame = `event: prs\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const client of clients) {
    if (client.res.headersSent && !client.res.writableEnded) client.res.write(frame);
  }
}

function arm(prs: readonly TrackedPr[], gh?: GitHub, repo?: string): void {
  if (timer) clearTimeout(timer);
  timer = undefined;
  const wait = currentInterval(prs);
  if (stopped || wait <= 0 || !gh || !repo) return;
  timer = setTimeout(() => { void refresh(gh, repo, true); }, wait);
  timer.unref?.();
}

async function load(gh: GitHub, repo: string, now = Date.now()): Promise<PrListResponse> {
  const [open, closed] = await Promise.all([
    gh.api<unknown>(`/repos/${repo}/pulls?state=open&per_page=50&sort=updated&direction=desc`, 'Open pull requests'),
    gh.api<unknown>(`/repos/${repo}/pulls?state=closed&per_page=30&sort=updated&direction=desc`, 'Closed pull requests'),
  ]);
  const pulls = [...(Array.isArray(open) ? open : []), ...(Array.isArray(closed) ? closed : [])]
    .map(asPull)
    .filter((pr): pr is LivePull => !!pr && keepPull(pr, now));
  const seen = new Set<number>();
  const unique = pulls.filter((pr) => seen.has(pr.number) ? false : (seen.add(pr.number), true));
  const prs = await mapLimit(unique, 4, (pr) => toTracked(gh, repo, pr));
  prs.sort((a, b) => b.updatedAt < a.updatedAt ? -1 : b.updatedAt > a.updatedAt ? 1 : a.number - b.number);
  const payload: PrListResponse = { prs, pollingMs: 0, updatedAt: new Date(now).toISOString() };
  payload.pollingMs = currentInterval(prs);
  return payload;
}

async function refresh(gh: GitHub, repo: string, force: boolean): Promise<PrListResponse> {
  const prs = snapshot?.payload.prs ?? [];
  const ttl = currentInterval(prs) || POLL_IDLE_CACHE_MS;
  if (!force && snapshot && Date.now() - snapshot.fetchedAt < ttl) return snapshot.payload;
  if (inflight) return inflight;
  inflight = (async () => {
    const payload = await load(gh, repo);
    const signature = signatureOf(payload.prs);
    const changed = signature !== snapshot?.signature;
    snapshot = { payload, fetchedAt: Date.now(), signature };
    if (changed) writeEvent(payload);
    arm(payload.prs, gh, repo);
    return payload;
  })().finally(() => { inflight = undefined; });
  return inflight;
}

export function resetPrTracker(): void {
  stopped = false;
  if (timer) clearTimeout(timer);
  timer = undefined;
  for (const client of clients) {
    if (client.beat) clearInterval(client.beat);
    if (!client.res.writableEnded) client.res.end();
  }
  clients = [];
  snapshot = undefined;
  inflight = undefined;
  fileCache.clear();
}

export function stopPrTracker(): void {
  resetPrTracker();
  stopped = true;
}

export async function listTrackedPrs(gh: GitHub, repo: string): Promise<PrListResponse> {
  stopped = false;
  const payload = await refresh(gh, repo, false);
  return { ...payload, pollingMs: currentInterval(payload.prs) };
}

export function pendingPrsBySkill(): Map<string, number[]> {
  const map = new Map<string, number[]>();
  for (const pr of snapshot?.payload.prs ?? []) {
    if (pr.state !== 'open') continue;
    for (const id of pr.skillIds) {
      const list = map.get(id) ?? [];
      list.push(pr.number);
      map.set(id, list);
    }
  }
  return map;
}

async function fetchPull(gh: GitHub, repo: string, number: number): Promise<LivePull> {
  const raw = await gh.api<unknown>(`/repos/${repo}/pulls/${number}`, 'Pull request');
  const pr = asPull(raw);
  if (!pr) throw new HttpError(502, 'GitHub returned an unexpected pull request.');
  return pr;
}

export async function getTrackedPr(gh: GitHub, repo: string, number: number): Promise<TrackedPr> {
  const list = await listTrackedPrs(gh, repo);
  const found = list.prs.find((pr) => pr.number === number);
  if (found) return found;
  let pr: LivePull;
  try {
    pr = await fetchPull(gh, repo, number);
  } catch (error) {
    if (error instanceof HttpError && error.status === 404) throw new HttpError(404, 'Pull request was not found.');
    throw error;
  }
  const labels = (pr.labels ?? []).map((label) => label.name).filter((name): name is string => typeof name === 'string');
  if (!isSkillPull({ branch: pr.head?.ref ?? '', title: pr.title, body: pr.body, labels })) throw new HttpError(404, 'Pull request was not found.');
  return toTracked(gh, repo, pr);
}

export async function mergePullRequest(gh: GitHub, repo: string, number: number, onMerged?: () => void): Promise<{ ok: true; merged: true; sha: string; number: number; url: string }> {
  const pr = await fetchPull(gh, repo, number);
  const labels = (pr.labels ?? []).map((label) => label.name).filter((name): name is string => typeof name === 'string');
  const branch = pr.head?.ref ?? '';
  if (!isSkillPull({ branch, title: pr.title, body: pr.body, labels })) throw new HttpError(404, 'Pull request was not found.');
  if (pr.merged_at || pr.state !== 'open') throw new HttpError(409, 'Pull request is not open.');
  if (pr.draft) throw new HttpError(409, 'Draft pull requests cannot be merged here.');
  const sha = pr.head?.sha ?? '';
  if (!SHA_RE.test(sha)) throw new HttpError(502, 'GitHub returned an unexpected pull request.');
  const checks = await checksFor(gh, repo, sha);
  if (pr.mergeable !== true || !MERGEABLE.has(pr.mergeable_state ?? '')) throw new HttpError(409, 'Pull request is not mergeable.');
  if (checks.failed > 0) throw new HttpError(409, 'A check failed.');
  if (checks.pending > 0) throw new HttpError(409, 'Checks are still running.');
  if (!checks.requiredPassed) throw new HttpError(409, 'Required checks have not passed.');
  let merged: { sha?: string; merged?: boolean };
  try {
    merged = await gh.api<{ sha?: string; merged?: boolean }>(`/repos/${repo}/pulls/${number}/merge`, 'Merge pull request', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ merge_method: 'squash', sha }),
    });
  } catch (error) {
    if (error instanceof HttpError && /HTTP 409/.test(error.message)) throw new HttpError(409, 'Pull request could not be merged. Refresh and try again.');
    throw error;
  }
  if (merged.merged === false || !merged.sha || !SHA_RE.test(merged.sha)) throw new HttpError(502, 'GitHub did not return a merge commit.');
  snapshot = undefined;
  fileCache.clear();
  onMerged?.();
  void refresh(gh, repo, true).catch(() => undefined);
  return { ok: true, merged: true, sha: merged.sha, number, url: pr.html_url };
}

export async function servePrEvents(req: IncomingMessage, res: ServerResponse, gh: GitHub, repo: string): Promise<void> {
  stopped = false;
  const client: Client = { res };
  clients.push(client);
  let closed = false;
  const done = (): void => {
    if (closed) return;
    closed = true;
    if (client.beat) clearInterval(client.beat);
    clients = clients.filter((item) => item !== client);
    arm(snapshot?.payload.prs ?? [], gh, repo);
  };
  req.on('close', done);
  res.on('close', done);
  try {
    const payload = await listTrackedPrs(gh, repo);
    if (closed || res.writableEnded || res.destroyed) return;
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-store',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
      'x-content-type-options': 'nosniff',
    });
    res.write(`event: prs\ndata: ${JSON.stringify(payload)}\n\n`);
    client.beat = setInterval(() => { if (!res.writableEnded) res.write(heartbeatFrame()); }, SSE_HEARTBEAT_MS);
    client.beat.unref?.();
    arm(payload.prs, gh, repo);
  } catch (error) {
    done();
    throw error;
  }
}

export { isSkillPrKind };
