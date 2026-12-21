import type { Catalog } from './catalog.js';
import type { Source } from './manage.js';
import type { StalenessEntry, StalenessReport } from './staleness.js';
import type { UsageReport } from './usage.js';

export type SkillStatus = 'update_available' | 'source_gone' | 'up_to_date' | 'local_only';

export interface SkillV2Source {
  repo: string;
  path: string;
  ref: string;
  sha: string;
  importedAt: string;
  pinnedAt?: string | null;
  autoReattachedAt?: string;
  autoReattachedReason?: string;
}

export interface SkillV2Staleness {
  upstreamSha?: string;
  lastChangedAt?: string | null;
  error?: string;
  summary?: string;
  filesChanged?: number;
  additions?: number;
  deletions?: number;
  commits?: StalenessEntry['commits'];
  skillMdDiff?: string;
  diffTruncated?: boolean;
  /** Diff stats were computed for an older pin and are not shown. */
  diffPending?: boolean;
  goneReason?: StalenessEntry['goneReason'];
  goneDetail?: string;
  suggestedPath?: string;
  suggestedRepo?: string;
  reattachCandidates?: StalenessEntry['reattachCandidates'];
  candidatesCheckedAt?: string;
}

export interface SkillV2 {
  id: string;
  name: string;
  description: string;
  category: string;
  tags: string[];
  folder: string;
  status: SkillStatus;
  daysBehind: number | null;
  behind: number | null;
  source: SkillV2Source | null;
  staleness: SkillV2Staleness | null;
  loads30d: number;
  pendingPrs: number[];
}

export interface SkillsV2Response {
  generatedAt: string | null;
  stalenessAvailable: boolean;
  categories: string[];
  usage: { days: number; totalLoads: number; hasData: boolean };
  counts: { update_available: number; source_gone: number; up_to_date: number; local_only: number; total: number };
  skills: SkillV2[];
}

const DAY_MS = 86_400_000;

export function daysBehind(from: string, now: Date): number {
  const start = Date.parse(from);
  if (!Number.isFinite(start)) return 0;
  return Math.max(0, Math.floor((now.getTime() - start) / DAY_MS));
}

/** Full shas, or a shared prefix of at least 7 characters (the label the UI shows). */
export function sameCommit(a: string | undefined, b: string | undefined): boolean {
  if (!a || !b) return false;
  const left = a.trim().toLowerCase();
  const right = b.trim().toLowerCase();
  if (!left || !right) return false;
  if (left === right) return true;
  const n = Math.min(left.length, right.length);
  return n >= 7 && left.slice(0, n) === right.slice(0, n);
}

function pinTrusted(source: Source, entry: StalenessEntry | undefined): boolean {
  return !!entry && sameCommit(entry.pinnedSha, source.sha);
}

export function statusFor(source: Source | undefined, entry: StalenessEntry | undefined): SkillStatus {
  if (!source) return 'local_only';
  if (!entry) return 'up_to_date';
  const trusted = pinTrusted(source, entry);
  if (trusted && entry.error) return 'source_gone';
  if (entry.upstreamSha && sameCommit(source.sha, entry.upstreamSha)) return 'up_to_date';
  if (!trusted) return entry.upstreamSha ? 'update_available' : 'up_to_date';
  if (entry.stale === true) return 'update_available';
  return 'up_to_date';
}

function asSource(value: unknown): Source | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const s = value as Record<string, unknown>;
  if (typeof s.repo !== 'string' || typeof s.path !== 'string' || typeof s.ref !== 'string' || typeof s.sha !== 'string' || typeof s.importedAt !== 'string') return undefined;
  return {
    repo: s.repo,
    path: s.path,
    ref: s.ref,
    sha: s.sha,
    importedAt: s.importedAt,
    ...(typeof s.autoReattachedAt === 'string' ? { autoReattachedAt: s.autoReattachedAt } : {}),
    ...(typeof s.autoReattachedReason === 'string' ? { autoReattachedReason: s.autoReattachedReason } : {}),
  };
}

type DiffMode = 'full' | 'pending' | 'current';

