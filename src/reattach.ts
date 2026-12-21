import { findSkillDirs, GitHub } from './github.js';
import { parseFrontmatter } from './frontmatter.js';
import { unifiedDiff, type Source } from './manage.js';
import { searchSkillsSh } from './skillssh.js';
import type { StalenessReport } from './staleness.js';

export type ReattachConfidence = 'high' | 'medium' | 'low';

export interface ReattachCandidate {
  repo: string;
  path: string;
  ref: string;
  score: number;
  confidence: ReattachConfidence;
  matchReason: string;
  sameRepo: boolean;
  sameOwner: boolean;
  thirdParty: boolean;
  authorNote?: string;
  diffPreview: string;
  diffTruncated: boolean;
  identical: boolean;
}

export interface ReattachLookupResult {
  skillId: string;
  currentSource: { repo: string; path: string; ref: string; sha: string };
  goneReason: string;
  goneDetail: string;
  candidates: ReattachCandidate[];
}

export interface CompactReattachCandidate {
  repo: string;
  path: string;
  ref: string;
  score: number;
  confidence: ReattachConfidence;
  matchReason: string;
  sameRepo: boolean;
  sameOwner: boolean;
  thirdPartyLabel?: string;
}

export interface ReattachSearchContext {
  resolveRepo: (repo: string) => Promise<{ liveRepo: string; defaultBranch: string } | undefined>;
  commitSha: (repo: string, ref: string) => Promise<string>;
  tree: (repo: string, sha: string) => Promise<{ items: { path: string; type: string }[]; truncated: boolean }>;
  renameLookups: Map<string, RenameLookupRecord>;
}

const CACHE_TTL_MS = 60 * 60 * 1000;
const CACHE_MAX = 200;
const DIFF_CHAR_CAP = 8000;
const DIFF_LINE_CAP = 120;
const SAME_REPO_SCAN = 80;
const RAW_CONCURRENCY = 6;
const SKILLS_SH_LIMIT = 10;
const BODY_SIMILARITY_MIN = 0.75;
const RENAME_COMMIT_LIST = 8;
const RENAME_COMMIT_DETAILS = 4;
const RENAME_CHAIN_HOPS = 4;
export const CANDIDATE_RULES_VERSION = 3;
const REPO_RE = /^[A-Za-z0-9_-][A-Za-z0-9_.-]*\/(?!\.{1,2}$)[A-Za-z0-9_.-]+$/;

export interface RenameLookupRecord {
  fromPath: string;
  toPath: string | null;
  sha?: string;
  checkedAt: string;
}

interface CacheEntry { expiresAt: number; value: ReattachLookupResult }
const cache = new Map<string, CacheEntry>();

export function resetReattachCache(): void {
  cache.clear();
}

export function reattachCacheSize(): number {
  return cache.size;
}

function cacheGet(key: string, now: number): ReattachLookupResult | undefined {
  const entry = cache.get(key);
  if (!entry) return undefined;
  if (entry.expiresAt <= now) {
    cache.delete(key);
    return undefined;
  }
  cache.delete(key);
  cache.set(key, entry);
  return entry.value;
}

function cacheSet(key: string, value: ReattachLookupResult, now: number): void {
  if (cache.has(key)) cache.delete(key);
  cache.set(key, { value, expiresAt: now + CACHE_TTL_MS });
  while (cache.size > CACHE_MAX) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}

export function capDiffPreview(diff: string): { text: string; truncated: boolean } {
  const lines = diff.split('\n');
  let text = diff;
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

const ownerOf = (repo: string): string => repo.split('/')[0] ?? '';
const sameText = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

export function isSameOwner(candidateRepo: string, sourceRepo: string, renamedRepo?: string): boolean {
  const candidateOwner = ownerOf(candidateRepo);
  if (sameText(candidateOwner, ownerOf(sourceRepo))) return true;
  if (renamedRepo && sameText(candidateOwner, ownerOf(renamedRepo))) return true;
  if (renamedRepo && sameText(candidateRepo, renamedRepo)) return true;
  return false;
}

export function thirdPartyNote(candidateRepo: string): string {
  return `from ${ownerOf(candidateRepo)}, not your original source`;
}

function tokens(text: string): Set<string> {
  return new Set(text.toLowerCase().split(/[^a-z0-9]+/).filter((part) => part.length > 1));
}

function jaccard(a: Set<string>, b: Set<string>): number {
  if (!a.size && !b.size) return 1;
  if (!a.size || !b.size) return 0;
  let inter = 0;
  for (const item of a) if (b.has(item)) inter++;
  return inter / (a.size + b.size - inter);
}

function stripFrontmatter(md: string): string {
  if (!md.startsWith('---')) return md;
  const end = md.indexOf('\n---', 3);
  return end === -1 ? md : md.slice(end + 4);
}

export function normalizeSkillName(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, '');
}

