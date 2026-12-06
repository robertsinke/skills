import { createHash } from 'node:crypto';
import { entryLine, hasCatalogKey, insertCatalogEntries } from './catalogEdit.js';
import { parseFrontmatter } from './frontmatter.js';
import { MAX_FILES, MAX_SKILL_BYTES, findSkillDirs, isScript, skillFiles, slugify, type GitHub, type PreviewSkill, type TreeItem } from './github.js';
import { mapLimit, validatePicks, type PrContext, type PrResult } from './pr.js';
import { HttpError } from './skillssh.js';

/**
 * Upload flow. Mirrors the Skills Manager local install (`skills install ./folder --local`): the picked folder
 * is either the skill itself or a folder holding skills. No SKILL.md anywhere is SKILL_NOT_FOUND. Several
 * skills are listed as candidates and the person picks. Uploaded bytes are only validated and committed to a
 * new branch as data. They are never executed, unpacked or served from this process.
 */
export const MAX_UPLOAD_ENTRIES = 1000;
export const MAX_UPLOAD_BODY = 9 * 1024 * 1024;
const MAX_SKILLS_PER_UPLOAD = 20;
const MAX_SKILL_MD = 100_000;
const MAX_PATH = 300;
const CATALOG_FILE = 'catalog.ts.yaml';
/** Files that folder pickers and archives add by accident. They are dropped, not stored. */
const JUNK = /^(\.DS_Store|Thumbs\.db|desktop\.ini|__MACOSX|\.AppleDouble)$/;
const B64 = /^[A-Za-z0-9+/]*={0,2}$/;

export interface UploadedFile { path: string; bytes: Buffer }

const bad = (message: string, extra: Record<string, unknown> = {}): HttpError => Object.assign(new HttpError(400, message), extra);

/** Normalise one client path. Returns null for junk. Throws on anything that could escape the skill folder. */
export function cleanUploadPath(raw: unknown): string | null {
  if (typeof raw !== 'string' || !raw || raw.length > MAX_PATH) throw bad('Every uploaded file needs a path of up to 300 characters.');
  if (raw.includes('\\') || /[\x00-\x1f\x7f]/.test(raw)) throw bad(`Invalid file path "${raw.replace(/[^\x20-\x7e]/g, '?').slice(0, 60)}".`);
  if (raw.startsWith('/') || raw.endsWith('/') || /^[A-Za-z]:/.test(raw)) throw bad(`Invalid file path "${raw.slice(0, 60)}": paths must be relative.`);
  const parts = raw.split('/');
  if (parts.some((p) => p === '' || p === '.' || p === '..')) throw bad(`Invalid file path "${raw.slice(0, 60)}".`);
  if (parts.some((p) => JUNK.test(p) || p === '.git')) return null;
  return parts.join('/');
}

/** Decode and validate the uploaded file list. Everything here is untrusted. */
export function readUploadFiles(input: unknown): UploadedFile[] {
  if (!Array.isArray(input) || input.length === 0) throw bad('Choose a skill folder or a SKILL.md file to upload.');
  if (input.length > MAX_UPLOAD_ENTRIES) throw bad(`Too many files (limit ${MAX_UPLOAD_ENTRIES}).`);
  const seen = new Set<string>();
  const out: UploadedFile[] = [];
  let total = 0;
  for (const raw of input) {
    const f = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    const path = cleanUploadPath(f.path);
    if (typeof f.data !== 'string' || !B64.test(f.data) || f.data.length % 4 !== 0) throw bad(`File "${String(f.path).slice(0, 60)}" is not valid base64.`);
    if (path === null) continue;
    const key = path.toLowerCase();
    if (seen.has(key)) throw bad(`"${path}" appears twice (paths are compared without case).`);
    seen.add(key);
    // Bound the decoded size before decoding.
    const size = Math.floor((f.data.length * 3) / 4) - (f.data.endsWith('==') ? 2 : f.data.endsWith('=') ? 1 : 0);
    total += size;
    if (total > MAX_SKILL_BYTES * MAX_SKILLS_PER_UPLOAD) throw bad('The upload is too large.');
    out.push({ path, bytes: Buffer.from(f.data, 'base64') });
  }
  if (out.length === 0) throw bad('No usable files were uploaded.');
  return out;
}

