import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { GitHub, type TreeItem } from '../src/github.js';
import { type Source } from '../src/manage.js';
import { HttpError } from '../src/skillssh.js';
import {
  assertUpdateBranch,
  classifyUnit,
  folderBlobs,
  formatPlan,
  gitBlobList,
  groupUnits,
  pinFileContent,
  publishUpdate,
  scheduleUnits,
  updateBranch,
  updatePrBody,
  updateTitle,
  type BlobFile,
  type ClassifiedUnit,
  type MemberView,
  type PullRef,
  type TreeWrite,
} from '../src/updates.js';
import { SCAN_BRANCH, publishScan, recordsFromRun, type ScanDocument } from '../src/scanStatus.js';

const dry = process.argv.includes('--dry-run') || ['1', 'true', 'yes'].includes(process.env.DRY_RUN ?? '');
const targetRepo = process.env.SKILLS_GITHUB_REPO || 'robertsinke/skills';
const base = process.env.SKILLS_GITHUB_BASE || 'main';

function token(): { value: string | undefined; source: string } {
  if (process.env.SKILLS_UPDATE_TOKEN) return { value: process.env.SKILLS_UPDATE_TOKEN, source: 'SKILLS_UPDATE_TOKEN' };
  if (process.env.GITHUB_TOKEN) return { value: process.env.GITHUB_TOKEN, source: 'GITHUB_TOKEN' };
  try {
    const value = execFileSync('gh', ['auth', 'token'], { encoding: 'utf8' }).trim();
    return { value: value || undefined, source: 'gh auth token' };
  } catch {
    return { value: undefined, source: 'none' };
  }
}

function repoRoot(): string {
  return execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
}

async function mapPool<T, R>(items: readonly T[], size: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      const item = items[index];
      if (item !== undefined) out[index] = await fn(item);
    }
  }));
  return out;
}