function stemSkillName(value: string): string {
  let stemmed = normalizeSkillName(value);
  for (const suffix of ['ingly', 'ing', 'tion', 'sion', 'ment', 'ness', 'edly', 'ed', 'es']) {
    if (stemmed.endsWith(suffix) && stemmed.length - suffix.length >= 4) {
      stemmed = stemmed.slice(0, -suffix.length);
      break;
    }
  }
  return stemmed;
}

function stemsEqual(a: string, b: string): boolean {
  if (a === b) return true;
  return a + 'e' === b || b + 'e' === a;
}

function tokenStems(value: string): string[] {
  return value.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean).map(stemSkillName);
}

function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  const prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let diag = prev[0]!;
    prev[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const nextDiag = prev[j]!;
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      prev[j] = Math.min(prev[j]! + 1, prev[j - 1]! + 1, diag + cost);
      diag = nextDiag;
    }
  }
  return prev[b.length]!;
}

export function skillNamesMatch(a: string, b: string): boolean {
  if (!a || !b) return false;
  if (a.toLowerCase() === b.toLowerCase()) return true;
  const left = normalizeSkillName(a);
  const right = normalizeSkillName(b);
  return !!left && left === right;
}

export function folderNamesAreCloseVariants(a: string, b: string): boolean {
  if (skillNamesMatch(a, b)) return true;
  const left = normalizeSkillName(a);
  const right = normalizeSkillName(b);
  if (!left || !right) return false;
  const shorter = left.length <= right.length ? left : right;
  const longer = left.length <= right.length ? right : left;
  if (shorter.length >= 5 && longer.startsWith(shorter)) return true;
  const leftStems = tokenStems(a);
  const rightStems = tokenStems(b);
  const shorterStems = leftStems.length <= rightStems.length ? leftStems : rightStems;
  const longerStems = leftStems.length <= rightStems.length ? rightStems : leftStems;
  if (shorterStems.length && shorterStems.every((stem, i) => stem.length >= 4 && stemsEqual(stem, longerStems[i] ?? ''))) return true;
  return Math.min(left.length, right.length) >= 6 && levenshtein(left, right) <= 2;
}

function frontmatterName(md: string): string {
  const name = parseFrontmatter(md).name;
  return typeof name === 'string' ? name : '';
}

function folderOf(path: string): string {
  return path.split('/').filter(Boolean).at(-1) ?? path;
}

export function bodySimilarity(localMd: string, candidateMd: string): number {
  if (localMd === candidateMd) return 1;
  return jaccard(tokens(stripFrontmatter(localMd)), tokens(stripFrontmatter(candidateMd)));
}

export interface CandidateEvidence {
  nameMatch: boolean;
  closeVariant: boolean;
  bodyScore: number;
  historyRename: boolean;
  identical: boolean;
}

export function candidateEvidence(opts: {
  skillId: string;
  sourcePath: string;
  localMd: string;
  candidatePath: string;
  candidateMd: string;
  historyPath?: string | null;
}): CandidateEvidence {
  const localName = frontmatterName(opts.localMd) || opts.skillId;
  const candidateName = frontmatterName(opts.candidateMd) || folderOf(opts.candidatePath);
  const sourceFolder = folderOf(opts.sourcePath) || opts.skillId;
  const candidateFolder = folderOf(opts.candidatePath);
  const nameMatch = skillNamesMatch(localName, candidateName)
    || skillNamesMatch(opts.skillId, candidateFolder)
    || skillNamesMatch(sourceFolder, candidateFolder)
    || skillNamesMatch(opts.skillId, candidateName);
  const closeVariant = !nameMatch && (
    folderNamesAreCloseVariants(sourceFolder, candidateFolder)
    || folderNamesAreCloseVariants(opts.skillId, candidateFolder)
    || folderNamesAreCloseVariants(localName, candidateName)
    || folderNamesAreCloseVariants(localName, candidateFolder)
  );
  const bodyScore = bodySimilarity(opts.localMd, opts.candidateMd);
  const historyRename = !!opts.historyPath && (opts.candidatePath === opts.historyPath || candidateFolder === folderOf(opts.historyPath));
  return { nameMatch, closeVariant, bodyScore, historyRename, identical: opts.localMd === opts.candidateMd };
}

export function sameOwnerCandidateQualifies(evidence: CandidateEvidence, historyOnlyAllowed: boolean): boolean {
  if (evidence.nameMatch || evidence.closeVariant || evidence.identical || evidence.bodyScore >= BODY_SIMILARITY_MIN) return true;
  return historyOnlyAllowed && evidence.historyRename;
}