function stalenessView(entry: StalenessEntry | undefined, mode: DiffMode): SkillV2Staleness | null {
  if (!entry) return null;
  const view: SkillV2Staleness = {};
  if (entry.upstreamSha !== undefined) view.upstreamSha = entry.upstreamSha;
  if (entry.lastChangedAt !== undefined) view.lastChangedAt = entry.lastChangedAt;
  if (mode === 'pending') {
    view.diffPending = true;
    return view;
  }
  if (mode === 'current') return view;
  if (entry.error !== undefined) view.error = entry.error;
  if (entry.summary !== undefined) view.summary = entry.summary;
  if (entry.filesChanged !== undefined) view.filesChanged = entry.filesChanged;
  if (entry.additions !== undefined) view.additions = entry.additions;
  if (entry.deletions !== undefined) view.deletions = entry.deletions;
  if (entry.commits !== undefined) view.commits = entry.commits;
  if (entry.skillMdDiff !== undefined) view.skillMdDiff = entry.skillMdDiff;
  if (entry.diffTruncated !== undefined) view.diffTruncated = entry.diffTruncated;
  if (entry.goneReason !== undefined) view.goneReason = entry.goneReason;
  if (entry.goneDetail !== undefined) view.goneDetail = entry.goneDetail;
  if (entry.suggestedPath !== undefined) view.suggestedPath = entry.suggestedPath;
  if (entry.suggestedRepo !== undefined) view.suggestedRepo = entry.suggestedRepo;
  if (entry.reattachCandidates !== undefined) view.reattachCandidates = entry.reattachCandidates;
  if (entry.candidatesCheckedAt !== undefined) view.candidatesCheckedAt = entry.candidatesCheckedAt;
  return view;
}

function diffMode(source: Source | undefined, entry: StalenessEntry | undefined, status: SkillStatus): DiffMode {
  if (!source || !entry) return 'full';
  if (!pinTrusted(source, entry)) return status === 'update_available' ? 'pending' : 'current';
  if (status === 'up_to_date' && entry.upstreamSha && sameCommit(source.sha, entry.upstreamSha)) return 'current';
  return 'full';
}

export function buildSkillsV2(opts: {
  catalog: Catalog;
  descriptions: Map<string, string>;
  sources: Record<string, unknown>;
  report: StalenessReport | null;
  usage: UsageReport;
  now?: Date;
  pendingPrs?: ReadonlyMap<string, readonly number[]>;
}): SkillsV2Response {
  const now = opts.now ?? new Date();
  const counts = { update_available: 0, source_gone: 0, up_to_date: 0, local_only: 0, total: 0 };
  const skills: SkillV2[] = [];
  for (const entry of opts.catalog.served) {
    const source = asSource(opts.sources[entry.folder]);
    const stale = opts.report?.skills[entry.folder];
    const status = statusFor(source, stale);
    const trusted = source && stale ? pinTrusted(source, stale) : false;
    const mode = diffMode(source, stale, status);
    counts[status]++;
    counts.total++;
    const pinnedAt = trusted ? stale?.pinnedAt : undefined;
    const behindFrom = (typeof pinnedAt === 'string' && pinnedAt) ? pinnedAt : source?.importedAt;
    const days = trusted && (status === 'update_available' || status === 'source_gone') && behindFrom ? daysBehind(behindFrom, now) : null;
    const loads30d = opts.usage.skills[entry.name]?.loads ?? 0;
    skills.push({
      id: entry.name,
      name: entry.name,
      description: opts.descriptions.get(entry.name) ?? entry.description ?? '',
      category: entry.category,
      tags: [...entry.tags],
      folder: entry.folder,
      status,
      daysBehind: days,
      behind: trusted && typeof stale?.behind === 'number' ? stale.behind : null,
      source: source ? { ...source, ...(pinnedAt !== undefined ? { pinnedAt } : {}) } : null,
      staleness: source ? stalenessView(stale, mode) : null,
      loads30d,
      pendingPrs: [...(opts.pendingPrs?.get(entry.folder) ?? opts.pendingPrs?.get(entry.name) ?? [])],
    });
  }
  return {
    generatedAt: opts.report?.generatedAt ?? null,
    stalenessAvailable: opts.report !== null,
    categories: [...opts.catalog.categories],
    usage: {
      days: opts.usage.days,
      totalLoads: opts.usage.totals.loads,
      hasData: opts.usage.totals.loads + opts.usage.totals.files > 0,
    },
    counts,
    skills,
  };
}
