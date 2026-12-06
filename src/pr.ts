import { insertCatalogEntries, hasCatalogKey } from './catalogEdit.js';
import { GitHub, ID_RE, MAX_FILES, MAX_SKILL_BYTES, findSkillDirs, isScript, skillFiles, type TreeItem } from './github.js';
import { HttpError } from './skillssh.js';

export const DEFAULT_REPO = 'robertsinke/skills';
export const DEFAULT_BASE = 'main';
export const TAG_RE = /^[A-Za-z0-9][A-Za-z0-9:_.+-]{0,39}$/;
const SEG = /^[A-Za-z0-9_.-]+$/;
const CATALOG_FILE = 'catalog.ts.yaml';
const MAX_SKILLS_PER_PR = 20;

export interface PrRequest {
  owner: string;
  repo: string;
  sha: string;
  ref: string;
  skills: { path: string; id: string; category: string; tags: string[] }[];
}

export interface PrContext {
  gh: GitHub;
  targetRepo: string;
  base: string;
  requestedBy?: string;
  now?: () => number;
}

const sref = (v: unknown): string => {
  if (v === undefined) return 'HEAD';
  if (typeof v !== 'string' || !v || v.length > 255 || /[\x00-\x20~^:?*\[\\]/.test(v) || v.includes('..')) throw new HttpError(400, 'Invalid source ref.');
  return v;
};

const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/** Validate the client body. Everything here is untrusted. Throws HttpError(400). */
export function validatePrRequest(body: unknown, categories: readonly string[], existingIds: ReadonlySet<string>): PrRequest {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const owner = str(b.owner), repo = str(b.repo), sha = str(b.sha);
  if (!SEG.test(owner) || !SEG.test(repo)) throw new HttpError(400, 'owner and repo are required.');
  if (!/^[0-9a-f]{40}$/.test(sha)) throw new HttpError(400, 'sha must be a full 40 character commit sha.');
  if (!Array.isArray(b.skills) || b.skills.length === 0) throw new HttpError(400, 'Select at least one skill.');
  if (b.skills.length > MAX_SKILLS_PER_PR) throw new HttpError(400, `At most ${MAX_SKILLS_PER_PR} skills per pull request.`);
  const skills = validatePicks(b.skills, categories, existingIds);
  const ref = sref(b.ref);
  return { owner, repo, sha, ref, skills };
}

/** Validate the per-skill picks (id, category, tags, path). Shared by the GitHub and upload flows. */
export function validatePicks(list: unknown[], categories: readonly string[], existingIds: ReadonlySet<string>): PrRequest['skills'] {
  const seenIds = new Set<string>(), seenPaths = new Set<string>();
  return list.map((raw: unknown) => {
    const s = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    const id = str(s.id), path = str(s.path), category = str(s.category);
    if (!ID_RE.test(id)) throw new HttpError(400, `Invalid id "${id.slice(0, 70)}": use lowercase letters, digits and hyphens (max 64), starting with a letter or digit.`);
    if (existingIds.has(id)) throw new HttpError(400, `"${id}" is already in the library.`);
    if (seenIds.has(id)) throw new HttpError(400, `"${id}" is used twice. Ids must be unique.`);
    seenIds.add(id);
    if (!categories.includes(category)) throw new HttpError(400, `Unknown category "${category.slice(0, 40)}" for "${id}".`);
    if (path.startsWith('/') || path.endsWith('/') || path.split('/').some((p) => p === '..' || p === '.' || p === '.git') || path.includes('\\')) throw new HttpError(400, `Invalid path for "${id}".`);
    if (seenPaths.has(path)) throw new HttpError(400, 'The same skill folder was selected twice.');
    seenPaths.add(path);
    const tagsIn = s.tags === undefined ? [] : s.tags;
    if (!Array.isArray(tagsIn) || tagsIn.length > 12) throw new HttpError(400, `Too many tags for "${id}" (max 12).`);
    const tags = [...new Set(tagsIn.map((t) => str(t).trim()))].filter(Boolean);
    for (const t of tags) if (!TAG_RE.test(t)) throw new HttpError(400, `Invalid tag "${t.slice(0, 40)}": use letters, digits and - _ . : +`);
    return { path, id, category, tags };
  });
}

const b64 = (bytes: Uint8Array): string => Buffer.from(bytes).toString('base64');
const clean = (s: string): string => s.replace(/[\r\n`<>|\\]/g, ' ').trim().slice(0, 120);

export interface PrResult { url: string; number: number; branch: string; files: number }

export async function createPullRequest(ctx: PrContext, req: PrRequest): Promise<PrResult> {
  const { gh, targetRepo, base } = ctx;
  const tree = await gh.tree(req.owner, req.repo, req.sha);
  if (tree.truncated) throw new HttpError(400, 'That repository is too large to import from safely (GitHub truncated the file list). Use a subfolder URL.');
  const allDirs = findSkillDirs(tree.items, '');
  const plans = req.skills.map((s) => {
    if (!allDirs.includes(s.path)) throw new HttpError(400, `No SKILL.md at "${s.path || '/'}" in that commit.`);
    const files = skillFiles(tree.items, s.path, allDirs);
    const rel = (it: TreeItem): string => (s.path === '' ? it.path : it.path.slice(s.path.length + 1));
    if (files.length > MAX_FILES) throw new HttpError(400, `"${s.id}" has ${files.length} files (limit ${MAX_FILES}).`);
    const bytes = files.reduce((n, f) => n + (f.size ?? 0), 0);
    if (bytes > MAX_SKILL_BYTES) throw new HttpError(400, `"${s.id}" is ${(bytes / 1048576).toFixed(1)} MiB (limit ${MAX_SKILL_BYTES / 1048576} MiB).`);
    return { skill: s, files: files.map((it) => ({ it, rel: rel(it) })), bytes };
  });

  const T = targetRepo;
  const ref = await gh.api<{ object: { sha: string } }>(`/repos/${T}/git/ref/heads/${encodeURIComponent(base).replace(/%2F/g, '/')}`, `Branch ${base} of ${T}`);
  const baseCommitSha = ref.object.sha;
  const baseCommit = await gh.api<{ tree: { sha: string } }>(`/repos/${T}/git/commits/${baseCommitSha}`, `Commit ${baseCommitSha.slice(0, 7)} of ${T}`);

  const catalogRes = await gh.api<{ content: string; encoding: string }>(`/repos/${T}/contents/${CATALOG_FILE}?ref=${baseCommitSha}`, `${CATALOG_FILE} in ${T}`);
  const catalog = Buffer.from(catalogRes.content, 'base64').toString('utf8');
  for (const p of plans) if (hasCatalogKey(catalog, p.skill.id)) throw new HttpError(409, `"${p.skill.id}" is already in ${CATALOG_FILE} on ${base}.`);

  const sidecar = await gh.api<{ content: string }>(`/repos/${T}/contents/skill-sources.json?ref=${baseCommitSha}`, 'Source metadata');
  const sources = JSON.parse(Buffer.from(sidecar.content, 'base64').toString('utf8')) as Record<string, unknown>;
  for (const s of req.skills) sources[s.id] = { repo: `${req.owner}/${req.repo}`, path: s.path, ref: req.ref, sha: req.sha, importedAt: new Date((ctx.now ?? Date.now)()).toISOString() };
  const treeEntries: Record<string, unknown>[] = [];
  const fileSummary: string[] = [];
  const flagged: string[] = [];
  let count = 0;
  for (const p of plans) {
    const blobs = await mapLimit(p.files, 6, async ({ it, rel }) => {
      const bytes = await gh.raw(req.owner, req.repo, req.sha, it.path);
      if (bytes.length > MAX_SKILL_BYTES) throw new HttpError(400, `${it.path} is too large.`);
      const blob = await gh.api<{ sha: string }>(`/repos/${T}/git/blobs`, 'Upload', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ content: b64(bytes), encoding: 'base64' }) });
      return { rel, mode: it.mode === '100755' ? '100755' : '100644', sha: blob.sha };
    });
    for (const f of blobs) {
      treeEntries.push({ path: `skills/${p.skill.id}/${f.rel}`, mode: f.mode, type: 'blob', sha: f.sha });
      count++;
      if (isScript(f.rel, f.mode)) flagged.push(`skills/${p.skill.id}/${f.rel}`);
    }
    fileSummary.push(`- \`skills/${p.skill.id}\` (${p.files.length} files, ${(p.bytes / 1024).toFixed(1)} KiB) from \`${p.skill.path || '/'}\``);
  }
  treeEntries.push({ path: CATALOG_FILE, mode: '100644', type: 'blob', content: insertCatalogEntries(catalog, req.skills) });

  treeEntries.push({ path: 'skill-sources.json', mode: '100644', type: 'blob', content: JSON.stringify(Object.fromEntries(Object.entries(sources).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)), null, 2) + '\n' });

  const post = <R>(path: string, body: unknown, what: string): Promise<R> =>
    gh.api<R>(path, what, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const newTree = await post<{ sha: string }>(`/repos/${T}/git/trees`, { base_tree: baseCommit.tree.sha, tree: treeEntries }, 'New tree');
  const ids = req.skills.map((s) => s.id);
  const title = `Add skill${ids.length > 1 ? 's' : ''}: ${ids.join(', ')}`;
  const when = new Date((ctx.now ?? Date.now)()).toISOString();
  const commit = await post<{ sha: string }>(`/repos/${T}/git/commits`, {
    message: `${title}\n\nImported from https://github.com/${req.owner}/${req.repo}/commit/${req.sha} via the skills web UI.`,
    tree: newTree.sha,
    parents: [baseCommitSha],
    author: { name: 'Skills UI', email: 'skills-ui@users.noreply.github.com', date: when },
  }, 'New commit');
  const stamp = (ctx.now ?? Date.now)().toString(36);
  const branch = `add-skill/${ids.join('-').slice(0, 60).replace(/-+$/, '')}-${req.sha.slice(0, 7)}-${stamp}`;
  await post(`/repos/${T}/git/refs`, { ref: `refs/heads/${branch}`, sha: commit.sha }, 'New branch');

  const body = [
    `Adds ${ids.length} skill${ids.length > 1 ? 's' : ''} from the skills web UI.`,
    '',
    `Source: https://github.com/${req.owner}/${req.repo}/tree/${req.sha}`,
    `Pinned commit: \`${req.sha}\``,
    `Requested by: ${ctx.requestedBy ? `\`${clean(ctx.requestedBy)}\`` : 'unknown (authenticated with the API key)'}`,
    '',
    '### Skills',
    ...req.skills.map((s) => `- \`${s.id}\`: category \`${s.category}\`, tags ${s.tags.length ? s.tags.map((t) => `\`${t}\``).join(', ') : 'none'}`),
    '',
    '### Files',
    ...fileSummary,
    `Total: ${count} files. Catalog entries were added to \`catalog.ts.yaml\`.`,
    '',
    '### Review before merging',
    flagged.length
      ? `These files look executable or are scripts. Read them before merging:\n${flagged.slice(0, 40).map((f) => `- \`${f}\``).join('\n')}${flagged.length > 40 ? `\n- and ${flagged.length - 40} more` : ''}`
      : 'No scripts were detected.',
    '',
    'Merging deploys to production.',
  ].join('\n');
  const pr = await post<{ html_url: string; number: number }>(`/repos/${T}/pulls`, { title, head: branch, base, body, maintainer_can_modify: true }, 'Pull request');
  return { url: pr.html_url, number: pr.number, branch, files: count };
}

export async function mapLimit<T, R>(items: readonly T[], size: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => {
    while (next < items.length) { const i = next++; out[i] = await fn(items[i]!); }
  }));
  return out;
}