export function matchReasonForEvidence(opts: {
  evidence: CandidateEvidence;
  sameRepo: boolean;
  renamedRepo: boolean;
  moved: boolean;
}): string {
  if (opts.renamedRepo) return 'repo_renamed';
  if (!opts.sameRepo) return 'skills_sh';
  if (opts.moved) return 'same_repo_moved';
  const similarEnough = opts.evidence.identical || opts.evidence.bodyScore >= BODY_SIMILARITY_MIN;
  if (opts.evidence.historyRename || (opts.evidence.nameMatch && similarEnough)) return 'same_repo_renamed';
  if (opts.evidence.nameMatch) return 'same_repo_same_name';
  if (opts.evidence.closeVariant) return 'same_repo_similar_name';
  return 'same_repo_similar';
}

interface GitHubCommitListItem { sha?: string }
interface GitHubCommitFile { filename?: string; previous_filename?: string; status?: string }
interface GitHubCommitDetail { sha?: string; files?: GitHubCommitFile[] }

function skillDirFromFile(filename: string): string | undefined {
  if (filename === 'SKILL.md') return '';
  if (filename.endsWith('/SKILL.md')) return filename.slice(0, -'/SKILL.md'.length);
  const parts = filename.split('/').filter(Boolean);
  if (parts.length >= 2) return parts.slice(0, -1).join('/');
  return undefined;
}

function pathTouchesSkill(filename: string | undefined, skillPath: string): boolean {
  if (!filename) return false;
  if (!skillPath) return filename === 'SKILL.md' || !filename.includes('/');
  return filename === skillPath || filename.startsWith(`${skillPath}/`);
}

async function lookupFolderRename(opts: {
  gh: GitHub;
  repo: string;
  fromPath: string;
  currentDirs: readonly string[];
  previous?: RenameLookupRecord;
  nowIso: string;
}): Promise<RenameLookupRecord> {
  if (opts.previous && opts.previous.fromPath === opts.fromPath) {
    const checked = Date.parse(opts.previous.checkedAt);
    const fresh = Number.isFinite(checked) && Date.parse(opts.nowIso) - checked < 7 * 24 * 60 * 60 * 1000;
    const targetStillThere = !opts.previous.toPath || opts.currentDirs.includes(opts.previous.toPath);
    if (fresh && targetStillThere) return opts.previous;
  }
  const current = new Set(opts.currentDirs);
  const record: RenameLookupRecord = { fromPath: opts.fromPath, toPath: null, checkedAt: opts.nowIso };
  let path = opts.fromPath;
  let detailsLeft = RENAME_COMMIT_DETAILS;
  for (let hop = 0; hop < RENAME_CHAIN_HOPS; hop++) {
    let commits: GitHubCommitListItem[] = [];
    try {
      commits = await opts.gh.api<GitHubCommitListItem[]>(
        `/repos/${opts.repo}/commits?path=${encodeURIComponent(path)}&per_page=${RENAME_COMMIT_LIST}`,
        'Skill path history',
      );
    } catch {
      break;
    }
    let nextPath: string | undefined;
    for (const item of commits) {
      if (!item.sha || detailsLeft <= 0) break;
      detailsLeft -= 1;
      let detail: GitHubCommitDetail;
      try {
        detail = await opts.gh.api<GitHubCommitDetail>(`/repos/${opts.repo}/commits/${item.sha}`, 'Skill rename commit');
      } catch {
        continue;
      }
      const files = detail.files ?? [];
      const renamed = files.find((file) => file.status === 'renamed' && pathTouchesSkill(file.previous_filename, path) && typeof file.filename === 'string');
      if (renamed?.filename) {
        const dir = skillDirFromFile(renamed.filename);
        if (dir !== undefined && dir !== path) {
          nextPath = dir;
          record.sha = item.sha;
          break;
        }
      }
      const removed = files.some((file) => file.status === 'removed' && pathTouchesSkill(file.filename, path) && (file.filename === `${path}/SKILL.md` || file.filename === 'SKILL.md' || file.filename === path));
      if (removed) {
        const added = [...new Set(files
          .filter((file) => file.status === 'added' && typeof file.filename === 'string' && file.filename.endsWith('SKILL.md'))
          .map((file) => skillDirFromFile(file.filename!))
          .filter((dir): dir is string => dir !== undefined && dir !== path))];
        if (added.length === 1) {
          nextPath = added[0];
          record.sha = item.sha;
          break;
        }
      }
    }
    if (!nextPath) break;
    path = nextPath;
    if (current.has(path)) {
      record.toPath = path;
      return record;
    }
  }
  if (current.has(path) && path !== opts.fromPath) record.toPath = path;
  return record;
}

