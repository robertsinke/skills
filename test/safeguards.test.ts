import { describe, it, expect, afterEach } from 'vitest';
import { createServer, type Server } from 'node:http';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startApp, type App } from '../src/app.js';
import { CatalogError } from '../src/catalog.js';
import { checkParity, unexpectedDeletions } from '../src/catalogCheck.js';
import { loadConfig } from '../src/config.js';
import { looksLikeHtml, missingSkills, smoke } from '../src/smoke.js';
import { KEY, REAL_CATALOG, REAL_SKILLS, cfg, startFixtureApp } from './helpers.js';

// PR #41 replaced the 145-line catalog with only the new entry. Reproduced here byte-for-byte in shape.
const CLOBBERED = `version: 1
categories:
  - knowledge
skills:
  company-ai-stack-teardown: {category: knowledge, tags: [research, ai, company, public-signals]}
`;
const realText = readFileSync(REAL_CATALOG, 'utf8');
// Counts follow the real library, so adding skills never breaks these tests.
const FOLDERS = readdirSync(REAL_SKILLS, { withFileTypes: true }).filter((d) => d.isDirectory()).length;
const clobberedFile = async (): Promise<string> => {
  const f = join(await mkdtemp(join(tmpdir(), 'clobbered-')), 'catalog.ts.yaml');
  await writeFile(f, CLOBBERED);
  return f;
};

const apps: App[] = [];
const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(apps.splice(0).map((a) => a.close()));
  await Promise.all(servers.splice(0).map((s) => new Promise((r) => s.close(r))));
});

describe('premerge catalog parity (reproduces #41)', () => {
  it('passes for the real catalog and the real skills/ tree', async () => {
    const r = await checkParity(REAL_CATALOG, REAL_SKILLS);
    expect(r.problems).toEqual([]);
    expect(r.entries).toBe(r.folders);
    expect(r.entries).toBeGreaterThan(100);
  });

  it('fails for a catalog that holds only the new entry', async () => {
    const r = await checkParity(await clobberedFile(), REAL_SKILLS);
    expect(r.problems.length).toBeGreaterThan(100);
    expect(r.problems).toContain('skills/ce-commit has no catalog entry');
  });

  it('fails when the catalog does not parse or breaks the schema', async () => {
    const f = join(await mkdtemp(join(tmpdir(), 'bad-')), 'catalog.ts.yaml');
    await writeFile(f, 'version: 1\ncategories: [a]\nskills: {}\n');
    const r = await checkParity(f, REAL_SKILLS);
    expect(r.problems.join()).toMatch(/non-empty mapping/);
  });

  it('flags entries deleted while their folder stays, not a deliberate retirement', () => {
    const flagged = unexpectedDeletions(realText, CLOBBERED, () => true);
    expect(flagged.length).toBe(FOLDERS - 1);
    expect(flagged[0]).toMatch(/was deleted but skills\/.+ still exists/);
    expect(unexpectedDeletions(realText, CLOBBERED, () => false)).toEqual([]);
    expect(unexpectedDeletions(realText, realText, () => true)).toEqual([]);
  });
});

describe('startup rejects an incomplete catalog', () => {
  it('refuses to start on the #41 catalog with the real skills/', async () => {
    await expect(startApp(cfg({ skillsDir: REAL_SKILLS, catalogFile: await clobberedFile(), allowUncataloged: false }), () => {}))
      .rejects.toThrow(CatalogError);
    await expect(startApp(cfg({ skillsDir: REAL_SKILLS, catalogFile: await clobberedFile(), allowUncataloged: false }), () => {}))
      .rejects.toThrow(new RegExp(`incomplete catalog: ${FOLDERS - 1} of ${FOLDERS} skill folders have no catalog\\.ts\\.yaml entry`));
  });

  it('starts on the real catalog with strict startup, serving every non-excluded entry', async () => {
    const app = await startApp(cfg({ skillsDir: REAL_SKILLS, catalogFile: REAL_CATALOG, allowUncataloged: false }), () => {});
    apps.push(app);
    expect(app.library.catalog.served.length).toBeGreaterThan(100);
  });

  it('is strict by default and the override is explicit', async () => {
    expect(loadConfig({ MCP_API_KEY: KEY }).allowUncataloged).toBe(false);
    expect(loadConfig({ MCP_API_KEY: KEY, ALLOW_UNCATALOGED: 'true' }).allowUncataloged).toBe(true);
    // The fixture library has an uncataloged folder: strict fails, the override warns.
    await expect(startFixtureApp({ allowUncataloged: false })).rejects.toThrow(/incomplete catalog.*skills\/orphan/);
    const logs: string[] = [];
    apps.push(await startApp(cfg({ allowUncataloged: true }), (m) => logs.push(m)));
    expect(logs.some((l) => l.includes('skills/orphan'))).toBe(true);
  });
});

describe('postdeploy smoke', () => {
  it('passes when every expected skill is listed', async () => {
    const app = await startFixtureApp();
    apps.push(app);
    const expected = app.library.catalog.served.map((e) => e.name);
    const r = await smoke(app.url, KEY, expected);
    expect(r).toMatchObject({ ok: true, problems: [], served: expected.length });
  });

  it('fails when an expected skill is missing', async () => {
    const app = await startFixtureApp();
    apps.push(app);
    const r = await smoke(app.url, KEY, ['alpha', 'company-ai-stack-teardown']);
    expect(r.ok).toBe(false);
    expect(r.problems.join()).toMatch(/1 expected skills missing: company-ai-stack-teardown/);
  });

  it('fails on a wrong API key', async () => {
    const app = await startFixtureApp();
    apps.push(app);
    const r = await smoke(app.url, 'wrong', ['alpha']);
    expect(r.ok).toBe(false);
    expect(r.problems.join()).toMatch(/rejected the API key/);
  });

  it('fails on a login page that answers 200 HTML', async () => {
    const server = createServer((_req, res) => { res.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html><title>Login</title>'); });
    servers.push(server);
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as { port: number }).port;
    const r = await smoke(`http://127.0.0.1:${port}/mcp`, KEY, ['alpha']);
    expect(r.ok).toBe(false);
    expect(r.problems.join()).toMatch(/answered HTML/);
  });

  it('helpers', () => {
    expect(looksLikeHtml('text/html; charset=utf-8', '')).toBe(true);
    expect(looksLikeHtml('application/json', ' <html>')).toBe(true);
    expect(looksLikeHtml('application/json', '{"a":1}')).toBe(false);
    expect(missingSkills(['a', 'b'], ['b', 'c', 'a'])).toEqual(['c']);
  });
});
