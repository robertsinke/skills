import { randomUUID } from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import {
  CLIENT_CAPABILITIES_META_KEY,
  WebStandardStreamableHTTPServerTransport,
  createMcpHandler,
  isInitializeRequest,
  isLegacyRequest,
  type McpHandlerRequestOptions,
} from '@modelcontextprotocol/server';
import { COMPAT_TOOLS, SKILLS_EXT, buildServer, hasSkillsExt, type Deps } from './surface.js';
import { SessionStore } from './sessions.js';

const MAX_PEEK_BYTES = 1_048_576;

const json = (status: number, body: unknown, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

const rpcError = (status: number, code: number, message: string, id: unknown = null, headers: Record<string, string> = {}): Response =>
  json(status, { jsonrpc: '2.0', id, error: { code, message } }, headers);

/** Read and parse a JSON body from a clone, leaving the request intact. Undefined when absent, huge or not JSON. */
async function peekJson(req: Request): Promise<unknown> {
  if (req.method !== 'POST' || req.body === null) return undefined;
  const declared = Number(req.headers.get('content-length') ?? '0');
  if (declared > MAX_PEEK_BYTES) return undefined;
  const reader = req.clone().body?.getReader();
  if (!reader) return undefined;
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_PEEK_BYTES) {
      await reader.cancel();
      return undefined;
    }
    chunks.push(value);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    return undefined;
  }
}

type RpcLike = { id?: unknown; method?: string; params?: { name?: unknown; _meta?: Record<string, unknown>; capabilities?: Record<string, unknown> } };
const first = (body: unknown): RpcLike | undefined => (Array.isArray(body) ? (body[0] as RpcLike | undefined) : (body as RpcLike | undefined)) ?? undefined;

/**
 * 2026-07-28: capabilities ride in params._meta on every request. Missing or unparseable => unknown => not an
 * extension client => the full compat set.
 */
export const modernExtClient = (body: unknown): boolean =>
  hasSkillsExt(first(body)?.params?._meta?.[CLIENT_CAPABILITIES_META_KEY] as Record<string, unknown> | undefined);

/** 2025-11-25: capabilities arrive once, in the initialize request. */
export const legacyExtClient = (body: unknown): boolean => hasSkillsExt(first(body)?.params?.capabilities);

export const GUARD_MESSAGE = (tool: string): string =>
  `Tool ${tool} is not available to clients that support ${SKILLS_EXT}: use skills/list, skills/get and resources/read instead.`;

/** An extension client calling a hidden compat tool gets a clear protocol error, not "tool not found". */
export function compatCallGuard(body: unknown, extClient: boolean): Response | undefined {
  if (!extClient || Array.isArray(body)) return undefined;
  const msg = first(body);
  const name = msg?.params?.name;
  if (msg?.method !== 'tools/call' || typeof name !== 'string' || !(COMPAT_TOOLS as readonly string[]).includes(name)) return undefined;
  return rpcError(200, -32602, GUARD_MESSAGE(name), msg.id ?? null);
}

export interface Router {
  fetch(req: Request): Promise<Response>;
  sessions: SessionStore;
  close(): Promise<void>;
}

export interface RouterOptions {
  deps: Deps;
  sessionTtlMs: number;
  sessionSweepMs: number;
  maxSessions: number;
  now?: () => number;
}

export function createRouter(opts: RouterOptions): Router {
  const sessions = new SessionStore({ ttlMs: opts.sessionTtlMs, sweepMs: opts.sessionSweepMs, maxSessions: opts.maxSessions, ...(opts.now ? { now: opts.now } : {}) });
  sessions.start();

  // 2026-07-28: one server per request. The SDK reads the body before it calls the factory, so the entry
  // peeks at a clone and hands the verdict over through AsyncLocalStorage.
  const requestExt = new AsyncLocalStorage<boolean>();
  const modern = createMcpHandler(() => buildServer(opts.deps, { withCompat: !(requestExt.getStore() ?? false) }), { legacy: 'reject' });

  // 2025-11-25: stateful sessions, so the initialize-time capabilities decide what tools/list shows.
  async function legacy(req: Request): Promise<Response> {
    const sid = req.headers.get('mcp-session-id');
    if (sid) {
      const session = sessions.get(sid);
      if (!session) return rpcError(404, -32001, 'Session not found');
      if (session.extClient && req.method === 'POST') {
        const refused = compatCallGuard(await peekJson(req), true);
        if (refused) return refused;
      }
      return session.handle(req);
    }
    if (req.method !== 'POST') return rpcError(400, -32000, 'Bad Request: Mcp-Session-Id header is required');
    const body = await peekJson(req);
    if (body === undefined) return rpcError(400, -32700, 'Parse error: invalid JSON body');
    if (!isInitializeRequest(first(body))) return rpcError(400, -32000, 'Bad Request: Mcp-Session-Id header is required');
    if (!sessions.reserve()) return rpcError(503, -32000, 'Too many active sessions', first(body)?.id ?? null, { 'retry-after': '30' });

    const extClient = legacyExtClient(body);
    let id: string | undefined;
    try {
      const mcp = buildServer(opts.deps, { withCompat: !extClient });
      const transport = new WebStandardStreamableHTTPServerTransport({
        sessionIdGenerator: () => randomUUID(),
        onsessioninitialized: (sessionId) => {
          id = sessionId;
          sessions.add(sessionId, { extClient, handle: (r) => transport.handleRequest(r), close: () => mcp.close() });
        },
        onsessionclosed: (sessionId) => sessions.forget(sessionId),
      });
      transport.onclose = () => { if (id) sessions.forget(id); };
      await mcp.connect(transport);
      const res = await transport.handleRequest(req, { parsedBody: body });
      if (!id) sessions.release(); // initialize did not produce a session
      return res;
    } catch (exc) {
      if (!id) sessions.release();
      throw exc;
    }
  }

  async function fetch(req: Request): Promise<Response> {
    if (await isLegacyRequest(req)) return legacy(req);
    const body = await peekJson(req);
    const ext = modernExtClient(body);
    const refused = compatCallGuard(body, ext);
    if (refused) return refused;
    const o: McpHandlerRequestOptions = body !== undefined ? { parsedBody: body } : {};
    return requestExt.run(ext, () => modern.fetch(req, o));
  }

  return { fetch, sessions, close: async () => { await sessions.stop(); await modern.close(); } };
}
