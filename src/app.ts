import { createServer, type Server as HttpServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { CatalogError, SkillError } from './catalog.js';
import { toNodeHandler } from '@modelcontextprotocol/node';
import { SkillCatalog } from '@modelcontextprotocol/server/ext/skills';
import { UNAUTHORIZED_BODY, UNAUTHORIZED_HEADERS, isAuthorized } from './auth.js';
import { CatalogSkillFiles } from './skillFiles.js';
import { Library } from './library.js';
import { createRouter, type Router } from './router.js';
import type { Config } from './config.js';
import { createStalenessReader } from './staleness.js';
import { handleApi, isApiPath } from './api.js';
import { stopPrTracker } from './prTracker.js';
import { DEFAULT_BASE, DEFAULT_REPO } from './pr.js';
import { currentUsageClient, UsageTracker, usageFromSkillPath } from './usage.js';

export interface App {
  url: string;
  port: number;
  library: Library;
  files: CatalogSkillFiles;
  router: Router;
  warnings: string[];
  close(): Promise<void>;
}

export const VERSION = '0.1.0';

export async function startApp(cfg: Config, log: (msg: string) => void = () => {}, opts: { now?: () => number; fetch?: typeof fetch; typesafeFetch?: typeof fetch } = {}): Promise<App> {
  const library = await Library.load(cfg.skillsDir, cfg.catalogFile);
  const uncataloged = await library.uncataloged();
  if (uncataloged.length > 0 && !cfg.allowUncataloged) {
    // A catalog that lost entries (PR #41 left one of 125) must fail the deploy, not serve a fraction of the library.
    const shown = uncataloged.slice(0, 10).map((f) => `skills/${f}`).join(', ');
    throw new CatalogError(`incomplete catalog: ${uncataloged.length} of ${uncataloged.length + library.catalog.entries.length} skill folders have no catalog.ts.yaml entry (${shown}${uncataloged.length > 10 ? ', ...' : ''}). Refusing to start; set ALLOW_UNCATALOGED=true to override.`);
  }
  for (const folder of uncataloged) log(`WARN: skills/${folder} has no catalog.ts.yaml entry: not served`);

  const warnings: string[] = [];
  const warn = (msg: string): void => { warnings.push(msg); log(`WARN: ${msg}`); };
  const usage = await UsageTracker.open(cfg.usageDataDir, log);
  const files = await CatalogSkillFiles.create(library, warn, (path) => {
    const client = currentUsageClient();
    if (!client) return;
    const hit = usageFromSkillPath(path);
    if (hit) usage.record(hit.skillId, hit.kind, client);
  });
  // Not strict: a skill that breaks a spec limit is dropped from the extension with a warning
  // and stays reachable through the compat tools and templates.
  const catalog = await SkillCatalog.load(files, { onWarning: (w) => warn(`${w.path}: ${w.message}`) });

  const router = createRouter({
    deps: {
      lib: library,
      files,
      catalog,
      version: VERSION,
      ...(cfg.typesafeApiKey ? { typesafeApiKey: cfg.typesafeApiKey } : {}),
      ...(opts.typesafeFetch ? { fetch: opts.typesafeFetch } : {}),
      writes: {
        repo: cfg.githubRepo ?? DEFAULT_REPO,
        base: cfg.githubBase ?? DEFAULT_BASE,
        categories: library.catalog.categories,
        existingIds: new Set(library.catalog.entries.map((entry) => entry.folder)),
        ...(cfg.githubToken ? { token: cfg.githubToken } : {}),
        ...(opts.fetch ? { fetch: opts.fetch } : {}),
      },
      usage,
    },
    sessionTtlMs: cfg.sessionTtlMs,
    sessionSweepMs: cfg.sessionSweepMs,
    maxSessions: cfg.maxSessions,
    ...(opts.now ? { now: opts.now } : {}),
  });
  const handle = toNodeHandler({ fetch: (req: Request) => router.fetch(req) });

  const readStaleness = createStalenessReader(opts.fetch ?? fetch, cfg.githubRepo ?? DEFAULT_REPO, cfg.githubToken);
  const http: HttpServer = createServer((req, res) => {
    const path = (req.url ?? '/').split('?')[0] ?? '/';
    // Explicit opt-in for platform liveness. Default routing has no open route.
    if (cfg.enableHealthz && path === '/healthz' && (req.method === 'GET' || req.method === 'HEAD')) {
      res.writeHead(200, { 'content-type': 'application/json' }).end(req.method === 'HEAD' ? undefined : '{"status":"ok"}');
      return;
    }
    if (isApiPath(path)) {
      handleApi(req, res, path, cfg, library, opts.fetch ?? fetch, readStaleness, usage).catch((exc: unknown) => {
        log(`ERROR: ${String(exc)}`);
        if (!res.headersSent) res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' });
        res.end('Internal Server Error');
      });
      return;
    }
    if (path !== '/mcp' && path !== '/healthz') {
      void serveUi(req.method, path, library).then(({ status, type, body, headers }) => {
        res.writeHead(status, { 'content-type': type, 'x-content-type-options': 'nosniff', 'cache-control': 'no-store, no-cache, must-revalidate', 'cdn-cache-control': 'no-store', ...headers }).end(body);
      }).catch((exc: unknown) => {
        log(`ERROR: ${String(exc)}`);
        res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' }).end('Internal Server Error');
      });
      return;
    }
    if (!isAuthorized(req.headers.authorization, cfg.apiKey)) {
      res.writeHead(401, { ...UNAUTHORIZED_HEADERS, 'content-length': Buffer.byteLength(UNAUTHORIZED_BODY) }).end(UNAUTHORIZED_BODY);
      return;
    }
    if (path !== '/mcp') {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('Not Found');
      return;
    }
    handle(req, res).catch((exc: unknown) => {
      log(`ERROR: ${(exc as Error).stack ?? String(exc)}`);
      if (!res.headersSent) res.writeHead(500, { 'content-type': 'text/plain' });
      res.end('Internal Server Error');
    });
  });
  await new Promise<void>((ok, fail) => { http.once('error', fail); http.listen(cfg.port, cfg.host, ok); });
  const addr = http.address();
  const port = typeof addr === 'object' && addr ? addr.port : cfg.port;
  return {
    url: `http://127.0.0.1:${port}/mcp`,
    port,
    library,
    files,
    router,
    warnings,
    close: async () => {
      stopPrTracker();
      await usage.close();
      await router.close();
      http.closeAllConnections();
      await new Promise((r) => http.close(r));
    },
  };
}

const assets: Record<string, { file: string; type: string }> = {
  '/app.js': { file: 'app.js', type: 'text/javascript; charset=utf-8' },
  '/add.js': { file: 'add.js', type: 'text/javascript; charset=utf-8' },
  '/app.css': { file: 'app.css', type: 'text/css; charset=utf-8' },
};
const v2Assets: Record<string, { file: string; type: string }> = {
  '/v2/app.js': { file: 'v2/app.js', type: 'text/javascript; charset=utf-8' },
  '/v2/add.js': { file: 'v2/add.js', type: 'text/javascript; charset=utf-8' },
  '/v2/addv5.js': { file: 'v2/addv5.js', type: 'text/javascript; charset=utf-8' },
  '/v2/markdown.js': { file: 'v2/markdown.js', type: 'text/javascript; charset=utf-8' },
  '/v2/whycare.js': { file: 'v2/whycare.js', type: 'text/javascript; charset=utf-8' },
  '/v2/remove.js': { file: 'v2/remove.js', type: 'text/javascript; charset=utf-8' },
  '/v2/reattach.js': { file: 'v2/reattach.js', type: 'text/javascript; charset=utf-8' },
  '/v2/bulk.js': { file: 'v2/bulk.js', type: 'text/javascript; charset=utf-8' },
  '/v2/pr.js': { file: 'v2/pr.js', type: 'text/javascript; charset=utf-8' },
  '/v2/app.css': { file: 'v2/app.css', type: 'text/css; charset=utf-8' },
  '/v2/inhouse-emblem.svg': { file: 'v2/inhouse-emblem.svg', type: 'image/svg+xml; charset=utf-8' },
};
const V2_HTML = { file: 'v2/index.html', type: 'text/html; charset=utf-8' };
const LEGACY_HTML = { file: 'index.html', type: 'text/html; charset=utf-8' };
// Rollback: set HOME_UI to 'legacy' so GET / serves ui/index.html again. /v2 and /legacy stay available either way.
const HOME_UI: 'v2' | 'legacy' = 'v2';
const htmlPages: Record<string, { file: string; type: string }> = {
  '/': HOME_UI === 'v2' ? V2_HTML : LEGACY_HTML,
  '/v2': V2_HTML,
  '/v2/': V2_HTML,
  '/legacy': LEGACY_HTML,
  '/legacy/': LEGACY_HTML,
};
const V2_CSP = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'";
const v2Headers = { 'content-security-policy': V2_CSP };
const notFound = { status: 404, type: 'text/plain; charset=utf-8', body: 'Not Found' };
const V2_FONTS = new Set([
  'InstrumentSerif-Regular.woff2',
  'InstrumentSerif-Italic.woff2',
  'Geist-Regular.woff2',
  'Geist-Medium.woff2',
  'Geist-SemiBold.woff2',
  'GeistMono-Regular.woff2',
  'GeistMono-Medium.woff2',
]);

function v2VendorAsset(path: string): { file: string; type: string } | undefined {
  const match = /^\/v2\/vendor\/([A-Za-z0-9._-]+\.(?:js|mjs))$/.exec(path);
  if (!match) return undefined;
  return { file: `v2/vendor/${match[1]}`, type: 'text/javascript; charset=utf-8' };
}

function v2FontFile(path: string): string | undefined {
  const match = /^\/v2\/fonts\/([A-Za-z0-9._-]+\.woff2)$/.exec(path);
  if (!match || !V2_FONTS.has(match[1]!)) return undefined;
  return match[1];
}

async function hashUiFile(rel: string): Promise<string> {
  const content = await readFile(fileURLToPath(new URL(`../ui/${rel}`, import.meta.url)));
  return createHash('sha256').update(content).digest('hex').slice(0, 12);
}

async function serveUi(method: string | undefined, path: string, library: Library): Promise<{ status: number; type: string; body: string | Buffer; headers?: Record<string, string> }> {
  if (method !== 'GET') return notFound;
  const font = v2FontFile(path);
  if (font) {
    try {
      const body = await readFile(fileURLToPath(new URL(`../ui/fonts/${font}`, import.meta.url)));
      return { status: 200, type: 'font/woff2', body, headers: v2Headers };
    } catch {
      return notFound;
    }
  }
  const html = Object.hasOwn(htmlPages, path) ? htmlPages[path] : undefined;
  if (html) {
    let body = await readFile(fileURLToPath(new URL(`../ui/${html.file}`, import.meta.url)), 'utf8');
    if (html.file === 'v2/index.html') {
      // Version script and stylesheet URLs by content hash so a cached asset cannot pair with new HTML.
      for (const name of ['app.js', 'add.js', 'markdown.js', 'app.css']) {
        body = body.replace(`"/v2/${name}"`, `"/v2/${name}?v=${await hashUiFile(`v2/${name}`)}"`);
      }
      return { status: 200, type: html.type, body, headers: v2Headers };
    }
    // Version the script/style URLs by content hash so a cached old add.js/app.js can never be paired with new HTML.
    for (const name of ['app.js', 'add.js', 'app.css']) {
      body = body.replace(`"/${name}"`, `"/${name}?v=${await hashUiFile(name)}"`);
    }
    return { status: 200, type: html.type, body };
  }
  const v2 = Object.hasOwn(v2Assets, path) ? v2Assets[path] : v2VendorAsset(path);
  if (v2) {
    const body = await readFile(fileURLToPath(new URL(`../ui/${v2.file}`, import.meta.url)), 'utf8');
    return { status: 200, type: v2.type, body, headers: v2Headers };
  }
  const asset = Object.hasOwn(assets, path) ? assets[path] : undefined;
  if (asset) {
    const body = await readFile(fileURLToPath(new URL(`../ui/${asset.file}`, import.meta.url)), 'utf8');
    return { status: 200, type: asset.type, body };
  }
  if (path === '/api/skills') return { status: 200, type: 'application/json; charset=utf-8', body: JSON.stringify(await library.listSkills()) };
  const match = /^\/api\/skills\/([a-z0-9]+(?:-[a-z0-9]+)*)$/.exec(path);
  if (!match) return notFound;
  try {
    const item = (await library.listSkills()).find((skill) => skill.id === match[1]);
    if (!item) return notFound;
    const entry = library.catalog.resolve(item.id);
    const fileSizes = await library.diskFiles(entry);
    return { status: 200, type: 'application/json; charset=utf-8', body: JSON.stringify({ ...item, folder: entry.folder, content: await library.loadSkill(item.id), fileSizes }) };
  } catch (exc) {
    if (exc instanceof SkillError) return notFound;
    throw exc;
  }
}
