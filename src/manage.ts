import { GitHub, MAX_FILES, MAX_SKILL_BYTES, findSkillDirs, isScript, skillFiles, type TreeItem } from './github.js';
import { editCatalogEntry, hasCatalogKey, insertCatalogCategory, isCategorySlug, removeCatalogEntry } from './catalogEdit.js';
import { bulkBranchName, bulkReattachBranchName } from './bulkId.js';
import { parseFrontmatter } from './frontmatter.js';
import { withSkillPrMarker, type SkillPrKind } from './prMeta.js';
import { mapLimit } from './limit.js';
import { TAG_RE, type PrContext, type PrResult } from './pr.js';
import { HttpError } from './skillssh.js';

export interface Source {
  repo: string;
  path: string;
  ref: string;
  sha: string;
  importedAt: string;
  autoReattachedAt?: string;
  autoReattachedReason?: string;
}
type Sources = Record<string, Source>;
type TreeEntry = { path: string; mode: string; type: 'blob'; sha?: string | null; content?: string };
const CATALOG_FILE = 'catalog.ts.yaml';
const folderId = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const shaPattern = /^[0-9a-f]{40}$/;
const object = (v: unknown): Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {};
export function idFrom(body: unknown): string {
  const id = object(body).id;
  if (typeof id !== 'string' || !folderId.test(id)) throw new HttpError(400, 'Invalid skill id.');
  return id;
}
export const BULK_UPDATE_LIMIT = 50;
export function idsFrom(body: unknown): string[] {
  const raw = object(body).ids;
  if (!Array.isArray(raw) || raw.length === 0) throw new HttpError(400, 'ids must be a list of 1 to 50 skill ids.');
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const value of raw) {
    if (typeof value !== 'string' || !folderId.test(value)) throw new HttpError(400, 'Invalid skill id.');
    if (seen.has(value)) continue;
    seen.add(value);
    ids.push(value);
  }
  if (ids.length < 1 || ids.length > BULK_UPDATE_LIMIT) throw new HttpError(400, 'ids must be a list of 1 to 50 skill ids.');
  return ids;
}
export function formatSources(sources: Sources): string {
  validateSources(sources);
  return JSON.stringify(Object.fromEntries(Object.entries(sources).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)), null, 2) + '\n';
}
const sorted = formatSources;
const blob = (path: string, content: string): TreeEntry => ({ path, mode: '100644', type: 'blob', content });
export async function contents(gh: GitHub, repo: string, ref: string, path: string): Promise<string> {
  const data = await gh.api<{ content: string; encoding: string }>(`/repos/${repo}/contents/${path}?ref=${ref}`, path);
  if (data.encoding !== 'base64') throw new HttpError(502, `Cannot read ${path}.`);
  return Buffer.from(data.content, 'base64').toString('utf8');
}
export function validateSources(value: unknown): Sources {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid skill-sources.json.");
  for (const [id, raw] of Object.entries(value)) {
    const s = object(raw);
    if (!folderId.test(id) || typeof s.repo !== "string" || !/^[A-Za-z0-9_-][A-Za-z0-9_.-]*\/(?!\.{1,2}$)[A-Za-z0-9_.-]+$/.test(s.repo) || typeof s.path !== "string" || s.path.startsWith("/") || s.path.split("/").some(p => p === "." || p === ".." || p === ".git") || s.path.includes("\\") || typeof s.ref !== "string" || !s.ref || typeof s.sha !== "string" || !shaPattern.test(s.sha) || typeof s.importedAt !== "string") throw new Error(`Invalid source: ${id}.`);
    if (s.autoReattachedAt !== undefined && typeof s.autoReattachedAt !== 'string') throw new Error(`Invalid source: ${id}.`);
    if (s.autoReattachedReason !== undefined && typeof s.autoReattachedReason !== 'string') throw new Error(`Invalid source: ${id}.`);
  }
  return value as Sources;
}
export async function sourcesAt(ctx: PrContext, ref: string): Promise<Sources> {
  try {
    return validateSources(JSON.parse(await contents(ctx.gh, ctx.targetRepo, ref, 'skill-sources.json')));
  } catch (e) { if (e instanceof HttpError) throw e; throw new HttpError(502, 'Invalid skill-sources.json.'); }
}
export async function baseState(ctx: PrContext): Promise<{ sha: string; tree: string }> {
  const r = await ctx.gh.api<{ object: { sha: string } }>(`/repos/${ctx.targetRepo}/git/ref/heads/${encodeURIComponent(ctx.base).replace(/%2F/g, '/')}`, 'Base branch');
  const c = await ctx.gh.api<{ tree: { sha: string } }>(`/repos/${ctx.targetRepo}/git/commits/${r.object.sha}`, 'Base commit');
  return { sha: r.object.sha, tree: c.tree.sha };
}
export async function getSource(ctx: PrContext, id: string): Promise<Source | { localOnly: true }> {
  const sources = await sourcesAt(ctx, encodeURIComponent(ctx.base));
  return Object.hasOwn(sources, id) ? sources[id]! : { localOnly: true };
}
async function sourceFiles(gh: GitHub, source: Source, sha: string, cache?: Map<string, Promise<{ items: TreeItem[]; truncated: boolean }>>): Promise<Map<string, TreeItem>> {
  const [owner, repo] = source.repo.split('/') as [string, string];
  const key = `${owner}/${repo}/${sha}`;
  let pending = cache?.get(key);
  if (!pending) {
    pending = gh.tree(owner, repo, sha);
    cache?.set(key, pending);
  }
  const tree = await pending;
  if (tree.truncated) throw new HttpError(400, 'GitHub truncated the upstream tree.');
  const dirs = findSkillDirs(tree.items, '');
  if (!dirs.includes(source.path)) throw new HttpError(404, 'Upstream skill folder has no SKILL.md.');
  const files = skillFiles(tree.items, source.path, dirs);
  if (files.length > MAX_FILES || files.reduce((n, f) => n + (f.size ?? 0), 0) > MAX_SKILL_BYTES) throw new HttpError(400, 'Upstream skill exceeds the size or file limit.');
  return new Map(files.map(f => [source.path ? f.path.slice(source.path.length + 1) : f.path, f]));
}
function targetFilesFrom(items: readonly TreeItem[], id: string): Map<string, TreeItem> {
  const prefix = `skills/${id}/`;
  return new Map(items.filter(f => f.type === 'blob' && f.path.startsWith(prefix)).map(f => [f.path.slice(prefix.length), f]));
}
async function targetFiles(ctx: PrContext, sha: string, id: string): Promise<Map<string, TreeItem>> {
  const [owner, repo] = ctx.targetRepo.split('/') as [string, string];
  const tree = await ctx.gh.tree(owner, repo, sha);
  if (tree.truncated) throw new HttpError(400, 'GitHub truncated the target tree.');
  return targetFilesFrom(tree.items, id);
}
const same = (a?: TreeItem, b?: TreeItem): boolean => !a && !b || !!a && !!b && !!a.sha && a.sha === b.sha && a.mode === b.mode;
export function unifiedDiff(path: string, oldBytes: Uint8Array, newBytes: Uint8Array): string | undefined {
  if (oldBytes.length + newBytes.length > 128 * 1024 || oldBytes.includes(0) || newBytes.includes(0)) return undefined;
  let a: string, b: string;
  try { const decoder = new TextDecoder('utf-8', { fatal: true }); a = decoder.decode(oldBytes); b = decoder.decode(newBytes); } catch { return undefined; }
  const lines = (s: string): string[] => s ? s.replace(/\n$/, '').split('\n') : [];
  const before = lines(a), after = lines(b);
  return [`--- a/${path}`, `+++ b/${path}`, `@@ -${before.length ? '1' : '0'},${before.length} +${after.length ? '1' : '0'},${after.length} @@`, ...before.map(x => `-${x}`), ...(a && !a.endsWith('\n') ? ['\\ No newline at end of file'] : []), ...after.map(x => `+${x}`), ...(b && !b.endsWith('\n') ? ['\\ No newline at end of file'] : [])].join('\n');
}
async function comparison(ctx: PrContext, id: string, source: Source, targetSha: string, toSha: string) {
  const [upstreamBefore, after, local] = await Promise.all([source.sha === null ? Promise.resolve(null) : sourceFiles(ctx.gh, source, source.sha), sourceFiles(ctx.gh, source, toSha), targetFiles(ctx, targetSha, id)]);
  const before = upstreamBefore ?? local;
  const paths = [...new Set([...before.keys(), ...after.keys()])].sort();
  const [owner, repo] = source.repo.split('/') as [string, string];
  const files = await Promise.all(paths.map(async path => {
    const a = before.get(path), b = after.get(path);
    const status = !a ? 'added' : !b ? 'removed' : same(a, b) ? 'unchanged' : 'modified';
    let diff: string | undefined;
    if (status !== 'unchanged' && (a?.size ?? 0) + (b?.size ?? 0) <= 128 * 1024) {
      const [oldBytes, newBytes] = await Promise.all([a ? source.sha === null ? ctx.gh.raw(...ctx.targetRepo.split('/') as [string, string], targetSha, a.path) : ctx.gh.raw(owner, repo, source.sha, a.path) : new Uint8Array(), b ? ctx.gh.raw(owner, repo, toSha, b.path) : new Uint8Array()]);
      diff = unifiedDiff(path, oldBytes, newBytes);
    }
    return { path, status, ...(diff === undefined ? {} : { diff }) };
  }));
  const localChanges = source.sha === null
    ? [...local.keys()].filter(p => !same(local.get(p), after.get(p))).sort()
    : [...new Set([...before.keys(), ...local.keys()])].filter(p => !same(before.get(p), local.get(p))).sort();
  return { files, localChanges, after, local };
}
export async function checkUpdates(ctx: PrContext, id: string) {
  const base = await baseState(ctx), sources = await sourcesAt(ctx, base.sha), source = Object.hasOwn(sources, id) ? sources[id] : undefined;
  if (!source) throw new HttpError(404, 'No upstream source recorded for this skill.');
  const [owner, repo] = source.repo.split('/') as [string, string];
  const toSha = await ctx.gh.commitSha(owner, repo, source.ref === 'HEAD' ? undefined : source.ref);
  const result = await comparison(ctx, id, source, base.sha, toSha);
  return { id, fromSha: source.sha, toSha, upToDate: source.sha === toSha, files: result.files, localChanges: result.localChanges, ...(source.sha === null ? { unknownCommit: true, message: 'The imported commit is not recorded, so it cannot be compared with a known baseline.' } : {}) };
}
/** Open pull request whose head is exactly `branch`, if one is still open. */
export async function findOpenPull(ctx: PrContext, branch: string): Promise<{ url: string; number: number } | undefined> {
  const owner = ctx.targetRepo.split('/')[0];
  if (!owner || !branch) return undefined;
  const query = new URLSearchParams({ state: 'open', head: `${owner}:${branch}`, per_page: '5' });
  const pulls = await ctx.gh.api<unknown>(`/repos/${ctx.targetRepo}/pulls?${query}`, 'Open pull requests');
  if (!Array.isArray(pulls)) throw new HttpError(502, 'GitHub returned an unexpected pull request list.');
  for (const raw of pulls) {
    const pr = object(raw);
    if (typeof pr.html_url === 'string' && typeof pr.number === 'number') return { url: pr.html_url, number: pr.number };
  }
  return undefined;
}

