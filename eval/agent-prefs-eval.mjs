// Usage: SKILLS_URL=https://preview/mcp SKILLS_KEY=... node eval/agent-prefs-eval.mjs [repeats]
// Runs each case with no id, pam and dwight; reports picks, shortlist, flips vs baseline, latency,
// bad-id handling and a concurrency leak check. Needs the server started with SKILLS_AGENT_PREFS=true.
import { readFileSync } from 'node:fs';
const url = process.env.SKILLS_URL, key = process.env.SKILLS_KEY;
if (!url || !key) throw new Error('set SKILLS_URL and SKILLS_KEY');
const repeats = Number(process.argv[2] ?? 3);
const { agents, cases } = JSON.parse(readFileSync(new URL('./agent-prefs-cases.json', import.meta.url), 'utf8'));
let sid, n = 0;
const rpc = async (method, params, notify = false) => {
  const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${key}`, ...(sid ? { 'mcp-session-id': sid } : {}) }, body: JSON.stringify({ jsonrpc: '2.0', ...(notify ? {} : { id: ++n }), method, params }) });
  sid ??= res.headers.get('mcp-session-id') ?? undefined;
  if (notify) return null;
  const text = await res.text();
  const line = text.startsWith('{') ? text : text.split('\n').find((l) => l.startsWith('data:'))?.slice(5);
  return JSON.parse(line);
};
await rpc('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'agent-prefs-eval', version: '0' } });
await rpc('notifications/initialized', {}, true);
const call = async (task, agent_id) => {
  const t0 = performance.now();
  const r = await rpc('tools/call', { name: 'suggest_skills', arguments: { task, ...(agent_id !== undefined ? { agent_id } : {}) } });
  const sc = r.result?.structuredContent;
  return { ms: performance.now() - t0, pick: sc?.result?.[0]?.name ?? null, debug: sc?.debug, error: r.error ?? (r.result?.isError ? r.result.content?.[0]?.text : null) };
};
const mode = (xs) => { const m = new Map(); for (const x of xs) m.set(x, (m.get(x) ?? 0) + 1); return [...m].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null; };
const rows = [];
for (const c of cases) {
  const row = { id: c.id, kind: c.kind, runs: {} };
  for (const who of [undefined, ...agents]) {
    const rs = [];
    for (let i = 0; i < repeats; i++) rs.push(await call(c.task, who));
    row.runs[who ?? 'none'] = { pick: mode(rs.map((r) => r.pick)), picks: rs.map((r) => r.pick), shortlist: rs.at(-1).debug?.shortlist, ms: Math.round(rs.reduce((a, r) => a + r.ms, 0) / rs.length), errors: rs.filter((r) => r.error).length };
  }
  const base = row.runs.none;
  row.flips = agents.filter((a) => row.runs[a].pick !== base.pick);
  row.hits = c.useful.length ? Object.fromEntries(Object.entries(row.runs).map(([k, v]) => [k, c.useful.includes(v.pick)])) : null;
  rows.push(row);
}
const ids = [['unknown-slug', 'nobody'], ['malformed', 'PAM, dwight'], ['empty', ''], ['upper', 'PAM'], ['too-long', 'x'.repeat(300)]];
const bad = [];
for (const [label, id] of ids) { const r = await call('Make this feel more polished', id); bad.push({ label, agent: r.debug?.agent ?? null, categories: r.debug?.categories ?? null, error: r.error ? String(r.error.message ?? r.error).slice(0, 80) : null }); }
const mix = Array.from({ length: 12 }, (_, i) => ['pam', 'dwight', undefined][i % 3]);
const outs = await Promise.all(mix.map((id) => call('Make this feel more polished', id)));
const want = { pam: 'resolved', dwight: 'resolved', undefined: 'none' };
const leaks = outs.filter((o, i) => o.debug?.agent !== want[String(mix[i])]).length;
console.log(JSON.stringify({ repeats, rows, bad, concurrency: { calls: mix.length, leaks } }, null, 2));
