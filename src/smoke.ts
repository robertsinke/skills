import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';

export interface SmokeResult { ok: boolean; problems: string[]; served: number }

export const looksLikeHtml = (contentType: string | null, body: string): boolean =>
  /html/i.test(contentType ?? '') || /^\s*<(!doctype|html|head|body)/i.test(body);

/** Names in `expected` that are not in `listed`. */
export const missingSkills = (listed: readonly string[], expected: readonly string[]): string[] => {
  const have = new Set(listed);
  return expected.filter((n) => !have.has(n)).sort();
};

/**
 * Post-deploy smoke check. Talks MCP to the deployed /mcp with the key, lists skills and requires every
 * expected skill name. A login or error page (HTML), a 401 or an empty list fails; a 200 alone never passes.
 */
export async function smoke(url: string, apiKey: string, expected: readonly string[], fetchImpl: typeof fetch = fetch, extraHeaders: Record<string, string> = {}): Promise<SmokeResult> {
  const problems: string[] = [];
  const headers = { ...extraHeaders, authorization: `Bearer ${apiKey}` };
  // Raw probe first: an HTML answer here means the URL is a login page or proxy, not the MCP server.
  const probe = await fetchImpl(url, {
    method: 'POST',
    headers: { ...headers, accept: 'application/json, text/event-stream', 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
  });
  const text = await probe.text();
  if (looksLikeHtml(probe.headers.get('content-type'), text)) return { ok: false, served: 0, problems: [`${url} answered HTML (${probe.status}), not MCP`] };
  if (probe.status === 401 || probe.status === 403) return { ok: false, served: 0, problems: [`${url} rejected the API key (${probe.status})`] };

  const client = new Client({ name: 'smoke', version: '0' }, { capabilities: {} });
  let listed: string[] = [];
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers }, fetch: fetchImpl } as never));
    const res = await client.callTool({ name: 'list_skills', arguments: {} });
    if (res.isError) problems.push('list_skills returned an error');
    const rows = (res.structuredContent as { result?: { id: string }[] } | undefined)?.result;
    if (!Array.isArray(rows)) problems.push('list_skills returned no skill list');
    else listed = rows.map((r) => r.id);
  } catch (exc) {
    problems.push(`MCP session failed: ${(exc as Error).message}`);
  } finally {
    await client.close().catch(() => {});
  }
  if (problems.length === 0) {
    if (listed.length === 0) problems.push('server lists no skills');
    const missing = missingSkills(listed, expected);
    if (missing.length > 0) problems.push(`${missing.length} expected skills missing: ${missing.slice(0, 10).join(', ')}${missing.length > 10 ? ', ...' : ''}`);
  }
  return { ok: problems.length === 0, problems, served: listed.length };
}
