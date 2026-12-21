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
}

const CACHE_TTL_MS = 60 * 60 * 1000;
const CACHE_MAX = 200;
const DIFF_CHAR_CAP = 8000;
const DIFF_LINE_CAP = 120;
const SAME_REPO_SCAN = 25;
const RAW_CONCURRENCY = 6;
const SKILLS_SH_LIMIT = 10;
const REPO_RE = /^[A-Za-z0-9_-][A-Za-z0-9_.-]*\/(?!\.{1,2}$)[A-Za-z0-9_.-]+$/;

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
  return `fork/copy by ${ownerOf(candidateRepo)}, not the original author`;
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

export function confidenceFor(opts: { sameOwner: boolean; sameRepo: boolean; identical: boolean; score: number }): ReattachConfidence {
  if (!opts.sameOwner) {
    if (opts.identical || opts.score >= 0.35) return 'medium';
    return 'low';
  }
  if (opts.sameRepo && (opts.identical || opts.score >= 0.55)) return 'high';
  if (opts.identical || opts.score >= 0.70) return 'high';
  if (opts.score >= 0.40) return 'medium';
  return 'low';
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
  const confidence = confidenceFor({ sameOwner: scored.sameOwner, sameRepo: scored.sameRepo, identical: scored.identical, score: scored.score });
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
    matchReason: opts.hit.matchReason,
    sameRepo: scored.sameRepo,
    sameOwner: scored.sameOwner,
    thirdParty,
    ...(thirdParty ? { authorNote: thirdPartyNote(opts.hit.repo) } : {}),
    diffPreview: capped.text,
    diffTruncated: capped.truncated,
    identical: scored.identical,
  };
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
}): Promise<{ hits: RawHit[]; renamedRepo?: string }> {
  const stale = opts.report?.skills[opts.folder];
  const context = opts.context ?? createReattachSearchContext(opts.gh, opts.doFetch);
  const resolved = await context.resolveRepo(opts.source.repo);
  const liveRepo = resolved?.liveRepo ?? opts.source.repo;
  const renamedRepo = resolved && !sameText(liveRepo, opts.source.repo) ? liveRepo : (typeof stale?.suggestedRepo === 'string' ? stale.suggestedRepo : undefined);
  const ref = opts.source.ref === 'HEAD' ? (resolved?.defaultBranch ?? 'HEAD') : opts.source.ref;

  const hits: RawHit[] = [];
  const seen = new Set<string>();
  const remember = (hit: RawHit) => {
    const key = `${hit.repo.toLowerCase()}::${hit.path}`;
    if (seen.has(key)) return;
    seen.add(key);
    hits.push(hit);
  };

  let exactSameRepo = false;
  if (resolved) {
    try {
      const sha = await context.commitSha(liveRepo, ref);
      const tree = await context.tree(liveRepo, sha);
      if (!tree.truncated) {
        const dirs = findSkillDirs(tree.items, '');
        const wanted = new Set([opts.skillId.toLowerCase(), (opts.source.path.split('/').filter(Boolean).at(-1) ?? '').toLowerCase()].filter(Boolean));
        const exact = dirs.filter((dir) => dir !== opts.source.path && wanted.has((dir.split('/').filter(Boolean).at(-1) ?? dir).toLowerCase()));
        const matchReason = renamedRepo ? 'repo_renamed' : 'same_repo_moved';
        const fetched = await pool(exact.slice(0, 5), RAW_CONCURRENCY, async (dir) => {
          const md = await fetchRawSkillMd(opts.doFetch, liveRepo, sha, dir);
          return md ? { repo: liveRepo, path: dir, ref, md, matchReason } : undefined;
        });
        for (const hit of fetched) if (hit) { remember(hit); exactSameRepo = true; }

        if (!exactSameRepo) {
          const others = dirs.filter((dir) => dir !== opts.source.path).slice(0, SAME_REPO_SCAN);
          const scanned = await pool(others, RAW_CONCURRENCY, async (dir) => {
            const md = await fetchRawSkillMd(opts.doFetch, liveRepo, sha, dir);
            if (!md) return undefined;
            const scored = scoreReattachCandidate({
              skillId: opts.skillId,
              sourceRepo: opts.source.repo,
              ...(renamedRepo ? { renamedRepo } : {}),
              localMd: opts.localMd,
              candidateRepo: liveRepo,
              candidatePath: dir,
              candidateMd: md,
            });
            if (scored.identical || scored.score >= 0.45) {
              return { repo: liveRepo, path: dir, ref, md, matchReason: 'same_repo_renamed' } satisfies RawHit;
            }
            return undefined;
          });
          for (const hit of scanned) if (hit) remember(hit);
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
      for (const hit of fetched) if (hit) remember(hit);
    }
  } catch { /* skills.sh is best effort */ }

  return { hits, ...(renamedRepo ? { renamedRepo } : {}) };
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
}): Promise<CompactReattachCandidate[]> {
  const { hits, renamedRepo } = await discoverHits(opts);
  return hits
    .map((hit) => buildCandidate({ skillId: opts.skillId, source: opts.source, ...(renamedRepo ? { renamedRepo } : {}), localMd: opts.localMd, hit }))
    .sort(compareCandidates)
    .slice(0, 5)
    .map(compactCandidate);
}

async function hydrateCompact(opts: {
  skillId: string;
  source: Source;
  localMd: string;
  doFetch: typeof fetch;
  compact: CompactReattachCandidate;
  renamedRepo?: string;
}): Promise<ReattachCandidate> {
  const md = await fetchRawSkillMd(opts.doFetch, opts.compact.repo, opts.compact.ref || 'HEAD', opts.compact.path) ?? '';
  if (md) {
    return buildCandidate({
      skillId: opts.skillId,
      source: opts.source,
      ...(opts.renamedRepo ? { renamedRepo: opts.renamedRepo } : {}),
      localMd: opts.localMd,
      hit: { repo: opts.compact.repo, path: opts.compact.path, ref: opts.compact.ref, md, matchReason: opts.compact.matchReason },
    });
  }
  return {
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
    const hydrated = await pool(stale.reattachCandidates.slice(0, 5), RAW_CONCURRENCY, (compact) => hydrateCompact({
      skillId: opts.skillId,
      source: opts.source,
      localMd: opts.localMd,
      doFetch: opts.doFetch,
      compact,
      ...(renamedRepo ? { renamedRepo } : {}),
    }));
    candidates = hydrated.sort(compareCandidates);
  } else {
    const discovered = await discoverHits(opts);
    candidates = discovered.hits
      .map((hit) => buildCandidate({ skillId: opts.skillId, source: opts.source, ...(discovered.renamedRepo ? { renamedRepo: discovered.renamedRepo } : {}), localMd: opts.localMd, hit }))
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
