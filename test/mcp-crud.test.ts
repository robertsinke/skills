import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { App } from '../src/app.js';
import { WRITE_TOOLS } from '../src/surface.js';
import { connect, raw, startFixtureApp } from './helpers.js';

const baseSha = 'c'.repeat(40);
const catalog = 'version: 1\ncategories: [engineering, product, knowledge, modes]\nskills:\n  alpha: {category: engineering, tags: [a]}\n  bulky:\n    category: engineering\n    tags: [old]\n';
const sources = { alpha: { repo: 'o/r', path: 'skills/a', ref: 'main', sha: 'a'.repeat(40), importedAt: '2026-01-01T00:00:00.000Z' } };
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
const md = '---\nname: New Skill\ndescription: A skill added over MCP.\n---\n\n# New\n';

function fake() {
  const writes: { path: string; body: any }[] = [];
  const fetcher: typeof fetch = async (input, init) => {
    const path = new URL(String(input)).pathname;
    if (init?.method === 'POST' || init?.method === 'PATCH') {
      writes.push({ path, body: JSON.parse(String(init.body)) });
      if (path.endsWith('/pulls')) return json({ html_url: 'https://github.com/o/r/pull/4', number: 4 });
      return json({ sha: 'd'.repeat(40) });
    }
    if (path.endsWith('/git/ref/heads/main')) return json({ object: { sha: baseSha } });
    if (path.endsWith(`/git/commits/${baseSha}`)) return json({ tree: { sha: 'e'.repeat(40) } });
    if (path.endsWith('/contents/skill-sources.json')) return json({ encoding: 'base64', content: Buffer.from(JSON.stringify(sources)).toString('base64') });
    if (/\/contents\/catalog(?:\.ts)?\.yaml$/.test(path)) return json({ encoding: 'base64', content: Buffer.from(catalog).toString('base64') });
    if (path.endsWith(`/git/trees/${baseSha}`)) return json({ tree: [
      { path: 'skills/alpha/SKILL.md', type: 'blob', mode: '100644', size: 20, sha: '1' },
      { path: 'skills/alpha/notes.txt', type: 'blob', mode: '100644', size: 4, sha: '2' },
    ] });
    return json({ message: 'unexpected request' }, 500);
  };
  return { fetcher, writes };
}

const noMainWrite = (writes: { path: string; body: any }[]): void => {
  const refs = writes.filter(w => w.path.endsWith('/git/refs')).map(w => w.body.ref as string);
  expect(refs.length).toBeGreaterThan(0);
  expect(refs.every(ref => ref.startsWith('refs/heads/skills-ui/'))).toBe(true);
  expect(refs).not.toContain('refs/heads/main');
  expect(writes.some(w => w.path.includes('/git/refs/heads/main'))).toBe(false);
  for (const pull of writes.filter(w => w.path.endsWith('/pulls'))) {
    expect(pull.body.base).toBe('main');
    expect(pull.body.head).not.toBe('main');
    expect(String(pull.body.head).startsWith('skills-ui/')).toBe(true);
  }
};

