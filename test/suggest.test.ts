import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { App } from '../src/app.js';
import { connect, ERAS, startFixtureApp } from './helpers.js';

let calls = 0;
const typesafeFetch: typeof fetch = async (_input, init) => {
  calls += 1;
  const body = JSON.parse(String(init?.body ?? '{}')) as { questions?: Record<string, { criteria?: Record<string, string> }> };
  const criteria = body.questions?.which?.criteria ?? {};
  const names = Object.keys(criteria);
  if (!names.includes('crlf')) {
    return Response.json({
      answers: {
        which: { choice: names[0] ?? 'alpha', probabilities: Object.fromEntries(names.map((name) => [name, 0.1])) },
        'gate::acts_on_user_system': { noul: 0 },
        'gate::would_follow_documented_procedure': { noul: 0 },
        'gate::prose_suffices': { noul: 1 },
      },
    });
  }
  if (Object.keys(body.questions ?? {}).some((key) => key.startsWith('fits::'))) {
    return Response.json({ answers: { which: { choice: 'crlf', confidence: 0.9 }, 'fits::crlf': { noul: 0.91 } } });
  }
  return Response.json({
    answers: {
      which: { choice: 'crlf', probabilities: { crlf: 0.8, alpha: 0.2 }, confidence: 0.8 },
      'gate::acts_on_user_system': { noul: 0.9 },
      'gate::would_follow_documented_procedure': { noul: 0.8 },
      'gate::prose_suffices': { noul: 0.1 },
    },
  });
};

let app: App;
beforeAll(async () => { app = await startFixtureApp({ typesafeApiKey: 'test-typesafe-key' }, { typesafeFetch }); });
afterAll(async () => { await app.close(); });

describe('suggest_skills tool', () => {
  for (const era of ERAS) for (const ext of [false, true]) {
    it(`serves a TypeSafe suggestion (${era}, extension=${ext})`, async () => {
      const client = await connect(app, { era, ext });
      try {
        expect((await client.listTools()).tools.map((tool) => tool.name)).toContain('suggest_skills');
        const call = (args: Record<string, unknown>) => client.callTool({ name: 'suggest_skills', arguments: args });
        const before = calls;
        const response = await call({ task: 'overridden' });
        expect(calls).toBe(before + 2);
        expect(response.structuredContent).toEqual({
          result: [{ name: 'crlf', uri: 'skill://product/crlf/SKILL.md', description: 'Overridden description' }],
        });
        expect(JSON.parse((response.content[0] as { text: string }).text)).toEqual(response.structuredContent);
        const skipped = calls;
        expect((await call({ task: 'overridden', loaded: ['crlf'] })).structuredContent).toEqual({ result: [] });
        expect(calls).toBe(skipped + 1);
        const idle = calls;
        expect((await call({ task: 'overridden', k: 0 })).structuredContent).toEqual({ result: [] });
        expect(calls).toBe(idle);
        for (const args of [{}, { task: 1 }, { task: 'x', loaded: 'alpha' }, { task: 'x', k: 1.5 }, { task: 'x', extra: true }]) {
          expect((await call(args)).isError).toBe(true);
        }
      } finally { await client.close(); }
    });
  }

  it('fails when the TypeSafe key is missing', async () => {
    const bare = await startFixtureApp();
    try {
      const client = await connect(bare, { era: '2025-11-25', ext: false });
      try {
        const response = await client.callTool({ name: 'suggest_skills', arguments: { task: 'overridden' } });
        expect(response.isError).toBe(true);
        expect(JSON.stringify(response.content)).toContain('TYPESAFE_API_KEY is not set');
      } finally { await client.close(); }
    } finally { await bare.close(); }
  });
});
