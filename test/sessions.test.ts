import { describe, it, expect, afterEach, vi } from 'vitest';
import type { App } from '../src/app.js';
import { SessionStore, type Session } from '../src/sessions.js';
import { legacyInit, raw, rpc, startFixtureApp } from './helpers.js';

let app: App | undefined;
afterEach(async () => { await app?.close(); app = undefined; });

const alive = async (a: App, sid: string) => (await raw(a, { body: rpc(1, 'tools/list'), headers: { 'mcp-session-id': sid } })).status;
const fakeSession = (closed: string[] = [], id = 'x'): Session => ({ handle: async () => new Response('ok'), close: async () => { closed.push(id); }, extClient: false, clientName: 'unknown' });

describe('SessionStore (unit)', () => {
  it('TTL is sliding: a request renews it, silence expires it', () => {
    let t = 0;
    const s = new SessionStore({ ttlMs: 100, sweepMs: 1000, maxSessions: 10, now: () => t });
    expect(s.reserve()).toBe(true);
    s.add('a', fakeSession());
    t = 90; expect(s.get('a')).toBeDefined(); // renewed at t=90
    t = 180; expect(s.get('a')).toBeDefined(); // 90ms since renewal
    t = 400; expect(s.get('a')).toBeUndefined(); // expired
    expect(s.size).toBe(0);
  });

  it('expired sessions are closed exactly once', async () => {
    let t = 0;
    const closed: string[] = [];
    const s = new SessionStore({ ttlMs: 10, sweepMs: 1000, maxSessions: 10, now: () => t });
    s.reserve(); s.add('a', fakeSession(closed, 'a'));
    t = 50;
    expect(s.get('a')).toBeUndefined();
    expect(await s.sweep()).toBe(0);
    await s.remove('a');
    expect(closed).toEqual(['a']);
  });

  it('cap counts live sessions and reservations; expired ones make room', () => {
    let t = 0;
    const s = new SessionStore({ ttlMs: 100, sweepMs: 1000, maxSessions: 2, now: () => t });
    expect(s.reserve()).toBe(true);
    expect(s.reserve()).toBe(true);
    expect(s.reserve()).toBe(false); // two reservations pending
    s.add('a', fakeSession()); s.add('b', fakeSession());
    expect(s.reserve()).toBe(false);
    t = 500; // both idle past the TTL
    expect(s.reserve()).toBe(true);
    expect(s.size).toBe(0);
  });

  it('release() gives a reservation back', () => {
    const s = new SessionStore({ ttlMs: 100, sweepMs: 1000, maxSessions: 1 });
    expect(s.reserve()).toBe(true);
    expect(s.reserve()).toBe(false);
    s.release();
    expect(s.reserve()).toBe(true);
  });

  it('the cleanup timer sweeps idle sessions and does not keep the process alive', async () => {
    vi.useFakeTimers();
    try {
      let t = 0;
      const closed: string[] = [];
      const s = new SessionStore({ ttlMs: 100, sweepMs: 50, maxSessions: 10, now: () => t });
      s.start();
      s.reserve(); s.add('a', fakeSession(closed, 'a'));
      t = 60; await vi.advanceTimersByTimeAsync(50); expect(s.size).toBe(1); // not stale yet
      t = 300; await vi.advanceTimersByTimeAsync(50);
      expect(s.size).toBe(0);
      expect(closed).toEqual(['a']);
      await s.stop();
    } finally { vi.useRealTimers(); }
  });

  it('stop() closes every session and clears the timer', async () => {
    const closed: string[] = [];
    const s = new SessionStore({ ttlMs: 1000, sweepMs: 50, maxSessions: 10 });
    s.start();
    for (const id of ['a', 'b']) { s.reserve(); s.add(id, fakeSession(closed, id)); }
    await s.stop();
    expect(closed.sort()).toEqual(['a', 'b']);
    expect(s.size).toBe(0);
  });
});

