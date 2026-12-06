import { inflateRawSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { entryLine, hasCatalogKey, insertCatalogEntries } from './catalogEdit.js';
import { ID_RE, MAX_FILES, MAX_SKILL_BYTES, isScript } from './github.js';
import { parseFrontmatter } from './frontmatter.js';
import { baseState, contents, publish, sourcesAt } from './manage.js';
import { TAG_RE, type PrContext, type PrResult } from './pr.js';
import { HttpError } from './skillssh.js';

/**
 * Skill upload, modelled on Skills Manager's local install (xingkongliang/skills-manager,
 * src-tauri/src/core/installer.rs PreparedSource): a skill folder, or a .zip / .skill archive.
 * An archive may hold exactly one skill (SKILL.md or skill.md within 4 directory levels).
 * Zip-slip entries are dropped, symlinks, .git and .DS_Store are skipped.
 * Uploaded content is only ever parsed and stored as text or bytes. Nothing in it is executed.
 */
export const MAX_UPLOAD_BODY = 10 * 1024 * 1024;
const MAX_ARCHIVE_ENTRIES = 1000;
const MAX_DEPTH = 4;
const MAX_PATH = 300;
const CATALOG_FILE = 'catalog.ts.yaml';

export interface UploadFile { path: string; bytes: Buffer; executable: boolean }
export interface UploadedSkill {
  id: string; name: string; description: string; skillMd: string; files: UploadFile[]; totalBytes: number; scripts: string[];
}

const object = (v: unknown): Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {};
const b64 = (v: unknown, what: string): Buffer => {
  if (typeof v !== 'string' || v.length > MAX_UPLOAD_BODY || v.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(v)) throw new HttpError(400, `${what} must be base64.`);
  return Buffer.from(v, 'base64');
};

/** Normalises an archive or folder path. Returns null for entries to drop silently (unsafe, junk). */
export function cleanPath(raw: string): string | null {
  if (typeof raw !== 'string' || raw.length > MAX_PATH || /[\x00-\x1f\x7f]/.test(raw)) throw new HttpError(400, 'Every file needs a path of up to 300 characters without control characters.');
  if (!raw || raw.includes('\\') || raw.startsWith('/') || /^[A-Za-z]:/.test(raw)) return null;
  const parts = raw.split('/').filter(p => p !== '' && p !== '.');
  if (parts.length === 0 || parts.some(p => p === '..')) return null;
  if (parts.some(p => p === '.git' || p === '__MACOSX' || p === '.DS_Store' || p === 'node_modules')) return null;
  return parts.join('/');
}

interface ZipEntry { path: string; bytes: Buffer; mode: number }
/** Minimal, bounded zip reader (stored and deflate, no zip64, no encryption). */
export function readZip(buf: Buffer): ZipEntry[] {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65535); i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new HttpError(400, 'Not a zip archive.');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  if (count === 0xffff || p === 0xffffffff) throw new HttpError(400, 'Zip64 archives are not supported.');
  if (count > MAX_ARCHIVE_ENTRIES) throw new HttpError(400, `Archive has more than ${MAX_ARCHIVE_ENTRIES} entries.`);
  const out: ZipEntry[] = [];
  let total = 0;
  for (let n = 0; n < count; n++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) throw new HttpError(400, 'Corrupt zip archive.');
    const flags = buf.readUInt16LE(p + 8), method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20), usize = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28), extraLen = buf.readUInt16LE(p + 30), commentLen = buf.readUInt16LE(p + 32);
    const attr = buf.readUInt32LE(p + 38), local = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString('utf8');
    p += 46 + nameLen + extraLen + commentLen;
    if (name.endsWith('/')) continue;
    const mode = attr >>> 16;
    if ((mode & 0o170000) === 0o120000) continue; // symlink: skipped, as in Skills Manager
    const clean = cleanPath(name);
    if (clean === null) continue; // zip slip, absolute path, .git, junk
    if (flags & 1) throw new HttpError(400, 'Encrypted archives are not supported.');
    if (usize > MAX_SKILL_BYTES) throw new HttpError(400, `${clean} is too large.`);
    total += usize;
    if (total > MAX_SKILL_BYTES * 4) throw new HttpError(400, 'Archive expands to too much data.');
    if (local + 30 > buf.length || buf.readUInt32LE(local) !== 0x04034b50) throw new HttpError(400, 'Corrupt zip archive.');
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const data = buf.subarray(start, start + csize);
    let bytes: Buffer;
    if (method === 0) bytes = Buffer.from(data);
    else if (method === 8) {
      try { bytes = inflateRawSync(data, { maxOutputLength: usize + 1 }); } catch { throw new HttpError(400, `Cannot read ${clean} from the archive.`); }
    } else throw new HttpError(400, `Unsupported compression in ${clean}.`);
    if (bytes.length !== usize) throw new HttpError(400, `${clean} does not match its declared size.`);
    out.push({ path: clean, bytes, mode });
  }
  return out;
}

