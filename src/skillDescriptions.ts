import { parseFrontmatter } from './frontmatter.js';
import type { SkillsShResult } from './skillssh.js';

const GITHUB_SOURCE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const SKILL_ID = /^[A-Za-z0-9_.-]+$/;
const HIT_TTL_MS = 24 * 60 * 60 * 1000;
const MISS_TTL_MS = 60 * 60 * 1000;
const MAX_CACHE = 2000;
const MAX_BYTES = 64 * 1024;
const MAX_DESC = 280;
const CONCURRENCY = 6;
const OVERALL_MS = 2500;
const PER_REQUEST_MS = 2000;
const MAX_PREFETCH = 20;

interface CacheEntry {
  description: string | undefined;
  expiresAt: number;
}

const cache = new Map<string, CacheEntry>();

export interface PrefetchOptions {
  now?: () => number;
  overallMs?: number;
  perRequestMs?: number;
  concurrency?: number;
  maxPrefetch?: number;
  maxCache?: number;
}

export function resetSkillDescriptionCache(): void {
  cache.clear();
}

export function skillDescriptionCacheSize(): number {
  return cache.size;
}

/** Plain text: drop control chars, collapse whitespace, cap at 280 chars with an ellipsis. */
export function sanitizeDescription(raw: string): string {
  const text = raw.replace(/[\u0000-\u001F\u007F-\u009F]/g, ' ').replace(/\s+/g, ' ').trim();
  if (text.length <= MAX_DESC) return text;
  return `${text.slice(0, MAX_DESC - 1).trimEnd()}…`;
}

function cacheKey(source: string, skillId: string): string {
  return `${source}/${skillId}`;
}

function cacheGet(key: string, now: number): CacheEntry | undefined {
  const entry = cache.get(key);
  if (!entry) return undefined;
  if (entry.expiresAt <= now) {
    cache.delete(key);
    return undefined;
  }
  cache.delete(key);
  cache.set(key, entry);
  return entry;
}

function cacheSet(key: string, description: string | undefined, now: number, maxCache: number): void {
  if (cache.has(key)) cache.delete(key);
  cache.set(key, { description, expiresAt: now + (description ? HIT_TTL_MS : MISS_TTL_MS) });
  while (cache.size > maxCache) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}

function candidatePaths(skillId: string): { path: string; root: boolean }[] {
  return [
    { path: `skills/${skillId}/SKILL.md`, root: false },
    { path: `${skillId}/SKILL.md`, root: false },
    { path: `.claude/skills/${skillId}/SKILL.md`, root: false },
    { path: 'SKILL.md', root: true },
  ];
}

function rawUrl(source: string, path: string): string {
  const [owner, repo] = source.split('/');
  const encoded = path.split('/').map(encodeURIComponent).join('/');
  return `https://raw.githubusercontent.com/${owner}/${repo}/HEAD/${encoded}`;
}

async function readCapped(res: Response, max: number): Promise<string> {
  if (!res.body) {
    const buf = new Uint8Array(await res.arrayBuffer());
    return new TextDecoder().decode(buf.byteLength > max ? buf.subarray(0, max) : buf);
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (size < max) {
      const { done, value } = await reader.read();
      if (done) break;
      const room = max - size;
      const take = value.byteLength > room ? value.subarray(0, room) : value;
      chunks.push(take);
      size += take.byteLength;
      if (value.byteLength > room) break;
    }
  } finally {
    try { await reader.cancel(); } catch { /* already closed */ }
  }
  const out = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(out);
}

function remainingMs(deadline: number, now: () => number): number {
  return Math.max(0, deadline - now());
}

async function fetchSkillMd(
  doFetch: typeof fetch,
  url: string,
  timeoutMs: number,
  overall: AbortSignal,
): Promise<string | undefined> {
  if (timeoutMs <= 0 || overall.aborted) return undefined;
  const timeout = AbortSignal.timeout(timeoutMs);
  const signal = AbortSignal.any([overall, timeout]);
  let res: Response;
  try {
    res = await doFetch(url, {
      headers: { accept: 'text/plain' },
      signal,
    });
  } catch {
    return undefined;
  }
  if (res.status !== 200) return undefined;
  try {
    return await readCapped(res, MAX_BYTES);
  } catch {
    return undefined;
  }
}