describe('legacy sessions over HTTP', () => {
  it('issues a session id and keeps state across requests', async () => {
    app = await startFixtureApp();
    const sid = await legacyInit(app);
    expect(sid).toMatch(/^[0-9a-f-]{36}$/);
    expect(await alive(app, sid)).toBe(200);
    expect(app.router.sessions.size).toBe(1);
  });

  it('unknown session id: 404 JSON-RPC error', async () => {
    app = await startFixtureApp();
    const r = await raw(app, { body: rpc(1, 'tools/list'), headers: { 'mcp-session-id': 'does-not-exist' } });
    expect(r.status).toBe(404);
    expect(r.body).toMatchObject({ jsonrpc: '2.0', error: { code: -32001, message: 'Session not found' } });
  });

  it('no session id and not initialize: 400, and nothing is allocated', async () => {
    app = await startFixtureApp();
    const r = await raw(app, { body: rpc(1, 'tools/list') });
    expect(r.status).toBe(400);
    expect(r.body.error.message).toContain('Mcp-Session-Id');
    const g = await raw(app, { method: 'GET' });
    expect(g.status).toBe(400);
    expect(app.router.sessions.size).toBe(0);
  });

  it('TTL expiry: an idle session answers 404 afterwards; activity keeps it alive', async () => {
    let t = 1_000;
    app = await startFixtureApp({ sessionTtlMs: 1000 }, { now: () => t });
    const idle = await legacyInit(app);
    const busy = await legacyInit(app);
    t += 800; expect(await alive(app, busy)).toBe(200); // renews busy
    t += 800; // idle is 1600ms old, busy 800ms
    expect(await alive(app, idle)).toBe(404);
    expect(await alive(app, busy)).toBe(200);
  });

  it('cleanup timer drops expired sessions without any request', async () => {
    let t = 1_000;
    app = await startFixtureApp({ sessionTtlMs: 100, sessionSweepMs: 20 }, { now: () => t });
    await legacyInit(app);
    await legacyInit(app);
    expect(app.router.sessions.size).toBe(2);
    t += 5_000;
    await vi.waitFor(() => expect(app!.router.sessions.size).toBe(0), { timeout: 2000 });
  });

  it('DELETE /mcp ends the session; later requests get 404; a second DELETE is 404', async () => {
    app = await startFixtureApp();
    const sid = await legacyInit(app);
    const del = await raw(app, { method: 'DELETE', headers: { 'mcp-session-id': sid } });
    expect(del.status).toBe(200);
    expect(app.router.sessions.size).toBe(0);
    expect(await alive(app, sid)).toBe(404);
    expect((await raw(app, { method: 'DELETE', headers: { 'mcp-session-id': sid } })).status).toBe(404);
  });

  it('DELETE without a session id is 400', async () => {
    app = await startFixtureApp();
    expect((await raw(app, { method: 'DELETE' })).status).toBe(400);
  });

  it('max sessions cap: the next initialize is refused with 503 + Retry-After; closing one frees a slot', async () => {
    app = await startFixtureApp({ maxSessions: 2 });
    const a = await legacyInit(app);
    await legacyInit(app);
    const refused = await raw(app, { body: { jsonrpc: '2.0', id: 7, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'x', version: '0' } } } });
    expect(refused.status).toBe(503);
    expect(refused.headers.get('retry-after')).toBe('30');
    expect(refused.body).toMatchObject({ id: 7, error: { message: 'Too many active sessions' } });
    expect(app.router.sessions.size).toBe(2);
    await raw(app, { method: 'DELETE', headers: { 'mcp-session-id': a } });
    expect(await legacyInit(app)).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('a burst of concurrent initializes never exceeds the cap', async () => {
    app = await startFixtureApp({ maxSessions: 3 });
    const results = await Promise.all(Array.from({ length: 10 }, () => raw(app!, { body: { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'x', version: '0' } } } })));
    expect(results.filter((r) => r.status === 200)).toHaveLength(3);
    expect(results.filter((r) => r.status === 503)).toHaveLength(7);
    expect(app.router.sessions.size).toBe(3);
  });

  it('expired sessions make room for new ones at the cap', async () => {
    let t = 1_000;
    app = await startFixtureApp({ maxSessions: 1, sessionTtlMs: 100 }, { now: () => t });
    await legacyInit(app);
    t += 1_000;
    expect(await legacyInit(app)).toMatch(/^[0-9a-f-]{36}$/);
    expect(app.router.sessions.size).toBe(1);
  });

  it('closing the server closes open sessions', async () => {
    app = await startFixtureApp();
    await legacyInit(app);
    const a = app;
    await a.close();
    expect(a.router.sessions.size).toBe(0);
    app = undefined;
  });
});