async function treeAt(gh: GitHub, repo: string, sha: string, cache: Map<string, TreeItem[] | 'truncated' | 'missing'>): Promise<TreeItem[] | 'truncated' | 'missing'> {
  const key = `${repo}@${sha}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const [owner, name] = repo.split('/') as [string, string];
  try {
    const tree = await gh.tree(owner, name, sha);
    const value = tree.truncated ? 'truncated' as const : tree.items;
    cache.set(key, value);
    return value;
  } catch (error) {
    if (error instanceof HttpError && (error.status === 404 || error.status === 422)) {
      cache.set(key, 'missing');
      return 'missing';
    }
    throw error;
  }
}

async function folderAt(gh: GitHub, repo: string, sha: string, path: string, cache: Map<string, TreeItem[] | 'truncated' | 'missing'>, folderCache: Map<string, BlobFile[] | null>): Promise<BlobFile[] | null> {
  const key = `${repo}@${sha}:${path}`;
  if (folderCache.has(key)) return folderCache.get(key) ?? null;
  const tree = await treeAt(gh, repo, sha, cache);
  let files: BlobFile[] | null;
  if (tree === 'missing') files = null;
  else if (tree === 'truncated') files = await walkFolder(gh, repo, sha, path);
  else files = folderBlobs(tree, path);
  folderCache.set(key, files);
  return files;
}

async function walkFolder(gh: GitHub, repo: string, sha: string, path: string): Promise<BlobFile[] | null> {
  const [owner, name] = repo.split('/') as [string, string];
  const commit = await gh.api<{ tree: { sha: string } }>(`/repos/${owner}/${name}/git/commits/${sha}`, `Commit ${sha.slice(0, 7)}`);
  let treeSha = commit.tree.sha;
  const segments = path.split('/').filter(Boolean);
  for (const segment of segments) {
    const data = await gh.api<{ tree: TreeItem[] }>(`/repos/${owner}/${name}/git/trees/${treeSha}`, `Tree ${treeSha.slice(0, 7)}`);
    const next = data.tree.find(item => item.path === segment && item.type === 'tree' && item.sha);
    if (!next?.sha) return null;
    treeSha = next.sha;
  }
  const data = await gh.api<{ tree: TreeItem[]; truncated?: boolean }>(`/repos/${owner}/${name}/git/trees/${treeSha}?recursive=1`, `Tree ${treeSha.slice(0, 7)}`);
  if (data.truncated) throw new HttpError(400, `GitHub truncated the tree for ${repo}:${path}.`);
  return folderBlobs(data.tree.map(item => ({ ...item, path: path ? `${path}/${item.path}` : item.path })), path);
}

async function listPulls(gh: GitHub, repo: string, now: number): Promise<PullRef[]> {
  const map = (rows: { number: number; title: string; created_at: string; state: string; html_url?: string; head?: { ref?: string } }[]): PullRef[] =>
    rows.map(row => ({ number: row.number, title: row.title, head: row.head?.ref ?? '', createdAt: row.created_at, state: row.state === 'open' ? 'open' : 'closed', url: row.html_url }));
  const open = await gh.api<{ number: number; title: string; created_at: string; state: string; html_url?: string; head?: { ref?: string } }[]>(
    `/repos/${repo}/pulls?state=open&per_page=100`,
    'Open pull requests',
  );
  const closed = await gh.api<{ number: number; title: string; created_at: string; state: string; html_url?: string; head?: { ref?: string } }[]>(
    `/repos/${repo}/pulls?state=closed&sort=created&direction=desc&per_page=100`,
    'Closed pull requests',
  );
  const cutoff = now - 8 * 24 * 60 * 60 * 1000;
  return [...map(open), ...map(closed.filter(row => Date.parse(row.created_at) >= cutoff))];
}

async function fileWrites(gh: GitHub, unit: ClassifiedUnit, sources: Record<string, Source>): Promise<TreeWrite[]> {
  const entries: TreeWrite[] = [];
  for (const id of unit.contentIds) {
    const source = sources[id];
    if (!source) continue;
    const [owner, name] = source.repo.split('/') as [string, string];
    const upstream = await gh.tree(owner, name, unit.upstreamSha);
    const files = upstream.truncated ? await walkFolder(gh, source.repo, unit.upstreamSha, source.path) ?? [] : folderBlobs(upstream.items, source.path) ?? [];
    const local = new Map(gitBlobList(repoRoot(), `skills/${id}`).map(file => [file.path, file]));
    const [upOwner, upName] = source.repo.split('/') as [string, string];
    for (const file of files) {
      const have = local.get(file.path);
      if (have && have.sha === file.sha && have.mode === file.mode) continue;
      const remotePath = source.path ? `${source.path}/${file.path}` : file.path;
      const bytes = await gh.raw(upOwner, upName, unit.upstreamSha, remotePath);
      const blob = await gh.api<{ sha: string }>(`/repos/${targetRepo}/git/blobs`, 'Upload', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ content: Buffer.from(bytes).toString('base64'), encoding: 'base64' }),
      });
      entries.push({ path: `skills/${id}/${file.path}`, mode: file.mode === '100755' ? '100755' : '100644', type: 'blob', sha: blob.sha });
    }
    for (const path of local.keys()) if (!files.some(file => file.path === path)) entries.push({ path: `skills/${id}/${path}`, mode: '100644', type: 'blob', sha: null });
  }
  entries.push({ path: 'skill-sources.json', mode: '100644', type: 'blob', content: pinFileContent(sources, unit) });
  return entries;
}

async function main(): Promise<void> {
  const root = repoRoot();
  const sources = JSON.parse(readFileSync(`${root}/skill-sources.json`, 'utf8')) as Record<string, Source>;
  const auth = token();
  console.log(`${dry ? 'Dry run' : 'Update'}. Token source: ${auth.source}. Base: ${base}.`);
  const gh = new GitHub(fetch, auth.value);
  const groups = groupUnits(sources);
  const shaCache = new Map<string, string>();
  const treeCache = new Map<string, TreeItem[] | 'truncated' | 'missing'>();
  const folderCache = new Map<string, BlobFile[] | null>();
  const now = Date.now();

  const classified = await mapPool(groups, 4, async (group): Promise<ClassifiedUnit> => {
    const [owner, name] = group.repo.split('/') as [string, string];
    let upstreamSha: string;
    try {
      const shaKey = `${group.repo}@${group.ref}`;
      const cached = shaCache.get(shaKey);
      upstreamSha = cached ?? await gh.commitSha(owner, name, group.ref === 'HEAD' ? undefined : group.ref);
      shaCache.set(shaKey, upstreamSha);
    } catch (error) {
      const reason = error instanceof HttpError ? error.message : 'upstream ref could not be resolved';
      return {
        slug: group.slug, pack: group.pack, repo: group.repo, ref: group.ref, upstreamSha: '0'.repeat(40),
        memberIds: group.members.map(member => member.id), action: 'blocked', reason, contentIds: [], fileChanges: [], scripts: [], localChanges: [],
      };
    }
    const views: MemberView[] = [];
    for (const member of group.members) {
      let upstreamFiles: BlobFile[] | null = null;
      let pinnedFiles: BlobFile[] | null = null;
      let pinUnreadable = false;
      try {
        upstreamFiles = await folderAt(gh, group.repo, upstreamSha, member.source.path, treeCache, folderCache);
        if (member.source.sha) {
          const pinned = await folderAt(gh, group.repo, member.source.sha, member.source.path, treeCache, folderCache);
          if (pinned === null && (await treeAt(gh, group.repo, member.source.sha, treeCache)) === 'missing') pinUnreadable = true;
          pinnedFiles = pinned;
        }
      } catch (error) {
        const reason = error instanceof HttpError ? error.message : 'upstream tree could not be read';
        return {
          slug: group.slug, pack: group.pack, repo: group.repo, ref: group.ref, upstreamSha,
          memberIds: group.members.map(item => item.id), action: 'blocked', reason, contentIds: [], fileChanges: [], scripts: [], localChanges: [],
        };
      }
      views.push({
        id: member.id,
        source: member.source,
        upstreamSha,
        upstreamFiles,
        pinnedFiles,
        pinUnreadable,
        localFiles: gitBlobList(root, `skills/${member.id}`),
      });
    }
    return classifyUnit(group, views);
  });

  let pulls: PullRef[] = [];
  try {
    pulls = await listPulls(gh, targetRepo, now);
  } catch (error) {
    const message = error instanceof HttpError ? error.message : String(error);
    console.error(`Could not list pull requests: ${message}`);
    process.exit(1);
  }
  const schedule = scheduleUnits(classified, pulls, now);
  console.log(formatPlan(schedule));
  const scannedAt = new Date(now).toISOString();
  const doc: ScanDocument = {
    version: 1,
    scannedAt,
    tokenSource: auth.source,
    prError: null,
    skills: recordsFromRun(Object.keys(sources), classified, scannedAt),
  };
  if (dry) {
    const needs = Object.values(doc.skills).filter(skill => skill.updateStatus === 'update_available').length;
    console.log(`Dry run: created nothing. Would record ${Object.keys(doc.skills).length} sourced skills (${needs} need an update) on ${SCAN_BRANCH}.`);
    return;
  }
  let prError: string | null = null;
  try {
    if (base !== 'main' && base !== process.env.SKILLS_GITHUB_BASE) throw new Error(`Refusing to write the base branch (${base}).`);
    const ref = await gh.api<{ object: { sha: string } }>(`/repos/${targetRepo}/git/ref/heads/${encodeURIComponent(base).replace(/%2F/g, '/')}`, 'Base branch');
    const commit = await gh.api<{ tree: { sha: string } }>(`/repos/${targetRepo}/git/commits/${ref.object.sha}`, 'Base commit');
    for (const unit of schedule.open) {
      const branch = updateBranch(unit.slug, unit.upstreamSha);
      assertUpdateBranch(branch, base);
      const entries = await fileWrites(gh, unit, sources);
      const result = await publishUpdate({
        gh,
        targetRepo,
        base,
        baseSha: ref.object.sha,
        baseTree: commit.tree.sha,
        branch,
        title: updateTitle(unit),
        body: updatePrBody(unit, sources),
        entries,
      });
      console.log(`Opened ${result.url}`);
    }
  } catch (error) {
    prError = error instanceof Error ? error.message : String(error);
  }
  doc.prError = prError;
  try {
    await publishScan(gh, targetRepo, doc);
    console.log(`Recorded scan on ${SCAN_BRANCH} at ${scannedAt}.`);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`Could not record the scan on branch ${SCAN_BRANCH}: ${message}`);
    console.error('The previous scan, if any, is unchanged. Set the Actions secret SKILLS_UPDATE_TOKEN with contents write on this repository. A failed run must not pretend a new scan was saved. The default GITHUB_TOKEN cannot open pull requests here.');
    process.exit(1);
  }
  if (prError) {
    console.error(prError);
    console.error('Upstream status was saved on skills-scan. Opening update pull requests failed. Set SKILLS_UPDATE_TOKEN; the default GITHUB_TOKEN cannot open pull requests in this repository.');
    process.exit(1);
  }
}

main().catch(error => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(message);
  process.exit(1);
});
