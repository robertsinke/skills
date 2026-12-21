import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { GitHub, findSkillDirs } from './github.js';
import type { Source } from './manage.js';
import { CANDIDATE_RULES_VERSION, createReattachSearchContext, keepVisibleCandidates, searchReattachResult, type CompactReattachCandidate, type RenameLookupRecord } from './reattach.js';
import { HttpError } from './skillssh.js';
import { folderBlobs, sameFiles } from './updates.js';

export type GoneReason =
  | 'repo_deleted_or_private'
  | 'repo_renamed'
  | 'branch_gone'
  | 'path_moved'
  | 'path_renamed'
  | 'path_removed'
  | 'upstream_error';

export interface StalenessCommit {
  sha: string;
  subject: string;
  author: string;
  date: string;
}

export interface StalenessEntry {
  pinnedSha: string;
  upstreamSha?: string;
  stale?: boolean;
  behind?: number;
  lastChangedAt?: string | null;
  error?: string;
  pinnedAt?: string | null;
  summary?: string;
  filesChanged?: number;
  additions?: number;
  deletions?: number;
  commits?: StalenessCommit[];
  skillMdDiff?: string;
  diffTruncated?: boolean;
  goneReason?: GoneReason;
  goneDetail?: string;
  suggestedPath?: string;
  suggestedRepo?: string;
  reattachCandidates?: CompactReattachCandidate[];
  candidatesCheckedAt?: string;
  candidateRules?: number;
  renameLookup?: RenameLookupRecord;
}

export interface ComputeStalenessOptions {
  previousReport?: StalenessReport | null;
  localSkillsDir?: string;
  doFetch?: typeof fetch;
}

const CANDIDATE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
/** How long a fetched staleness.json stays in memory. Was 10 minutes. */
export const STALENESS_CACHE_MS = 5 * 60_000;
export interface StalenessReport { generatedAt: string; skills: Record<string, StalenessEntry> }

const DIFF_CHAR_CAP = 12_000;
const DIFF_LINE_CAP = 200;
const COMMIT_CAP = 15;
const SUBJECT_CAP = 140;
const AUTHOR_CAP = 60;

interface CompareFile {
  filename?: string;
  previous_filename?: string;
  additions?: number;
  deletions?: number;
  patch?: string;
}
interface CompareResponse {
  ahead_by: number;
  status: string;
  base_commit?: { commit?: { committer?: { date?: string }; author?: { date?: string } } };
  files?: CompareFile[];
}
interface GitHubCommit {
  sha?: string;
  commit?: { message?: string; author?: { name?: string; date?: string }; committer?: { date?: string } };
}

const inSkillPath = (filename: string, skillPath: string): boolean =>
  skillPath === '' || filename === skillPath || filename.startsWith(`${skillPath}/`);

const skillMdPath = (skillPath: string): string => (skillPath ? `${skillPath}/SKILL.md` : 'SKILL.md');

export function capSkillMdDiff(patch: string): { text: string; truncated: boolean } {
  const lines = patch.split('\n');
  let text = patch;
  let truncated = false;
  if (lines.length > DIFF_LINE_CAP) {
    text = lines.slice(0, DIFF_LINE_CAP).join('\n');
    truncated = true;
  }
  if (text.length > DIFF_CHAR_CAP) {
    text = text.slice(0, DIFF_CHAR_CAP);
    truncated = true;
  }
  return { text, truncated };
}

const COMMIT_PREFIX = /^[a-z]+(\([^)]*\))?!?:\s*/i;

export function stripCommitPrefix(subject: string): string {
  return subject.replace(COMMIT_PREFIX, '');
}

function hasDiffStats(filesChanged: number, additions: number, deletions: number): boolean {
  return filesChanged > 0 || additions > 0 || deletions > 0;
}

export function whyCareSummary(commits: readonly StalenessCommit[], filesChanged: number, additions: number, deletions: number): string {
  const commitWord = commits.length === 1 ? 'commit' : 'commits';
  const subjects = commits.map((c) => stripCommitPrefix(c.subject)).filter(Boolean).slice(0, 3);
  let head = `${commits.length} upstream ${commitWord} since your pin`;
  if (hasDiffStats(filesChanged, additions, deletions)) {
    const fileWord = filesChanged === 1 ? 'file' : 'files';
    head = `${head}, ${filesChanged} ${fileWord} (+${additions} / -${deletions} lines)`;
  }
  return subjects.length ? `${head}: ${subjects.join('; ')}.` : `${head}.`;
}