async function putBlob(ctx: PrContext, data: Uint8Array): Promise<string> {
  const created = await ctx.gh.api<{ sha: string }>(`/repos/${ctx.targetRepo}/git/blobs`, 'Upload', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ content: Buffer.from(data).toString('base64'), encoding: 'base64' }) });
  if (!/^[0-9a-f]{40}$/.test(created.sha ?? '')) throw new HttpError(502, 'GitHub returned an unexpected blob.');
  return created.sha;
}

export async function publish(ctx: PrContext, base: { sha: string; tree: string }, title: string, entries: TreeEntry[], body: string, branchStem?: string, exactBranch?: string): Promise<PrResult> {
  const post = <T>(path: string, data: unknown, method: 'POST' | 'PATCH' = 'POST'): Promise<T> => ctx.gh.api<T>(`/repos/${ctx.targetRepo}${path}`, title, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) });
  const tree = await post<{ sha: string }>('/git/trees', { base_tree: base.tree, tree: entries });
  const commit = await post<{ sha: string }>('/git/commits', { message: title, tree: tree.sha, parents: [base.sha] });
  const stem = (branchStem ?? title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/-+$/, '')).slice(0, 70);
  const branch = exactBranch ?? `skills-ui/${stem}-${Date.now().toString(36)}-${crypto.randomUUID().slice(0, 8)}`;
  if (exactBranch) {
    if (!exactBranch.startsWith('skills-ui/bulk-') && !exactBranch.startsWith('skills-auto/reattach-')) throw new HttpError(500, 'Refusing to update this branch.');
    try {
      await post('/git/refs', { ref: `refs/heads/${branch}`, sha: commit.sha });
    } catch (error) {
      if (!(error instanceof HttpError) || !/HTTP 422/.test(error.message)) throw error;
      const ref = `heads/${branch}`.split('/').map(encodeURIComponent).join('/');
      await post(`/git/refs/${ref}`, { sha: commit.sha, force: true }, 'PATCH');
    }
    const open = await findOpenPull(ctx, branch);
    if (open) return { url: open.url, number: open.number, branch, files: entries.length };
  } else {
    await post('/git/refs', { ref: `refs/heads/${branch}`, sha: commit.sha });
  }
  const pr = await post<{ html_url: string; number: number }>('/pulls', { title, body, head: branch, base: ctx.base, maintainer_can_modify: true });
  return { url: pr.html_url, number: pr.number, branch, files: entries.length };
}
export async function updatePr(ctx: PrContext, id: string, body: unknown): Promise<PrResult> {
  const toSha = object(body).toSha;
  if (typeof toSha !== 'string' || !shaPattern.test(toSha)) throw new HttpError(400, 'toSha must be a full commit sha.');
  const base = await baseState(ctx), sources = await sourcesAt(ctx, base.sha), source = Object.hasOwn(sources, id) ? sources[id] : undefined;
  if (!source) throw new HttpError(404, 'No upstream source recorded for this skill.');
  if (!hasCatalogKey(await contents(ctx.gh, ctx.targetRepo, base.sha, CATALOG_FILE), id)) throw new HttpError(404, `Skill is absent from ${CATALOG_FILE}.`);
  const [owner, repo] = source.repo.split('/') as [string, string];
  if (await ctx.gh.commitSha(owner, repo, source.ref === 'HEAD' ? undefined : source.ref) !== toSha) throw new HttpError(409, 'The source ref changed. Check for updates again.');
  const compared = await comparison(ctx, id, source, base.sha, toSha);
  const entries = await skillUpdateEntries(ctx, id, source, toSha, compared);
  sources[id] = { ...source, sha: toSha }; entries.push(blob('skill-sources.json', sorted(sources)));
  const flagged = [...compared.after].filter(([p, f]) => isScript(p, f.mode)).map(([p]) => p);
  return publish(ctx, base, `Update skill: ${id}`, entries, [`Source: https://github.com/${source.repo}/tree/${toSha}/${source.path}`, `From: ${source.sha ?? 'Unknown imported commit'}`, `To: ${toSha}`, '', 'Changed files:', ...compared.files.filter(f => f.status !== 'unchanged').map(f => `- ${f.status}: ${f.path}`), '', 'Scripts to review:', ...(flagged.length ? flagged.map(p => `- ${p}`) : ['- None']), '', 'Local changes that will be overwritten:', ...(compared.localChanges.length ? compared.localChanges.map(p => `- ${p}`) : ['- None'])].join('\n'));
}