export interface UploadPlan {
  dir: string;
  files: { rel: string; bytes: Buffer }[];
  skillMd: string;
}

const strictUtf8 = new TextDecoder('utf-8', { fatal: true });

/** Find skill folders in the upload, the way the manager's installer does. */
export function findUploadedSkills(files: readonly UploadedFile[]): { dirs: string[]; items: TreeItem[] } {
  const items: TreeItem[] = files.map((f) => ({ path: f.path, type: 'blob', mode: '100644', size: f.bytes.length }));
  const dirs = findSkillDirs(items, '');
  if (dirs.length === 0) throw bad('No SKILL.md was found in the upload. Pick the skill folder itself, or a folder that holds skills.', { code: 'SKILL_NOT_FOUND' });
  return { dirs, items };
}

export function planUpload(files: readonly UploadedFile[], dir: string, dirs: readonly string[], items: readonly TreeItem[]): UploadPlan {
  const mine = skillFiles(items, dir, dirs);
  const prefix = dir === '' ? '' : `${dir}/`;
  const byPath = new Map(files.map((f) => [f.path, f]));
  const out = mine.map((it) => ({ rel: it.path.slice(prefix.length), bytes: byPath.get(it.path)!.bytes }));
  if (out.length > MAX_FILES) throw bad(`"${dir || 'The upload'}" has ${out.length} files (limit ${MAX_FILES}).`);
  const bytes = out.reduce((n, f) => n + f.bytes.length, 0);
  if (bytes > MAX_SKILL_BYTES) throw bad(`"${dir || 'The upload'}" is ${(bytes / 1048576).toFixed(1)} MiB (limit ${MAX_SKILL_BYTES / 1048576} MiB).`);
  const md = out.find((f) => f.rel === 'SKILL.md')!;
  let skillMd: string;
  try { skillMd = strictUtf8.decode(md.bytes); } catch { throw bad('SKILL.md must be UTF-8 text.'); }
  return { dir, files: out, skillMd };
}

/** Preview of an upload. Same shape as the GitHub preview rows, so the page renders both alike. */
export function previewUpload(input: unknown, existing: (id: string) => boolean): { upload: true; skills: PreviewSkill[]; notice?: string } {
  const files = readUploadFiles((input as { files?: unknown } | null)?.files);
  const { dirs, items } = findUploadedSkills(files);
  const shown = dirs.slice(0, MAX_SKILLS_PER_UPLOAD);
  const skills = shown.map((dir): PreviewSkill => {
    const plan = planUpload(files, dir, dirs, items);
    const fm = parseFrontmatter(plan.skillMd);
    const base = dir === '' ? '' : dir.split('/').at(-1)!;
    const id = slugify(base) || slugify(String(fm.name ?? '')) || 'skill';
    const scripts = plan.files.filter((f) => isScript(f.rel)).map((f) => f.rel);
    const totalBytes = plan.files.reduce((n, f) => n + f.bytes.length, 0);
    return {
      path: dir, id,
      name: typeof fm.name === 'string' ? fm.name : base || id,
      description: typeof fm.description === 'string' ? fm.description : '',
      skillMd: plan.skillMd.slice(0, MAX_SKILL_MD), skillMdTruncated: plan.skillMd.length > MAX_SKILL_MD,
      files: plan.files.map((f) => ({ path: f.rel, size: f.bytes.length, executable: isScript(f.rel) })),
      totalBytes, flags: { scripts, tooBig: false, tooManyFiles: false }, exists: existing(id),
    };
  });
  return { upload: true, skills, ...(dirs.length > shown.length ? { notice: `Only the first ${shown.length} of ${dirs.length} skills are listed.` } : {}) };
}