describe('MCP skill writes', () => {
  let app: App, locked: App, gh: ReturnType<typeof fake>;
  beforeAll(async () => {
    gh = fake();
    app = await startFixtureApp({ githubToken: 'test-token' }, { fetch: gh.fetcher });
    locked = await startFixtureApp({}, { fetch: gh.fetcher });
  });
  afterAll(async () => { await app.close(); await locked.close(); });

  it('marks create and update as writes, and delete as destructive', async () => {
    const client = await connect(app, { ext: false, era: '2025-11-25' });
    const tools = (await client.listTools()).tools;
    expect(tools.map(tool => tool.name).filter(name => (WRITE_TOOLS as readonly string[]).includes(name)).sort()).toEqual([...WRITE_TOOLS].sort());
    expect(tools.find(tool => tool.name === 'create_skill')?.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false });
    expect(tools.find(tool => tool.name === 'update_skill')?.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false });
    expect(tools.find(tool => tool.name === 'delete_skill')?.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true });
    expect(tools.find(tool => tool.name === 'list_skills')?.description).toContain('Read.');
    await client.close();
  });

  it('refuses /mcp without the bearer key', async () => {
    const denied = await raw(app, { auth: false, body: { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'x', version: '0' } } } });
    expect(denied.status).toBe(401);
  });

  it('create_skill opens a pull request and does not write main', async () => {
    const client = await connect(app, { ext: false, era: '2025-11-25' });
    gh.writes.length = 0;
    const created = await client.callTool({ name: 'create_skill', arguments: { skill_md: md, category: 'engineering', id: 'new-skill', tags: ['mcp'], files: [{ path: 'notes.txt', content: 'hello' }] } });
    expect(created.isError).not.toBe(true);
    const result = (created.structuredContent as { result: { url: string; branch: string } }).result;
    expect(result.url).toBe('https://github.com/o/r/pull/4');
    expect(result.branch.startsWith('skills-ui/')).toBe(true);
    const tree = gh.writes.find(w => w.path.endsWith('/git/trees'))!.body.tree;
    expect(tree).toContainEqual(expect.objectContaining({ path: 'skills/new-skill/SKILL.md' }));
    expect(tree).toContainEqual(expect.objectContaining({ path: 'skills/new-skill/notes.txt' }));
    expect(tree.some((entry: { path: string }) => entry.path === 'catalog.ts.yaml')).toBe(true);
    expect(tree.some((entry: { path: string }) => entry.path === 'skill-sources.json')).toBe(false);
    noMainWrite(gh.writes);
    await client.close();
  });

  it('create_skill rejects invalid skills before any GitHub write', async () => {
    const client = await connect(app, { ext: false, era: '2025-11-25' });
    const before = gh.writes.length;
    const bad = await client.callTool({ name: 'create_skill', arguments: { skill_md: '# no frontmatter', category: 'engineering', id: 'new-skill' } });
    expect(bad.isError).toBe(true);
    expect(JSON.stringify(bad.content)).toContain('frontmatter');
    const category = await client.callTool({ name: 'create_skill', arguments: { skill_md: md, category: 'nope', id: 'new-skill' } });
    expect(JSON.stringify(category.content)).toContain('Unknown category');
    const taken = await client.callTool({ name: 'create_skill', arguments: { skill_md: md, category: 'engineering', id: 'alpha' } });
    expect(JSON.stringify(taken.content)).toContain('already in the library');
    const escape = await client.callTool({ name: 'create_skill', arguments: { skill_md: md, category: 'engineering', id: 'new-skill', files: [{ path: '../package.json', content: 'x' }] } });
    expect(JSON.stringify(escape.content)).toContain('Invalid file path');
    expect(gh.writes.length).toBe(before);
    await client.close();
  });

  it('update_skill replaces text and files in a pull request', async () => {
    const client = await connect(app, { ext: false, era: '2025-11-25' });
    gh.writes.length = 0;
    const updated = await client.callTool({ name: 'update_skill', arguments: {
      skill_id: 'alpha',
      skill_md: '---\nname: alpha\ndescription: edited\n---\n',
      files: [{ path: 'extra.txt', content: 'more' }],
      remove_files: ['notes.txt'],
      category: 'product',
      tags: ['mcp'],
    } });
    expect(updated.isError).not.toBe(true);
    const tree = gh.writes.find(w => w.path.endsWith('/git/trees'))!.body.tree;
    expect(tree).toContainEqual(expect.objectContaining({ path: 'skills/alpha/SKILL.md', content: expect.stringContaining('description: edited') }));
    expect(tree).toContainEqual(expect.objectContaining({ path: 'skills/alpha/extra.txt', content: 'more' }));
    expect(tree).toContainEqual(expect.objectContaining({ path: 'skills/alpha/notes.txt', sha: null }));
    expect(tree.find((entry: { path: string }) => entry.path === 'catalog.ts.yaml').content).toContain('category: product');
    noMainWrite(gh.writes);
    await client.close();
  });

  it('update_skill rejects bad files and unknown skills without writing main', async () => {
    const client = await connect(app, { ext: false, era: '2025-11-25' });
    const before = gh.writes.length;
    const bad = await client.callTool({ name: 'update_skill', arguments: { skill_id: 'alpha', skill_md: 'nope' } });
    expect(JSON.stringify(bad.content)).toContain('frontmatter');
    const escape = await client.callTool({ name: 'update_skill', arguments: { skill_id: 'alpha', files: [{ path: '../../.env', content: 'x' }] } });
    expect(JSON.stringify(escape.content)).toContain('Invalid file path');
    const missing = await client.callTool({ name: 'update_skill', arguments: { skill_id: 'missing', category: 'product' } });
    expect(JSON.stringify(missing.content)).toContain('Unknown skill_id');
    const empty = await client.callTool({ name: 'update_skill', arguments: { skill_id: 'alpha' } });
    expect(JSON.stringify(empty.content)).toContain('Supply a change');
    expect(gh.writes.length).toBe(before);
    await client.close();
  });

  it('delete_skill removes the folder, catalog entry and source in a pull request', async () => {
    const client = await connect(app, { ext: false, era: '2025-11-25' });
    const before = gh.writes.length;
    const refused = await client.callTool({ name: 'delete_skill', arguments: { skill_id: 'alpha', confirm: 'no' } });
    expect(JSON.stringify(refused.content)).toContain('confirm must match');
    expect(gh.writes.length).toBe(before);
    gh.writes.length = 0;
    const deleted = await client.callTool({ name: 'delete_skill', arguments: { skill_id: 'alpha', confirm: 'alpha' } });
    expect(deleted.isError).not.toBe(true);
    const tree = gh.writes.find(w => w.path.endsWith('/git/trees'))!.body.tree;
    expect(tree).toContainEqual(expect.objectContaining({ path: 'skills/alpha/SKILL.md', sha: null }));
    expect(tree).toContainEqual(expect.objectContaining({ path: 'skills/alpha/notes.txt', sha: null }));
    expect(tree.find((entry: { path: string }) => entry.path === 'catalog.ts.yaml').content).not.toContain('alpha:');
    expect(JSON.parse(tree.find((entry: { path: string }) => entry.path === 'skill-sources.json').content).alpha).toBeUndefined();
    noMainWrite(gh.writes);
    await client.close();
  });

  it('writes fail closed when the GitHub token is missing', async () => {
    const client = await connect(locked, { ext: false, era: '2025-11-25' });
    const before = gh.writes.length;
    for (const [name, args] of [
      ['create_skill', { skill_md: md, category: 'engineering' }],
      ['update_skill', { skill_id: 'alpha', category: 'product' }],
      ['delete_skill', { skill_id: 'alpha', confirm: 'alpha' }],
    ] as const) {
      const result = await client.callTool({ name, arguments: args });
      expect(result.isError).toBe(true);
      expect(JSON.stringify(result.content)).toContain('SKILLS_GITHUB_TOKEN');
    }
    expect(gh.writes.length).toBe(before);
    await client.close();
  });
});
