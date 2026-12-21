import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { autoReattachBranchName } from './bulkId.js';
import { GitHub } from './github.js';
import { bulkReattachPr, type Source } from './manage.js';
import { DEFAULT_BASE } from './pr.js';
import { readSkillPrMarker } from './prMeta.js';
import type { StalenessReport } from './staleness.js';
import { HttpError } from './skillssh.js';

const AUTO_EVIDENCE = new Set([
  'same_repo_moved',
  'same_repo_renamed',
  'same_repo_same_name',
  'repo_renamed',
  'git_rename',
  'git_swap',
]);

export interface AutoCandidate {
  repo: string;
  path: string;
  ref: string;
  confidence: string;
  matchReason: string;
  sameRepo: boolean;
  sameOwner: boolean;
}

export interface AutoReattachPick {
  id: string;
  repo: string;
  path: string;
  ref: string;
  matchReason: string;
  fromRepo: string;
  fromPath: string;
}

export interface AutoReattachResult {
  dryRun: boolean;
  selected: AutoReattachPick[];
  branch?: string;
  url?: string;
  number?: number;
  opened: boolean;
  autoMerge: 'enabled' | 'unavailable' | 'skipped';
  note?: string;
}

const ownerOf = (repo: string): string => repo.split('/')[0]?.toLowerCase() ?? '';

function evidenceOk(reason: string): boolean {
  const value = reason.trim().toLowerCase();
  if (AUTO_EVIDENCE.has(value)) return true;
  return value.includes('git') && (value.includes('rename') || value.includes('swap'));
}

/**
 * Top candidate only. path_moved, high confidence, same owner, same repo
 * (or a rename redirect of that repo), and a same-name or git rename/swap reason.
 */
export function autoReattachTarget(sourceRepo: string, entry: { goneReason?: string; reattachCandidates?: readonly AutoCandidate[] }): AutoCandidate | undefined {
  if (entry.goneReason !== 'path_moved') return undefined;
  const top = entry.reattachCandidates?.[0];
  if (!top || top.confidence !== 'high' || !top.sameOwner) return undefined;
  if (!top.repo || !top.ref || ownerOf(top.repo) !== ownerOf(sourceRepo)) return undefined;
  const reason = top.matchReason.trim().toLowerCase();
  const sameRepo = top.sameRepo || reason === 'repo_renamed';
  if (!sameRepo || !evidenceOk(top.matchReason)) return undefined;
  return top;
}

export function selectAutoReattach(sources: Record<string, Pick<Source, 'repo' | 'path'>>, report: StalenessReport | null | undefined): AutoReattachPick[] {
  if (!report?.skills) return [];
  const picks: AutoReattachPick[] = [];
  for (const [id, entry] of Object.entries(report.skills)) {
    const source = sources[id];
    if (!source) continue;
    const target = autoReattachTarget(source.repo, entry);
    if (!target) continue;
    picks.push({
      id,
      repo: target.repo,
      path: target.path,
      ref: target.ref,
      matchReason: target.matchReason,
      fromRepo: source.repo,
      fromPath: source.path,
    });
  }
  picks.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  return picks;
}

const AUTO_MERGE = `mutation($id:ID!){ enablePullRequestAutoMerge(input:{pullRequestId:$id, mergeMethod:SQUASH}) { clientMutationId } }`;

