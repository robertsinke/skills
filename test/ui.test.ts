import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { App } from '../src/app.js';
import { raw, startFixtureApp } from './helpers.js';

let app: App;
beforeAll(async () => { app = await startFixtureApp(); });
afterAll(async () => { await app.close(); });

describe('read-only UI', () => {
  it('serves the page and assets without a key', async () => {
    for (const path of ['/', '/app.js', '/app.css']) {
      expect((await raw(app, { method: 'GET', path, auth: false })).status, path).toBe(200);
    }
  });
  it('never lets a cache keep an old UI: no-store headers and hashed asset URLs that carry the Upload tab', async () => {
    const page = await raw(app, { method: 'GET', path: '/', auth: false });
    expect(page.headers.get('cache-control')).toContain('no-store');
    expect(page.text).toMatch(/src="\/add\.js\?v=[0-9a-f]{12}"/);
    expect(page.text).toMatch(/href="\/app\.css\?v=[0-9a-f]{12}"/);
    const add = await raw(app, { method: 'GET', path: '/add.js?v=abc', auth: false });
    expect(add.status).toBe(200);
    expect(add.headers.get('cache-control')).toContain('no-store');
    expect(add.text).toContain("['upload', 'Upload']");
    const pageJs = await raw(app, { method: 'GET', path: '/app.js', auth: false });
    expect(pageJs.text).toContain('Needs update');
    expect(pageJs.text).toContain('Local only');
    expect(pageJs.text).toContain('No successful scan');
    expect(pageJs.text).toContain('Source gone');
    expect(pageJs.text).toContain('Check for updates');
    expect(add.text.indexOf("['github'")).toBeLessThan(add.text.indexOf("['skillssh'"));
    expect(add.text.indexOf("['skillssh'")).toBeLessThan(add.text.indexOf("['upload'"));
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
