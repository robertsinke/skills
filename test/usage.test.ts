import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { startApp, type App } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { normalizeClientName, parseUsageDays, utcDay } from '../src/usage.js';
import { CLIENT_CAPABILITIES_META_KEY } from '@modelcontextprotocol/client';
import { SkillsClient } from '@modelcontextprotocol/client/ext/skills';
import { ERAS, KEY, cfg, connect, extCaps, initializeBody, raw, rpc, startFixtureApp } from './helpers.js';

const apps: App[] = [];
afterEach(async () => {
  while (apps.length) await apps.pop()?.close();
});

const boot = async (over: Parameters<typeof startFixtureApp>[0] = {}, log: (msg: string) => void = () => {}): Promise<App> => {
  const app = await startApp(cfg(over), log);
  apps.push(app);
  return app;
};

const usageOf = async (app: App, query = '') => raw(app, { method: 'GET', path: `/api/usage${query}`, auth: false });

describe('usage helpers', () => {
  it('normalizes client names and falls back to unknown', () => {
    expect(normalizeClientName('  Cursor IDE!! ')).toBe('cursor-ide');
    expect(normalizeClientName('Claude_Code.1')).toBe('claude_code.1');
    expect(normalizeClientName('')).toBe('unknown');
    expect(normalizeClientName('@@@')).toBe('unknown');
    expect(normalizeClientName(undefined)).toBe('unknown');
    expect(normalizeClientName('A'.repeat(80)).length).toBe(64);
  });

  it('parses days with a default of 30 and a cap of 365', () => {
    expect(parseUsageDays(null)).toBe(30);
    expect(parseUsageDays('')).toBe(30);
    expect(parseUsageDays('abc')).toBe(30);
    expect(parseUsageDays('7')).toBe(7);
    expect(parseUsageDays('0')).toBe(1);
    expect(parseUsageDays('-4')).toBe(1);
    expect(parseUsageDays('999')).toBe(365);
    expect(parseUsageDays('12.9')).toBe(12);
  });

  it('reads USAGE_DATA_DIR and defaults to /data/usage', () => {
    expect(loadConfig({ MCP_API_KEY: KEY }).usageDataDir).toBe('/data/usage');
    expect(loadConfig({ MCP_API_KEY: KEY, USAGE_DATA_DIR: ' /tmp/usage-counts ' }).usageDataDir).toBe('/tmp/usage-counts');
  });
});

describe('GET /api/usage', () => {
  it('returns the empty report shape with default days and a 365 cap', async () => {
    const app = await boot();
    const today = utcDay();
    const empty = await usageOf(app);
    expect(empty.status).toBe(200);
    expect(empty.body).toMatchObject({
      days: 30,
      until: today,
      totals: { loads: 0, files: 0 },
      skills: {},
      clients: {},
    });
    expect(empty.body.daily).toHaveLength(30);
    expect(empty.body.daily[0].date).toBe(empty.body.since);
    expect(empty.body.daily.at(-1).date).toBe(today);
    expect(Object.keys(empty.body)).toEqual(['days', 'since', 'until', 'totals', 'skills', 'daily', 'clients']);

    const capped = await usageOf(app, '?days=999');
    expect(capped.body.days).toBe(365);
    expect(capped.body.daily).toHaveLength(365);

    const invalid = await usageOf(app, '?days=nope');
    expect(invalid.body.days).toBe(30);
  });

  it('has no write route', async () => {
    const app = await boot();
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      expect((await raw(app, { method, path: '/api/usage', auth: false })).status, method).toBe(404);
    }
  });
});

