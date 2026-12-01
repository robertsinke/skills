import { parseFrontmatter } from './frontmatter.js';
import { HttpError } from './skillssh.js';

export const ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
export const MAX_FILES = 200;
export const MAX_SKILL_BYTES = 5 * 1024 * 1024;
const MAX_PREVIEW_SKILLS = 100;
const MAX_SKILL_MD_PREVIEW = 100_000;
const SEG = /^[A-Za-z0-9_.-]+$/;
const SCRIPT_EXT = /\.(sh|bash|zsh|py|js|mjs|cjs|ts|rb|pl|ps1|bat|cmd)$/i;

export interface ParsedSource {
  owner: string;
  repo: string;
  /** Path segments after `/tree/` or `/blob/`. The first segments are the ref, the rest the subpath; the split is resolved against GitHub. */
  treeParts: string[];
  /** Set when the URL was a /blob/ link to a file. */
  blobFile: boolean;
}

/** Parse owner/repo, github.com URLs (also .git, no scheme, git@ form) and /tree/<ref>/<subpath> URLs. Only github.com. */
export function parseSource(input: unknown): ParsedSource {
  if (typeof input !== 'string' || !input.trim()) throw new HttpError(400, 'Enter a GitHub repository, for example owner/repo or https://github.com/owner/repo.');
  let s = input.trim();
  if (s.length > 500) throw new HttpError(400, 'That source is too long.');
  const ssh = /^git@github\.com:(.+)$/.exec(s);
  if (ssh) s = `github.com/${ssh[1]}`;
  s = s.replace(/^git\+/, '');
  let path: string;
  const scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(s);
  if (scheme || /^[^/\s]+\.[a-z]{2,}\//i.test(s)) {
    let url: URL;
    try { url = new URL(scheme ? s : `https://${s}`); } catch { throw new HttpError(400, 'That is not a valid URL.'); }
    if (!['https:', 'http:', 'ssh:', 'git:'].includes(url.protocol)) throw new HttpError(400, 'Only github.com sources are supported.');
    if (!/^(www\.)?github\.com$/i.test(url.hostname)) throw new HttpError(400, 'Only github.com sources are supported.');
    path = url.pathname;
  } else {
    path = s;
  }
  const parts = path.split('/').filter(Boolean).map((p) => { try { return decodeURIComponent(p); } catch { return p; } });
  if (parts.length < 2) throw new HttpError(400, 'Enter a GitHub repository as owner/repo or a github.com URL.');
  const owner = parts[0]!;
  const repo = parts[1]!.replace(/\.git$/i, '');
  if (!SEG.test(owner) || !SEG.test(repo) || repo === '' || owner.startsWith('.') ) throw new HttpError(400, 'That owner or repository name is not valid.');
  const rest = parts.slice(2);
  if (rest.length === 0) return { owner, repo, treeParts: [], blobFile: false };
  if ((rest[0] === 'tree' || rest[0] === 'blob') && rest.length >= 2) {
    const tail = rest.slice(1);
    if (tail.some((p) => p === '..' || p === '.')) throw new HttpError(400, 'That path is not valid.');
    return { owner, repo, treeParts: tail, blobFile: rest[0] === 'blob' };
  }
  // Other github.com pages (issues, pulls, ...) are treated as the repository itself.
  return { owner, repo, treeParts: [], blobFile: false };
}

export const slugify = (name: string): string => {
  const s = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64).replace(/-+$/, '');
  return s;
};

export interface TreeItem { path: string; type: string; mode?: string; size?: number; sha?: string }

export interface PreviewSkill {
  path: string;
  id: string;
  name: string;
  description: string;
  skillMd: string;
  skillMdTruncated: boolean;
  files: { path: string; size: number; executable: boolean }[];
  totalBytes: number;
  flags: { scripts: string[]; tooBig: boolean; tooManyFiles: boolean };
  exists: boolean;
}

export interface Preview {
  owner: string;
  repo: string;
  ref: string;
  sha: string;
  subpath: string;
  skills: PreviewSkill[];
  notice?: string;
  truncated: boolean;
}

export class GitHub {
  constructor(private readonly doFetch: typeof fetch, readonly token: string | undefined) {}

  private headers(extra: Record<string, string> = {}): Record<string, string> {
    return {
      accept: 'application/vnd.github+json',
      'x-github-api-version': '2022-11-28',
      'user-agent': 'skills-mcp-ui',
      ...(this.token ? { authorization: `Bearer ${this.token}` } : {}),
      ...extra,
    };
  }

  private async request(url: string, init: RequestInit & { headers?: Record<string, string> } = {}): Promise<Response> {
    try {
      return await this.doFetch(url, { ...init, headers: this.headers(init.headers), signal: AbortSignal.timeout(20_000) });
    } catch {
      throw new HttpError(502, 'GitHub did not answer in time. Try again.');
    }
  }