const slug = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64).replace(/-+$/, '');

/** Collects the files of one skill from raw entries; finds the single folder holding SKILL.md or skill.md. */
export function skillFromEntries(entries: { path: string; bytes: Buffer; executable?: boolean }[], fallbackName: string): UploadedSkill {
  const seen = new Set<string>();
  const items = entries.flatMap(e => {
    const path = cleanPath(e.path);
    if (path === null) return [];
    if (seen.has(path.toLowerCase())) throw new HttpError(400, `${path} appears twice (paths are compared without case).`);
    seen.add(path.toLowerCase());
    return [{ path, bytes: e.bytes, executable: !!e.executable }];
  });
  const roots = new Set<string>();
  for (const it of items) {
    const parts = it.path.split('/');
    const last = parts[parts.length - 1]!;
    if ((last === 'SKILL.md' || last === 'skill.md') && parts.length - 1 <= MAX_DEPTH) roots.add(parts.slice(0, -1).join('/'));
  }
  if (roots.size === 0) throw new HttpError(400, 'No SKILL.md found in the upload.');
  if (roots.size > 1) throw new HttpError(400, 'Multiple skill folders found. Upload one skill at a time.');
  const root = [...roots][0]!;
  const prefix = root ? `${root}/` : '';
  const files: UploadFile[] = items.filter(it => it.path.startsWith(prefix)).map(it => ({ path: it.path.slice(prefix.length), bytes: it.bytes, executable: it.executable }));
  const md = files.find(f => f.path === 'SKILL.md') ?? files.find(f => f.path === 'skill.md');
  if (!md) throw new HttpError(400, 'No SKILL.md found in the upload.');
  if (files.some(f => f.path === 'SKILL.md') && files.some(f => f.path === 'skill.md')) throw new HttpError(400, 'Both SKILL.md and skill.md are present.');
  if (files.length > MAX_FILES) throw new HttpError(400, `The skill has ${files.length} files (limit ${MAX_FILES}).`);
  const totalBytes = files.reduce((n, f) => n + f.bytes.length, 0);
  if (totalBytes > MAX_SKILL_BYTES) throw new HttpError(400, `The skill is ${(totalBytes / 1048576).toFixed(1)} MiB (limit ${MAX_SKILL_BYTES / 1048576} MiB).`);
  let skillMd: string;
  try { skillMd = new TextDecoder('utf-8', { fatal: true }).decode(md.bytes); } catch { throw new HttpError(400, 'SKILL.md must be UTF-8 text.'); }
  const fm = parseFrontmatter(skillMd);
  if (typeof fm.name !== 'string' || !fm.name.trim() || typeof fm.description !== 'string' || !fm.description.trim()) throw new HttpError(400, 'SKILL.md needs frontmatter with name and description.');
  if (md.path === 'skill.md') md.path = 'SKILL.md'; // the library stores SKILL.md
  const base = root.split('/').pop() ?? '';
  const id = slug(base) || slug(fm.name) || slug(fallbackName) || 'skill';
  return { id, name: fm.name.trim(), description: fm.description.trim(), skillMd, files, totalBytes, scripts: files.filter(f => isScript(f.path, f.executable ? '100755' : '100644')).map(f => f.path) };
}