describe('MCP usage counting', () => {
  for (const era of ERAS) {
    it(`counts load_skill and read_skill_file for era ${era} with a normalized client name`, async () => {
      const app = await boot();
      const client = await connect(app, { ext: false, era });
      await client.callTool({ name: 'load_skill', arguments: { skill_id: 'kw_plan' } });
      await client.callTool({ name: 'read_skill_file', arguments: { skill_id: 'alpha', relative_path: 'references/guide.md' } });
      await client.close();

      const body = (await usageOf(app, '?days=1')).body;
      expect(body.totals).toEqual({ loads: 1, files: 1 });
      expect(body.skills['kw-plan']).toMatchObject({ loads: 1, files: 0, total: 1, lastSeen: utcDay(), byClient: { t: 1 } });
      expect(body.skills.alpha).toMatchObject({ loads: 0, files: 1, total: 1, byClient: { t: 1 } });
      expect(body.clients.t).toEqual({ loads: 1, files: 1 });
      expect(Object.keys(body.skills)).toEqual(['alpha', 'kw-plan']);
    });
  }

  it('counts a raw legacy client name and falls back to unknown', async () => {
    const app = await boot();
    const named = await raw(app, {
      body: { ...initializeBody(), params: { ...initializeBody().params, clientInfo: { name: '  Cursor IDE!! ', version: '0' } } },
    });
    const sid = named.headers.get('mcp-session-id') as string;
    await raw(app, { body: rpc(2, 'tools/call', { name: 'load_skill', arguments: { skill_id: 'alpha' } }), headers: { 'mcp-session-id': sid } });

    const unknown = await raw(app, {
      body: { ...initializeBody(), params: { ...initializeBody().params, clientInfo: { name: '@@@', version: '0' } } },
    });
    const unknownSid = unknown.headers.get('mcp-session-id') as string;
    await raw(app, { body: rpc(3, 'tools/call', { name: 'read_skill_file', arguments: { skill_id: 'alpha', relative_path: 'references/guide.md' } }), headers: { 'mcp-session-id': unknownSid } });

    const body = (await usageOf(app, '?days=1')).body;
    expect(body.skills.alpha.byClient).toEqual({ 'cursor-ide': 1, unknown: 1 });
    expect(body.clients['cursor-ide']).toEqual({ loads: 1, files: 0 });
    expect(body.clients.unknown).toEqual({ loads: 0, files: 1 });
  });

  it('counts modern _meta clientInfo and extension skills/get plus resources/read', async () => {
    const app = await boot();
    const meta = {
      'io.modelcontextprotocol/protocolVersion': '2026-07-28',
      [CLIENT_CAPABILITIES_META_KEY]: extCaps,
      'io.modelcontextprotocol/clientInfo': { name: 'Modern Client', version: '1' },
    };
    const listed = await raw(app, {
      body: rpc(1, 'skills/get', { uri: 'skill://engineering/alpha/SKILL.md', _meta: meta }),
      headers: { 'mcp-protocol-version': '2026-07-28', 'mcp-method': 'skills/get' },
    });
    expect(listed.status).toBe(200);
    expect(listed.body.error).toBeUndefined();

    const read = await raw(app, {
      body: rpc(2, 'resources/read', { uri: 'skill://engineering/alpha/references/guide.md', _meta: meta }),
      headers: { 'mcp-protocol-version': '2026-07-28', 'mcp-method': 'resources/read', 'mcp-name': 'skill://engineering/alpha/references/guide.md' },
    });
    expect(read.body.error).toBeUndefined();

    const body = (await usageOf(app, '?days=1')).body;
    expect(body.skills.alpha).toMatchObject({ loads: 1, files: 1, byClient: { 'modern-client': 2 } });
    expect(body.clients['modern-client']).toEqual({ loads: 1, files: 1 });
  });

  it('counts extension client reads through the SDK skills client', async () => {
    const app = await boot();
    const client = await connect(app, { ext: true, era: '2026-07-28' });
    const sc = new SkillsClient(client);
    const { skills } = await sc.list();
    const alpha = skills.find((s) => s.frontmatter.name === 'alpha');
    expect(alpha).toBeDefined();
    await sc.read(alpha!);
    await client.close();
    const body = (await usageOf(app, '?days=1')).body;
    expect(body.totals.loads).toBeGreaterThanOrEqual(1);
    expect(body.clients.t.loads).toBeGreaterThanOrEqual(1);
  });

  it('does not count a failed load_skill', async () => {
    const app = await boot();
    const client = await connect(app, { ext: false, era: '2025-11-25' });
    await client.callTool({ name: 'load_skill', arguments: { skill_id: 'hidden' } });
    await client.close();
    expect((await usageOf(app, '?days=1')).body.totals).toEqual({ loads: 0, files: 0 });
  });

  it('flushes on close and reloads counts after restart', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'skills-usage-persist-'));
    const first = await boot({ usageDataDir: dir });
    const client = await connect(first, { ext: false, era: '2025-11-25' });
    await client.callTool({ name: 'load_skill', arguments: { skill_id: 'alpha' } });
    await client.close();
    await first.close();
    apps.pop();

    const second = await boot({ usageDataDir: dir });
    const body = (await usageOf(second, '?days=1')).body;
    expect(body.totals).toEqual({ loads: 1, files: 0 });
    expect(body.skills.alpha.loads).toBe(1);
  });

  it('logs one warning for an unwritable usage dir and still serves tools', async () => {
    const blocker = join(mkdtempSync(join(tmpdir(), 'skills-usage-block-')), 'not-a-dir');
    writeFileSync(blocker, 'nope');
    const logs: string[] = [];
    const app = await boot({ usageDataDir: join(blocker, 'usage') }, (m) => logs.push(m));
    const client = await connect(app, { ext: false, era: '2025-11-25' });
    const load = await client.callTool({ name: 'load_skill', arguments: { skill_id: 'alpha' } });
    const file = await client.callTool({ name: 'read_skill_file', arguments: { skill_id: 'alpha', relative_path: 'references/guide.md' } });
    expect(load.isError).not.toBe(true);
    expect(file.isError).not.toBe(true);
    await client.close();
    const warnings = logs.filter((line) => line.includes('usage data dir unavailable'));
    expect(warnings).toHaveLength(1);
    expect((await usageOf(app, '?days=1')).body.totals).toEqual({ loads: 1, files: 1 });
  });
});