  /** Turn a non-OK GitHub answer into a clear error. */
  async fail(res: Response, what: string): Promise<never> {
    if ((res.status === 403 || res.status === 429) && (res.headers.get('x-ratelimit-remaining') === '0' || res.status === 429)) {
      const reset = Number(res.headers.get('x-ratelimit-reset'));
      const when = reset ? ` It resets at ${new Date(reset * 1000).toISOString().slice(11, 16)} UTC.` : '';
      throw new HttpError(429, `GitHub rate limit reached.${when}${this.token ? '' : ' Setting SKILLS_GITHUB_TOKEN on the server raises the limit.'}`);
    }
    if (res.status === 404) throw new HttpError(404, `${what} was not found on GitHub. Check the name, or the repository may be private.`);
    if (res.status === 401) throw new HttpError(502, 'The server GitHub token was rejected by GitHub.');
    if (res.status === 403) throw new HttpError(502, `GitHub refused access to ${what}.`);
    throw new HttpError(502, `GitHub returned HTTP ${res.status} for ${what}.`);
  }

  async api<T>(path: string, what: string, init: RequestInit & { headers?: Record<string, string> } = {}): Promise<T> {
    const res = await this.request(`https://api.github.com${path}`, init);
    if (!res.ok) return this.fail(res, what);
    return (await res.json()) as T;
  }

  async commitSha(owner: string, repo: string, ref: string | undefined): Promise<string> {
    const target = ref ? encodeURIComponent(ref) : 'HEAD';
    const data = await this.api<{ sha: string }>(`/repos/${owner}/${repo}/commits/${target}`, ref ? `Ref "${ref}"` : `Repository ${owner}/${repo}`);
    if (!/^[0-9a-f]{40}$/.test(data.sha ?? '')) throw new HttpError(502, 'GitHub returned an unexpected commit.');
    return data.sha;
  }

  async tree(owner: string, repo: string, sha: string): Promise<{ items: TreeItem[]; truncated: boolean }> {
    const data = await this.api<{ tree: TreeItem[]; truncated?: boolean }>(`/repos/${owner}/${repo}/git/trees/${sha}?recursive=1`, `Tree of ${owner}/${repo}`);
    return { items: data.tree ?? [], truncated: !!data.truncated };
  }

  /** Bytes of one file at a pinned commit, from raw.githubusercontent.com (no API quota). */
  async raw(owner: string, repo: string, sha: string, path: string): Promise<Uint8Array> {
    const url = `https://raw.githubusercontent.com/${owner}/${repo}/${sha}/${path.split('/').map(encodeURIComponent).join('/')}`;
    const res = await this.request(url, { headers: { accept: '*/*' } });
    if (!res.ok) return this.fail(res, `File ${path}`);
    return new Uint8Array(await res.arrayBuffer());
  }
}

/** Resolve the ref and subpath of a parsed source. For /tree/ URLs the ref may contain slashes, so try the longest-first split that GitHub knows. */
export async function resolveSource(gh: GitHub, p: ParsedSource): Promise<{ ref: string; sha: string; subpath: string }> {
  if (p.treeParts.length === 0) return { ref: 'HEAD', sha: await gh.commitSha(p.owner, p.repo, undefined), subpath: '' };
  const max = Math.min(p.treeParts.length, 4);
  let lastErr: unknown;
  for (let n = 1; n <= max; n++) {
    const ref = p.treeParts.slice(0, n).join('/');
    try {
      const sha = await gh.commitSha(p.owner, p.repo, ref);
      let sub = p.treeParts.slice(n);
      if (p.blobFile && sub.at(-1)?.toLowerCase() === 'skill.md') sub = sub.slice(0, -1);
      return { ref, sha, subpath: sub.join('/') };
    } catch (exc) {
      lastErr = exc;
      if (!(exc instanceof HttpError) || (exc.status !== 404 && exc.status !== 422)) throw exc;
    }
  }
  throw lastErr instanceof HttpError && lastErr.status === 404 && p.treeParts.length > 0
    ? new HttpError(404, `Could not find branch, tag or commit "${p.treeParts[0]}" in ${p.owner}/${p.repo}.`)
    : lastErr;
}

const inSub = (path: string, sub: string): boolean => sub === '' || path === sub || path.startsWith(`${sub}/`);

/** Directories (repo-relative, '' = root) that contain a SKILL.md, inside `subpath`. */
export function findSkillDirs(items: readonly TreeItem[], subpath: string): string[] {
  const dirs: string[] = [];
  for (const it of items) {
    if (it.type !== 'blob') continue;
    if (it.path.split('/').some((s) => s === '.git')) continue;
    if (it.path === 'SKILL.md' || it.path.endsWith('/SKILL.md')) {
      const dir = it.path === 'SKILL.md' ? '' : it.path.slice(0, -'/SKILL.md'.length);
      if (inSub(dir, subpath)) dirs.push(dir);
    }
  }
  return dirs.sort();
}

