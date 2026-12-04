import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseAgentPrefs, resolveAgent } from '../src/agents.js';
import { suggestWithJev } from '../src/jev.js';
import type { App } from '../src/app.js';
import { connect, startFixtureApp } from './helpers.js';

const CATS = ['design', 'communication', 'operations'];
const prefs = parseAgentPrefs('agents:\n  pam: [design]\n  dwight: [communication, operations]\n', CATS);

describe('agent resolver', () => {
  it('resolves, and treats missing, unmapped and malformed ids safely', () => {
    expect(resolveAgent(prefs, 'pam')).toEqual({ agent: 'resolved', id: 'pam', categories: ['design'] });
    expect(resolveAgent(prefs, undefined).agent).toBe('none');
    expect(resolveAgent(prefs, '').agent).toBe('none');
    for (const bad of ['nobody', 'PAM', 'pam,dwight', 'pam ', '../x']) expect(resolveAgent(prefs, bad)).toEqual({ agent: 'unknown', categories: [] });
  });
  it('rejects unknown categories and bad ids at load', () => {
    expect(() => parseAgentPrefs('agents:\n  pam: [nope]\n', CATS)).toThrow(/unknown category/);
    expect(() => parseAgentPrefs('agents:\n  Pam: [design]\n', CATS)).toThrow(/invalid agent id/);
  });
});

describe('gate hint', () => {
  const skills = [
    { name: 'a', description: 'alpha', uri: 'skill://x/a/SKILL.md', category: 'design' },
    { name: 'b', description: 'beta', uri: 'skill://x/b/SKILL.md', category: 'operations' },
  ];
  const run = async (preferred?: string[]) => {
    const seen: string[] = [];
    const fetcher: typeof fetch = async (_u, init) => {
      const q = JSON.parse(String(init?.body)).questions?.which?.criteria ?? {};
      seen.push(JSON.stringify(q));
      return Response.json({ answers: { which: { choice: 'a', probabilities: { a: 0.1, b: 0.1 } }, 'gate::acts_on_user_system': { noul: 0 }, 'gate::would_follow_documented_procedure': { noul: 0 }, 'gate::prose_suffices': { noul: 1 } } });
    };
    let trace: unknown;
    await suggestWithJev('t', skills, [], { apiKey: 'k', fetcher, loadMarkdown: async () => null, ...(preferred ? { preferredCategories: preferred } : {}), onTrace: (t) => { trace = t; } });
    return { seen, trace };
  };
  it('marks only preferred categories, and not at all without preferences', async () => {
    const withPref = await run(['design']);
    expect(withPref.seen[0]).toContain('(preferred category: design) alpha');
    expect(withPref.seen[0]).not.toContain('preferred category: operations');
    expect((withPref.trace as { preferenceApplied: boolean }).preferenceApplied).toBe(true);
    const none = await run();
    expect(none.seen[0]).not.toContain('preferred category');
  });
});

describe('suggest_skills with agent_id', () => {
  let app: App;
  const typesafeFetch: typeof fetch = async () => Response.json({ answers: { which: { choice: 'x', probabilities: {} }, 'gate::prose_suffices': { noul: 1 } } });
  beforeAll(async () => { app = await startFixtureApp({ typesafeApiKey: 'k' }, { typesafeFetch }); });
  afterAll(async () => { await app.close(); });
  it('flag off: agent_id is rejected and no debug block is returned', async () => {
    const client = await connect(app, { ext: false, era: '2025-11-25' });
    await expect(client.callTool({ name: 'suggest_skills', arguments: { task: 'x', agent_id: 'pam' } })).resolves.toMatchObject({ isError: true });
    const ok = await client.callTool({ name: 'suggest_skills', arguments: { task: 'x' } });
    expect((ok.structuredContent as Record<string, unknown>).debug).toBeUndefined();
    await client.close();
  });
});

describe('suggest_skills with the flag on', () => {
  let app: App;
  const gates: string[] = [];
  const typesafeFetch: typeof fetch = async (_u, init) => {
    gates.push(String(init?.body));
    return Response.json({ answers: { which: { choice: 'alpha', probabilities: { alpha: 0.1 } }, 'gate::acts_on_user_system': { noul: 0 }, 'gate::would_follow_documented_procedure': { noul: 0 }, 'gate::prose_suffices': { noul: 1 } } });
  };
  beforeAll(async () => {
    const { writeFileSync } = await import('node:fs');
    const file = `${process.env.TMPDIR ?? '/tmp'}/agents-test-${process.pid}.yaml`;
    writeFileSync(file, 'agents:\n  pam: [engineering]\n  dwight: [product]\n');
    app = await startFixtureApp({ typesafeApiKey: 'k', agentPrefs: true, agentsFile: file }, { typesafeFetch });
  });
  afterAll(async () => { await app.close(); });
  it('resolves per request, with no leakage between interleaved agents on one connection', async () => {
    const client = await connect(app, { ext: false, era: '2025-11-25' });
    const ids = ['pam', 'dwight', undefined, 'nobody', 'PAM', 'pam', 'dwight', 'pam'];
    const out = await Promise.all(ids.map((id) => client.callTool({ name: 'suggest_skills', arguments: { task: 'do a thing', ...(id ? { agent_id: id } : {}) } })));
    const expected = ['resolved', 'resolved', 'none', 'unknown', 'unknown', 'resolved', 'resolved', 'resolved'];
    const cats = [['engineering'], ['product'], [], [], [], ['engineering'], ['product'], ['engineering']];
    out.forEach((r, i) => {
      const d = (r.structuredContent as { debug: { agent: string; categories: string[] } }).debug;
      expect(d.agent).toBe(expected[i]);
      expect(d.categories).toEqual(cats[i]);
    });
    await client.close();
  });
});
