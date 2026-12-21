import * as z from 'zod';
import { McpServer, ResourceTemplate, type ClientCapabilities } from '@modelcontextprotocol/server';
import type { SkillCatalog } from '@modelcontextprotocol/server/ext/skills';
import { SKILL_FILE, SkillError } from './catalog.js';
import type { CatalogSkillFiles } from './skillFiles.js';
import { GitHub } from './github.js';
import { suggestWithJev } from './jev.js';
import type { Library } from './library.js';
import { removePr, updateSkillPr } from './manage.js';
import type { PrContext, PrResult } from './pr.js';
import { cleanPath, uploadPr } from './upload.js';
import { currentUsageClient, type UsageTracker } from './usage.js';

export const SKILLS_EXT = 'io.modelcontextprotocol/skills';
export const COMPAT_TOOLS = ['list_skills', 'load_skill', 'read_skill_file'] as const;
export const WRITE_TOOLS = ['create_skill', 'update_skill', 'delete_skill'] as const;
export const SERVER_NAME = 'central-skills';

export const INSTRUCTIONS =
  'Library of agent skills, grouped by category. Call suggest_skills first with the user request, ' +
  'then load only the returned skills using load_skill or skills/get or resources/read as appropriate. ' +
  'Use list_skills as a fallback when available. Use read_skill_file or resources/read for supporting files ' +
  '(scripts, references, images, audio, fonts and any other file in the skill folder). ' +
  'list_skills, load_skill and read_skill_file are the read operations. ' +
  'create_skill, update_skill and delete_skill open a review pull request and do not write to main or to the server disk.';

export const hasSkillsExt = (caps: ClientCapabilities | Record<string, unknown> | undefined): boolean => {
  const ext = (caps as { extensions?: Record<string, unknown> } | undefined)?.extensions;
  return typeof ext === 'object' && ext !== null && SKILLS_EXT in ext;
};

export interface WriteDeps {
  token?: string;
  repo: string;
  base: string;
  categories: readonly string[];
  existingIds: ReadonlySet<string>;
  fetch?: typeof fetch;
}

export interface Deps {
  lib: Library;
  files: CatalogSkillFiles;
  catalog: SkillCatalog;
  version: string;
  /** TypeSafe key for suggest_skills. Empty means the tool fails instead of ranking locally. */
  typesafeApiKey?: string;
  fetch?: typeof fetch;
  /** Pull-request writes. The token is the same SKILLS_GITHUB_TOKEN the UI uses. Absent token: tools refuse. */
  writes?: WriteDeps;
  usage?: UsageTracker;
}

const noteUsage = (deps: Deps, skillId: string, kind: 'load' | 'file'): void => {
  try {
    const name = deps.lib.catalog.resolve(skillId).name;
    deps.usage?.record(name, kind, currentUsageClient() ?? 'unknown');
  } catch {
    /* counting must never fail a tool call */
  }
};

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
  mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', m4a: 'audio/mp4', flac: 'audio/flac',
  woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', otf: 'font/otf',
};
const mimeOf = (path: string): string => MIME[path.split('.').pop()?.toLowerCase() ?? ''] ?? 'application/octet-stream';
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

const skillFileResult = z.union([
  z.string(),
  z.object({ encoding: z.literal('base64'), mimeType: z.string(), data: z.string() }).strict(),
]);

/** Image and audio use the blocks models can see. Fonts and other bytes use an embedded resource, same blob as resources/read. */
function binaryContent(uri: string, mimeType: string, data: string) {
  if (mimeType.startsWith('image/')) return { type: 'image' as const, data, mimeType };
  if (mimeType.startsWith('audio/')) return { type: 'audio' as const, data, mimeType };
  return { type: 'resource' as const, resource: { uri, mimeType, blob: data } };
}

const toolError = (tool: string, exc: unknown): Error => new Error(`Error calling tool '${tool}': ${(exc as Error).message}`);

/**
 * One McpServer with the official skills extension, plus (when `withCompat`) the compat tools and the legacy
 * templates. Clients that declare the extension get `withCompat: false`: nothing duplicates what skills/list serves.
 */