export interface ScoreInput {
  skillId: string;
  sourceRepo: string;
  renamedRepo?: string;
  localMd: string;
  candidateRepo: string;
  candidatePath: string;
  candidateMd: string;
}

export function scoreReattachCandidate(input: ScoreInput): { score: number; sameRepo: boolean; sameOwner: boolean; identical: boolean } {
  const liveRepo = input.renamedRepo && !sameText(input.renamedRepo, input.sourceRepo) ? input.renamedRepo : input.sourceRepo;
  const sameRepo = sameText(input.candidateRepo, input.sourceRepo) || sameText(input.candidateRepo, liveRepo);
  const sameOwner = isSameOwner(input.candidateRepo, input.sourceRepo, input.renamedRepo);
  const identical = input.localMd === input.candidateMd;
  let score = 0;
  if (sameRepo) score += 0.30;
  if (sameOwner) score += 0.15;
  const folder = (input.candidatePath.split('/').filter(Boolean).at(-1) ?? input.candidatePath).toLowerCase();
  const wanted = input.skillId.toLowerCase();
  if (folder === wanted) score += 0.25;
  else score += 0.25 * jaccard(tokens(folder), tokens(wanted));
  const localFm = parseFrontmatter(input.localMd);
  const candFm = parseFrontmatter(input.candidateMd);
  const localDesc = typeof localFm.description === 'string' ? localFm.description : '';
  const candDesc = typeof candFm.description === 'string' ? candFm.description : '';
  score += 0.20 * jaccard(tokens(localDesc), tokens(candDesc));
  score += 0.25 * (identical ? 1 : jaccard(tokens(stripFrontmatter(input.localMd)), tokens(stripFrontmatter(input.candidateMd))));
  return { score: Math.round(score * 1000) / 1000, sameRepo, sameOwner, identical };
}

export function hasRenameEvidence(opts: { historyRename?: boolean; sameNameMove?: boolean; repoRenamed?: boolean }): boolean {
  return !!(opts.historyRename || opts.sameNameMove || opts.repoRenamed);
}

export function confidenceFor(opts: { sameOwner: boolean; sameRepo: boolean; identical: boolean; score: number; renameEvidence?: boolean }): ReattachConfidence {
  let confidence: ReattachConfidence;
  if (!opts.sameOwner) {
    confidence = (opts.identical || opts.score >= 0.35) ? 'medium' : 'low';
  } else if (opts.sameRepo && (opts.identical || opts.score >= 0.55)) {
    confidence = 'high';
  } else if (opts.identical || opts.score >= 0.70) {
    confidence = 'high';
  } else if (opts.score >= 0.40) {
    confidence = 'medium';
  } else {
    confidence = 'low';
  }
  if (confidence === 'high' && opts.renameEvidence === false) return 'medium';
  return confidence;
}

export function isHiddenLowThirdParty(candidate: { confidence: ReattachConfidence; sameOwner: boolean }): boolean {
  return candidate.confidence === 'low' && !candidate.sameOwner;
}

export function keepVisibleCandidates<T extends { confidence: ReattachConfidence; sameOwner: boolean }>(candidates: readonly T[]): T[] {
  return candidates.filter((item) => !isHiddenLowThirdParty(item));
}

export function compareCandidates(a: ReattachCandidate, b: ReattachCandidate): number {
  if (a.sameRepo !== b.sameRepo) return a.sameRepo ? -1 : 1;
  if (a.sameOwner !== b.sameOwner) return a.sameOwner ? -1 : 1;
  if (b.score !== a.score) return b.score - a.score;
  if (a.repo !== b.repo) return a.repo < b.repo ? -1 : 1;
  return a.path < b.path ? -1 : a.path > b.path ? 1 : 0;
}

function rawUrl(repo: string, ref: string, path: string): string {
  const [owner, name] = repo.split('/');
  const encoded = path.split('/').filter(Boolean).map(encodeURIComponent).join('/');
  return `https://raw.githubusercontent.com/${owner}/${name}/${encodeURIComponent(ref)}/${encoded}`;
}

/** Fetch SKILL.md from raw.githubusercontent.com with no GitHub token. */
export async function fetchRawSkillMd(doFetch: typeof fetch, repo: string, ref: string, skillPath: string): Promise<string | undefined> {
  if (!REPO_RE.test(repo)) return undefined;
  const mdPath = skillPath ? `${skillPath}/SKILL.md` : 'SKILL.md';
  const url = rawUrl(repo, ref, mdPath);
  let res: Response;
  try {
    res = await doFetch(url, { headers: { accept: 'text/plain' }, signal: AbortSignal.timeout(8000) });
  } catch {
    return undefined;
  }
  if (res.status !== 200) return undefined;
  try {
    const text = await res.text();
    return text.length > 256 * 1024 ? text.slice(0, 256 * 1024) : text;
  } catch {
    return undefined;
  }
}

