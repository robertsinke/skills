import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  prefetchSkillDescriptions,
  resetSkillDescriptionCache,
  sanitizeDescription,
  skillDescriptionCacheSize,
} from '../src/skillDescriptions.js';
import type { SkillsShResult } from '../src/skillssh.js';

const md = (fields: Record<string, string>, body = '# Skill\n'): string =>
  `---\n${Object.entries(fields).map(([k, v]) => `${k}: ${v}`).join('\n')}\n---\n${body}`;

const hit = (source: string, skillId: string, github = true): SkillsShResult => ({
  id: `${source}/${skillId}`,
  source,
  skillId,
  name: skillId,
  installs: 1,
  url: github ? `https://skills.sh/${source}/${skillId}` : `https://skills.sh/site/${source}/${skillId}`,
  github,
});

function headerValue(headers: HeadersInit | undefined, name: string): string | undefined {
  if (!headers) return undefined;
  if (headers instanceof Headers) return headers.get(name) ?? undefined;
  if (Array.isArray(headers)) {
    const row = headers.find(([k]) => k.toLowerCase() === name.toLowerCase());
    return row?.[1];
  }
  const key = Object.keys(headers).find((k) => k.toLowerCase() === name.toLowerCase());
  return key ? (headers as Record<string, string>)[key] : undefined;
}

describe('sanitizeDescription', () => {
  it('strips control chars, collapses whitespace, and truncates with an ellipsis', () => {
    expect(sanitizeDescription('  Hello\n\tworld\u0007  ')).toBe('Hello world');
    const long = 'a'.repeat(300);
    const out = sanitizeDescription(long);
    expect(out.endsWith('…')).toBe(true);
    expect(out.length).toBe(280);
    expect(out.slice(0, 279)).toBe('a'.repeat(279));
  });

  it('keeps HTML as plain text', () => {
    expect(sanitizeDescription('<img src=x onerror=alert(1)>')).toBe('<img src=x onerror=alert(1)>');
  });
});