export function buildServer(deps: Deps, opts: { withCompat: boolean }): McpServer {
  const { lib, files, catalog } = deps;
  const mcp = new McpServer({ name: SERVER_NAME, version: deps.version }, { instructions: INSTRUCTIONS });

  mcp.registerTool('suggest_skills', {
    title: 'Suggest Skills',
    description: 'Choose at most one skill for a user request and return its name, description, and URI. Already-loaded skills are excluded. An empty result means no skill applies. k is accepted for older clients and does not raise the limit above one.',
    inputSchema: z.object({ task: z.string(), loaded: z.array(z.string()).default([]), k: z.number().int().default(3) }).strict(),
    outputSchema: z.object({ result: z.array(z.object({ uri: z.string(), name: z.string(), description: z.string() })) }),
    annotations: { readOnlyHint: true },
  }, async ({ task, loaded, k }) => {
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
      });
    })().catch((exc: unknown) => { throw toolError('suggest_skills', exc); });
    const payload = { result };
    return { content: [{ type: 'text', text: JSON.stringify(payload) }], structuredContent: payload };
  });

  const prResult = z.object({
    url: z.string(), number: z.number(), branch: z.string(), files: z.number(),
    message: z.string(),
  });
  const fileInput = z.object({ path: z.string(), content: z.string(), executable: z.boolean().optional() }).strict();
  const opened = async (tool: string, fn: () => Promise<PrResult>) => {
    try {
      const result = await fn();
      const payload = { ...result, message: 'Opened a review pull request. Nothing was written to main.' };
      return { content: [{ type: 'text' as const, text: JSON.stringify(payload) }], structuredContent: { result: payload } };
    } catch (exc) {
      throw toolError(tool, exc);
    }
  };
  const prContext = (): PrContext => {
    const writes = deps.writes;
    if (!writes?.token) throw new Error('SKILLS_GITHUB_TOKEN is not set. This tool opens a pull request and does not write to main.');
    return {
      gh: new GitHub(writes.fetch ?? fetch, writes.token),
      targetRepo: writes.repo,
      base: writes.base,
      requestedBy: 'MCP client',
    };
  };
  const folderId = (skillId: string): string => {
    try { return deps.lib.catalog.resolve(skillId).folder; }
    catch (exc) { throw exc instanceof SkillError ? exc : new SkillError(`Unknown skill_id '${skillId}'`); }
  };

  mcp.registerTool('create_skill', {
    title: 'Create Skill',
    description: 'Create a skill by opening a review pull request. Accepts SKILL.md text, optional extra text files, and an optional id, category and tags. Nothing is written to main or to the server disk. The result is the pull request URL. Read skills with list_skills, load_skill and read_skill_file.',
    inputSchema: z.object({
      skill_md: z.string(),
      files: z.array(fileInput).optional(),
      id: z.string().optional(),
      category: z.string(),
      tags: z.array(z.string()).optional(),
    }).strict(),
    outputSchema: z.object({ result: prResult }),
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
  }, async ({ skill_md, files, id, category, tags }) => opened('create_skill', () => {
    const writes = deps.writes;
    if (!writes) throw new Error('Skill writes are not configured.');
    for (const file of files ?? []) {
      const clean = cleanPath(file.path);
      if (clean === null || clean !== file.path || clean === 'SKILL.md' || clean.toLowerCase() === 'skill.md') throw new Error(`Invalid file path '${file.path}'.`);
    }
    const body = {
      name: 'SKILL.md',
      files: [
        { path: 'SKILL.md', content: Buffer.from(skill_md, 'utf8').toString('base64') },
        ...(files ?? []).map((file) => ({ path: file.path, content: Buffer.from(file.content, 'utf8').toString('base64') })),
      ],
      ...(id ? { id } : {}),
      category,
      ...(tags ? { tags } : {}),
    };
    return uploadPr(prContext(), body, writes.categories, (folder) => writes.existingIds.has(folder));
  }));

  mcp.registerTool('update_skill', {
    title: 'Update Skill',
    description: 'Change a skill by opening a review pull request. Replaces SKILL.md when skill_md is set, writes or replaces extra text files, removes named files, and can change category and tags. Nothing is written to main or to the server disk. The result is the pull request URL. Read the current text with load_skill and read_skill_file.',
    inputSchema: z.object({
      skill_id: z.string(),
      skill_md: z.string().optional(),
      files: z.array(fileInput).optional(),
      remove_files: z.array(z.string()).optional(),
      category: z.string().optional(),
      tags: z.array(z.string()).optional(),
    }).strict(),
    outputSchema: z.object({ result: prResult }),
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
  }, async ({ skill_id, skill_md, files, remove_files, category, tags }) => opened('update_skill', () => {
    const writes = deps.writes;
    if (!writes) throw new Error('Skill writes are not configured.');
    return updateSkillPr(prContext(), folderId(skill_id), {
      ...(skill_md !== undefined ? { skillMd: skill_md } : {}),
      ...(files !== undefined ? { files } : {}),
      ...(remove_files !== undefined ? { removeFiles: remove_files } : {}),
      ...(category !== undefined ? { category } : {}),
      ...(tags !== undefined ? { tags } : {}),
    }, writes.categories);
  }));

  mcp.registerTool('delete_skill', {
    title: 'Delete Skill',
    description: 'Remove a skill by opening a review pull request. Deletes the skill folder, its catalog entry and its skill-sources.json entry, the same change as Remove in the web UI. confirm must be the skill folder id. Nothing is written to main or to the server disk. The result is the pull request URL.',
    inputSchema: z.object({ skill_id: z.string(), confirm: z.string() }).strict(),
    outputSchema: z.object({ result: prResult }),
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
  }, async ({ skill_id, confirm }) => opened('delete_skill', () => {
    const id = folderId(skill_id);
    if (confirm !== id && confirm !== skill_id) throw new Error('confirm must match the skill id.');
    return removePr(prContext(), id, { id, confirm: id });
  }));

  if (opts.withCompat) {
    const readOnly = { readOnlyHint: true };
    const wrapped = <T>(tool: string, fn: () => Promise<T>) => fn().catch((exc: unknown) => { throw toolError(tool, exc); });

    mcp.registerTool('list_skills', {
      title: 'List Skills',
      description: 'Read. List served skills: id (served name), category, tags, uri, description, and supporting file paths (relative to the skill folder). This does not change the library. create_skill, update_skill and delete_skill open a review pull request.',
      inputSchema: z.object({}).strict(),
      outputSchema: z.object({ result: z.array(z.record(z.string(), z.unknown())) }),
      annotations: readOnly,
    }, async () => {
      const result = await wrapped('list_skills', () => lib.listSkills());
      return { content: [{ type: 'text', text: JSON.stringify(result) }], structuredContent: { result } };
    });

    mcp.registerTool('load_skill', {
      title: 'Load Skill',
      description: "Read. Return the full SKILL.md of a skill. skill_id is a served name, e.g. 'ce-debug' (old folder ids like 'kw_plan' also work). This does not change the library.",
      inputSchema: z.object({ skill_id: z.string() }).strict(),
      outputSchema: z.object({ result: z.string() }),
      annotations: readOnly,
    }, async ({ skill_id }) => {
      const result = await wrapped('load_skill', () => lib.loadSkill(skill_id));
      noteUsage(deps, skill_id, 'load');
      return { content: [{ type: 'text', text: result }], structuredContent: { result } };
    });

    mcp.registerTool('read_skill_file', {
      title: 'Read Skill File',
      description: "Read. Return one file inside a skill folder, e.g. ('fix-your-skills', 'scripts/bench.sh') or ('design-taste-frontend', 'assets/objects/print-cards/fallback-dark.png'). UTF-8 text is the file text. A file that is not UTF-8 (an image, audio, a font, or other binary) is base64 in result.data with result.mimeType, and an image, audio, or resource block. This does not run the file or change the library.",
      inputSchema: z.object({ skill_id: z.string(), relative_path: z.string() }).strict(),
      outputSchema: z.object({ result: skillFileResult }),
      annotations: readOnly,
    }, async ({ skill_id, relative_path }) => {
      const opened = await wrapped('read_skill_file', () => lib.openSkillFile(skill_id, relative_path));
      noteUsage(deps, skill_id, 'file');
      if (opened.text !== undefined) return { content: [{ type: 'text', text: opened.text }], structuredContent: { result: opened.text } };
      const mimeType = mimeOf(opened.rel);
      const data = opened.bytes.toString('base64');
      const result = { encoding: 'base64' as const, mimeType, data };
      return { content: [binaryContent(`skill://${opened.entry.path}/${opened.rel}`, mimeType, data)], structuredContent: { result } };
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
        const opened = await lib.openSkillUri(path);
        noteUsage(deps, opened.entry.name, opened.kind === 'skill' ? 'load' : 'file');
        if (opened.kind === 'binary') return { contents: [{ uri: uri.href, mimeType: mimeOf(opened.rel), blob: opened.bytes.toString('base64') }] };
        return { contents: [{ uri: uri.href, mimeType, text: opened.text }] };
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
