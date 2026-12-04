import * as z from 'zod';
import { McpServer, ResourceTemplate, type ClientCapabilities } from '@modelcontextprotocol/server';
import type { SkillCatalog } from '@modelcontextprotocol/server/ext/skills';
import { SKILL_FILE, SkillError } from './catalog.js';
import type { CatalogSkillFiles } from './skillFiles.js';
import type { Library } from './library.js';
import { suggestWithJev } from './jev.js';
import { resolveAgent, type AgentPrefs } from './agents.js';

export const SKILLS_EXT = 'io.modelcontextprotocol/skills';
export const COMPAT_TOOLS = ['list_skills', 'load_skill', 'read_skill_file'] as const;
export const SERVER_NAME = 'central-skills';

export const INSTRUCTIONS =
  'Read-only library of agent skills, grouped by category. Call suggest_skills first with the user request, ' +
  'then load only the returned skills using load_skill or skills/get or resources/read as appropriate. ' +
  'Use list_skills as a fallback when available. Use read_skill_file or resources/read for supporting files.';

export const hasSkillsExt = (caps: ClientCapabilities | Record<string, unknown> | undefined): boolean => {
  const ext = (caps as { extensions?: Record<string, unknown> } | undefined)?.extensions;
  return typeof ext === 'object' && ext !== null && SKILLS_EXT in ext;
};

export interface Deps {
  lib: Library;
  files: CatalogSkillFiles;
  catalog: SkillCatalog;
  version: string;
  /** TypeSafe key for suggest_skills. Empty means the tool fails instead of ranking locally. */
  typesafeApiKey?: string;
  /** Experimental. Present only when SKILLS_AGENT_PREFS=true. */
  agentPrefs?: AgentPrefs;
  fetch?: typeof fetch;
}

/** `{name*}` in the Python server matches across slashes. The SDK's own `{name*}` is one segment, so match by regex. */
class WideTemplate {
  readonly #re: RegExp;
  constructor(
    private readonly text: string,
    re: string,
  ) {
    this.#re = new RegExp(re);
  }
  match(uri: string): Record<string, string> | null {
    const m = this.#re.exec(uri);
    return m?.groups ? { ...m.groups } : null;
  }
  toString(): string {
    return this.text;
  }
}

const MIME: Record<string, string> = {
  md: 'text/markdown', json: 'application/json', html: 'text/html', txt: 'text/plain', yaml: 'application/yaml',
  yml: 'application/yaml', css: 'text/css', js: 'text/javascript', ts: 'text/typescript', svg: 'image/svg+xml',
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', pdf: 'application/pdf',
};
const mimeOf = (path: string): string => MIME[path.split('.').pop()?.toLowerCase() ?? ''] ?? 'application/octet-stream';
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

const toolError = (tool: string, exc: unknown): Error => new Error(`Error calling tool '${tool}': ${(exc as Error).message}`);

/**
 * One McpServer with the official skills extension, plus (when `withCompat`) the compat tools and the legacy
 * templates. Clients that declare the extension get `withCompat: false`: nothing duplicates what skills/list serves.
 */
