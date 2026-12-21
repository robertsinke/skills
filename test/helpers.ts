import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { startApp, type App } from '../src/app.js';
import type { Config } from '../src/config.js';
import { SKILLS_EXT } from '../src/surface.js';

export const KEY = 'test-key-not-a-secret';
export const FIXTURE_SKILLS = resolve('test/fixtures/skills');
export const FIXTURE_CATALOG = resolve('test/fixtures/catalog.yaml');
/** The real library, read-only. Tests that need it skip when it is not on this machine. */
export const REAL_REPO = process.env.SKILLS_REPO ?? resolve('.');
export const REAL_SKILLS = process.env.SKILLS_DIR ?? `${REAL_REPO}/skills`;
export const REAL_CATALOG = resolve('catalog.ts.yaml');

export const cfg = (over: Partial<Config> = {}): Config => ({
  apiKey: KEY, enableHealthz: false, allowUncataloged: true, host: '127.0.0.1', port: 0, skillsDir: FIXTURE_SKILLS, catalogFile: FIXTURE_CATALOG,
  sessionTtlMs: 60_000, sessionSweepMs: 60_000, maxSessions: 100,
  usageDataDir: over.usageDataDir ?? mkdtempSync(join(tmpdir(), 'skills-usage-')),
  ...over,
});

export const startFixtureApp = (over: Partial<Config> = {}, opts?: { now?: () => number; fetch?: typeof fetch; typesafeFetch?: typeof fetch }): Promise<App> => startApp(cfg(over), () => {}, opts);

export type Era = '2025-11-25' | '2026-07-28';
export const ERAS: Era[] = ['2025-11-25', '2026-07-28'];

export async function connect(app: App, o: { ext: boolean; era: Era; fetch?: typeof fetch }): Promise<Client> {
  const client = new Client({ name: 't', version: '0' }, {
    capabilities: o.ext ? ({ extensions: { [SKILLS_EXT]: {} } } as never) : {},
    ...(o.era === '2026-07-28' ? { versionNegotiation: { mode: { pin: '2026-07-28' } } } : {}),
  } as never);
  await client.connect(new StreamableHTTPClientTransport(new URL(app.url), {
    requestInit: { headers: { authorization: `Bearer ${KEY}` } },
    ...(o.fetch ? { fetch: o.fetch } : {}),
  } as never));
  return client;
}

export interface RawResult { status: number; headers: Headers; body: any; text: string }

/** Plain HTTP POST/GET/DELETE with the bearer key. SSE bodies are reduced to their last `data:` JSON. */
export async function raw(app: App, o: { method?: string; body?: unknown; headers?: Record<string, string>; auth?: boolean; path?: string } = {}): Promise<RawResult> {
  const res = await fetch(app.url.replace(/\/mcp$/, o.path ?? '/mcp'), {
    method: o.method ?? 'POST',
    headers: {
      accept: 'application/json, text/event-stream',
      ...(o.body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(o.auth === false ? {} : { authorization: `Bearer ${KEY}` }),
      ...o.headers,
    },
    ...(o.body !== undefined ? { body: JSON.stringify(o.body) } : {}),
  });
  const text = await res.text();
  let payload = text;
  for (const line of text.split('\n')) if (line.startsWith('data:')) payload = line.slice(5).trim();
  let body: any;
  try { body = JSON.parse(payload); } catch { body = undefined; }
  return { status: res.status, headers: res.headers, body, text };
}

export const initializeBody = (caps: Record<string, unknown> = {}, id = 1) => ({
  jsonrpc: '2.0', id, method: 'initialize',
  params: { protocolVersion: '2025-11-25', capabilities: caps, clientInfo: { name: 'raw', version: '0' } },
});

export async function legacyInit(app: App, caps: Record<string, unknown> = {}): Promise<string> {
  const r = await raw(app, { body: initializeBody(caps) });
  if (r.status !== 200) throw new Error(`initialize failed: ${r.status} ${r.text}`);
  return r.headers.get('mcp-session-id') as string;
}

export const rpc = (id: number, method: string, params: unknown = {}) => ({ jsonrpc: '2.0', id, method, params });
export const extCaps = { extensions: { [SKILLS_EXT]: {} } };