type SkillFileChange = { path: string; status: 'added' | 'removed' | 'modified' };

function localSkillChanges(local: Map<string, TreeItem>, after: Map<string, TreeItem>): SkillFileChange[] {
  const paths = [...new Set([...local.keys(), ...after.keys()])].sort();
  const out: SkillFileChange[] = [];
  for (const path of paths) {
    const a = local.get(path), b = after.get(path);
    if (!a && b) out.push({ path, status: 'added' });
    else if (a && !b) out.push({ path, status: 'removed' });
    else if (!same(a, b)) out.push({ path, status: 'modified' });
  }
  return out;
}

function shortSha(sha: string | null | undefined): string {
  return typeof sha === 'string' && sha.length >= 7 ? sha.slice(0, 7) : 'unknown';
}

function bulkUpdatePrBody(updated: { id: string; fromSha: string; toSha: string; files: SkillFileChange[] }[], skipped: string[]): string {
  const lines = [
    `Updates ${updated.length} skill${updated.length === 1 ? '' : 's'} in one pull request so files and skill-sources.json deploy together.`,
    '',
    '| Skill | Pin | Files |',
    '| --- | --- | --- |',
  ];
  for (const row of updated) {
    const files = row.files.length ? row.files.map(change => `${change.status} ${change.path}`).join(', ') : 'none';
    lines.push(`| ${row.id} | ${shortSha(row.fromSha)} -> ${shortSha(row.toSha)} | ${files} |`);
  }
  if (skipped.length) lines.push('', `Skipped (already up to date): ${skipped.join(', ')}`);
  return lines.join('\n');
}

