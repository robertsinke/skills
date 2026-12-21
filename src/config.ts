import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export interface Config {
  apiKey: string;
  enableHealthz: boolean;
  /** Escape hatch: serve with skills/ folders the catalog does not list. Default false: startup fails. */
  allowUncataloged: boolean;
  host: string;
  port: number;
  skillsDir: string;
  catalogFile: string;
  sessionTtlMs: number;
  sessionSweepMs: number;
  maxSessions: number;
  /** Directory for per-day skill usage counts. Default `/data/usage`. */
  usageDataDir: string;
  /** Optional. suggest_skills calls TypeSafe with this key. Never logged or returned. */
  typesafeApiKey?: string;
  /** Optional. Enables PR creation and authenticated GitHub reads. Never logged or returned. */
  githubToken?: string;
  githubRepo?: string;
  githubBase?: string;
}

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const posInt = (env: NodeJS.ProcessEnv, key: string, fallback: number): number => {
  const raw = env[key]?.trim();
  if (!raw) return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) throw new Error(`${key} must be a positive integer (got ${JSON.stringify(raw)})`);
  return n;
};

/** Read the environment. Throws with a message safe to print (never includes the key). */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const apiKey = (env.MCP_API_KEY ?? '').trim();
  if (!apiKey) throw new Error('MCP_API_KEY is not set or empty. Refusing to start.');
  return {
    apiKey,
    enableHealthz: env.ENABLE_HEALTHZ === 'true',
    allowUncataloged: env.ALLOW_UNCATALOGED === 'true',
    host: env.HOST?.trim() || '0.0.0.0',
    port: env.PORT?.trim() === '0' ? 0 : posInt(env, 'PORT', 8000),
    skillsDir: resolve(env.SKILLS_DIR?.trim() || join(ROOT, 'skills')),
    catalogFile: resolve(env.CATALOG_FILE?.trim() || join(ROOT, 'catalog.ts.yaml')),
    sessionTtlMs: posInt(env, 'SESSION_TTL_MS', 30 * 60_000),
    sessionSweepMs: posInt(env, 'SESSION_SWEEP_MS', 60_000),
    maxSessions: posInt(env, 'MAX_SESSIONS', 1000),
    usageDataDir: resolve(env.USAGE_DATA_DIR?.trim() || '/data/usage'),
    ...(env.TYPESAFE_API_KEY?.trim() ? { typesafeApiKey: env.TYPESAFE_API_KEY.trim() } : {}),
    ...(env.SKILLS_GITHUB_TOKEN?.trim() ? { githubToken: env.SKILLS_GITHUB_TOKEN.trim() } : {}),
    ...(env.SKILLS_GITHUB_REPO?.trim() ? { githubRepo: env.SKILLS_GITHUB_REPO.trim() } : {}),
    ...(env.SKILLS_GITHUB_BASE?.trim() ? { githubBase: env.SKILLS_GITHUB_BASE.trim() } : {}),
  };
}