export async function enableSquashAutoMerge(gh: GitHub, repo: string, number: number): Promise<{ status: 'enabled' | 'unavailable'; note?: string }> {
  const leftOpen = `Auto-merge is not enabled for this repository. Left pull request #${number} open.`;
  try {
    const pr = await gh.api<{ node_id?: string }>(`/repos/${repo}/pulls/${number}`, 'Pull request');
    if (!pr.node_id) {
      console.error(leftOpen);
      return { status: 'unavailable', note: leftOpen };
    }
    const result = await gh.api<{ errors?: { message?: string }[]; data?: { enablePullRequestAutoMerge?: unknown } }>('/graphql', 'Auto merge', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query: AUTO_MERGE, variables: { id: pr.node_id } }),
    });
    const messages = (result.errors ?? []).map((error) => error.message ?? '').filter(Boolean);
    const text = messages.join(' ');
    if (messages.length === 0 && result.data?.enablePullRequestAutoMerge) return { status: 'enabled' };
    if (/already/i.test(text) && /auto/i.test(text)) return { status: 'enabled' };
    const note = /auto[- ]?merge|not allowed|not enabled/i.test(text)
      ? leftOpen
      : `Could not enable auto-merge on pull request #${number}. Left it open.`;
    console.error(note);
    return { status: 'unavailable', note };
  } catch {
    const note = `Could not enable auto-merge on pull request #${number}. Left it open.`;
    console.error(note);
    return { status: 'unavailable', note };
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

async function coveringAutoPull(gh: GitHub, repo: string, ids: readonly string[]): Promise<{ url: string; number: number; branch: string } | undefined> {
  const pulls = await gh.api<unknown[]>(`/repos/${repo}/pulls?state=open&per_page=50`, 'Open pull requests');
  if (!Array.isArray(pulls)) throw new HttpError(502, 'GitHub returned an unexpected pull request list.');
  for (const raw of pulls) {
    const pr = asRecord(raw);
    const head = asRecord(pr.head);
    const branch = typeof head.ref === 'string' ? head.ref : '';
    const body = typeof pr.body === 'string' ? pr.body : '';
    const marker = readSkillPrMarker(body);
    const auto = branch.startsWith('skills-auto/') || marker?.kind === 'auto_reattach';
    if (!auto || typeof pr.html_url !== 'string' || typeof pr.number !== 'number') continue;
    const skillIds = new Set(marker?.skillIds ?? []);
    if (ids.every((id) => skillIds.has(id))) return { url: pr.html_url, number: pr.number, branch };
  }
  return undefined;
}

export async function runAutoReattach(opts: {
  sources: Record<string, Source>;
  report: StalenessReport | null | undefined;
  dryRun: boolean;
  repo: string;
  gh: GitHub;
  now?: () => Date;
}): Promise<AutoReattachResult> {
  const selected = selectAutoReattach(opts.sources, opts.report);
  if (selected.length === 0) return { dryRun: opts.dryRun, selected, opened: false, autoMerge: 'skipped' };
  const branch = autoReattachBranchName(selected);
  if (opts.dryRun) return { dryRun: true, selected, branch, opened: false, autoMerge: 'skipped' };
  const ctx = { gh: opts.gh, targetRepo: opts.repo, base: DEFAULT_BASE, ...(opts.now ? { now: () => opts.now!().getTime() } : {}) };
  const covering = await coveringAutoPull(opts.gh, opts.repo, selected.map((pick) => pick.id));
  const opened = covering
    ? { url: covering.url, number: covering.number, branch: covering.branch, files: 0 }
    : await bulkReattachPr(ctx, {
      items: selected.map((pick) => ({ id: pick.id, repo: pick.repo, path: pick.path, ref: pick.ref, confidence: 'high', matchReason: pick.matchReason })),
    }, { auto: true, branch, ...(opts.now ? { now: opts.now } : {}) });
  const merge = await enableSquashAutoMerge(opts.gh, opts.repo, opened.number);
  return {
    dryRun: false,
    selected,
    branch: opened.branch,
    url: opened.url,
    number: opened.number,
    opened: !covering,
    autoMerge: merge.status,
    ...(merge.note ? { note: merge.note } : {}),
  };
}

async function main(): Promise<void> {
  const { readFileSync } = await import('node:fs');
  const { validateSources } = await import('./manage.js');
  const dryRun = process.argv.includes('--dry-run');
  const repo = process.env.REPO || process.env.GITHUB_REPOSITORY || 'robertsinke/skills';
  const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
  const sources = validateSources(JSON.parse(readFileSync('skill-sources.json', 'utf8')));
  const report = JSON.parse(readFileSync('staleness.json', 'utf8')) as StalenessReport;
  if (!dryRun && !token) {
    const selected = selectAutoReattach(sources, report);
    if (selected.length > 0) throw new Error('GITHUB_TOKEN is required to open the auto reattach pull request.');
  }
  const result = await runAutoReattach({ sources, report, dryRun, repo, gh: new GitHub(fetch, token) });
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(resolve(entry)).href) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : 'Automatic reattach failed.');
    process.exitCode = 1;
  });
}