async function skillUpdateEntries(ctx: PrContext, id: string, source: Source, toSha: string, compared: { after: Map<string, TreeItem>; local: Map<string, TreeItem> }): Promise<TreeEntry[]> {
  const [owner, repo] = source.repo.split('/') as [string, string];
  const files = [...compared.after];
  if (files.length > MAX_FILES) throw new HttpError(400, 'Upstream skill exceeds the size or file limit.');
  const uploaded = await mapLimit(files, 6, async ([path, f]) => {
    const data = await ctx.gh.raw(owner, repo, toSha, f.path);
    return { path, mode: f.mode === '100755' ? '100755' : '100644', sha: await putBlob(ctx, data), bytes: data.length };
  });
  let totalBytes = 0;
  for (const file of uploaded) {
    totalBytes += file.bytes;
    if (totalBytes > MAX_SKILL_BYTES) throw new HttpError(400, 'Upstream skill exceeds size limit.');
  }
  const entries: TreeEntry[] = uploaded.map(({ path, mode, sha }) => ({ path: `skills/${id}/${path}`, mode, type: 'blob', sha }));
  for (const path of compared.local.keys()) if (!compared.after.has(path)) entries.push({ path: `skills/${id}/${path}`, mode: '100644', type: 'blob', sha: null });
  return entries;
}

type BulkUpload = { skillId: string; rel: string; mode: string; owner: string; repo: string; sha: string; upstreamPath: string };

/** One commit and one pull request that updates every selected skill with upstream file changes. */
export async function bulkUpdatePr(ctx: PrContext, body: unknown, hooks?: { onBranch?: (branch: string) => void }): Promise<PrResult & { skipped: string[]; updated: string[] }> {
  const ids = idsFrom(body);
  const base = await baseState(ctx);
  const sources = await sourcesAt(ctx, base.sha);
  const catalog = await contents(ctx.gh, ctx.targetRepo, base.sha, CATALOG_FILE);
  const [targetOwner, targetRepo] = ctx.targetRepo.split('/') as [string, string];
  const target = await ctx.gh.tree(targetOwner, targetRepo, base.sha);
  if (target.truncated) throw new HttpError(400, 'GitHub truncated the target tree.');
  const trees = new Map<string, Promise<{ items: TreeItem[]; truncated: boolean }>>();
  const importedAt = new Date().toISOString();
  const plans = await mapLimit(ids, 4, async (id) => {
    if (!hasCatalogKey(catalog, id)) throw new HttpError(404, `Skill is absent from ${CATALOG_FILE}.`);
    const source = Object.hasOwn(sources, id) ? sources[id] : undefined;
    if (!source) throw new HttpError(404, 'No upstream source recorded for this skill.');
    const [owner, repo] = source.repo.split('/') as [string, string];
    const toSha = await ctx.gh.commitSha(owner, repo, source.ref === 'HEAD' ? undefined : source.ref);
    const after = await sourceFiles(ctx.gh, source, toSha, trees);
    const local = targetFilesFrom(target.items, id);
    const files = localSkillChanges(local, after);
    return { id, source, toSha, files, after, local };
  });
  const entries: TreeEntry[] = [];
  const uploads: BulkUpload[] = [];
  const updated: { id: string; fromSha: string; toSha: string; files: SkillFileChange[] }[] = [];
  const skipped: string[] = [];
  for (const plan of plans) {
    if (plan.files.length === 0) {
      skipped.push(plan.id);
      continue;
    }
    if (plan.after.size > MAX_FILES) throw new HttpError(400, 'Upstream skill exceeds the size or file limit.');
    const [owner, repo] = plan.source.repo.split('/') as [string, string];
    for (const [path, file] of plan.after) {
      uploads.push({ skillId: plan.id, rel: path, mode: file.mode === '100755' ? '100755' : '100644', owner, repo, sha: plan.toSha, upstreamPath: file.path });
    }
    for (const path of plan.local.keys()) if (!plan.after.has(path)) entries.push({ path: `skills/${plan.id}/${path}`, mode: '100644', type: 'blob', sha: null });
    sources[plan.id] = { ...plan.source, sha: plan.toSha, importedAt };
    updated.push({ id: plan.id, fromSha: plan.source.sha, toSha: plan.toSha, files: plan.files });
  }
  if (updated.length === 0) throw new HttpError(400, skipped.length ? `No selected skills have updates. Already up to date: ${skipped.join(', ')}.` : 'No selected skills have updates.');
  const branch = bulkBranchName(plans.map((plan) => ({ id: plan.id, toSha: plan.toSha })));
  hooks?.onBranch?.(branch);
  const open = await findOpenPull(ctx, branch);
  const title = updated.length === 1 ? `Update skill: ${updated[0]!.id}` : `Update ${updated.length} skills`;
  const plannedFiles = entries.length + uploads.length + 1;
  if (open) return { url: open.url, number: open.number, branch, files: plannedFiles, skipped, updated: updated.map((row) => row.id) };
  const uploaded = await mapLimit(uploads, 6, async (file) => {
    const data = await ctx.gh.raw(file.owner, file.repo, file.sha, file.upstreamPath);
    return { skillId: file.skillId, path: `skills/${file.skillId}/${file.rel}`, mode: file.mode, sha: await putBlob(ctx, data), bytes: data.length };
  });
  const totals = new Map<string, number>();
  for (const file of uploaded) {
    const total = (totals.get(file.skillId) ?? 0) + file.bytes;
    totals.set(file.skillId, total);
    if (total > MAX_SKILL_BYTES) throw new HttpError(400, 'Upstream skill exceeds size limit.');
    entries.push({ path: file.path, mode: file.mode, type: 'blob', sha: file.sha });
  }
  entries.push(blob('skill-sources.json', sorted(sources)));
  const result = await publish(ctx, base, title, entries, bulkUpdatePrBody(updated, skipped), 'bulk-update', branch);
  return { ...result, skipped, updated: updated.map(row => row.id) };
}
const via = (ctx: PrContext): string => ctx.requestedBy === 'MCP client' ? 'MCP' : 'the skills web UI';

