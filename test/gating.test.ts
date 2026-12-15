import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { SkillsClient } from '@modelcontextprotocol/client/ext/skills';
import { CLIENT_CAPABILITIES_META_KEY } from '@modelcontextprotocol/client';
import type { App } from '../src/app.js';
import { GUARD_MESSAGE, legacyExtClient, modernExtClient } from '../src/router.js';
import { COMPAT_TOOLS, INSTRUCTIONS, SKILLS_EXT, WRITE_TOOLS } from '../src/surface.js';
import { ERAS, FIXTURE_SKILLS, KEY, connect, extCaps, initializeBody, legacyInit, raw, rpc, startFixtureApp } from './helpers.js';

let app: App;
beforeAll(async () => { app = await startFixtureApp(); });
afterAll(async () => { await app.close(); });

const sha = (p: string) => createHash('sha256').update(readFileSync(p)).digest('hex');
const names = async (c: Awaited<ReturnType<typeof connect>>) => (await c.listTools()).tools.map((t) => t.name);

for (const era of ERAS) {
  describe(`era ${era}`, () => {
    it('extension client: compat tools and legacy templates hidden, skills/list works, digests verify', async () => {
      const c = await connect(app, { ext: true, era });
      expect(await names(c)).toEqual(['suggest_skills', ...WRITE_TOOLS]);
      const tpl = (await c.listResourceTemplates()).resourceTemplates;
      expect(tpl.map((t) => t.name)).toEqual([SKILLS_EXT]);
      const sc = new SkillsClient(c);
      expect(sc.supported).toBe(true);
      const { skills } = await sc.list();
      const byName = new Map(skills.map((s) => [s.frontmatter.name, s]));
      expect([...byName.keys()].sort()).toEqual(['alpha', 'blockdesc', 'bulky', 'crlf', 'kw-plan', 'nest', 'nested']);
      expect(byName.has('nested')).toBe(true); // Nested metadata is flattened in memory for every skill.
      expect(byName.get('kw-plan')!.uri).toBe('skill://knowledge/kw-plan/SKILL.md');
      for (const s of skills) await sc.read(s); // throws SkillVerificationError on digest / size / frontmatter mismatch
      // published digest is the sha256 of the REWRITTEN bytes, not of the disk bytes
      const kw = byName.get('kw-plan')!;
      const res = kw.resources === 'dynamic' ? [] : kw.resources;
      const skillMd = res.find((r) => r.uri.endsWith('/SKILL.md'));
      expect(skillMd?.digest).toBeDefined();
      expect(skillMd!.digest).not.toBe(`sha256:${sha(`${FIXTURE_SKILLS}/kw_plan/SKILL.md`)}`);
      // the real skill content differs only by the name line
      const body = (await c.readResource({ uri: 'skill://knowledge/kw-plan/SKILL.md' })).contents[0] as { text: string };
      expect(body.text).toBe('---\nname: kw-plan\ndescription: Folder name differs from the served name.\n---\n# kw plan\n');
      await c.close();
    });

    it('extension client calling a hidden compat tool gets a clear refusal', async () => {
      const c = await connect(app, { ext: true, era });
      for (const tool of COMPAT_TOOLS) {
        const err = await c.callTool({ name: tool, arguments: tool === 'list_skills' ? {} : { skill_id: 'alpha', relative_path: 'x' } }).then(() => undefined, (e: Error) => e);
        expect(err?.message).toContain(GUARD_MESSAGE(tool));
        expect(err?.message).toContain('skills/list');
      }
      await c.close();
    });

    it('plain client: compat tools and legacy templates present, outputs match the Python shape', async () => {
      const c = await connect(app, { ext: false, era });
      expect((await names(c)).sort()).toEqual([...COMPAT_TOOLS, 'suggest_skills', ...WRITE_TOOLS].sort());
      const tpl = (await c.listResourceTemplates()).resourceTemplates;
      expect(tpl.map((t) => [t.name, t.uriTemplate])).toEqual([
        ['skill_resource', 'skill://{skill_id*}'],
        ['skill_file_resource', 'skill://{skill_id*}/{relative_path*}'],
        [SKILLS_EXT, 'skill://{+path}'],
      ]);
      const list = await c.callTool({ name: 'list_skills', arguments: {} });
      const result = (list.structuredContent as { result: { id: string }[] }).result;
      expect(result.map((s) => s.id)).toEqual(['alpha', 'blockdesc', 'bulky', 'crlf', 'kw-plan', 'nest', 'nested']);
      expect(JSON.parse((list.content[0] as { text: string }).text)).toEqual(result);
      const load = await c.callTool({ name: 'load_skill', arguments: { skill_id: 'kw_plan' } });
      expect((load.content[0] as { text: string }).text).toContain('name: kw:plan'); // disk bytes
      expect(load.structuredContent).toEqual({ result: (load.content[0] as { text: string }).text });
      const err = await c.callTool({ name: 'load_skill', arguments: { skill_id: 'hidden' } });
      expect(err.isError).toBe(true);
      expect((err.content[0] as { text: string }).text).toBe("Error calling tool 'load_skill': Unknown skill_id 'hidden'");
      const bad = await c.callTool({ name: 'read_skill_file', arguments: { skill_id: 'alpha', relative_path: '../x' } });
      expect((bad.content[0] as { text: string }).text).toBe("Error calling tool 'read_skill_file': Invalid relative_path '../x': path escapes skill 'alpha'");
      await c.close();
    });

    it('plain client: all compat tools reject unknown arguments and advertise closed schemas', async () => {
      const c = await connect(app, { ext: false, era });
      try {
        const tools = (await c.listTools()).tools;
        for (const name of COMPAT_TOOLS) {
          expect(tools.find((t) => t.name === name)?.inputSchema.additionalProperties).toBe(false);
          const args = name === 'list_skills' ? {} : name === 'load_skill'
            ? { skill_id: 'alpha' } : { skill_id: 'alpha', relative_path: 'references/guide.md' };
          expect((await c.callTool({ name, arguments: args })).isError).not.toBe(true);
          const bad = await c.callTool({ name, arguments: { ...args, unexpected: true } });
          expect(bad.isError).toBe(true);
          expect(JSON.stringify(bad.content)).toContain('unexpected');
        }
      } finally { await c.close(); }
    });

    it('plain client: read_skill_file returns UTF-8 text unchanged and binary files as base64', async () => {
      const c = await connect(app, { ext: false, era });
      const textOf = async (relative_path: string) => {
        const res = await c.callTool({ name: 'read_skill_file', arguments: { skill_id: 'alpha', relative_path } });
        expect(res.isError).not.toBe(true);
        return res;
      };
      const guide = await textOf('references/guide.md');
      expect(guide.content).toEqual([{ type: 'text', text: '# Guide\nBody.\n' }]);
      expect(guide.structuredContent).toEqual({ result: '# Guide\nBody.\n' });
      const script = readFileSync(`${FIXTURE_SKILLS}/alpha/scripts/run.sh`, 'utf8');
      const run = await textOf('scripts/run.sh');
      expect(run.content).toEqual([{ type: 'text', text: script }]);
      expect(run.structuredContent).toEqual({ result: script });

      const png = readFileSync(`${FIXTURE_SKILLS}/alpha/assets/dot.png`);
      const image = await textOf('assets/dot.png');
      expect(image.content).toEqual([{ type: 'image', data: png.toString('base64'), mimeType: 'image/png' }]);
      expect(image.structuredContent).toEqual({ result: { encoding: 'base64', mimeType: 'image/png', data: png.toString('base64') } });

      const wav = readFileSync(`${FIXTURE_SKILLS}/alpha/assets/beep.wav`);
      const audio = await textOf('assets/beep.wav');
      expect(audio.content).toEqual([{ type: 'audio', data: wav.toString('base64'), mimeType: 'audio/wav' }]);
      expect(audio.structuredContent).toEqual({ result: { encoding: 'base64', mimeType: 'audio/wav', data: wav.toString('base64') } });

      const font = readFileSync(`${FIXTURE_SKILLS}/alpha/assets/mark.woff2`);
      const woff = await textOf('assets/mark.woff2');
      expect(woff.content).toEqual([{
        type: 'resource',
        resource: { uri: 'skill://engineering/alpha/assets/mark.woff2', mimeType: 'font/woff2', blob: font.toString('base64') },
      }]);
      expect(woff.structuredContent).toEqual({ result: { encoding: 'base64', mimeType: 'font/woff2', data: font.toString('base64') } });

      const logo = readFileSync(`${FIXTURE_SKILLS}/alpha/assets/logo.bin`);
      const bin = await textOf('assets/logo.bin');
      expect((bin.content[0] as { type: string }).type).toBe('resource');
      expect(bin.structuredContent).toEqual({ result: { encoding: 'base64', mimeType: 'application/octet-stream', data: logo.toString('base64') } });
      await c.close();
    });

    it('plain client: legacy templates serve every URI form, concrete category paths win', async () => {
      const c = await connect(app, { ext: false, era });
      const read = async (uri: string) => (await c.readResource({ uri })).contents[0] as { text?: string; blob?: string; mimeType?: string };
      const disk = readFileSync(`${FIXTURE_SKILLS}/kw_plan/SKILL.md`, 'utf8');
      expect((await read('skill://kw-plan')).text).toBe(disk);
      expect((await read('skill://kw_plan')).text).toBe(disk);
      expect((await read('skill://kw-plan/SKILL.md')).text).toBe(disk);
      expect((await read('skill://knowledge/kw-plan')).text).toBe(disk);
      expect((await read('skill://knowledge/kw-plan/SKILL.md')).text).toContain('name: kw-plan'); // extension bytes
      expect((await read('skill://alpha/references/guide.md')).text).toBe('# Guide\nBody.\n');
      const bin = await read('skill://engineering/alpha/assets/logo.bin');
      expect(bin.mimeType).toBe('application/octet-stream');
      expect(Buffer.from(bin.blob as string, 'base64')).toEqual(readFileSync(`${FIXTURE_SKILLS}/alpha/assets/logo.bin`));
      const flat = await read('skill://alpha/assets/logo.bin');
      expect(Buffer.from(flat.blob as string, 'base64')).toEqual(readFileSync(`${FIXTURE_SKILLS}/alpha/assets/logo.bin`));
      const png = await read('skill://engineering/alpha/assets/dot.png');
      expect(png.mimeType).toBe('image/png');
      expect(Buffer.from(png.blob as string, 'base64')).toEqual(readFileSync(`${FIXTURE_SKILLS}/alpha/assets/dot.png`));
      const wav = await read('skill://engineering/alpha/assets/beep.wav');
      expect(wav.mimeType).toBe('audio/wav');
      const font = await read('skill://alpha/assets/mark.woff2');
      expect(font.mimeType).toBe('font/woff2');
      expect(Buffer.from(font.blob as string, 'base64')).toEqual(readFileSync(`${FIXTURE_SKILLS}/alpha/assets/mark.woff2`));
      await expect(read('skill://hidden')).rejects.toThrow("Error reading resource 'skill://hidden': No skill matches resource path 'hidden'");
      await expect(read('skill://alpha/nope.md')).rejects.toThrow("File 'nope.md' not found in skill 'alpha'");
      await expect(read('skill://modes/hidden/SKILL.md')).rejects.toThrow('No skill matches');
      await c.close();
    });

    it('server instructions describe skill selection', async () => {
      const c = await connect(app, { ext: false, era });
      expect(c.getInstructions()).toBe(INSTRUCTIONS);
      expect(INSTRUCTIONS).toContain('Call suggest_skills first');
      await c.close();
    });
  });
}

