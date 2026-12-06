// Post-deploy smoke: MCP_API_KEY=... tsx scripts/smoke.ts [url] [--retries N]
// Expected skills come from this checkout's catalog.ts.yaml (every non-excluded entry).
import { join, resolve } from 'node:path';
import { loadCatalog } from '../src/catalog.js';
import { smoke } from '../src/smoke.js';

const root = resolve(import.meta.dirname, '..');
const args = process.argv.slice(2);
const rIdx = args.indexOf('--retries');
const retries = rIdx >= 0 ? Number(args[rIdx + 1]) : 10;
const url = args.find((a, i) => !a.startsWith('--') && args[i - 1] !== '--retries') ?? 'https://skills.inhouse.works/mcp';
const key = process.env.MCP_API_KEY?.trim();
if (!key) { console.error('smoke FAILED: MCP_API_KEY is not set'); process.exit(1); }

// Cloudflare Access service token, when the URL sits behind Access. Adds identity; never replaces the API key.
const cfId = process.env.CF_ACCESS_CLIENT_ID?.trim(), cfSecret = process.env.CF_ACCESS_CLIENT_SECRET?.trim();
const extra: Record<string, string> = cfId && cfSecret ? { 'CF-Access-Client-Id': cfId, 'CF-Access-Client-Secret': cfSecret } : {};

const catalog = await loadCatalog(join(root, 'catalog.ts.yaml'), join(root, 'skills'));
const expected = catalog.served.map((e) => e.name);
let last = { ok: false, problems: ['not run'], served: 0 };
for (let i = 0; i <= retries; i++) {
  try { last = await smoke(url, key, expected, fetch, extra); } catch (exc) { last = { ok: false, problems: [String(exc)], served: 0 }; }
  if (last.ok) break;
  if (i < retries) { console.error(`attempt ${i + 1} failed: ${last.problems.join('; ')}; retrying in 30s`); await new Promise((r) => setTimeout(r, 30_000)); }
}
if (!last.ok) { console.error(`smoke FAILED for ${url}:\n- ${last.problems.join('\n- ')}`); process.exit(1); }
console.log(`smoke ok: ${url} serves ${last.served} skills, all ${expected.length} expected present`);
