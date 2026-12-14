import { GitHub } from './github.js';
import type { Source } from './manage.js';
import { folderBlobs, sameFiles } from './updates.js';

export interface StalenessEntry {
  pinnedSha: string;
  upstreamSha?: string;
  stale?: boolean;
  behind?: number;
  lastChangedAt?: string | null;
  error?: string;
}
export interface StalenessReport { generatedAt: string; skills: Record<string, StalenessEntry> }

/** Compare folder contents, not just repository commits. Each source failure is isolated. */
export async function computeStaleness(gh: GitHub, sources: Record<string, Source>, now = new Date()): Promise<StalenessReport> {
  const heads = new Map<string, Promise<string>>();
  const trees = new Map<string, ReturnType<GitHub['tree']>>();
  const tree = (owner: string, repo: string, sha: string) => {
    const key = `${owner}/${repo}@${sha}`;
    let result = trees.get(key);
    if (!result) { result = gh.tree(owner, repo, sha); trees.set(key, result); }
    return result;
  };
  const skills: Record<string, StalenessEntry> = {};
  for (const [id, source] of Object.entries(sources)) {
    const entry: StalenessEntry = { pinnedSha: source.sha };
    skills[id] = entry;
    try {
      const [owner, repo] = source.repo.split('/') as [string, string];
      const key = `${source.repo}@${source.ref}`;
      let head = heads.get(key);
      if (!head) { head = gh.commitSha(owner, repo, source.ref === 'HEAD' ? undefined : source.ref); heads.set(key, head); }
      entry.upstreamSha = await head;
      const [currentTree, pinnedTree] = await Promise.all([tree(owner, repo, entry.upstreamSha), tree(owner, repo, source.sha)]);
      if (currentTree.truncated || pinnedTree.truncated) throw new Error('GitHub truncated the repository tree.');
      const current = folderBlobs(currentTree.items, source.path);
      const pinned = folderBlobs(pinnedTree.items, source.path);
      if (!current) throw new Error('Upstream path missing.');
      if (!pinned) throw new Error('Path missing at pinned commit.');
      const path = source.path ? `&path=${encodeURIComponent(source.path)}` : '';
      const history = await gh.api<{ commit: { committer: { date: string } } }[]>(`/repos/${source.repo}/commits?sha=${entry.upstreamSha}&per_page=1${path}`, 'Path history');
      entry.lastChangedAt = history[0]?.commit?.committer?.date ?? null;
      entry.stale = !sameFiles(pinned, current);
      if (entry.stale) {
        const compare = await gh.api<{ ahead_by: number; status: string }>(`/repos/${source.repo}/compare/${source.sha}...${entry.upstreamSha}`, 'Commit comparison');
        if (compare.status !== 'ahead' && compare.status !== 'identical') throw new Error('Pinned commit is not an ancestor of the upstream ref.');
        entry.behind = compare.ahead_by;
      } else entry.behind = 0;
    } catch (error) {
      delete entry.stale;
      entry.error = error instanceof Error ? error.message : 'Upstream request failed.';
    }
  }
  return { generatedAt: now.toISOString(), skills };
}

/** Cache failures as well as successes to avoid repeated requests during an outage. */
export function createStalenessReader(doFetch: typeof fetch, repo: string, token?: string, now = Date.now) {
  let cached: Promise<StalenessReport | null> | undefined;
  let expires = 0;
  return (): Promise<StalenessReport | null> => {
    if (cached && now() < expires) return cached;
    expires = now() + 10 * 60_000;
    cached = (async () => {
      try {
        const gh = new GitHub(doFetch, token);
        const file = await gh.api<{ content: string; encoding: string }>(`/repos/${repo}/contents/staleness.json?ref=status`, 'Staleness data');
        const data: unknown = JSON.parse(Buffer.from(file.content, 'base64').toString('utf8'));
        if (!data || typeof data !== 'object' || typeof (data as StalenessReport).generatedAt !== 'string' || !(data as StalenessReport).skills || typeof (data as StalenessReport).skills !== 'object') return null;
        return data as StalenessReport;
      } catch { return null; }
    })();
    return cached;
  };
}