function clip(value: string, max: number): string {
  return value.length <= max ? value : value.slice(0, max);
}

async function pinnedCommitDate(gh: GitHub, source: Source, compare?: CompareResponse): Promise<string | null> {
  const fromCompare = compare?.base_commit?.commit?.committer?.date ?? compare?.base_commit?.commit?.author?.date;
  if (typeof fromCompare === 'string' && fromCompare) return fromCompare;
  try {
    const commit = await gh.api<GitHubCommit>(`/repos/${source.repo}/commits/${source.sha}`, 'Pinned commit');
    return commit.commit?.committer?.date ?? commit.commit?.author?.date ?? null;
  } catch {
    return null;
  }
}

async function fillWhyCare(gh: GitHub, source: Source, entry: StalenessEntry, compare: CompareResponse): Promise<void> {
  const files = (compare.files ?? []).filter((file) => typeof file.filename === 'string' && inSkillPath(file.filename, source.path));
  entry.filesChanged = files.length;
  entry.additions = files.reduce((n, file) => n + (Number.isInteger(file.additions) ? file.additions! : 0), 0);
  entry.deletions = files.reduce((n, file) => n + (Number.isInteger(file.deletions) ? file.deletions! : 0), 0);
  const mdName = skillMdPath(source.path);
  const md = files.find((file) => file.filename === mdName || file.previous_filename === mdName);
  if (typeof md?.patch === 'string') {
    const capped = capSkillMdDiff(md.patch);
    entry.skillMdDiff = capped.text;
    if (capped.truncated) entry.diffTruncated = true;
  }
  const path = source.path ? `&path=${encodeURIComponent(source.path)}` : '';
  const history = await gh.api<GitHubCommit[]>(`/repos/${source.repo}/commits?sha=${entry.upstreamSha}&per_page=20${path}`, 'Path commits');
  const pinnedAt = entry.pinnedAt ?? null;
  const pinnedMs = pinnedAt ? Date.parse(pinnedAt) : Number.NaN;
  const commits: StalenessCommit[] = [];
  for (const item of history) {
    if (!item.sha || item.sha === source.sha) break;
    const date = item.commit?.committer?.date ?? item.commit?.author?.date ?? '';
    if (Number.isFinite(pinnedMs) && date && Date.parse(date) <= pinnedMs) continue;
    const subject = clip((item.commit?.message ?? '').split('\n')[0] ?? '', SUBJECT_CAP);
    const author = clip(item.commit?.author?.name ?? '', AUTHOR_CAP);
    commits.push({ sha: item.sha, subject, author, date });
    if (commits.length >= COMMIT_CAP) break;
  }
  entry.commits = commits;
  entry.summary = whyCareSummary(commits, entry.filesChanged, entry.additions, entry.deletions);
}

interface RepoInfo { fullName: string; defaultBranch: string }
type RepoLookup = { ok: true; info: RepoInfo } | { ok: false; missing: boolean; message: string };

const folderName = (path: string): string => {
  const parts = path.split('/').filter(Boolean);
  return (parts.at(-1) ?? path).toLowerCase();
};

const sameRepoName = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

function isTransient(error: unknown): boolean {
  if (error instanceof HttpError) return error.status === 429 || error.status >= 500;
  const message = error instanceof Error ? error.message : '';
  return /truncated|did not answer|rate limit|HTTP 5/i.test(message);
}

function applyGone(entry: StalenessEntry, gone: { goneReason: GoneReason; goneDetail: string; suggestedRepo?: string; suggestedPath?: string }): void {
  entry.goneReason = gone.goneReason;
  entry.goneDetail = gone.goneDetail;
  if (gone.suggestedRepo) entry.suggestedRepo = gone.suggestedRepo;
  if (gone.suggestedPath) entry.suggestedPath = gone.suggestedPath;
}

function findMovedPath(items: readonly { path: string; type: string }[], skillId: string, sourcePath: string): string | undefined {
  const wanted = new Set([folderName(sourcePath), skillId.toLowerCase()].filter(Boolean));
  const dirs = findSkillDirs(items as { path: string; type: string }[], '');
  const matches = dirs.filter((dir) => dir !== sourcePath && wanted.has(folderName(dir) || dir.toLowerCase()));
  if (!matches.length) return undefined;
  matches.sort((a, b) => a.length - b.length || (a < b ? -1 : a > b ? 1 : 0));
  return matches[0];
}