/** Throws unless `after` is `before` plus exactly the new entry lines. Guards against a #41 style overwrite. */
export function assertCatalogOnlyGrew(before: string, after: string, added: readonly { id: string; category: string; tags: readonly string[] }[]): void {
  const addedLines = new Set(added.map((e) => entryLine(e, '').trimEnd()));
  const kept = after.split(/\r?\n/).filter((l) => !addedLines.has(l));
  const was = before.split(/\r?\n/);
  if (kept.length !== was.length || kept.some((l, i) => l !== was[i])) throw new HttpError(409, `Refusing to continue: the catalog edit would change more than the new entries.`);
  for (const e of added) if (!hasCatalogKey(after, e.id)) throw new HttpError(409, 'Refusing to continue: a new catalog entry is missing after the edit.');
}

const decodeBase64 = (b64: string): string => Buffer.from(b64, 'base64').toString('utf8');
const clean = (s: string): string => s.replace(/[\r\n`<>|\\]/g, ' ').trim().slice(0, 120);

/** Validate the PR body: the files again plus the person's picks. */
export function validateUploadRequest(body: unknown, categories: readonly string[], existingIds: ReadonlySet<string>): { files: UploadedFile[]; skills: { path: string; id: string; category: string; tags: string[] }[] } {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  if (!Array.isArray(b.skills) || b.skills.length === 0) throw bad('Select at least one skill.');
  if (b.skills.length > MAX_SKILLS_PER_UPLOAD) throw bad(`At most ${MAX_SKILLS_PER_UPLOAD} skills per pull request.`);
  const skills = validatePicks(b.skills, categories, existingIds);
  const files = readUploadFiles(b.files);
  return { files, skills };
}

export async function createUploadPullRequest(ctx: PrContext, req: ReturnType<typeof validateUploadRequest>): Promise<PrResult> {
  const { gh, targetRepo: T, base } = ctx;
  const { dirs, items } = findUploadedSkills(req.files);
  const plans = req.skills.map((s) => {
    if (!dirs.includes(s.path)) throw bad(`No SKILL.md at "${s.path || '/'}" in the upload.`, { code: 'SKILL_NOT_FOUND' });
    return { skill: s, plan: planUpload(req.files, s.path, dirs, items) };
  });

  const ref = await gh.api<{ object: { sha: string } }>(`/repos/${T}/git/ref/heads/${encodeURIComponent(base).replace(/%2F/g, '/')}`, `Branch ${base} of ${T}`);
  const baseSha = ref.object.sha;
  const baseCommit = await gh.api<{ tree: { sha: string } }>(`/repos/${T}/git/commits/${baseSha}`, `Commit ${baseSha.slice(0, 7)} of ${T}`);
  const catalogRes = await gh.api<{ content: string }>(`/repos/${T}/contents/${CATALOG_FILE}?ref=${baseSha}`, `${CATALOG_FILE} in ${T}`);
  const catalog = decodeBase64(catalogRes.content);
  for (const p of plans) {
    if (hasCatalogKey(catalog, p.skill.id)) throw new HttpError(409, `"${p.skill.id}" is already in ${CATALOG_FILE} on ${base}.`);
    // A folder with no catalog entry would be silently replaced by the new tree entries. Refuse.
    try {
      await gh.api(`/repos/${T}/contents/skills/${p.skill.id}?ref=${baseSha}`, `skills/${p.skill.id}`);
      throw new HttpError(409, `skills/${p.skill.id} already exists on ${base}. Choose another id.`);
    } catch (exc) {
      if (!(exc instanceof HttpError) || exc.status !== 404) throw exc;
    }
  }

  const newCatalog = insertCatalogEntries(catalog, req.skills);
  assertCatalogOnlyGrew(catalog, newCatalog, req.skills);

  const post = <R>(path: string, body: unknown, what: string): Promise<R> =>
    gh.api<R>(path, what, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const treeEntries: Record<string, unknown>[] = [];
  const flagged: string[] = [];
  const summary: string[] = [];
  let count = 0;
  for (const { skill, plan } of plans) {
    const blobs = await mapLimit(plan.files, 6, async (f) => {
      const blob = await post<{ sha: string }>(`/repos/${T}/git/blobs`, { content: f.bytes.toString('base64'), encoding: 'base64' }, 'Upload');
      return { rel: f.rel, sha: blob.sha };
    });
    for (const f of blobs) {
      treeEntries.push({ path: `skills/${skill.id}/${f.rel}`, mode: '100644', type: 'blob', sha: f.sha });
      count++;
      if (isScript(f.rel)) flagged.push(`skills/${skill.id}/${f.rel}`);
    }
    const digest = createHash('sha256').update(plan.files.map((f) => `${f.rel}\0${createHash('sha256').update(f.bytes).digest('hex')}`).join('\n')).digest('hex').slice(0, 16);
    summary.push(`- \`skills/${skill.id}\` (${plan.files.length} files, ${(plan.files.reduce((n, f) => n + f.bytes.length, 0) / 1024).toFixed(1)} KiB, content digest \`${digest}\`) from upload folder \`${skill.path || '/'}\``);
  }
  treeEntries.push({ path: CATALOG_FILE, mode: '100644', type: 'blob', content: newCatalog });
  // skill-sources.json is left alone: uploads have no upstream, so they stay local-only like every unpinned skill.

  const newTree = await post<{ sha: string }>(`/repos/${T}/git/trees`, { base_tree: baseCommit.tree.sha, tree: treeEntries }, 'New tree');
  const ids = req.skills.map((s) => s.id);
  const title = `Add skill${ids.length > 1 ? 's' : ''} (upload): ${ids.join(', ')}`;
  const when = new Date((ctx.now ?? Date.now)()).toISOString();
  const commit = await post<{ sha: string }>(`/repos/${T}/git/commits`, {
    message: `${title}\n\nUploaded through the skills web UI. No upstream source.`,
    tree: newTree.sha, parents: [baseSha], author: { name: 'Skills UI', email: 'skills-ui@users.noreply.github.com', date: when },
  }, 'New commit');
  const branch = `add-skill/upload-${ids.join('-').slice(0, 50).replace(/-+$/, '')}-${(ctx.now ?? Date.now)().toString(36)}`;
  await post(`/repos/${T}/git/refs`, { ref: `refs/heads/${branch}`, sha: commit.sha }, 'New branch');
  const prBody = [
    `Adds ${ids.length} skill${ids.length > 1 ? 's' : ''} uploaded through the skills web UI.`,
    '',
    'Source: uploaded files (no upstream repository, so no update checks).',
    `Requested by: ${ctx.requestedBy ? `\`${clean(ctx.requestedBy)}\`` : 'unknown (authenticated with the API key)'}`,
    '', '### Skills',
    ...req.skills.map((s) => `- \`${s.id}\`: category \`${s.category}\`, tags ${s.tags.length ? s.tags.map((t) => `\`${t}\``).join(', ') : 'none'}`),
    '', '### Files', ...summary,
    `Total: ${count} files. Catalog entries were added to \`${CATALOG_FILE}\`; no existing entry was changed.`,
    '', '### Review before merging',
    flagged.length
      ? `These files look executable or are scripts. Read them before merging:\n${flagged.slice(0, 40).map((f) => `- \`${f}\``).join('\n')}${flagged.length > 40 ? `\n- and ${flagged.length - 40} more` : ''}`
      : 'No scripts were detected.',
    '', 'Merging deploys to production.',
  ].join('\n');
  const pr = await post<{ html_url: string; number: number }>(`/repos/${T}/pulls`, { title, head: branch, base, body: prBody, maintainer_can_modify: true }, 'Pull request');
  return { url: pr.html_url, number: pr.number, branch, files: count };
}

export type { GitHub };