/** Files of the skill at `dir`: blobs below it that do not belong to a deeper skill folder, skipping `.git`. */
export function skillFiles(items: readonly TreeItem[], dir: string, allDirs: readonly string[]): TreeItem[] {
  const prefix = dir === '' ? '' : `${dir}/`;
  const deeper = allDirs.filter((d) => d !== dir && (dir === '' || d.startsWith(prefix)));
  return items.filter((it) => {
    if (it.type !== 'blob' || !it.path.startsWith(prefix)) return false;
    if (it.path.split('/').some((s) => s === '.git')) return false;
    return !deeper.some((d) => it.path.startsWith(`${d}/`));
  });
}

export const isScript = (relPath: string, mode?: string): boolean =>
  relPath.split('/').includes('scripts') || SCRIPT_EXT.test(relPath) || mode === '100755';

const decode = (b: Uint8Array): string => new TextDecoder().decode(b);

async function pool<T, R>(items: readonly T[], size: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => {
    while (next < items.length) { const i = next++; out[i] = await fn(items[i]!); }
  }));
  return out;
}

export async function buildPreview(
  gh: GitHub,
  input: { source: unknown; skillId?: unknown },
  existing: (id: string) => boolean,
): Promise<Preview> {
  const parsed = parseSource(input.source);
  const skillId = typeof input.skillId === 'string' && input.skillId.trim() ? input.skillId.trim() : undefined;
  const { ref, sha, subpath } = await resolveSource(gh, parsed);
  const { items, truncated } = await gh.tree(parsed.owner, parsed.repo, sha);
  if (subpath && !items.some((it) => it.path === subpath || it.path.startsWith(`${subpath}/`))) {
    throw new HttpError(404, `The path "${subpath}" does not exist in ${parsed.owner}/${parsed.repo} at ${ref}.`);
  }
  const allDirs = findSkillDirs(items, subpath);
  if (allDirs.length === 0) {
    throw new HttpError(404, `No SKILL.md found in ${parsed.owner}/${parsed.repo}${subpath ? `/${subpath}` : ''}.${truncated ? ' The repository is very large, so GitHub returned a partial file list.' : ''}`);
  }
  const dirs = allDirs.slice(0, MAX_PREVIEW_SKILLS);
  const skills = await pool(dirs, 8, async (dir): Promise<PreviewSkill> => {
    const mdPath = dir === '' ? 'SKILL.md' : `${dir}/SKILL.md`;
    const text = decode(await gh.raw(parsed.owner, parsed.repo, sha, mdPath));
    const fm = parseFrontmatter(text);
    const base = dir === '' ? parsed.repo : dir.split('/').at(-1)!;
    const files = skillFiles(items, dir, allDirs).map((it) => ({ it, rel: dir === '' ? it.path : it.path.slice(dir.length + 1) }));
    const totalBytes = files.reduce((n, f) => n + (f.it.size ?? 0), 0);
    const scripts = files.filter((f) => isScript(f.rel, f.it.mode)).map((f) => f.rel);
    const id = slugify(base) || slugify(String(fm.name ?? '')) || 'skill';
    return {
      path: dir,
      id,
      name: typeof fm.name === 'string' ? fm.name : base,
      description: typeof fm.description === 'string' ? fm.description : '',
      skillMd: text.slice(0, MAX_SKILL_MD_PREVIEW),
      skillMdTruncated: text.length > MAX_SKILL_MD_PREVIEW,
      files: files.map((f) => ({ path: f.rel, size: f.it.size ?? 0, executable: isScript(f.rel, f.it.mode) })),
      totalBytes,
      flags: { scripts, tooBig: totalBytes > MAX_SKILL_BYTES, tooManyFiles: files.length > MAX_FILES },
      exists: existing(id),
    };
  });
  let out = skills;
  let notice: string | undefined;
  if (skillId) {
    const wanted = skillId.toLowerCase();
    const hit = skills.filter((s) => (s.path.split('/').at(-1) ?? s.id).toLowerCase() === wanted || s.name.toLowerCase() === wanted || s.id === wanted);
    if (hit.length) out = hit;
    else notice = `No skill named "${skillId}" was found in this repository, so every skill in it is listed.`;
  }
  if (allDirs.length > dirs.length) notice = `${notice ? `${notice} ` : ''}Only the first ${MAX_PREVIEW_SKILLS} of ${allDirs.length} skills are listed.`;
  return { owner: parsed.owner, repo: parsed.repo, ref, sha, subpath, skills: out, truncated, ...(notice ? { notice } : {}) };
}