async function lookupRepo(gh: GitHub, repo: string): Promise<RepoLookup> {
  try {
    const data = await gh.api<{ full_name?: string; default_branch?: string }>(`/repos/${repo}`, `Repository ${repo}`);
    const fullName = typeof data.full_name === 'string' && data.full_name.includes('/') ? data.full_name : repo;
    return { ok: true, info: { fullName, defaultBranch: typeof data.default_branch === 'string' && data.default_branch ? data.default_branch : 'HEAD' } };
  } catch (error) {
    if (error instanceof HttpError && error.status === 404) return { ok: false, missing: true, message: error.message };
    return { ok: false, missing: false, message: error instanceof Error ? error.message : 'Upstream request failed.' };
  }
}

async function classifyGone(opts: {
  gh: GitHub;
  id: string;
  source: Source;
  error: unknown;
  currentTree?: { items: { path: string; type: string }[]; truncated: boolean };
  lookupRepo: (repo: string) => Promise<RepoLookup>;
  head: (repo: string, ref: string) => Promise<string>;
  tree: (repo: string, sha: string) => Promise<{ items: { path: string; type: string }[]; truncated: boolean }>;
}): Promise<{ goneReason: GoneReason; goneDetail: string; suggestedRepo?: string; suggestedPath?: string }> {
  const { gh, id, source } = opts;
  if (isTransient(opts.error) && !(opts.error instanceof Error && opts.error.message === 'Upstream path missing.')) {
    return { goneReason: 'upstream_error', goneDetail: `Could not check ${source.repo} right now` };
  }
  const repo = await opts.lookupRepo(source.repo);
  if (!repo.ok && repo.missing) {
    return { goneReason: 'repo_deleted_or_private', goneDetail: `Repository ${source.repo} was deleted or is private` };
  }
  if (!repo.ok) {
    return { goneReason: 'upstream_error', goneDetail: `Could not check ${source.repo} right now` };
  }
  const liveRepo = repo.info.fullName;
  const renamed = !sameRepoName(liveRepo, source.repo);
  const ref = source.ref === 'HEAD' ? repo.info.defaultBranch : source.ref;
  let sha: string;
  try {
    sha = await opts.head(liveRepo, ref);
  } catch (error) {
    if (error instanceof HttpError && error.status === 404) {
      if (renamed) {
        return { goneReason: 'repo_renamed', goneDetail: `Repository ${source.repo} was renamed to ${liveRepo}`, suggestedRepo: liveRepo };
      }
      return { goneReason: 'branch_gone', goneDetail: `Branch ${source.ref} is gone from ${source.repo}` };
    }
    return { goneReason: 'upstream_error', goneDetail: `Could not check ${liveRepo} right now` };
  }
  let currentTree = opts.currentTree;
  if (!currentTree || renamed) {
    try { currentTree = await opts.tree(liveRepo, sha); }
    catch (error) {
      if (isTransient(error)) return { goneReason: 'upstream_error', goneDetail: `Could not check ${liveRepo} right now` };
      if (renamed) return { goneReason: 'repo_renamed', goneDetail: `Repository ${source.repo} was renamed to ${liveRepo}`, suggestedRepo: liveRepo };
      return { goneReason: 'upstream_error', goneDetail: `Could not check ${liveRepo} right now` };
    }
  }
  if (currentTree.truncated) return { goneReason: 'upstream_error', goneDetail: `Could not check ${liveRepo} right now` };
  const moved = findMovedPath(currentTree.items, id, source.path);
  if (moved) {
    const detail = `Moved to ${moved} in ${liveRepo}`;
    if (renamed) return { goneReason: 'repo_renamed', goneDetail: `Repository ${source.repo} was renamed to ${liveRepo}. ${detail}`, suggestedRepo: liveRepo, suggestedPath: moved };
    return { goneReason: 'path_moved', goneDetail: detail, suggestedRepo: liveRepo, suggestedPath: moved };
  }
  if (renamed) {
    const stillThere = folderBlobs(currentTree.items as { path: string; type: string; mode?: string; sha?: string }[], source.path);
    return {
      goneReason: 'repo_renamed',
      goneDetail: `Repository ${source.repo} was renamed to ${liveRepo}`,
      suggestedRepo: liveRepo,
      ...(stillThere ? { suggestedPath: source.path } : {}),
    };
  }
  void gh;
  return { goneReason: 'path_removed', goneDetail: `Removed from ${source.repo}` };
}