function requireSkillMd(md: unknown): string {
  if (typeof md !== 'string' || Buffer.byteLength(md) > 256 * 1024) throw new HttpError(400, 'SKILL.md must be text under 256 KiB.');
  const fm = parseFrontmatter(md);
  if (typeof fm.name !== 'string' || !fm.name.trim() || typeof fm.description !== 'string' || !fm.description.trim()) throw new HttpError(400, 'SKILL.md needs frontmatter with name and description.');
  return md;
}

function requireCategory(category: unknown, categories: readonly string[]): string {
  if (typeof category !== 'string' || !categories.includes(category)) throw new HttpError(400, 'Unknown category.');
  return category;
}

function requireCategoryOrNew(category: unknown, categories: readonly string[], createCategory: boolean): string {
  if (!createCategory) return requireCategory(category, categories);
  if (!isCategorySlug(category)) throw new HttpError(400, 'Unknown category.');
  return category;
}

function requireTags(tags: unknown): string[] {
  if (!Array.isArray(tags) || tags.length > 12 || tags.some(t => typeof t !== 'string' || !TAG_RE.test(t))) throw new HttpError(400, 'Invalid tags.');
  return tags as string[];
}

/** A path inside one skill folder. Rejects anything that could leave that folder. */
function safeSkillPath(raw: string): string {
  if (!raw || raw !== raw.trim() || raw.includes('\0') || raw.includes('\\') || raw.startsWith('/') || /^[A-Za-z]:/.test(raw)) throw new HttpError(400, 'Invalid file path.');
  const parts = raw.split('/');
  if (parts.some(p => p === '' || p === '.' || p === '..' || p === '.git' || p === '__MACOSX' || p === '.DS_Store' || p === 'node_modules')) throw new HttpError(400, 'Invalid file path.');
  return raw;
}

export async function editPr(ctx: PrContext, id: string, body: unknown, categories: readonly string[]): Promise<PrResult> {
  const b = object(body), md = b.skillMd, category = b.category, tags = b.tags;
  if (md === undefined && category === undefined && tags === undefined) throw new HttpError(400, 'Supply a change.');
  const skillMd = md === undefined ? undefined : requireSkillMd(md);
  const createCategory = b.createCategory === true;
  const nextCategory = category === undefined ? undefined : requireCategoryOrNew(category, categories, createCategory);
  const nextTags = tags === undefined ? undefined : requireTags(tags);
  const base = await baseState(ctx), entries: TreeEntry[] = [];
  let text = await contents(ctx.gh, ctx.targetRepo, base.sha, CATALOG_FILE);
  if (!hasCatalogKey(text, id)) throw new HttpError(404, `Skill is absent from ${CATALOG_FILE}.`);
  if (nextCategory !== undefined && createCategory && !categories.includes(nextCategory)) {
    try { text = insertCatalogCategory(text, nextCategory); }
    catch { throw new HttpError(400, `Cannot safely edit categories in ${CATALOG_FILE}.`); }
  }
  if (nextCategory !== undefined || nextTags !== undefined) {
    try { entries.push(blob(CATALOG_FILE, editCatalogEntry(text, id, nextCategory, nextTags))); }
    catch { throw new HttpError(400, `Cannot safely edit this entry in ${CATALOG_FILE}. Edit SKILL.md separately.`); }
  }
  if (typeof skillMd === 'string') entries.push(blob(`skills/${id}/SKILL.md`, skillMd));
  return publish(ctx, base, `Edit skill: ${id}`, entries, `Edits ${id} via ${via(ctx)}.`);
}

const REPO_RE = /^[A-Za-z0-9_-][A-Za-z0-9_.-]*\/(?!\.{1,2}$)[A-Za-z0-9_.-]+$/;
const REF_RE_BAD = /[\x00-\x20~^:?*\[\\]/;

function requireRepo(value: unknown): string {
  if (typeof value !== 'string' || !REPO_RE.test(value)) throw new HttpError(400, 'Invalid repository.');
  return value;
}

function requireSourcePath(value: unknown): string {
  if (typeof value !== 'string') throw new HttpError(400, 'Invalid source path.');
  if (value === '') return '';
  if (value !== value.trim() || value.startsWith('/') || value.includes('\\') || value.includes('\0')) throw new HttpError(400, 'Invalid source path.');
  if (value.split('/').some((part) => part === '' || part === '.' || part === '..' || part === '.git')) throw new HttpError(400, 'Invalid source path.');
  return value;
}

function requireSourceRef(value: unknown): string | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'string' || !value || value.length > 255 || REF_RE_BAD.test(value) || value.includes('..')) throw new HttpError(400, 'Invalid source ref.');
  return value;
}

