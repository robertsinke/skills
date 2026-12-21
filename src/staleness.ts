import { GitHub } from './github.js';
import type { Source } from './manage.js';
import { folderBlobs, sameFiles } from './updates.js';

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
}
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

/** Compare folder contents, not just repository commits. Each source failure is isolated. */
export async function computeStaleness(gh: GitHub, sources: Record<string, Source>, now = new Date()): Promise<StalenessReport> {
  const heads = new Map<string, Promise<string>>();
  const trees = new Map<string, ReturnType<GitHub['tree']>>();
  const tree = (owner: string, repo: string, sha: string) => {
    const key = `${owner}/${repo}@${sha}`;
    let result = trees.get(key);
    if (!result) { result = gh.tree(owner, repo, sha); trees.set(key, result); }
    return result;
  };
  const skills: Record<string, StalenessEntry> = {};
  for (const [id, source] of Object.entries(sources)) {
    const entry: StalenessEntry = { pinnedSha: source.sha };
    skills[id] = entry;
    try {
      const [owner, repo] = source.repo.split('/') as [string, string];
      const key = `${source.repo}@${source.ref}`;
      let head = heads.get(key);
      if (!head) { head = gh.commitSha(owner, repo, source.ref === 'HEAD' ? undefined : source.ref); heads.set(key, head); }
      entry.upstreamSha = await head;
      const [currentTree, pinnedTree] = await Promise.all([tree(owner, repo, entry.upstreamSha), tree(owner, repo, source.sha)]);
      if (currentTree.truncated || pinnedTree.truncated) throw new Error('GitHub truncated the repository tree.');
      const current = folderBlobs(currentTree.items, source.path);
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

/** Cache failures as well as successes to avoid repeated requests during an outage. */
export function createStalenessReader(doFetch: typeof fetch, repo: string, token?: string, now = Date.now) {
  let cached: Promise<StalenessReport | null> | undefined;
  let expires = 0;
  return (): Promise<StalenessReport | null> => {
    if (cached && now() < expires) return cached;
    expires = now() + 10 * 60_000;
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
  };
}