function readLocalSkillMd(dir: string | undefined, id: string): string {
  if (!dir) return '';
  try { return readFileSync(join(dir, id, 'SKILL.md'), 'utf8'); } catch { return ''; }
}

function reuseCandidates(prev: StalenessEntry | undefined, pinnedSha: string, now: Date): CompactReattachCandidate[] | undefined {
  if (!prev || prev.pinnedSha !== pinnedSha || !Array.isArray(prev.reattachCandidates) || typeof prev.candidatesCheckedAt !== 'string') return undefined;
  if (prev.candidateRules !== CANDIDATE_RULES_VERSION) return undefined;
  const checked = Date.parse(prev.candidatesCheckedAt);
  if (!Number.isFinite(checked) || now.getTime() - checked >= CANDIDATE_TTL_MS) return undefined;
  return keepVisibleCandidates(prev.reattachCandidates).slice(0, 3);
}

/** Compare folder contents, not just repository commits. Each source failure is isolated. */
export async function computeStaleness(gh: GitHub, sources: Record<string, Source>, now = new Date(), opts: ComputeStalenessOptions = {}): Promise<StalenessReport> {
  const heads = new Map<string, Promise<string>>();
  const trees = new Map<string, ReturnType<GitHub['tree']>>();
  const repos = new Map<string, Promise<RepoLookup>>();
  const tree = (owner: string, repo: string, sha: string) => {
    const key = `${owner}/${repo}@${sha}`;
    let result = trees.get(key);
    if (!result) { result = gh.tree(owner, repo, sha); trees.set(key, result); }
    return result;
  };
  const treeByRepo = (full: string, sha: string) => {
    const [owner, repo] = full.split('/') as [string, string];
    return tree(owner, repo, sha);
  };
  const head = (full: string, ref: string) => {
    const key = `${full}@${ref}`;
    let result = heads.get(key);
    if (!result) {
      const [owner, repo] = full.split('/') as [string, string];
      result = gh.commitSha(owner, repo, ref === 'HEAD' ? undefined : ref);
      heads.set(key, result);
    }
    return result;
  };
  const repoLookup = (repo: string) => {
    const key = repo.toLowerCase();
    let result = repos.get(key);
    if (!result) { result = lookupRepo(gh, repo); repos.set(key, result); }
    return result;
  };
  const skills: Record<string, StalenessEntry> = {};
  const search = opts.localSkillsDir ? createReattachSearchContext(gh, opts.doFetch ?? fetch) : undefined;
  for (const [id, source] of Object.entries(sources)) {
    const entry: StalenessEntry = { pinnedSha: source.sha };
    skills[id] = entry;
    let currentTree: { items: { path: string; type: string; mode?: string; sha?: string }[]; truncated: boolean } | undefined;
    try {
      const [owner, repo] = source.repo.split('/') as [string, string];
      const key = `${source.repo}@${source.ref}`;
      let pending = heads.get(key);
      if (!pending) { pending = gh.commitSha(owner, repo, source.ref === 'HEAD' ? undefined : source.ref); heads.set(key, pending); }
      entry.upstreamSha = await pending;
      const [freshTree, pinnedTree] = await Promise.all([tree(owner, repo, entry.upstreamSha), tree(owner, repo, source.sha)]);
      currentTree = freshTree;
      if (freshTree.truncated || pinnedTree.truncated) throw new Error('GitHub truncated the repository tree.');
      const current = folderBlobs(freshTree.items, source.path);
      const pinned = folderBlobs(pinnedTree.items, source.path);
      if (!current) throw new Error('Upstream path missing.');
      if (!pinned) throw new Error('Path missing at pinned commit.');
      const path = source.path ? `&path=${encodeURIComponent(source.path)}` : '';
      const history = await gh.api<{ commit: { committer: { date: string } } }[]>(`/repos/${source.repo}/commits?sha=${entry.upstreamSha}&per_page=1${path}`, 'Path history');
      entry.lastChangedAt = history[0]?.commit?.committer?.date ?? null;
      entry.stale = !sameFiles(pinned, current);
      if (entry.stale) {
        const compare = await gh.api<CompareResponse>(`/repos/${source.repo}/compare/${source.sha}...${entry.upstreamSha}`, 'Commit comparison');
        if (compare.status !== 'ahead' && compare.status !== 'identical') throw new Error('Pinned commit is not an ancestor of the upstream ref.');
        entry.behind = compare.ahead_by;
        entry.pinnedAt = await pinnedCommitDate(gh, source, compare);
        try { await fillWhyCare(gh, source, entry, compare); } catch { /* keep stale/behind even if why-care extras fail */ }
      } else {
        entry.behind = 0;
        entry.pinnedAt = await pinnedCommitDate(gh, source);
      }
    } catch (error) {
      delete entry.stale;
      entry.error = error instanceof Error ? error.message : 'Upstream request failed.';
      try {
        applyGone(entry, await classifyGone({
          gh, id, source, error, currentTree,
          lookupRepo: repoLookup,
          head,
          tree: treeByRepo,
        }));
      } catch {
        applyGone(entry, { goneReason: 'upstream_error', goneDetail: `Could not check ${source.repo} right now` });
      }
      if (search) {
        const reused = reuseCandidates(opts.previousReport?.skills[id], source.sha, now);
        if (reused) {
          entry.reattachCandidates = reused;
          entry.candidatesCheckedAt = opts.previousReport!.skills[id]!.candidatesCheckedAt;
          entry.candidateRules = CANDIDATE_RULES_VERSION;
          if (opts.previousReport!.skills[id]!.renameLookup) entry.renameLookup = opts.previousReport!.skills[id]!.renameLookup;
        } else {
          try {
            const found = await searchReattachResult({
              skillId: id,
              folder: id,
              source,
              localMd: readLocalSkillMd(opts.localSkillsDir, id),
              gh,
              doFetch: opts.doFetch ?? fetch,
              report: { generatedAt: now.toISOString(), skills: { [id]: { ...entry, ...(opts.previousReport?.skills[id]?.renameLookup ? { renameLookup: opts.previousReport.skills[id]!.renameLookup } : {}) } } },
              context: search,
              nowIso: now.toISOString(),
            });
            entry.reattachCandidates = keepVisibleCandidates(found.candidates).slice(0, 3);
            if (found.renameLookup) entry.renameLookup = found.renameLookup;
          } catch {
            entry.reattachCandidates = [];
          }
          entry.candidatesCheckedAt = now.toISOString();
          entry.candidateRules = CANDIDATE_RULES_VERSION;
        }
      }
    }
  }
  return { generatedAt: now.toISOString(), skills };
}