/** Parses the JSON upload body: an archive (`archive`, base64) or loose folder files (`files`). */
export function parseUpload(body: unknown): UploadedSkill {
  const b = object(body);
  const name = typeof b.name === 'string' ? b.name.slice(0, 200) : '';
  if (b.archive !== undefined) {
    if (!/\.(zip|skill)$/i.test(name)) throw new HttpError(400, 'Archives must be .zip or .skill files.');
    return skillFromEntries(readZip(b64(b.archive, 'archive')).map(e => ({ path: e.path, bytes: e.bytes, executable: (e.mode & 0o111) !== 0 })), name.replace(/\.(zip|skill)$/i, ''));
  }
  if (!Array.isArray(b.files) || b.files.length === 0) throw new HttpError(400, 'Upload an archive or a folder of files.');
  if (b.files.length > MAX_FILES * 3) throw new HttpError(400, 'Too many files.');
  let declared = 0;
  const files = b.files.map((raw: unknown) => {
    const f = object(raw);
    if (typeof f.content === 'string') { declared += Math.floor(f.content.length * 3 / 4); if (declared > MAX_SKILL_BYTES * 4) throw new HttpError(400, 'The upload is too large.'); }
    if (typeof f.path !== 'string') throw new HttpError(400, 'Every file needs a path.');
    return { path: f.path, bytes: b64(f.content, f.path) };
  });
  return skillFromEntries(files, name);
}

export interface UploadPreview { id: string; name: string; description: string; skillMd: string; skillMdTruncated: boolean; files: { path: string; size: number; executable: boolean }[]; totalBytes: number; scripts: string[]; exists: boolean }
export function previewUpload(body: unknown, existing: (id: string) => boolean): UploadPreview {
  const s = parseUpload(body);
  const id = typeof object(body).id === 'string' && ID_RE.test(object(body).id as string) ? object(body).id as string : s.id;
  return { id, name: s.name, description: s.description, skillMd: s.skillMd.slice(0, 100_000), skillMdTruncated: s.skillMd.length > 100_000, files: s.files.map(f => ({ path: f.path, size: f.bytes.length, executable: isScript(f.path, f.executable ? '100755' : '100644') })), totalBytes: s.totalBytes, scripts: s.scripts, exists: existing(id) };
}