/** Point a skill at a new upstream source. Updates only skill-sources.json. */
export async function reattachPr(ctx: PrContext, body: unknown): Promise<PrResult> {
  const id = idFrom(body);
  const repo = requireRepo(object(body).repo);
  const path = requireSourcePath(object(body).path);
  const requestedRef = requireSourceRef(object(body).ref);
  const base = await baseState(ctx);
  const sources = await sourcesAt(ctx, base.sha);
  if (!Object.hasOwn(sources, id)) throw new HttpError(404, 'No upstream source recorded for this skill.');
  let liveRepo = repo;
  let defaultBranch = 'HEAD';
  try {
    const info = await ctx.gh.api<{ full_name?: string; default_branch?: string }>(`/repos/${repo}`, `Repository ${repo}`);
    if (typeof info.full_name === 'string' && REPO_RE.test(info.full_name)) liveRepo = info.full_name;
    if (typeof info.default_branch === 'string' && info.default_branch) defaultBranch = info.default_branch;
  } catch (error) {
    if (error instanceof HttpError && error.status === 404) throw new HttpError(404, 'Repository was not found on GitHub.');
    throw error;
  }
  const ref = requestedRef ?? defaultBranch;
  const [owner, name] = liveRepo.split('/') as [string, string];
  let sha: string;
  try {
    sha = await ctx.gh.commitSha(owner, name, ref === 'HEAD' ? undefined : ref);
  } catch (error) {
    if (error instanceof HttpError && error.status === 404) throw new HttpError(404, 'Branch or ref was not found on GitHub.');
    throw error;
  }
  const tree = await ctx.gh.tree(owner, name, sha);
  if (tree.truncated) throw new HttpError(400, 'GitHub truncated the upstream tree.');
  const mdPath = path ? `${path}/SKILL.md` : 'SKILL.md';
  if (!tree.items.some((item) => item.type === 'blob' && item.path === mdPath)) throw new HttpError(404, 'SKILL.md was not found at that path.');
  sources[id] = withoutAuto({ ...sources[id]!, repo: liveRepo, path, ref, sha, importedAt: new Date().toISOString() });
  const summary = `Reattaches ${id} to ${sourceLabel(liveRepo, path, ref)} via ${via(ctx)}. Updates skill-sources.json only.`;
  return publish(ctx, base, `Reattach skill source: ${id}`, [blob('skill-sources.json', sorted(sources))], withSkillPrMarker(summary, 'reattach', [id]), `reattach-skill-${id}`);
}

export interface ReattachItem {
  id: string;
  repo: string;
  path: string;
  ref?: string;
  sha?: string;
  confidence?: string;
  matchReason?: string;
}

export const BULK_REATTACH_LIMIT = 50;
const CONFIDENCE = new Set(['high', 'medium', 'low']);

export function reattachItemsFrom(body: unknown): ReattachItem[] {
  const raw = object(body).items;
  if (!Array.isArray(raw) || raw.length === 0) throw new HttpError(400, 'items must be a list of 1 to 50 skills.');
  const items: ReattachItem[] = [];
  const seen = new Set<string>();
  for (const value of raw) {
    const row = object(value);
    const id = row.id;
    if (typeof id !== 'string' || !folderId.test(id)) throw new HttpError(400, 'Invalid skill id.');
    if (seen.has(id)) continue;
    seen.add(id);
    const repo = requireRepo(row.repo);
    const path = requireSourcePath(row.path);
    const ref = requireSourceRef(row.ref);
    let sha: string | undefined;
    if (row.sha !== undefined && row.sha !== null && row.sha !== '') {
      if (typeof row.sha !== 'string' || !shaPattern.test(row.sha)) throw new HttpError(400, 'sha must be a full commit sha.');
      sha = row.sha;
    }
    let confidence: string | undefined;
    if (row.confidence !== undefined && row.confidence !== null && row.confidence !== '') {
      if (typeof row.confidence !== 'string' || !CONFIDENCE.has(row.confidence)) throw new HttpError(400, 'Invalid confidence.');
      confidence = row.confidence;
    }
    let matchReason: string | undefined;
    if (row.matchReason !== undefined && row.matchReason !== null && row.matchReason !== '') {
      if (typeof row.matchReason !== 'string' || row.matchReason.length > 80 || /[\x00-\x1f]/.test(row.matchReason)) throw new HttpError(400, 'Invalid match reason.');
      matchReason = row.matchReason;
    }
    items.push({ id, repo, path, ...(ref ? { ref } : {}), ...(sha ? { sha } : {}), ...(confidence ? { confidence } : {}), ...(matchReason ? { matchReason } : {}) });
  }
  if (items.length < 1 || items.length > BULK_REATTACH_LIMIT) throw new HttpError(400, 'items must be a list of 1 to 50 skills.');
  return items;
}

function sourceLabel(repo: string, path: string, ref: string): string {
  return path ? `${repo}/${path} (${ref})` : `${repo} (${ref})`;
}

function withoutAuto(source: Source): Source {
  const next: Source = { ...source };
  delete next.autoReattachedAt;
  delete next.autoReattachedReason;
  return next;
}

export interface BulkReattachOptions {
  onBranch?: (branch: string) => void;
  /** Set only by the scheduled auto reattach, never by the HTTP body. */
  auto?: boolean;
  branch?: string;
  now?: () => Date;
}