function isStalenessReport(data: unknown): data is StalenessReport {
  if (!data || typeof data !== 'object') return false;
  const report = data as StalenessReport;
  if (typeof report.generatedAt !== 'string' || !report.skills || typeof report.skills !== 'object' || Array.isArray(report.skills)) return false;
  return Object.values(report.skills).every((entry) => entry !== null && typeof entry === 'object' && !Array.isArray(entry));
}

/** Stable fingerprint of skill id to current pin. A change drops the in-memory report. */
export function stalenessPinKey(pins: Record<string, string> | undefined): string {
  if (!pins) return '';
  return Object.keys(pins).sort().map((id) => `${id}\n${pins[id]}`).join('\n');
}

export function sourcePins(sources: Record<string, unknown> | undefined): Record<string, string> {
  const pins: Record<string, string> = {};
  if (!sources) return pins;
  for (const [id, value] of Object.entries(sources)) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
    const sha = (value as { sha?: unknown }).sha;
    if (typeof sha === 'string' && sha) pins[id] = sha;
  }
  return pins;
}

export interface StalenessReader {
  (pins?: Record<string, string>): Promise<StalenessReport | null>;
  invalidate(): void;
}

/** Cache failures as well as successes to avoid repeated requests during an outage. */
export function createStalenessReader(doFetch: typeof fetch, repo: string, token?: string, now = Date.now): StalenessReader {
  let cached: Promise<StalenessReport | null> | undefined;
  let expires = 0;
  let pinKey = '';
  const read = ((pins?: Record<string, string>): Promise<StalenessReport | null> => {
    const nextKey = stalenessPinKey(pins);
    if (cached && now() < expires && nextKey === pinKey) return cached;
    pinKey = nextKey;
    expires = now() + STALENESS_CACHE_MS;
    cached = (async () => {
      try {
        const gh = new GitHub(doFetch, token);
        const file = await gh.api<{ content: string; encoding: string }>(`/repos/${repo}/contents/staleness.json?ref=status`, 'Staleness data');
        const data: unknown = JSON.parse(Buffer.from(file.content, 'base64').toString('utf8'));
        if (!isStalenessReport(data)) return null;
        return data;
      } catch { return null; }
    })();
    return cached;
  }) as StalenessReader;
  read.invalidate = () => { cached = undefined; expires = 0; pinKey = ''; };
  return read;
}