const clean = (s: string): string => s.replace(/[\r\n`<>|\\]/g, ' ').trim().slice(0, 120);

/** Throws unless `after` is `before` plus exactly the new entry line. Every other line must be byte-identical (guards against a #41 style overwrite). */
export function assertCatalogOnlyGrew(before: string, after: string, added: readonly { id: string; category: string; tags: readonly string[] }[]): void {
  const addedLines = new Set(added.map(e => entryLine(e, '').trimEnd()));
  const kept = after.split(/\r?\n/).filter(l => !addedLines.has(l));
  const was = before.split(/\r?\n/);
  if (was.every(l => l.trim() === '') || kept.length !== was.length || kept.some((l, i) => l !== was[i])) throw new HttpError(409, 'Refusing to continue: the catalog edit would change more than the new entry.');
  for (const e of added) if (!hasCatalogKey(after, e.id)) throw new HttpError(409, 'Refusing to continue: the new catalog entry is missing after the edit.');
}

/** Opens a PR that adds one uploaded skill. Adds only: the catalog is edited in place and every old key must survive. */
export async function uploadPr(ctx: PrContext, body: unknown, categories: readonly string[], existing: (id: string) => boolean): Promise<PrResult> {
  const b = object(body);
  const skill = parseUpload(body);
  const id = typeof b.id === 'string' ? b.id : skill.id;
  if (!ID_RE.test(id)) throw new HttpError(400, `Invalid id "${id.slice(0, 70)}": use lowercase letters, digits and hyphens (max 64), starting with a letter or digit.`);
  if (existing(id)) throw new HttpError(409, `"${id}" is already in the library. Uploads never overwrite a skill.`);
  const category = typeof b.category === 'string' ? b.category : '';
  if (!categories.includes(category)) throw new HttpError(400, 'Unknown category.');
  const tagsIn = b.tags === undefined ? [] : b.tags;
  if (!Array.isArray(tagsIn) || tagsIn.length > 12) throw new HttpError(400, 'Too many tags (max 12).');
  const tags = [...new Set(tagsIn.map(t => typeof t === 'string' ? t.trim() : ''))].filter(Boolean);
  for (const t of tags) if (!TAG_RE.test(t)) throw new HttpError(400, `Invalid tag "${t.slice(0, 40)}": use letters, digits and - _ . : +`);

  const base = await baseState(ctx);
  const catalog = await contents(ctx.gh, ctx.targetRepo, base.sha, CATALOG_FILE);
  if (hasCatalogKey(catalog, id)) throw new HttpError(409, `"${id}" is already in ${CATALOG_FILE} on ${ctx.base}.`);
  const tree = await ctx.gh.tree(...ctx.targetRepo.split('/') as [string, string], base.sha);
  if (tree.truncated) throw new HttpError(400, 'GitHub truncated the target tree.');
  if (tree.items.some(i => i.path.startsWith(`skills/${id}/`))) throw new HttpError(409, `skills/${id} already exists on ${ctx.base}. Uploads never overwrite a skill.`);
  await sourcesAt(ctx, base.sha); // refuse to proceed if skill-sources.json is not valid; uploads leave it untouched

  const next = insertCatalogEntries(catalog, [{ id, category, tags }]);
  assertCatalogOnlyGrew(catalog, next, [{ id, category, tags }]);
  const kept = catalog.split(/\r?\n/).filter(l => /^ {2}("?)[^\s":#][^":]*\1:(\s|$)/.test(l)).length;

  const digest = createHash('sha256').update(skill.files.map(f => `${f.path}\0${createHash('sha256').update(f.bytes).digest('hex')}`).join('\n')).digest('hex').slice(0, 16);
  const entries = [] as Parameters<typeof publish>[3];
  for (const f of skill.files) {
    const blob = await ctx.gh.api<{ sha: string }>(`/repos/${ctx.targetRepo}/git/blobs`, 'Upload', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ content: f.bytes.toString('base64'), encoding: 'base64' }) });
    entries.push({ path: `skills/${id}/${f.path}`, mode: f.executable ? '100755' : '100644', type: 'blob', sha: blob.sha });
  }
  entries.push({ path: CATALOG_FILE, mode: '100644', type: 'blob', content: next });
  const title = `Add skill: ${id}`;
  return publish(ctx, base, title, entries, [
    `Adds \`${id}\` from an upload in the skills web UI. No upstream source is recorded, so the skill is local-only.`,
    `Requested by: ${ctx.requestedBy ? `\`${clean(ctx.requestedBy)}\`` : 'unknown (authenticated with the API key)'}`,
    '', `Name: ${clean(skill.name)}`, `Category: \`${category}\`, tags ${tags.length ? tags.map(t => `\`${t}\``).join(', ') : 'none'}`,
    `Files: ${skill.files.length}, ${(skill.totalBytes / 1024).toFixed(1)} KiB, content digest \`${digest}\`. Catalog: one entry added to \`${CATALOG_FILE}\`, ${kept} existing entries kept.`,
    '', '### Review before merging',
    skill.scripts.length ? `These files look executable or are scripts. Read them before merging:\n${skill.scripts.slice(0, 40).map(f => `- \`skills/${id}/${f}\``).join('\n')}` : 'No scripts were detected.',
    '', 'Uploaded content was parsed, not run. Merging deploys to production.',
  ].join('\n'));
}