async function pool<T, R>(items: readonly T[], size: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]!);
    }
  }));
  return out;
}

function skillMdPaths(skillId: string): string[] {
  return [`skills/${skillId}`, skillId, `.claude/skills/${skillId}`, ''];
}

interface RawHit { repo: string; path: string; ref: string; md: string; matchReason: string }

async function resolveRepo(gh: GitHub, repo: string): Promise<{ liveRepo: string; defaultBranch: string } | undefined> {
  try {
    const data = await gh.api<{ full_name?: string; default_branch?: string }>(`/repos/${repo}`, `Repository ${repo}`);
    const liveRepo = typeof data.full_name === 'string' && REPO_RE.test(data.full_name) ? data.full_name : repo;
    const defaultBranch = typeof data.default_branch === 'string' && data.default_branch ? data.default_branch : 'HEAD';
    return { liveRepo, defaultBranch };
  } catch {
    return undefined;
  }
}

export function createReattachSearchContext(gh: GitHub, _doFetch: typeof fetch): ReattachSearchContext {
  const repos = new Map<string, Promise<{ liveRepo: string; defaultBranch: string } | undefined>>();
  const heads = new Map<string, Promise<string>>();
  const trees = new Map<string, Promise<{ items: { path: string; type: string }[]; truncated: boolean }>>();
  return {
    resolveRepo: (repo) => {
      const key = repo.toLowerCase();
      let pending = repos.get(key);
      if (!pending) { pending = resolveRepo(gh, repo); repos.set(key, pending); }
      return pending;
    },
    commitSha: (repo, ref) => {
      const key = `${repo.toLowerCase()}@${ref}`;
      let pending = heads.get(key);
      if (!pending) {
        const [owner, name] = repo.split('/') as [string, string];
        pending = gh.commitSha(owner, name, ref === 'HEAD' ? undefined : ref);
        heads.set(key, pending);
      }
      return pending;
    },
    tree: (repo, sha) => {
      const key = `${repo.toLowerCase()}@${sha}`;
      let pending = trees.get(key);
      if (!pending) {
        const [owner, name] = repo.split('/') as [string, string];
        pending = gh.tree(owner, name, sha);
        trees.set(key, pending);
      }
      return pending;
    },
    renameLookups: new Map<string, RenameLookupRecord>(),
  };
}

function compactCandidate(candidate: ReattachCandidate): CompactReattachCandidate {
  return {
    repo: candidate.repo,
    path: candidate.path,
    ref: candidate.ref,
    score: candidate.score,
    confidence: candidate.confidence,
    matchReason: candidate.matchReason,
    sameRepo: candidate.sameRepo,
    sameOwner: candidate.sameOwner,
    ...(candidate.authorNote ? { thirdPartyLabel: candidate.authorNote } : {}),
  };
}

function buildCandidate(opts: {
  skillId: string;
  source: Source;
  renamedRepo?: string;
  localMd: string;
  hit: RawHit;
  historyPath?: string | null;
}): ReattachCandidate {
  const scored = scoreReattachCandidate({
    skillId: opts.skillId,
    sourceRepo: opts.source.repo,
    ...(opts.renamedRepo ? { renamedRepo: opts.renamedRepo } : {}),
    localMd: opts.localMd,
    candidateRepo: opts.hit.repo,
    candidatePath: opts.hit.path,
    candidateMd: opts.hit.md,
  });
  const evidence = candidateEvidence({
    skillId: opts.skillId,
    sourcePath: opts.source.path,
    localMd: opts.localMd,
    candidatePath: opts.hit.path,
    candidateMd: opts.hit.md,
    historyPath: opts.historyPath,
  });
  const moved = scored.sameRepo
    && opts.hit.path !== opts.source.path
    && (skillNamesMatch(folderOf(opts.hit.path), folderOf(opts.source.path) || opts.skillId) || skillNamesMatch(folderOf(opts.hit.path), opts.skillId));
  const repoRenamed = !!opts.renamedRepo && sameText(opts.hit.repo, opts.renamedRepo) && !sameText(opts.source.repo, opts.renamedRepo);
  const matchReason = scored.sameOwner
    ? matchReasonForEvidence({
      evidence,
      sameRepo: scored.sameRepo,
      renamedRepo: repoRenamed,
      moved: !!moved && !evidence.historyRename,
    })
    : (opts.hit.matchReason === 'skills_sh' || !scored.sameOwner ? 'skills_sh' : opts.hit.matchReason);
  const confidence = confidenceFor({
    sameOwner: scored.sameOwner,
    sameRepo: scored.sameRepo,
    identical: scored.identical,
    score: scored.score,
    renameEvidence: hasRenameEvidence({ historyRename: evidence.historyRename, sameNameMove: !!moved, repoRenamed }),
  });
  const encoder = new TextEncoder();
  const rawDiff = unifiedDiff('SKILL.md', encoder.encode(opts.localMd), encoder.encode(opts.hit.md)) ?? '';
  const capped = capDiffPreview(rawDiff);
  const thirdParty = !scored.sameOwner;
  return {
    repo: opts.hit.repo,
    path: opts.hit.path,
    ref: opts.hit.ref,
    score: scored.score,
    confidence,
    matchReason: thirdParty ? (opts.hit.matchReason || 'skills_sh') : matchReason,
    sameRepo: scored.sameRepo,
    sameOwner: scored.sameOwner,
    thirdParty,
    ...(thirdParty ? { authorNote: thirdPartyNote(opts.hit.repo) } : {}),
    diffPreview: capped.text,
    diffTruncated: capped.truncated,
    identical: scored.identical,
  };
}