export function buildServer(deps: Deps, opts: { withCompat: boolean }): McpServer {
  const { lib, files, catalog } = deps;
  const mcp = new McpServer({ name: SERVER_NAME, version: deps.version }, { instructions: INSTRUCTIONS });

  const prefs = deps.agentPrefs;
  const resultItem = z.object({ uri: z.string(), name: z.string(), score: z.number(), reason: z.string() });
  const base = { task: z.string(), loaded: z.array(z.string()).default([]), k: z.number().int().default(3) };
  mcp.registerTool('suggest_skills', {
    title: 'Suggest Skills',
    description: 'Choose at most one skill for a user request. A gate ranks the catalog, then a second call re-reads the shortlist against each skill. Already-loaded skills are excluded. An empty result means none applies. k is accepted for older clients and does not raise the limit above one.' +
      (prefs ? ' Optional agent_id (a stable slug for the calling agent) nudges relevance toward that agent\'s usual categories; it never restricts or authorises a skill.' : ''),
    inputSchema: z.object(prefs ? { ...base, agent_id: z.string().max(200).optional() } : base).strict(),
    outputSchema: z.object(prefs
      ? { result: z.array(resultItem), debug: z.object({ agent: z.string(), categories: z.array(z.string()), preferenceApplied: z.boolean(), shortlist: z.array(z.string()) }) }
      : { result: z.array(resultItem) }),
    annotations: { readOnlyHint: true },
  }, async (args) => {
    const { task, loaded, k } = args;
    const agentId = (args as { agent_id?: string }).agent_id;
    const resolution = prefs ? resolveAgent(prefs, agentId) : undefined;
    let trace = { shortlist: [] as string[], preferenceApplied: false };
    const result = await (async () => {
      if (k <= 0) return [];
      const apiKey = deps.typesafeApiKey?.trim() ?? '';
      if (!apiKey) throw new Error('TYPESAFE_API_KEY is not set');
      return suggestWithJev(task, await lib.listSkills(), loaded, {
        apiKey,
        ...(deps.fetch ? { fetcher: deps.fetch } : {}),
        loadMarkdown: async (name) => {
          try { return await lib.loadSkill(name); } catch { return null; }
        },
        ...(resolution ? { preferredCategories: resolution.categories, onTrace: (t: typeof trace) => { trace = t; } } : {}),
      });
    })().catch((exc: unknown) => { throw toolError('suggest_skills', exc); });
    const structured = resolution
      ? { result, debug: { agent: resolution.agent, categories: resolution.categories, preferenceApplied: trace.preferenceApplied, shortlist: trace.shortlist } }
      : { result };
    return { content: [{ type: 'text', text: JSON.stringify(result) }], structuredContent: structured };
  });

  if (opts.withCompat) {
    const readOnly = { readOnlyHint: true };
    const wrapped = <T>(tool: string, fn: () => Promise<T>) => fn().catch((exc: unknown) => { throw toolError(tool, exc); });

    mcp.registerTool('list_skills', {
      title: 'List Skills',
      description: 'List served skills: id (served name), category, tags, uri, description, and supporting file paths (relative to the skill folder).',
      inputSchema: z.object({}).strict(),
      outputSchema: z.object({ result: z.array(z.record(z.string(), z.unknown())) }),
      annotations: readOnly,
    }, async () => {
      const result = await wrapped('list_skills', () => lib.listSkills());
      return { content: [{ type: 'text', text: JSON.stringify(result) }], structuredContent: { result } };
    });

    mcp.registerTool('load_skill', {
      title: 'Load Skill',
      description: "Return the full SKILL.md of a skill. skill_id is a served name, e.g. 'ce-debug' (old folder ids like 'kw_plan' also work).",
      inputSchema: z.object({ skill_id: z.string() }).strict(),
      outputSchema: z.object({ result: z.string() }),
      annotations: readOnly,
    }, async ({ skill_id }) => {
      const result = await wrapped('load_skill', () => lib.loadSkill(skill_id));
      return { content: [{ type: 'text', text: result }], structuredContent: { result } };
    });

    mcp.registerTool('read_skill_file', {
      title: 'Read Skill File',
      description: "Return the text of a supporting file inside a skill folder, e.g. ('fix-your-skills', 'reference/method.md').",
      inputSchema: z.object({ skill_id: z.string(), relative_path: z.string() }).strict(),
      outputSchema: z.object({ result: z.string() }),
      annotations: readOnly,
    }, async ({ skill_id, relative_path }) => {
      const result = await wrapped('read_skill_file', () => lib.readSkillFile(skill_id, relative_path));
      return { content: [{ type: 'text', text: result }], structuredContent: { result } };
    });

    // Registered BEFORE catalog.attach so they match first (the SDK takes the first matching template).
    // They serve every skill:// URI for plain clients: concrete category paths exactly as the extension does,
    // everything else (served name, old folder id, category path of a bare skill) through the shared resolver.
    const read = async (uri: URL, mimeType: string) => {
      try {
        const path = uri.href.slice('skill://'.length).replace(/^\/+|\/+$/g, '');
        const [cat, name, ...rest] = path.split('/');
        const rel = rest.join('/');
        if (rel !== '' && files.has(`${cat}/${name}`, rel)) {
          const bytes = await files.read(path);
          try {
            return { contents: [{ uri: uri.href, mimeType: mimeOf(rel), text: utf8.decode(bytes) }] };
          } catch {
            return { contents: [{ uri: uri.href, mimeType: mimeOf(rel), blob: Buffer.from(bytes).toString('base64') }] };
          }
        }
        return { contents: [{ uri: uri.href, mimeType, text: await lib.readSkillUri(path) }] };
      } catch (exc) {
        const msg = exc instanceof SkillError ? exc.message : (exc as Error).message;
        throw new Error(`Error reading resource '${uri.href}': ${msg}`);
      }
    };
    const tpl = (text: string, re: string) => new ResourceTemplate(new WideTemplate(text, re) as never, { list: undefined });
    mcp.registerResource('skill_resource', tpl('skill://{skill_id*}', '^skill://(?<skill_id>.+)$'),
      { description: 'SKILL.md of a skill (mirrors load_skill).', mimeType: 'text/markdown' },
      (uri) => read(uri, 'text/markdown'));
    mcp.registerResource('skill_file_resource', tpl('skill://{skill_id*}/{relative_path*}', '^skill://(?<skill_id>.+)/(?<relative_path>.+)$'),
      { description: 'Supporting file of a skill (mirrors read_skill_file).', mimeType: 'text/plain' },
      (uri) => read(uri, 'text/plain'));
  }

  catalog.attach(mcp);
  return mcp;
}

export { SKILL_FILE };
