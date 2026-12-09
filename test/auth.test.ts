import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { spawnSync } from 'node:child_process';
import type { App } from '../src/app.js';
import { isAuthorized } from '../src/auth.js';
import { loadConfig } from '../src/config.js';
import { KEY, initializeBody, raw, rpc, startFixtureApp } from './helpers.js';

let app: App;
beforeAll(async () => { app = await startFixtureApp(); });
afterAll(async () => { await app.close(); });

const UNAUTH = { error: 'unauthorized', error_description: 'Missing or invalid Bearer token' };

describe('bearer auth (same behaviour as the Python middleware)', () => {
  it('rejects a request without Authorization: 401, JSON body, WWW-Authenticate', async () => {
    const r = await raw(app, { body: initializeBody(), auth: false });
    expect(r.status).toBe(401);
    expect(r.body).toEqual(UNAUTH);
    expect(r.headers.get('www-authenticate')).toBe('Bearer realm="skills-mcp"');
    expect(r.headers.get('content-type')).toContain('application/json');
  });

  it.each([
    ['wrong key', 'Bearer wrong'],
    ['Basic scheme', `Basic ${KEY}`],
    ['no scheme', KEY],
    ['empty token', 'Bearer '],
    ['key as prefix', `Bearer ${KEY}x`],
    ['key truncated', `Bearer ${KEY.slice(0, -1)}`],
  ])('rejects %s', async (_n, header) => {
    const r = await raw(app, { body: initializeBody(), auth: false, headers: { authorization: header } });
    expect(r.status).toBe(401);
    expect(r.body).toEqual(UNAUTH);
    expect(r.headers.get('www-authenticate')).toBe('Bearer realm="skills-mcp"');
  });

  it('accepts the key, scheme case-insensitively, and ignores surrounding spaces in the token', async () => {
    for (const header of [`Bearer ${KEY}`, `bearer ${KEY}`, `BEARER ${KEY}`, `Bearer  ${KEY} `]) {
      const r = await raw(app, { body: initializeBody(), auth: false, headers: { authorization: header } });
      expect(r.status, header).toBe(200);
    }
  });

  it('every MCP method remains gated', async () => {
    for (const [method, path] of [['GET', '/mcp'], ['DELETE', '/mcp'], ['OPTIONS', '/mcp']] as const) {
      const r = await raw(app, { method, path, auth: false });
      expect(r.status, `${method} ${path}`).toBe(401);
    }
  });

  it('an authorized request to an unknown path is 404 Not Found (as FastMCP)', async () => {
    for (const path of ['/nope', '/health', '/mcp/x']) {
      const r = await raw(app, { method: 'GET', path });
      expect(r.status, path).toBe(404);
      expect(r.text).toBe('Not Found');
    }
  });

  it('isAuthorized is constant-time shaped: different lengths and missing header are just false', () => {
    expect(isAuthorized(undefined, 'k')).toBe(false);
    expect(isAuthorized('Bearer', 'k')).toBe(false);
    expect(isAuthorized('Bearer k', 'k')).toBe(true);
    expect(isAuthorized('Bearer kk', 'k')).toBe(false);
  });
});

describe('healthz', () => {
  it('is disabled by default: unauthenticated 401, authenticated 404', async () => {
    for (const method of ['GET', 'HEAD', 'POST']) {
      expect((await raw(app, { method, path: '/healthz', auth: false })).status).toBe(401);
      expect((await raw(app, { method, path: '/healthz' })).status).toBe(404);
    }
  });
  it('opens only GET and HEAD when explicitly enabled', async () => {
    const enabled = await startFixtureApp({ enableHealthz: true });
    try {
      const r = await raw(enabled, { method: 'GET', path: '/healthz', auth: false });
      expect(r.status).toBe(200);
      expect(r.body).toEqual({ status: 'ok' });
      const head = await raw(enabled, { method: 'HEAD', path: '/healthz', auth: false });
      expect(head.status).toBe(200);
      expect(head.text).toBe('');
      expect((await raw(enabled, { method: 'POST', path: '/healthz', auth: false, body: {} })).status).toBe(401);
      expect((await raw(enabled, { method: 'POST', path: '/healthz', body: {} })).status).toBe(404);
    } finally { await enabled.close(); }
  });
  it('requires the exact env flag value true', () => {
    for (const value of [undefined, '', 'false', '1', 'TRUE']) {
      expect(loadConfig({ MCP_API_KEY: KEY, ENABLE_HEALTHZ: value }).enableHealthz).toBe(false);
    }
    expect(loadConfig({ MCP_API_KEY: KEY, ENABLE_HEALTHZ: 'true' }).enableHealthz).toBe(true);
  });
});