function candidateAllowed(opts: {
  skillId: string;
  source: Source;
  renamedRepo?: string;
  localMd: string;
  hit: RawHit;
  historyPath?: string | null;
  historyOnlyAllowed: boolean;
}): boolean {
  const scored = scoreReattachCandidate({
    skillId: opts.skillId,
    sourceRepo: opts.source.repo,
    ...(opts.renamedRepo ? { renamedRepo: opts.renamedRepo } : {}),
    localMd: opts.localMd,
    candidateRepo: opts.hit.repo,
    candidatePath: opts.hit.path,
    candidateMd: opts.hit.md,
  });
  if (!scored.sameOwner) return true;
  const evidence = candidateEvidence({
    skillId: opts.skillId,
    sourcePath: opts.source.path,
    localMd: opts.localMd,
    candidatePath: opts.hit.path,
    candidateMd: opts.hit.md,
    historyPath: opts.historyPath,
  });
  return sameOwnerCandidateQualifies(evidence, opts.historyOnlyAllowed);
}

async function discoverHits(opts: {
  skillId: string;
  folder: string;
  source: Source;
  localMd: string;
  gh: GitHub;
  doFetch: typeof fetch;
  report?: StalenessReport | null;
  context?: ReattachSearchContext;
  nowIso?: string;
}): Promise<{ hits: RawHit[]; renamedRepo?: string; historyPath?: string | null; renameLookup?: RenameLookupRecord }> {
  const stale = opts.report?.skills[opts.folder];
  const context = opts.context ?? createReattachSearchContext(opts.gh, opts.doFetch);
  const resolved = await context.resolveRepo(opts.source.repo);
  const liveRepo = resolved?.liveRepo ?? opts.source.repo;
  const renamedRepo = resolved && !sameText(liveRepo, opts.source.repo) ? liveRepo : (typeof stale?.suggestedRepo === 'string' ? stale.suggestedRepo : undefined);
  const ref = opts.source.ref === 'HEAD' ? (resolved?.defaultBranch ?? 'HEAD') : opts.source.ref;
  const nowIso = opts.nowIso ?? new Date().toISOString();

  const hits: RawHit[] = [];
  const seen = new Set<string>();
  const remember = (hit: RawHit) => {
    const key = `${hit.repo.toLowerCase()}::${hit.path}`;
    if (seen.has(key)) return;
    seen.add(key);
    hits.push(hit);
  };

  let historyPath: string | null | undefined;
  let renameLookup: RenameLookupRecord | undefined;
  if (resolved) {
    try {
      const sha = await context.commitSha(liveRepo, ref);
      const tree = await context.tree(liveRepo, sha);
      if (!tree.truncated) {
        const dirs = findSkillDirs(tree.items, '');
        const cacheKey = `${liveRepo.toLowerCase()}::${opts.source.path}`;
        const cached = context.renameLookups.get(cacheKey) ?? (stale?.renameLookup && stale.renameLookup.fromPath === opts.source.path ? stale.renameLookup : undefined);
        renameLookup = await lookupFolderRename({
          gh: opts.gh,
          repo: liveRepo,
          fromPath: opts.source.path,
          currentDirs: dirs,
          ...(cached ? { previous: cached } : {}),
          nowIso,
        });
        context.renameLookups.set(cacheKey, renameLookup);
        historyPath = renameLookup.toPath;
        const others = dirs.filter((dir) => dir !== opts.source.path).slice(0, SAME_REPO_SCAN);
        const scanned = await pool(others, RAW_CONCURRENCY, async (dir) => {
          const md = await fetchRawSkillMd(opts.doFetch, liveRepo, sha, dir);
          if (!md) return undefined;
          return { repo: liveRepo, path: dir, ref, md, matchReason: renamedRepo ? 'repo_renamed' : 'same_repo_moved' } satisfies RawHit;
        });
        const fetched = scanned.filter((hit): hit is RawHit => !!hit);
        const preliminary = fetched.filter((hit) => candidateAllowed({
          skillId: opts.skillId,
          source: opts.source,
          ...(renamedRepo ? { renamedRepo } : {}),
          localMd: opts.localMd,
          hit,
          historyPath,
          historyOnlyAllowed: false,
        }));
        const historyOnlyAllowed = preliminary.length === 0;
        for (const hit of fetched) {
          if (candidateAllowed({
            skillId: opts.skillId,
            source: opts.source,
            ...(renamedRepo ? { renamedRepo } : {}),
            localMd: opts.localMd,
            hit,
            historyPath,
            historyOnlyAllowed,
          })) remember(hit);
        }
      }
    } catch { /* same-repo lookup is best effort */ }
  }

  try {
    const query = opts.skillId.length >= 2 ? opts.skillId : opts.folder;
    if (query.length >= 2) {
      const results = await searchSkillsSh(query, SKILLS_SH_LIMIT, opts.doFetch);
      const githubHits = results.filter((item) => item.github && REPO_RE.test(item.source));
      const fetched = await pool(githubHits, RAW_CONCURRENCY, async (item) => {
        for (const path of skillMdPaths(item.skillId)) {
          const md = await fetchRawSkillMd(opts.doFetch, item.source, 'HEAD', path);
          if (md) {
            const same = sameText(item.source, opts.source.repo) || (renamedRepo ? sameText(item.source, renamedRepo) : false);
            return { repo: item.source, path, ref: 'HEAD', md, matchReason: same ? (renamedRepo ? 'repo_renamed' : 'same_repo_moved') : 'skills_sh' } satisfies RawHit;
          }
        }
        return undefined;
      });
      const sameOwnerQualified = hits.some((hit) => isSameOwner(hit.repo, opts.source.repo, renamedRepo));
      for (const hit of fetched) {
        if (!hit) continue;
        if (candidateAllowed({
          skillId: opts.skillId,
          source: opts.source,
          ...(renamedRepo ? { renamedRepo } : {}),
          localMd: opts.localMd,
          hit,
          historyPath,
          historyOnlyAllowed: !sameOwnerQualified,
        })) remember(hit);
      }
    }
  } catch { /* skills.sh is best effort */ }

  return { hits, ...(renamedRepo ? { renamedRepo } : {}), historyPath, ...(renameLookup ? { renameLookup } : {}) };
}