/** One commit and one pull request that points every selected skill at a new upstream and refreshes its files. */
export async function bulkReattachPr(ctx: PrContext, body: unknown, hooks?: BulkReattachOptions): Promise<PrResult & { skipped: string[]; updated: string[] }> {
  const items = reattachItemsFrom(body);
  const requestedBranch = hooks?.branch;
  if (requestedBranch && !requestedBranch.startsWith('skills-ui/bulk-reattach-') && !requestedBranch.startsWith('skills-auto/reattach-')) {
    throw new HttpError(500, 'Refusing to update this branch.');
  }
  const base = await baseState(ctx);
  const sources = await sourcesAt(ctx, base.sha);
  const catalog = await contents(ctx.gh, ctx.targetRepo, base.sha, CATALOG_FILE);
  const [targetOwner, targetRepo] = ctx.targetRepo.split('/') as [string, string];
  const target = await ctx.gh.tree(targetOwner, targetRepo, base.sha);
  if (target.truncated) throw new HttpError(400, 'GitHub truncated the target tree.');
  const trees = new Map<string, Promise<{ items: TreeItem[]; truncated: boolean }>>();
  const importedAt = (hooks?.now ?? (() => new Date()))().toISOString();
  const plans = await mapLimit(items, 4, async (item) => {
    if (!hasCatalogKey(catalog, item.id)) throw new HttpError(404, `Skill is absent from ${CATALOG_FILE}.`);
    const current = Object.hasOwn(sources, item.id) ? sources[item.id] : undefined;
    if (!current) throw new HttpError(404, 'No upstream source recorded for this skill.');
    let liveRepo = item.repo;
    let defaultBranch = 'HEAD';
    try {
      const info = await ctx.gh.api<{ full_name?: string; default_branch?: string }>(`/repos/${item.repo}`, `Repository ${item.repo}`);
      if (typeof info.full_name === 'string' && REPO_RE.test(info.full_name)) liveRepo = info.full_name;
      if (typeof info.default_branch === 'string' && info.default_branch) defaultBranch = info.default_branch;
    } catch (error) {
      if (error instanceof HttpError && error.status === 404) throw new HttpError(404, 'Repository was not found on GitHub.');
      throw error;
    }
    const ref = item.ref ?? defaultBranch;
    const [owner, name] = liveRepo.split('/') as [string, string];
    let sha: string;
    try {
      sha = await ctx.gh.commitSha(owner, name, ref === 'HEAD' ? undefined : ref);
    } catch (error) {
      if (error instanceof HttpError && error.status === 404) throw new HttpError(404, 'Branch or ref was not found on GitHub.');
      throw error;
    }
    if (item.sha && item.sha !== sha) throw new HttpError(409, 'The source ref does not match the supplied sha.');
    const next: Source = withoutAuto({ ...current, repo: liveRepo, path: item.path, ref, sha, importedAt });
    if (hooks?.auto) {
      next.autoReattachedAt = importedAt;
      next.autoReattachedReason = 'moved_in_repo';
    }
    const after = await sourceFiles(ctx.gh, next, sha, trees);
    const local = targetFilesFrom(target.items, item.id);
    return { item, current, next, after, local };
  });
  const branch = requestedBranch ?? bulkReattachBranchName(items);
  hooks?.onBranch?.(branch);
  const open = await findOpenPull(ctx, branch);
  const kind: SkillPrKind = hooks?.auto ? 'auto_reattach' : 'bulk_reattach';
  const title = `Reattach ${plans.length} skill${plans.length === 1 ? '' : 's'}`;
  const updated = plans.map((plan) => plan.item.id);
  if (open) return { url: open.url, number: open.number, branch, files: plans.reduce((n, plan) => n + plan.after.size + 1, 1), skipped: [], updated };
  const entries: TreeEntry[] = [];
  for (const plan of plans) {
    entries.push(...await skillUpdateEntries(ctx, plan.item.id, plan.next, plan.next.sha, { after: plan.after, local: plan.local }));
    sources[plan.item.id] = plan.next;
  }
  entries.push(blob('skill-sources.json', sorted(sources)));
  const lines = [
    `Reattaches ${plans.length} skill${plans.length === 1 ? '' : 's'} in one pull request so the new source and the files under skills/ deploy together.`,
    ...(hooks?.auto ? ['', 'These skills moved inside the same repository and were selected automatically.'] : []),
    '',
  ];
  for (const plan of plans) {
    const from = sourceLabel(plan.current.repo, plan.current.path, plan.current.ref);
    const to = sourceLabel(plan.next.repo, plan.next.path, plan.next.ref);
    const why = plan.item.matchReason ? ` (${plan.item.matchReason})` : '';
    lines.push(`- ${plan.item.id}: ${from} -> ${to}${why}`);
  }
  lines.push('', `Skills: ${updated.join(', ')}`, '', `Opened via ${via(ctx)}.`);
  const result = await publish(ctx, base, title, entries, withSkillPrMarker(lines.join('\n'), kind, updated), 'bulk-reattach', branch);
  return { ...result, skipped: [], updated };
}

/** Keep the skill folder and catalog entry, and drop only the upstream source record. */
export async function detachPr(ctx: PrContext, id: string): Promise<PrResult> {
  const base = await baseState(ctx);
  const sources = await sourcesAt(ctx, base.sha);
  if (!Object.hasOwn(sources, id)) throw new HttpError(404, 'No upstream source recorded for this skill.');
  delete sources[id];
  return publish(ctx, base, `Keep as standalone: ${id}`, [blob('skill-sources.json', sorted(sources))], `Keeps ${id} as standalone via ${via(ctx)}. The skill folder and catalog entry stay in place.`, `detach-skill-${id}`);
}

/**
 * Same review pull request as Edit, plus replacement or removal of supporting files.
 * File paths stay inside `skills/<id>/`. Nothing is written to the base branch.
 */
