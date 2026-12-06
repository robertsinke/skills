import { describe, expect, it } from 'vitest';
import { suggestWithJev, type SuggestSkill } from '../src/jev.js';

const skills: SuggestSkill[] = [
  { name: 'crlf', description: 'Overridden description', uri: 'skill://product/crlf/SKILL.md' },
  { name: 'alpha', description: 'The first skill', uri: 'skill://engineering/alpha/SKILL.md' },
];

const wide = {
  answers: {
    which: { choice: 'crlf', probabilities: { crlf: 0.8, alpha: 0.2 }, confidence: 0.8 },
    'gate::acts_on_user_system': { noul: 0.9 },
    'gate::would_follow_documented_procedure': { noul: 0.8 },
    'gate::prose_suffices': { noul: 0.1 },
  },
};
const rerank = { answers: { which: { choice: 'crlf', confidence: 0.9 }, 'fits::crlf': { noul: 0.91 } } };

function fetcher(handler: (body: { questions?: Record<string, unknown> }) => unknown): typeof fetch {
  return (async (_input, init) => Response.json(handler(JSON.parse(String(init?.body ?? '{}'))))) as typeof fetch;
}

const load = async () => '---\nname: crlf\ndescription: Overridden description\n---\n# crlf\n';

describe('TypeSafe suggestion', () => {
  it('returns the reranked skill and sends the key only as a bearer header', async () => {
    let authorization = '';
    const result = await suggestWithJev('fix the line endings', skills, [], {
      apiKey: 'secret-key',
      loadMarkdown: load,
      fetcher: (async (_input, init) => {
        authorization = new Headers(init?.headers).get('authorization') ?? '';
        const body = JSON.parse(String(init?.body ?? '{}')) as { questions?: Record<string, unknown> };
        return Response.json(Object.keys(body.questions ?? {}).some((key) => key.startsWith('fits::')) ? rerank : wide);
      }) as typeof fetch,
    });
    expect(authorization).toBe('Bearer secret-key');
    expect(result).toEqual([{ name: 'crlf', uri: 'skill://product/crlf/SKILL.md', score: 0.91, reason: 'rerank of 2, fits 0.91' }]);
  });

  it('returns nothing when the gate says the request needs no skill', async () => {
    const closed = {
      answers: {
        which: { choice: 'crlf', probabilities: { crlf: 0.8 } },
        'gate::acts_on_user_system': { noul: 0 },
        'gate::would_follow_documented_procedure': { noul: 0 },
        'gate::prose_suffices': { noul: 1 },
      },
    };
    let calls = 0;
    const result = await suggestWithJev('what is a monad', skills, [], {
      apiKey: 'k',
      loadMarkdown: load,
      fetcher: (async () => { calls += 1; return Response.json(closed); }) as typeof fetch,
    });
    expect(result).toEqual([]);
    expect(calls).toBe(1);
  });

  it('does not suggest a skill that disables model invocation', async () => {
    const result = await suggestWithJev('fix the line endings', [skills[0]!], [], {
      apiKey: 'k',
      loadMarkdown: async () => '---\ndisable-model-invocation: true\n---\n# crlf\n',
      fetcher: fetcher(() => wide),
    });
    expect(result).toEqual([]);
  });

  it('throws when TypeSafe fails, and skips the call for an empty task', async () => {
    await expect(suggestWithJev('fix it', skills, [], {
      apiKey: 'k',
      loadMarkdown: load,
      fetcher: (async () => new Response('no', { status: 503 })) as typeof fetch,
    })).rejects.toThrow('TypeSafe gate failed (503)');
    let calls = 0;
    expect(await suggestWithJev('   ', skills, [], {
      apiKey: 'k',
      loadMarkdown: load,
      fetcher: (async () => { calls += 1; return Response.json(wide); }) as typeof fetch,
    })).toEqual([]);
    expect(calls).toBe(0);
    await expect(suggestWithJev('fix it', skills, [], { apiKey: '  ', loadMarkdown: load })).rejects.toThrow('TYPESAFE_API_KEY is not set');
  });
});