export async function searchReattachCandidates(opts: {
  skillId: string;
  folder: string;
  source: Source;
  localMd: string;
  gh: GitHub;
  doFetch: typeof fetch;
  report?: StalenessReport | null;
  context?: ReattachSearchContext;
  nowIso?: string;
}): Promise<CompactReattachCandidate[]> {
  const { hits, renamedRepo, historyPath } = await discoverHits(opts);
  return keepVisibleCandidates(hits
    .map((hit) => buildCandidate({ skillId: opts.skillId, source: opts.source, ...(renamedRepo ? { renamedRepo } : {}), localMd: opts.localMd, hit, historyPath })))
    .sort(compareCandidates)
    .slice(0, 5)
    .map(compactCandidate);
}

export async function searchReattachResult(opts: {
  skillId: string;
  folder: string;
  source: Source;
  localMd: string;
  gh: GitHub;
  doFetch: typeof fetch;
  report?: StalenessReport | null;
  context?: ReattachSearchContext;
  nowIso?: string;
}): Promise<{ candidates: CompactReattachCandidate[]; renameLookup?: RenameLookupRecord }> {
  const discovered = await discoverHits(opts);
  return {
    candidates: keepVisibleCandidates(discovered.hits
      .map((hit) => buildCandidate({ skillId: opts.skillId, source: opts.source, ...(discovered.renamedRepo ? { renamedRepo: discovered.renamedRepo } : {}), localMd: opts.localMd, hit, historyPath: discovered.historyPath })))
      .sort(compareCandidates)
      .slice(0, 5)
      .map(compactCandidate),
    ...(discovered.renameLookup ? { renameLookup: discovered.renameLookup } : {}),
  };
}

