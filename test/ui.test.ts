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
    expect(bulky.body.files.every((file: string) => !file.startsWith('big/') && !file.endsWith('-rendered.html'))).toBe(true);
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
