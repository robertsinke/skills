import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { App } from '../src/app.js';
import { connect, ERAS, startFixtureApp } from './helpers.js';

let app: App;
beforeAll(async () => { app = await startFixtureApp(); });
afterAll(async () => { await app.close(); });

describe('suggest_skills tool', () => {
  for (const era of ERAS) for (const ext of [false, true]) {
    it(`serves and validates suggestions (${era}, extension=${ext})`, async () => {
      const client = await connect(app, { era, ext });
      try {
        expect((await client.listTools()).tools.map((tool) => tool.name)).toContain('suggest_skills');
        const call = (args: Record<string, unknown>) => client.callTool({ name: 'suggest_skills', arguments: args });
        const response = await call({ task: 'overridden' });
        expect(response.structuredContent).toEqual({ result: [expect.objectContaining({ name: 'crlf', uri: 'skill://product/crlf/SKILL.md', score: expect.any(Number), reason: expect.any(String) })] });
        expect((await call({ task: 'overridden', loaded: ['crlf'] })).structuredContent).toEqual({ result: [] });
        for (const args of [{}, { task: 1 }, { task: 'x', loaded: 'alpha' }, { task: 'x', k: 1.5 }, { task: 'x', extra: true }]) {
          expect((await call(args)).isError).toBe(true);
        }
      } finally { await client.close(); }
    });
  }
});