async function hydrateCompact(opts: {
  skillId: string;
  source: Source;
  localMd: string;
  doFetch: typeof fetch;
  compact: CompactReattachCandidate;
  renamedRepo?: string;
  historyPath?: string | null;
}): Promise<{ candidate: ReattachCandidate; md: string }> {
  const md = await fetchRawSkillMd(opts.doFetch, opts.compact.repo, opts.compact.ref || 'HEAD', opts.compact.path) ?? '';
  if (md) {
    return {
      md,
      candidate: buildCandidate({
        skillId: opts.skillId,
        source: opts.source,
        ...(opts.renamedRepo ? { renamedRepo: opts.renamedRepo } : {}),
        localMd: opts.localMd,
        hit: { repo: opts.compact.repo, path: opts.compact.path, ref: opts.compact.ref, md, matchReason: opts.compact.matchReason },
        historyPath: opts.historyPath,
      }),
    };
  }
  return {
    md,
    candidate: {
      repo: opts.compact.repo,
      path: opts.compact.path,
      ref: opts.compact.ref,
      score: opts.compact.score,
      confidence: opts.compact.confidence,
      matchReason: opts.compact.matchReason,
      sameRepo: opts.compact.sameRepo,
      sameOwner: opts.compact.sameOwner,
      thirdParty: !opts.compact.sameOwner,
      ...(opts.compact.thirdPartyLabel ? { authorNote: opts.compact.thirdPartyLabel } : {}),
      diffPreview: '',
      diffTruncated: false,
      identical: false,
    },
  };
}

export async function lookupReattachCandidates(opts: {
  skillId: string;
  folder: string;
  source: Source;
  localMd: string;
  gh: GitHub;
  doFetch: typeof fetch;
  report?: StalenessReport | null;
  now?: number;
}): Promise<ReattachLookupResult> {
  const now = opts.now ?? Date.now();
  const cached = cacheGet(opts.folder, now);
  if (cached) return cached;

  const stale = opts.report?.skills[opts.folder];
  const goneReason = typeof stale?.goneReason === 'string' ? stale.goneReason : '';
  const goneDetail = typeof stale?.goneDetail === 'string' ? stale.goneDetail : (stale?.error ?? '');
  const renamedRepo = typeof stale?.suggestedRepo === 'string' ? stale.suggestedRepo : undefined;

  let candidates: ReattachCandidate[];
  if (Array.isArray(stale?.reattachCandidates)) {
    const historyPath = stale.renameLookup?.toPath;
    const hydrated = await pool(stale.reattachCandidates.slice(0, 5), RAW_CONCURRENCY, (compact) => hydrateCompact({
      skillId: opts.skillId,
      source: opts.source,
      localMd: opts.localMd,
      doFetch: opts.doFetch,
      compact,
      ...(renamedRepo ? { renamedRepo } : {}),
      historyPath,
    }));
    const qualifiedWithoutHistory = hydrated.filter(({ candidate, md }) => candidateAllowed({
      skillId: opts.skillId,
      source: opts.source,
      ...(renamedRepo ? { renamedRepo } : {}),
      localMd: opts.localMd,
      hit: { repo: candidate.repo, path: candidate.path, ref: candidate.ref, md, matchReason: candidate.matchReason },
      historyPath,
      historyOnlyAllowed: false,
    }));
    const historyOnlyAllowed = !qualifiedWithoutHistory.some((item) => item.candidate.sameOwner);
    candidates = keepVisibleCandidates(hydrated
      .filter(({ candidate, md }) => candidateAllowed({
        skillId: opts.skillId,
        source: opts.source,
        ...(renamedRepo ? { renamedRepo } : {}),
        localMd: opts.localMd,
        hit: { repo: candidate.repo, path: candidate.path, ref: candidate.ref, md, matchReason: candidate.matchReason },
        historyPath,
        historyOnlyAllowed,
      }))
      .map((item) => item.candidate))
      .sort(compareCandidates);
  } else {
    const discovered = await discoverHits(opts);
    candidates = keepVisibleCandidates(discovered.hits
      .map((hit) => buildCandidate({ skillId: opts.skillId, source: opts.source, ...(discovered.renamedRepo ? { renamedRepo: discovered.renamedRepo } : {}), localMd: opts.localMd, hit, historyPath: discovered.historyPath })))
      .sort(compareCandidates)
      .slice(0, 5);
  }

  const result: ReattachLookupResult = {
    skillId: opts.skillId,
    currentSource: { repo: opts.source.repo, path: opts.source.path, ref: opts.source.ref, sha: opts.source.sha },
    goneReason,
    goneDetail,
    candidates,
  };
  cacheSet(opts.folder, result, now);
  return result;
}

export function onlyThirdPartyCandidates(candidates: readonly ReattachCandidate[]): boolean {
  return candidates.length > 0 && candidates.every((item) => item.thirdParty || !item.sameOwner);
}

export function assertNoRawToken(headers: HeadersInit | undefined): boolean {
  if (!headers) return true;
  if (headers instanceof Headers) return !headers.has('authorization');
  if (Array.isArray(headers)) return !headers.some(([key]) => key.toLowerCase() === 'authorization');
  return !Object.keys(headers).some((key) => key.toLowerCase() === 'authorization');
}