describe('clients whose capabilities are unknown get the full compat set', () => {
  const full = [...COMPAT_TOOLS, 'suggest_skills', ...WRITE_TOOLS].sort();

  const tamper = (edit: (meta: Record<string, unknown>) => void): typeof fetch => async (input, init) => {
    const msg = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    if (msg?.method === 'tools/list' && msg.params?._meta) {
      edit(msg.params._meta);
      return fetch(input, { ...init, body: JSON.stringify(msg) });
    }
    return fetch(input, init);
  };

  it('modern: capabilities absent or garbage in _meta are refused by the SDK with a protocol error, not a 5xx', async () => {
    for (const edit of [(m: Record<string, unknown>) => { delete m[CLIENT_CAPABILITIES_META_KEY]; }, (m: Record<string, unknown>) => { m[CLIENT_CAPABILITIES_META_KEY] = 'not-an-object'; }]) {
      const c = await connect(app, { ext: true, era: '2026-07-28', fetch: tamper(edit) });
      await expect(c.listTools()).rejects.toThrow('Invalid _meta envelope');
      await c.close();
    }
    const after = await connect(app, { ext: false, era: '2026-07-28' }); // the server is still fine
    expect((await names(after)).sort()).toEqual(full);
    await after.close();
  });

  it('modern: the capability reader treats every unreadable shape as unknown (extension absent => full compat set)', () => {
    const key = CLIENT_CAPABILITIES_META_KEY;
    const unreadable: unknown[] = [undefined, null, [], 'x', 5, {}, { params: null }, { params: { _meta: 'x' } }, { params: { _meta: {} } },
      { params: { _meta: { [key]: 'x' } } }, { params: { _meta: { [key]: null } } }, { params: { _meta: { [key]: { extensions: 'x' } } } },
      { params: { _meta: { [key]: { extensions: [SKILLS_EXT] } } } }, [{ params: { _meta: { [key]: { extensions: {} } } } }]];
    for (const body of unreadable) expect(modernExtClient(body)).toBe(false);
    expect(modernExtClient({ params: { _meta: { [key]: { extensions: { [SKILLS_EXT]: {} } } } } })).toBe(true);
    expect(modernExtClient([{ params: { _meta: { [key]: { extensions: { [SKILLS_EXT]: {} } } } } }])).toBe(true);
    for (const body of [undefined, null, 'x', [], { params: { capabilities: 'x' } }, { params: { capabilities: { extensions: null } } }]) expect(legacyExtClient(body)).toBe(false);
  });

  it('modern: _meta missing entirely, and an unparseable body, never hide tools or crash', async () => {
    const noMeta = await raw(app, { body: rpc(5, 'tools/list'), headers: { 'mcp-protocol-version': '2026-07-28' } });
    expect([200, 400, 404]).toContain(noMeta.status); // whichever the SDK decides, it must not be a 5xx
    const junk = await fetch(app.url, { method: 'POST', headers: { authorization: `Bearer ${KEY}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: '{not json' });
    expect(junk.status).toBeLessThan(500);
    await junk.text();
  });

  it('legacy: a client that never sends notifications/initialized and declares no extension sees the full set', async () => {
    const sid = await legacyInit(app, {}); // no initialized notification follows
    const r = await raw(app, { body: rpc(2, 'tools/list'), headers: { 'mcp-session-id': sid } });
    expect(r.status).toBe(200);
    expect((r.body.result.tools as { name: string }[]).map((t) => t.name).sort()).toEqual(full);
    const t = await raw(app, { body: rpc(3, 'resources/templates/list'), headers: { 'mcp-session-id': sid } });
    expect((t.body.result.resourceTemplates as { name: string }[]).map((x) => x.name)).toContain('skill_resource');
  });

  it('legacy: a client that declares the extension at initialize is known even without notifications/initialized', async () => {
    const sid = await legacyInit(app, extCaps);
    const r = await raw(app, { body: rpc(2, 'tools/list'), headers: { 'mcp-session-id': sid } });
    expect(r.body.result.tools.map((t: { name: string }) => t.name)).toEqual(['suggest_skills', ...WRITE_TOOLS]);
  });

  it('legacy: initialize with unparseable capabilities counts as unknown', async () => {
    const r = await raw(app, { body: { ...initializeBody(), params: { ...initializeBody().params, capabilities: 'garbage' } } });
    // SDK may reject the malformed initialize; if it accepts, the compat set must be present
    if (r.status === 200) {
      const sid = r.headers.get('mcp-session-id') as string;
      const l = await raw(app, { body: rpc(2, 'tools/list'), headers: { 'mcp-session-id': sid } });
      expect((l.body.result.tools as { name: string }[]).length).toBe(full.length);
    } else expect(r.status).toBeLessThan(500);
  });
});

describe('hidden-tool call guard (crafted requests)', () => {
  it('legacy session: crafted tools/call of list_skills by an extension client is refused with a clear message', async () => {
    const sid = await legacyInit(app, extCaps);
    const r = await raw(app, { body: rpc(9, 'tools/call', { name: 'list_skills', arguments: {} }), headers: { 'mcp-session-id': sid } });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ jsonrpc: '2.0', id: 9, error: { code: -32602 } });
    expect(r.body.error.message).toBe(GUARD_MESSAGE('list_skills'));
    expect(r.body.error.message).toContain(SKILLS_EXT);
  });

  it('modern request: crafted tools/call with the extension in _meta is refused', async () => {
    const meta = { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', [CLIENT_CAPABILITIES_META_KEY]: extCaps };
    const r = await raw(app, { body: rpc(4, 'tools/call', { name: 'load_skill', arguments: { skill_id: 'alpha' }, _meta: meta }), headers: { 'mcp-protocol-version': '2026-07-28' } });
    expect(r.body.error.message).toBe(GUARD_MESSAGE('load_skill'));
  });

  it('a plain client is never refused, and other unknown tools get the SDK error', async () => {
    const sid = await legacyInit(app, {});
    const ok = await raw(app, { body: rpc(2, 'tools/call', { name: 'list_skills', arguments: {} }), headers: { 'mcp-session-id': sid } });
    expect(ok.body.result.isError).not.toBe(true);
    const extSid = await legacyInit(app, extCaps);
    const other = await raw(app, { body: rpc(3, 'tools/call', { name: 'zzz', arguments: {} }), headers: { 'mcp-session-id': extSid } });
    expect(other.body.error.message).toContain('Tool zzz not found');
  });
});