describe('prefetchSkillDescriptions', () => {
  beforeEach(() => { resetSkillDescriptionCache(); });
  afterEach(() => { resetSkillDescriptionCache(); });

  it('tries candidate paths in order and stops at the first 200', async () => {
    const urls: string[] = [];
    const fetch: typeof globalThis.fetch = async (input) => {
      const url = String(input);
      urls.push(url);
      if (url.endsWith('/skills/cool/SKILL.md')) return new Response('missing', { status: 404 });
      if (url.endsWith('/cool/SKILL.md') && !url.includes('/skills/') && !url.includes('/.claude/')) {
        return new Response(md({ name: 'cool', description: 'From folder' }));
      }
      return new Response(md({ name: 'cool', description: 'Should not use' }));
    };
    const [row] = await prefetchSkillDescriptions([hit('o/r', 'cool')], fetch);
    expect(row?.description).toBe('From folder');
    expect(urls).toEqual([
      'https://raw.githubusercontent.com/o/r/HEAD/skills/cool/SKILL.md',
      'https://raw.githubusercontent.com/o/r/HEAD/cool/SKILL.md',
    ]);
  });

  it('parses frontmatter description from the first hit', async () => {
    const fetch: typeof globalThis.fetch = async () => new Response(md({ name: 'pdf', description: 'Fill PDF forms.' }));
    const [row] = await prefetchSkillDescriptions([hit('acme/skills', 'pdf')], fetch);
    expect(row?.description).toBe('Fill PDF forms.');
  });

  it('uses root SKILL.md only when frontmatter name equals skillId', async () => {
    const fetch: typeof globalThis.fetch = async (input) => {
      const url = String(input);
      if (url.endsWith('/HEAD/SKILL.md')) return new Response(md({ name: 'other', description: 'Root skill' }));
      return new Response('missing', { status: 404 });
    };
    const [miss] = await prefetchSkillDescriptions([hit('o/r', 'cool')], fetch);
    expect(miss?.description).toBeUndefined();

    resetSkillDescriptionCache();
    const match: typeof globalThis.fetch = async (input) => {
      const url = String(input);
      if (url.endsWith('/HEAD/SKILL.md')) return new Response(md({ name: 'cool', description: 'Root skill' }));
      return new Response('missing', { status: 404 });
    };
    const [row] = await prefetchSkillDescriptions([hit('o/r', 'cool')], match);
    expect(row?.description).toBe('Root skill');
  });

  it('sanitizes descriptions and leaves HTML as text', async () => {
    const fetch: typeof globalThis.fetch = async () => new Response(md({
      name: 'x',
      description: '"  Hi\\nthere <b>bold</b>  "',
    }));
    const [row] = await prefetchSkillDescriptions([hit('o/r', 'x')], fetch);
    expect(row?.description).toBe('Hi there <b>bold</b>');
  });

  it('reuses a cache hit without refetching', async () => {
    let calls = 0;
    const fetch: typeof globalThis.fetch = async () => {
      calls += 1;
      return new Response(md({ name: 'cool', description: 'Cached' }));
    };
    await prefetchSkillDescriptions([hit('o/r', 'cool')], fetch);
    expect(calls).toBe(1);
    const [row] = await prefetchSkillDescriptions([hit('o/r', 'cool')], fetch);
    expect(calls).toBe(1);
    expect(row?.description).toBe('Cached');
  });

  it('negative-caches misses for later searches', async () => {
    let calls = 0;
    const fetch: typeof globalThis.fetch = async () => {
      calls += 1;
      return new Response('missing', { status: 404 });
    };
    const [first] = await prefetchSkillDescriptions([hit('o/r', 'gone')], fetch);
    expect(first?.description).toBeUndefined();
    expect(calls).toBe(4);
    const [second] = await prefetchSkillDescriptions([hit('o/r', 'gone')], fetch);
    expect(second?.description).toBeUndefined();
    expect(calls).toBe(4);
  });

  it('never runs more than 6 fetches at once', async () => {
    let inflight = 0;
    let max = 0;
    const fetch: typeof globalThis.fetch = async () => {
      inflight += 1;
      max = Math.max(max, inflight);
      await new Promise((r) => setTimeout(r, 30));
      inflight -= 1;
      return new Response(md({ name: 's', description: 'ok' }));
    };
    const rows = Array.from({ length: 12 }, (_, i) => hit('o/r', `skill-${i}`));
    await prefetchSkillDescriptions(rows, fetch, { concurrency: 20 });
    expect(max).toBeLessThanOrEqual(6);
    expect(max).toBeGreaterThan(1);
  });

  it('returns results without description when fetches time out or fail', async () => {
    const hanging: typeof globalThis.fetch = async (_input, init) => {
      await new Promise((_, reject) => {
        const signal = init?.signal;
        if (!signal) return;
        if (signal.aborted) { reject(Object.assign(new Error('aborted'), { name: 'AbortError' })); return; }
        signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true });
      });
      return new Response('nope');
    };
    const timed = await prefetchSkillDescriptions([hit('o/r', 'slow')], hanging, { overallMs: 40, perRequestMs: 30 });
    expect(timed[0]?.description).toBeUndefined();
    expect(timed[0]?.skillId).toBe('slow');

    const failing: typeof globalThis.fetch = async () => { throw new Error('network'); };
    const failed = await prefetchSkillDescriptions([hit('o/r', 'down')], failing);
    expect(failed[0]?.description).toBeUndefined();
  });

  it('skips non-GitHub sources and never requests skills.sh HTML', async () => {
    const urls: string[] = [];
    const fetch: typeof globalThis.fetch = async (input) => {
      urls.push(String(input));
      return new Response(md({ name: 'x', description: 'Nope' }));
    };
    const rows = await prefetchSkillDescriptions([
      hit('open.feishu.cn', 'docs', false),
      hit('o/r', 'cool'),
    ], fetch);
    expect(rows[0]?.description).toBeUndefined();
    expect(rows[1]?.description).toBe('Nope');
    expect(urls.every((u) => u.startsWith('https://raw.githubusercontent.com/'))).toBe(true);
    expect(urls.some((u) => u.includes('skills.sh'))).toBe(false);
  });

  it('does not send an Authorization header to raw.githubusercontent.com', async () => {
    const seen: { url: string; auth?: string; authorization?: string }[] = [];
    const fetch: typeof globalThis.fetch = async (input, init) => {
      seen.push({
        url: String(input),
        auth: headerValue(init?.headers, 'authorization'),
        authorization: headerValue(init?.headers, 'Authorization'),
      });
      return new Response(md({ name: 'cool', description: 'Safe' }));
    };
    await prefetchSkillDescriptions([hit('o/r', 'cool')], fetch);
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((c) => c.url.startsWith('https://raw.githubusercontent.com/'))).toBe(true);
    expect(seen.every((c) => !c.auth && !c.authorization)).toBe(true);
  });

  it('caps prefetch at 20 GitHub results', async () => {
    const urls: string[] = [];
    const fetch: typeof globalThis.fetch = async (input) => {
      urls.push(String(input));
      return new Response(md({ name: 's', description: 'ok' }));
    };
    const rows = Array.from({ length: 25 }, (_, i) => hit('o/r', `skill-${i}`));
    const out = await prefetchSkillDescriptions(rows, fetch);
    expect(out.filter((r) => r.description).length).toBe(20);
    expect(out[20]?.description).toBeUndefined();
    expect(new Set(urls.map((u) => u.split('/HEAD/')[1])).size).toBe(20);
  });

  it('evicts oldest cache entries past the max size', async () => {
    const fetch: typeof globalThis.fetch = async (input) => {
      const id = String(input).split('/skills/')[1]?.split('/')[0] ?? 's';
      return new Response(md({ name: id, description: id }));
    };
    await prefetchSkillDescriptions([hit('o/r', 'a'), hit('o/r', 'b')], fetch, { maxCache: 1 });
    expect(skillDescriptionCacheSize()).toBe(1);
  });
});