describe('behind Cloudflare Access (tunnel)', () => {
  const cf = {
    host: 'skills.inhouse.works',
    'cf-access-client-id': 'id.access',
    'cf-access-client-secret': 'not-a-secret',
    'cf-access-jwt-assertion': 'header.payload.sig',
    'cf-connecting-ip': '203.0.113.9',
    'cf-ray': 'abc-AMS',
    'x-forwarded-for': '203.0.113.9',
    'x-forwarded-proto': 'https',
    origin: 'https://skills.inhouse.works',
  };

  it('a foreign Host, Origin and the Access headers do not break the MCP handshake or calls', async () => {
    const init = await raw(app, { body: initializeBody(), headers: cf });
    expect(init.status).toBe(200);
    const sid = init.headers.get('mcp-session-id') as string;
    const tools = await raw(app, { body: rpc(2, 'tools/list'), headers: { ...cf, 'mcp-session-id': sid } });
    expect(tools.status).toBe(200);
    expect((tools.body.result.tools as { name: string }[]).map((tool) => tool.name).sort()).toEqual(['create_skill', 'delete_skill', 'list_skills', 'load_skill', 'read_skill_file', 'suggest_skills', 'update_skill']);
  });

  it('the Bearer key is the only credential: Access headers alone get 401', async () => {
    const r = await raw(app, { body: initializeBody(), auth: false, headers: cf });
    expect(r.status).toBe(401);
  });

  it('works without any Access-only header (nothing relies on headers Access may strip)', async () => {
    const r = await raw(app, { body: initializeBody(), headers: { host: 'skills.inhouse.works' } });
    expect(r.status).toBe(200);
  });
});

describe('config', () => {
  it('refuses an empty or missing MCP_API_KEY without echoing anything', () => {
    for (const env of [{}, { MCP_API_KEY: '' }, { MCP_API_KEY: '   ' }]) {
      expect(() => loadConfig(env)).toThrow('MCP_API_KEY is not set or empty. Refusing to start.');
    }
  });
  it('reads PORT, HOST, SKILLS_DIR and the session limits; rejects nonsense', () => {
    const c = loadConfig({ MCP_API_KEY: ' k ', PORT: '9001', HOST: '127.0.0.1', SKILLS_DIR: '/tmp/s', CATALOG_FILE: '/tmp/c.yaml', SESSION_TTL_MS: '5', SESSION_SWEEP_MS: '6', MAX_SESSIONS: '7' });
    expect(c).toMatchObject({ apiKey: 'k', port: 9001, host: '127.0.0.1', skillsDir: '/tmp/s', catalogFile: '/tmp/c.yaml', sessionTtlMs: 5, sessionSweepMs: 6, maxSessions: 7 });
    expect(loadConfig({ MCP_API_KEY: 'k' })).toMatchObject({ port: 8000, host: '0.0.0.0', maxSessions: 1000 });
    expect(loadConfig({ MCP_API_KEY: 'k', TYPESAFE_API_KEY: ' secret ' }).typesafeApiKey).toBe('secret');
    expect(loadConfig({ MCP_API_KEY: 'k' }).typesafeApiKey).toBeUndefined();
    expect(() => loadConfig({ MCP_API_KEY: 'k', PORT: 'abc' })).toThrow('PORT must be a positive integer');
    expect(() => loadConfig({ MCP_API_KEY: 'k', MAX_SESSIONS: '-1' })).toThrow('MAX_SESSIONS');
  });
  it('the process exits 1 with the Python FATAL message when the key is missing', () => {
    const r = spawnSync('npx', ['tsx', 'src/main.ts'], { env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', npm_config_cache: `${process.cwd()}/.npm-cache` }, encoding: 'utf8', timeout: 30_000 });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('FATAL: MCP_API_KEY is not set or empty. Refusing to start.');
  }, 20_000);
});
