import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { App } from '../src/app.js';
import { raw, startFixtureApp } from './helpers.js';

let app: App;
beforeAll(async () => { app = await startFixtureApp(); });
afterAll(async () => { await app.close(); });

describe('read-only UI', () => {
  it('serves the page and assets without a key', async () => {
    for (const path of ['/', '/v2/app.js', '/v2/app.css', '/legacy', '/app.js', '/app.css']) {
      expect((await raw(app, { method: 'GET', path, auth: false })).status, path).toBe(200);
    }
  });
  it('never lets a cache keep an old UI: no-store headers and hashed asset URLs that carry the v5 Add skills view', async () => {
    const page = await raw(app, { method: 'GET', path: '/', auth: false });
    expect(page.headers.get('cache-control')).toContain('no-store');
    expect(page.text).toMatch(/src="\/v2\/app\.js\?v=[0-9a-f]{12}"/);
    expect(page.text).toMatch(/href="\/v2\/app\.css\?v=[0-9a-f]{12}"/);
    const add = await raw(app, { method: 'GET', path: '/v2/add.js?v=abc', auth: false });
    expect(add.status).toBe(200);
    expect(add.headers.get('cache-control')).toContain('no-store');
    expect(add.text).toContain('id="add-input"');
    expect(add.text).toContain('Paste a GitHub link or search skills.sh');
    expect(add.text).not.toContain("['upload', 'Upload']");
    const pageJs = await raw(app, { method: 'GET', path: '/v2/app.js', auth: false });
    expect(pageJs.text).toContain('Needs update');
    expect(pageJs.text).toContain('Standalone');
    expect(pageJs.text).toContain('Keep as standalone');
    expect(page.text).toContain('Keep selected as standalone');
    expect(pageJs.text).toContain('No successful scan');
    expect(pageJs.text).toContain('Source gone');
    const legacy = await raw(app, { method: 'GET', path: '/legacy', auth: false });
    expect(legacy.text).toMatch(/src="\/add\.js\?v=[0-9a-f]{12}"/);
    expect(legacy.text).toMatch(/href="\/app\.css\?v=[0-9a-f]{12}"/);
    const legacyAdd = await raw(app, { method: 'GET', path: '/add.js?v=abc', auth: false });
    expect(legacyAdd.status).toBe(200);
    expect(legacyAdd.headers.get('cache-control')).toContain('no-store');
    expect(legacyAdd.text).toContain("['upload', 'Upload']");
    const legacyJs = await raw(app, { method: 'GET', path: '/app.js', auth: false });
    expect(legacyJs.text).toContain('Needs update');
    expect(legacyJs.text).toContain('Standalone');
    expect(legacyJs.text).toContain('Standalone, no upstream source recorded');
    expect(legacyJs.text).toContain('No successful scan');
    expect(legacyJs.text).toContain('Source gone');
    expect(legacyJs.text).toContain('Check for updates');
    expect(legacyAdd.text.indexOf("['github'")).toBeLessThan(legacyAdd.text.indexOf("['skillssh'"));
    expect(legacyAdd.text.indexOf("['skillssh'")).toBeLessThan(legacyAdd.text.indexOf("['upload'"));
  });
  it('lists only served skills with their metadata', async () => {
    const result = await raw(app, { method: 'GET', path: '/api/skills', auth: false });
    expect(result.status).toBe(200);
    expect(result.body.some((item: { id: string }) => item.id === 'hidden')).toBe(false);
    expect(result.body.find((item: { id: string }) => item.id === 'alpha')).toMatchObject({ category: 'engineering', tags: ['pack:test', 'demo'] });
  });
  it('previews a served skill and rejects unknown, excluded, and traversal paths', async () => {
    const result = await raw(app, { method: 'GET', path: '/api/skills/alpha', auth: false });
    expect(result.status).toBe(200);
    expect(result.body.content).toContain('# Alpha');
    const bulky = await raw(app, { method: 'GET', path: '/api/skills/bulky', auth: false });
    expect(bulky.body.files).toEqual(['big/keep.md']);
    for (const path of ['/api/skills/hidden', '/api/skills/missing', '/api/skills/%2e%2e%2falpha', '/api/skills/alpha%2f..%2fhidden']) {
      expect((await raw(app, { method: 'GET', path, auth: false })).status, path).toBe(404);
    }
  });
  it('has no write routes', async () => {
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) for (const path of ['/api/skills', '/api/skills/alpha', '/']) {
      expect((await raw(app, { method, path, auth: false })).status, `${method} ${path}`).toBe(404);
    }
  });
});