export async function updateSkillPr(ctx: PrContext, id: string, body: unknown, categories: readonly string[]): Promise<PrResult> {
  const b = object(body);
  if (b.files === undefined && b.removeFiles === undefined) return editPr(ctx, id, body, categories);
  const skillMd = b.skillMd === undefined ? undefined : requireSkillMd(b.skillMd);
  const category = b.category === undefined ? undefined : requireCategory(b.category, categories);
  const tags = b.tags === undefined ? undefined : requireTags(b.tags);
  if (b.files !== undefined && !Array.isArray(b.files)) throw new HttpError(400, 'files must be a list.');
  if (b.removeFiles !== undefined && !Array.isArray(b.removeFiles)) throw new HttpError(400, 'removeFiles must be a list.');
  const incoming = (b.files ?? []) as unknown[];
  const removing = (b.removeFiles ?? []) as unknown[];
  if (incoming.length + removing.length > MAX_FILES) throw new HttpError(400, `Too many files (limit ${MAX_FILES}).`);
  let md = skillMd;
  const writes: { path: string; content: string; executable: boolean }[] = [];
  const seen = new Set<string>();
  for (const raw of incoming) {
    const f = object(raw);
    if (typeof f.path !== 'string' || typeof f.content !== 'string') throw new HttpError(400, 'Every file needs a path and text content.');
    const path = f.path === 'skill.md' ? 'SKILL.md' : safeSkillPath(f.path);
    if (seen.has(path)) throw new HttpError(400, `${path} appears twice.`);
    seen.add(path);
    if (Buffer.byteLength(f.content) > MAX_SKILL_BYTES) throw new HttpError(400, `${path} is too large.`);
    if (path === 'SKILL.md') {
      if (md !== undefined && md !== f.content) throw new HttpError(400, 'SKILL.md was given twice.');
      md = requireSkillMd(f.content);
    } else writes.push({ path, content: f.content, executable: f.executable === true });
  }
  const removePaths: string[] = [];
  for (const raw of removing) {
    if (typeof raw !== 'string') throw new HttpError(400, 'Invalid file path.');
    const path = safeSkillPath(raw);
    if (path === 'SKILL.md') throw new HttpError(400, 'Refusing to delete SKILL.md.');
    if (seen.has(path)) throw new HttpError(400, `${path} is both written and removed.`);
    removePaths.push(path);
  }
  if (md === undefined && category === undefined && tags === undefined && writes.length === 0 && removePaths.length === 0) throw new HttpError(400, 'Supply a change.');
  const base = await baseState(ctx), entries: TreeEntry[] = [];
  const text = await contents(ctx.gh, ctx.targetRepo, base.sha, CATALOG_FILE);
  if (!hasCatalogKey(text, id)) throw new HttpError(404, `Skill is absent from ${CATALOG_FILE}.`);
  if (category !== undefined || tags !== undefined) {
    try { entries.push(blob(CATALOG_FILE, editCatalogEntry(text, id, category, tags))); }
    catch { throw new HttpError(400, `Cannot safely edit this entry in ${CATALOG_FILE}. Edit SKILL.md separately.`); }
  }
  const local = await targetFiles(ctx, base.sha, id);
  for (const path of removePaths) if (!local.has(path)) throw new HttpError(400, `${path} is not in this skill.`);
  const sizes = new Map<string, number>();
  for (const [path, file] of local) sizes.set(path, file.size ?? 0);
  for (const path of removePaths) sizes.delete(path);
  if (typeof md === 'string') sizes.set('SKILL.md', Buffer.byteLength(md));
  for (const file of writes) sizes.set(file.path, Buffer.byteLength(file.content));
  if (!sizes.has('SKILL.md')) throw new HttpError(400, 'A skill needs SKILL.md.');
  if (sizes.size > MAX_FILES) throw new HttpError(400, `The skill has ${sizes.size} files (limit ${MAX_FILES}).`);
  const total = [...sizes.values()].reduce((n, size) => n + size, 0);
  if (total > MAX_SKILL_BYTES) throw new HttpError(400, `The skill is ${(total / 1048576).toFixed(1)} MiB (limit ${MAX_SKILL_BYTES / 1048576} MiB).`);
  if (typeof md === 'string') entries.push(blob(`skills/${id}/SKILL.md`, md));
  for (const file of writes) entries.push({ path: `skills/${id}/${file.path}`, mode: file.executable ? '100755' : '100644', type: 'blob', content: file.content });
  for (const path of removePaths) entries.push({ path: `skills/${id}/${path}`, mode: '100644', type: 'blob', sha: null });
  const changed = [
    ...(typeof md === 'string' ? ['SKILL.md'] : []),
    ...writes.map(file => file.path),
    ...removePaths.map(path => `removed ${path}`),
    ...(category !== undefined || tags !== undefined ? ['catalog entry'] : []),
  ];
  return publish(ctx, base, `Edit skill: ${id}`, entries, `Edits ${id} via ${via(ctx)}.\n\nChanged:\n${changed.map(line => `- ${line}`).join('\n')}`);
}
export async function removePr(ctx: PrContext, id: string, body: unknown): Promise<PrResult> {
  if (object(body).confirm !== id) throw new HttpError(400, 'Confirmation must match the skill id.');
  const base = await baseState(ctx), entries: TreeEntry[] = [];
  const text = await contents(ctx.gh, ctx.targetRepo, base.sha, CATALOG_FILE);
  if (!hasCatalogKey(text, id)) throw new HttpError(404, `Skill is absent from ${CATALOG_FILE}.`);
  entries.push(blob(CATALOG_FILE, removeCatalogEntry(text, id)));
  for (const path of (await targetFiles(ctx, base.sha, id)).keys()) entries.push({ path: `skills/${id}/${path}`, mode: '100644', type: 'blob', sha: null });
  const sources = await sourcesAt(ctx, base.sha); delete sources[id]; entries.push(blob('skill-sources.json', sorted(sources)));
  return publish(ctx, base, `Remove skill: ${id}`, entries, `Removes ${id} and its catalog entry via ${via(ctx)}.`);
}
