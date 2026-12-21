import { AsyncLocalStorage } from 'node:async_hooks';
import { mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { SKILL_FILE } from './catalog.js';

export type UsageKind = 'load' | 'file';

export interface UsageSkillRow {
  loads: number;
  files: number;
  total: number;
  lastSeen: string | null;
  byClient: Record<string, number>;
}

export interface UsageReport {
  days: number;
  since: string;
  until: string;
  totals: { loads: number; files: number };
  skills: Record<string, UsageSkillRow>;
  daily: Array<{ date: string; loads: number; files: number }>;
  clients: Record<string, { loads: number; files: number }>;
}

interface DayBucket {
  loads: Map<string, Map<string, number>>;
  files: Map<string, Map<string, number>>;
}

const DAY_FILE = /^(\d{4}-\d{2}-\d{2})\.json$/;
const CLIENT_MAX = 64;
const FLUSH_MS = 60_000;
const usageClient = new AsyncLocalStorage<string>();

/** Client name for the current MCP request, if the router set one. */
export const currentUsageClient = (): string | undefined => usageClient.getStore();

export const runWithUsageClient = <T>(client: string, fn: () => T): T => usageClient.run(normalizeClientName(client), fn);

/** Pull clientInfo.name from a 2025 initialize body or a 2026 `_meta` envelope. */
export function clientNameFromRpc(body: unknown): string {
  const msg = (Array.isArray(body) ? body[0] : body) as { params?: { clientInfo?: { name?: unknown }; _meta?: Record<string, unknown> } } | undefined;
  const fromInit = msg?.params?.clientInfo?.name;
  if (typeof fromInit === 'string') return normalizeClientName(fromInit);
  const meta = msg?.params?._meta?.['io.modelcontextprotocol/clientInfo'];
  const fromMeta = meta !== null && typeof meta === 'object' ? (meta as { name?: unknown }).name : undefined;
  return normalizeClientName(fromMeta);
}

/** Extension `files.read` path is `category/served-name[/relative]`. */
export function usageFromSkillPath(path: string): { skillId: string; kind: UsageKind } | undefined {
  const [, name, ...rest] = path.split('/');
  if (!name) return undefined;
  const rel = rest.join('/');
  return { skillId: name, kind: rel === '' || rel === SKILL_FILE ? 'load' : 'file' };
}

export const utcDay = (now: Date = new Date()): string => now.toISOString().slice(0, 10);

export function addUtcDays(day: string, delta: number): string {
  const d = new Date(`${day}T00:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + delta);
  return d.toISOString().slice(0, 10);
}

/** Trim, lowercase, replace unsafe runs with '-', cap length. Empty becomes "unknown". */
export function normalizeClientName(raw: unknown): string {
  if (typeof raw !== 'string') return 'unknown';
  const collapsed = raw.trim().toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, CLIENT_MAX);
  return collapsed || 'unknown';
}

/** Default 30. Non-numeric values stay 30. Finite numbers are truncated and clamped to 1..365. */
export function parseUsageDays(raw: string | null): number {
  if (raw === null || raw.trim() === '') return 30;
  const n = Number(raw);
  if (!Number.isFinite(n)) return 30;
  return Math.min(365, Math.max(1, Math.trunc(n)));
}

const emptyBucket = (): DayBucket => ({ loads: new Map(), files: new Map() });

const bump = (bySkill: Map<string, Map<string, number>>, skillId: string, client: string): void => {
  let byClient = bySkill.get(skillId);
  if (!byClient) {
    byClient = new Map();
    bySkill.set(skillId, byClient);
  }
  byClient.set(client, (byClient.get(client) ?? 0) + 1);
};

const sortedKeys = (keys: Iterable<string>): string[] => [...keys].sort();

const sortedRecord = <T>(entries: Iterable<[string, T]>): Record<string, T> => {
  const out: Record<string, T> = {};
  for (const [key, value] of [...entries].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))) out[key] = value;
  return out;
};

/**
 * In-memory skill usage counts, flushed best-effort to per-day JSON files.
 * Counting never throws to callers. Persistence failures log one warning.
 */
export class UsageTracker {
  readonly #dir: string;
  readonly #log: (msg: string) => void;
  readonly #now: () => Date;
  readonly #days = new Map<string, DayBucket>();
  #timer: NodeJS.Timeout | undefined;
  #warned = false;
  #persist = true;
  #dirty = false;
  #closed = false;
  #flushing: Promise<void> = Promise.resolve();

  private constructor(dir: string, log: (msg: string) => void, now: () => Date) {
    this.#dir = dir;
    this.#log = log;
    this.#now = now;
  }

  static async open(dir: string, log: (msg: string) => void = () => {}, now: () => Date = () => new Date()): Promise<UsageTracker> {
    const tracker = new UsageTracker(dir, log, now);
    await tracker.#prepare();
    tracker.#timer = setInterval(() => { void tracker.flush(); }, FLUSH_MS);
    tracker.#timer.unref();
    return tracker;
  }

  /** Record one successful load or file read. Never throws. */
  record(skillId: string, kind: UsageKind, client: string): void {
    try {
      if (!skillId || this.#closed) return;
      const date = utcDay(this.#now());
      let bucket = this.#days.get(date);
      if (!bucket) {
        bucket = emptyBucket();
        this.#days.set(date, bucket);
      }
      bump(kind === 'load' ? bucket.loads : bucket.files, skillId, normalizeClientName(client));
      this.#dirty = true;
    } catch {
      /* counting must never fail a tool call */
    }
  }

  report(days: number): UsageReport {
    const until = utcDay(this.#now());
    const since = addUtcDays(until, 1 - days);
    const totals = { loads: 0, files: 0 };
    const skillAcc = new Map<string, { loads: number; files: number; lastSeen: string | null; byClient: Map<string, number> }>();
    const clientAcc = new Map<string, { loads: number; files: number }>();
    const daily: UsageReport['daily'] = [];

    for (let date = since; date <= until; date = addUtcDays(date, 1)) {
      const bucket = this.#days.get(date);
      let loads = 0;
      let files = 0;
      if (bucket) {
        loads = sumKind(bucket.loads);
        files = sumKind(bucket.files);
        addKind(skillAcc, clientAcc, bucket.loads, 'loads', date);
        addKind(skillAcc, clientAcc, bucket.files, 'files', date);
      }
      totals.loads += loads;
      totals.files += files;
      daily.push({ date, loads, files });
    }

    const skills: Record<string, UsageSkillRow> = {};
    for (const id of sortedKeys(skillAcc.keys())) {
      const row = skillAcc.get(id)!;
      skills[id] = {
        loads: row.loads,
        files: row.files,
        total: row.loads + row.files,
        lastSeen: row.lastSeen,
        byClient: sortedRecord(row.byClient),
      };
    }

    const clients: UsageReport['clients'] = {};
    for (const name of sortedKeys(clientAcc.keys())) clients[name] = clientAcc.get(name)!;

    return { days, since, until, totals, skills, daily, clients };
  }

  async flush(): Promise<void> {
    this.#flushing = this.#flushing.then(() => this.#flushNow(), () => this.#flushNow());
    await this.#flushing;
  }

  async close(): Promise<void> {
    this.#closed = true;
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = undefined;
    await this.flush();
  }

  async #prepare(): Promise<void> {
    try {
      await mkdir(this.#dir, { recursive: true });
      await this.#load();
    } catch (exc) {
      this.#disable(exc);
    }
  }

  async #load(): Promise<void> {
    let names: string[] = [];
    try {
      names = await readdir(this.#dir);
    } catch (exc) {
      this.#disable(exc);
      return;
    }
    for (const name of names) {
      const match = DAY_FILE.exec(name);
      if (!match) continue;
      const date = match[1]!;
      try {
        const parsed: unknown = JSON.parse(await readFile(join(this.#dir, name), 'utf8'));
        const bucket = parseDayFile(parsed, date);
        if (bucket) this.#merge(date, bucket);
      } catch {
        /* skip a corrupt day file and keep serving */
      }
    }
  }

  #merge(date: string, incoming: DayBucket): void {
    let bucket = this.#days.get(date);
    if (!bucket) {
      this.#days.set(date, incoming);
      return;
    }
    mergeKind(bucket.loads, incoming.loads);
    mergeKind(bucket.files, incoming.files);
  }

  async #flushNow(): Promise<void> {
    if (!this.#persist || !this.#dirty) return;
    try {
      await mkdir(this.#dir, { recursive: true });
      for (const date of this.#days.keys()) {
        const bucket = this.#days.get(date)!;
        const body = serializeDay(date, bucket);
        const dest = join(this.#dir, `${date}.json`);
        const tmp = `${dest}.${process.pid}.tmp`;
        await writeFile(tmp, body);
        await rename(tmp, dest);
      }
      this.#dirty = false;
    } catch (exc) {
      this.#disable(exc);
    }
  }

  #disable(exc: unknown): void {
    this.#persist = false;
    if (this.#warned) return;
    this.#warned = true;
    const detail = exc instanceof Error ? exc.message : String(exc);
    this.#log(`WARN: usage data dir unavailable (${this.#dir}): ${detail}`);
  }
}

function sumKind(bySkill: Map<string, Map<string, number>>): number {
  let n = 0;
  for (const byClient of bySkill.values()) for (const count of byClient.values()) n += count;
  return n;
}

function addKind(
  skills: Map<string, { loads: number; files: number; lastSeen: string | null; byClient: Map<string, number> }>,
  clients: Map<string, { loads: number; files: number }>,
  bySkill: Map<string, Map<string, number>>,
  field: 'loads' | 'files',
  date: string,
): void {
  for (const [skillId, byClient] of bySkill) {
    let row = skills.get(skillId);
    if (!row) {
      row = { loads: 0, files: 0, lastSeen: null, byClient: new Map() };
      skills.set(skillId, row);
    }
    for (const [client, count] of byClient) {
      row[field] += count;
      row.byClient.set(client, (row.byClient.get(client) ?? 0) + count);
      if (!row.lastSeen || date > row.lastSeen) row.lastSeen = date;
      let clientRow = clients.get(client);
      if (!clientRow) {
        clientRow = { loads: 0, files: 0 };
        clients.set(client, clientRow);
      }
      clientRow[field] += count;
    }
  }
}

function mergeKind(into: Map<string, Map<string, number>>, from: Map<string, Map<string, number>>): void {
  for (const [skillId, byClient] of from) {
    for (const [client, count] of byClient) {
      let dest = into.get(skillId);
      if (!dest) {
        dest = new Map();
        into.set(skillId, dest);
      }
      dest.set(client, (dest.get(client) ?? 0) + count);
    }
  }
}

function serializeDay(date: string, bucket: DayBucket): string {
  const skills: Record<string, { loads: Record<string, number>; files: Record<string, number> }> = {};
  const ids = new Set([...bucket.loads.keys(), ...bucket.files.keys()]);
  for (const id of sortedKeys(ids)) {
    skills[id] = {
      loads: sortedRecord(bucket.loads.get(id) ?? []),
      files: sortedRecord(bucket.files.get(id) ?? []),
    };
  }
  return `${JSON.stringify({ date, skills })}\n`;
}

function parseDayFile(value: unknown, expectedDate: string): DayBucket | undefined {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const rec = value as { date?: unknown; skills?: unknown };
  if (rec.date !== expectedDate || rec.skills === null || typeof rec.skills !== 'object' || Array.isArray(rec.skills)) return undefined;
  const bucket = emptyBucket();
  for (const [skillId, raw] of Object.entries(rec.skills as Record<string, unknown>)) {
    if (!skillId || raw === null || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const row = raw as { loads?: unknown; files?: unknown };
    readCounts(bucket.loads, skillId, row.loads);
    readCounts(bucket.files, skillId, row.files);
  }
  return bucket;
}

function readCounts(into: Map<string, Map<string, number>>, skillId: string, raw: unknown): void {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return;
  const byClient = new Map<string, number>();
  for (const [client, count] of Object.entries(raw as Record<string, unknown>)) {
    if (!Number.isInteger(count) || (count as number) <= 0) continue;
    byClient.set(normalizeClientName(client), (byClient.get(normalizeClientName(client)) ?? 0) + (count as number));
  }
  if (byClient.size > 0) into.set(skillId, byClient);
}