function descriptionFromMarkdown(text: string, skillId: string, root: boolean): string | undefined {
  const fm = parseFrontmatter(text);
  if (root && fm.name !== skillId) return undefined;
  if (typeof fm.description !== 'string') return undefined;
  const clean = sanitizeDescription(fm.description);
  return clean || undefined;
}

async function resolveOne(
  source: string,
  skillId: string,
  doFetch: typeof fetch,
  deadline: number,
  now: () => number,
  perRequestMs: number,
  overall: AbortSignal,
): Promise<{ description: string | undefined; definitive: boolean }> {
  for (const candidate of candidatePaths(skillId)) {
    if (overall.aborted || remainingMs(deadline, now) <= 0) return { description: undefined, definitive: false };
    const timeoutMs = Math.min(perRequestMs, remainingMs(deadline, now));
    const text = await fetchSkillMd(doFetch, rawUrl(source, candidate.path), timeoutMs, overall);
    if (text === undefined) {
      if (overall.aborted || remainingMs(deadline, now) <= 0) return { description: undefined, definitive: false };
      continue;
    }
    const description = descriptionFromMarkdown(text, skillId, candidate.root);
    if (candidate.root && description === undefined) {
      const fm = parseFrontmatter(text);
      if (fm.name !== skillId) continue;
    }
    return { description, definitive: true };
  }
  return { description: undefined, definitive: !overall.aborted && remainingMs(deadline, now) > 0 };
}

async function pool<T>(items: readonly T[], size: number, overall: AbortSignal, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => {
    while (next < items.length && !overall.aborted) {
      const i = next++;
      await fn(items[i]!);
    }
  }));
}

/**
 * Attach descriptions to GitHub-source skills.sh hits by reading SKILL.md from raw.githubusercontent.com.
 * Unresolved rows stay unchanged so the UI can still lazy-fill on preview.
 */
export async function prefetchSkillDescriptions(
  results: SkillsShResult[],
  doFetch: typeof fetch,
  opts: PrefetchOptions = {},
): Promise<SkillsShResult[]> {
  const now = opts.now ?? Date.now;
  const overallMs = opts.overallMs ?? OVERALL_MS;
  const perRequestMs = opts.perRequestMs ?? PER_REQUEST_MS;
  const concurrency = Math.max(1, Math.min(CONCURRENCY, opts.concurrency ?? CONCURRENCY));
  const maxPrefetch = Math.min(MAX_PREFETCH, opts.maxPrefetch ?? MAX_PREFETCH);
  const maxCache = opts.maxCache ?? MAX_CACHE;
  const started = now();
  const deadline = started + overallMs;
  const overall = AbortSignal.timeout(overallMs);

  const targets: { index: number; source: string; skillId: string }[] = [];
  for (let i = 0; i < results.length && targets.length < maxPrefetch; i++) {
    const row = results[i]!;
    if (!row.github || !GITHUB_SOURCE.test(row.source) || !SKILL_ID.test(row.skillId)) continue;
    targets.push({ index: i, source: row.source, skillId: row.skillId });
  }

  const out = results.map((row) => ({ ...row }));

  await pool(targets, concurrency, overall, async (target) => {
    const key = cacheKey(target.source, target.skillId);
    const cached = cacheGet(key, now());
    if (cached) {
      if (cached.description) out[target.index] = { ...out[target.index]!, description: cached.description };
      return;
    }
    if (overall.aborted || remainingMs(deadline, now) <= 0) return;
    const resolved = await resolveOne(target.source, target.skillId, doFetch, deadline, now, perRequestMs, overall);
    if (resolved.definitive) cacheSet(key, resolved.description, now(), maxCache);
    if (resolved.description) out[target.index] = { ...out[target.index]!, description: resolved.description };
  });

  return out;
}
