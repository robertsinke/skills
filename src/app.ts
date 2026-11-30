import { createServer, type Server as HttpServer } from 'node:http';
import { toNodeHandler } from '@modelcontextprotocol/node';
import { SkillCatalog } from '@modelcontextprotocol/server/ext/skills';
import { UNAUTHORIZED_BODY, UNAUTHORIZED_HEADERS, isAuthorized } from './auth.js';
import { CatalogSkillFiles } from './skillFiles.js';
import { Library } from './library.js';
import { createRouter, type Router } from './router.js';
import type { Config } from './config.js';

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

export async function startApp(cfg: Config, log: (msg: string) => void = () => {}, opts: { now?: () => number } = {}): Promise<App> {
  const library = await Library.load(cfg.skillsDir, cfg.catalogFile);
  for (const folder of await library.uncataloged()) log(`WARN: skills/${folder} has no catalog.yaml entry: not served`);

  const warnings: string[] = [];
  const warn = (msg: string): void => { warnings.push(msg); log(`WARN: ${msg}`); };
  const files = await CatalogSkillFiles.create(library, warn);
  // Not strict: a skill that breaks a spec limit is dropped from the extension with a warning (as the Python server does)
  // and stays reachable through the compat tools and templates.
  const catalog = await SkillCatalog.load(files, { onWarning: (w) => warn(`${w.path}: ${w.message}`) });

  const router = createRouter({
    deps: { lib: library, files, catalog, version: VERSION },
    sessionTtlMs: cfg.sessionTtlMs,
    sessionSweepMs: cfg.sessionSweepMs,
    maxSessions: cfg.maxSessions,
    ...(opts.now ? { now: opts.now } : {}),
  });
  const handle = toNodeHandler({ fetch: (req: Request) => router.fetch(req) });

  const http: HttpServer = createServer((req, res) => {
    const path = (req.url ?? '/').split('?')[0];
    // Explicit opt-in for platform liveness. Default routing has no open route.
    if (cfg.enableHealthz && path === '/healthz' && (req.method === 'GET' || req.method === 'HEAD')) {
      res.writeHead(200, { 'content-type': 'application/json' }).end(req.method === 'HEAD' ? undefined : '{"status":"ok"}');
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
      await router.close();
      http.closeAllConnections();
      await new Promise((r) => http.close(r));
    },
  };
}
