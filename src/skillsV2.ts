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

export function statusFor(source: Source | undefined, entry: StalenessEntry | undefined): SkillStatus {
  if (!source) return 'local_only';
  if (entry?.error) return 'source_gone';
  if (entry?.stale === true) return 'update_available';
  return 'up_to_date';
}

function asSource(value: unknown): Source | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const s = value as Record<string, unknown>;
  if (typeof s.repo !== 'string' || typeof s.path !== 'string' || typeof s.ref !== 'string' || typeof s.sha !== 'string' || typeof s.importedAt !== 'string') return undefined;
  return { repo: s.repo, path: s.path, ref: s.ref, sha: s.sha, importedAt: s.importedAt };
}

function stalenessView(entry: StalenessEntry | undefined): SkillV2Staleness | null {
  if (!entry) return null;
  const view: SkillV2Staleness = {};
  if (entry.upstreamSha !== undefined) view.upstreamSha = entry.upstreamSha;
  if (entry.lastChangedAt !== undefined) view.lastChangedAt = entry.lastChangedAt;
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

export function buildSkillsV2(opts: {
  catalog: Catalog;
  descriptions: Map<string, string>;
  sources: Record<string, unknown>;
  report: StalenessReport | null;
  usage: UsageReport;
  now?: Date;
}): SkillsV2Response {
  const now = opts.now ?? new Date();
  const counts = { update_available: 0, source_gone: 0, up_to_date: 0, local_only: 0, total: 0 };
  const skills: SkillV2[] = [];
  for (const entry of opts.catalog.served) {
    const source = asSource(opts.sources[entry.folder]);
    const stale = opts.report?.skills[entry.folder];
    const status = statusFor(source, stale);
    counts[status]++;
    counts.total++;
    const pinnedAt = stale?.pinnedAt;
    const behindFrom = (typeof pinnedAt === 'string' && pinnedAt) ? pinnedAt : source?.importedAt;
    const days = (status === 'update_available' || status === 'source_gone') && behindFrom ? daysBehind(behindFrom, now) : null;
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
      behind: typeof stale?.behind === 'number' ? stale.behind : null,
      source: source ? { ...source, ...(pinnedAt !== undefined ? { pinnedAt } : {}) } : null,
      staleness: source ? stalenessView(stale) : null,
      loads30d,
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
