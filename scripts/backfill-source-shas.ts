/**
 * Fill sha:null pins in skill-sources.json when an upstream commit matches
 * skills/<id>/ exactly (paths, blob shas, modes). Read-only against GitHub:
 * this script only sends GET requests. Re-run is safe. Already pinned skills
 * are left alone. Unmatched skills stay null.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { explainUnmatched, newerParentSha, pickNewestPathMatch, type PathCommit } from '../src/backfill.js';
import { GitHub, type TreeItem } from '../src/github.js';
import { formatSources, type Source } from '../src/manage.js';
import { HttpError } from '../src/skillssh.js';
import { folderBlobs, gitBlobList, sameFiles, type BlobFile } from '../src/updates.js';

const HISTORY_CAP = 200;
const root = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
const file = `${root}/skill-sources.json`;
const dry = process.argv.includes('--dry-run');

function token(): string | undefined {
  if (process.env.SKILLS_UPDATE_TOKEN) return process.env.SKILLS_UPDATE_TOKEN;
  if (process.env.GITHUB_TOKEN) return process.env.GITHUB_TOKEN;
  try { return execFileSync('gh', ['auth', 'token'], { encoding: 'utf8' }).trim() || undefined; } catch { return undefined; }
}

async function blobsAt(gh: GitHub, repo: string, sha: string, path: string, cache: Map<string, BlobFile[] | null>): Promise<BlobFile[] | null> {
  const key = `${repo}@${sha}:${path}`;
  if (cache.has(key)) return cache.get(key) ?? null;
  const [owner, name] = repo.split('/') as [string, string];
  try {
    const commit = await gh.api<{ tree: { sha: string } }>(`/repos/${owner}/${name}/git/commits/${sha}`, `Commit ${sha.slice(0, 7)} of ${repo}`);
    let treeSha = commit.tree.sha;
    for (const segment of path.split('/').filter(Boolean)) {
      const data = await gh.api<{ tree: TreeItem[] }>(`/repos/${owner}/${name}/git/trees/${treeSha}`, `Tree ${treeSha.slice(0, 7)}`);
      const next = data.tree.find(item => item.path === segment && item.type === 'tree' && item.sha);
      if (!next?.sha) {
        cache.set(key, null);
        return null;
      }
      treeSha = next.sha;
    }
    const data = await gh.api<{ tree: TreeItem[]; truncated?: boolean }>(`/repos/${owner}/${name}/git/trees/${treeSha}?recursive=1`, `Tree ${treeSha.slice(0, 7)}`);
    if (data.truncated) throw new HttpError(400, `GitHub truncated ${repo} ${path} at ${sha.slice(0, 7)}.`);
    const files = folderBlobs(data.tree.map(item => ({ ...item, path: path ? `${path}/${item.path}` : item.path })), path);
    cache.set(key, files);
    return files;
  } catch (error) {
    if (error instanceof HttpError && (error.status === 404 || error.status === 422)) {
      cache.set(key, null);
      return null;
    }
    throw error;
  }
}

interface CommitRow { sha: string; parents?: { sha: string }[] }

async function pathCommits(gh: GitHub, repo: string, ref: string, path: string): Promise<CommitRow[]> {
  const [owner, name] = repo.split('/') as [string, string];
  const rows: CommitRow[] = [];
  for (let page = 1; rows.length < HISTORY_CAP; page++) {
    const query = `path=${encodeURIComponent(path)}&sha=${encodeURIComponent(ref === 'HEAD' ? 'HEAD' : ref)}&per_page=100&page=${page}`;
    const batch = await gh.api<CommitRow[]>(`/repos/${owner}/${name}/commits?${query}`, `History of ${repo}:${path}`);
    if (!Array.isArray(batch) || batch.length === 0) break;
    rows.push(...batch);
    if (batch.length < 100) break;
  }
  return rows.slice(0, HISTORY_CAP);
}

async function main(): Promise<void> {
  const gh = new GitHub(fetch, token());
  const sources = JSON.parse(readFileSync(file, 'utf8')) as Record<string, Source>;
  const pending = Object.entries(sources).filter(([, source]) => source.sha === null);
  const cache = new Map<string, BlobFile[] | null>();
  const headShas = new Map<string, string>();
  const headTrees = new Map<string, TreeItem[] | 'truncated'>();
  async function headOf(repo: string, ref: string): Promise<{ sha: string; items: TreeItem[] | 'truncated' }> {
    const key = `${repo}@${ref}`;
    const knownSha = headShas.get(key);
    const knownTree = headTrees.get(key);
    if (knownSha && knownTree) return { sha: knownSha, items: knownTree };
    const [owner, name] = repo.split('/') as [string, string];
    const sha = await gh.commitSha(owner, name, ref === 'HEAD' ? undefined : ref);
    const tree = await gh.tree(owner, name, sha);
    const items = tree.truncated ? 'truncated' as const : tree.items;
    headShas.set(key, sha);
    headTrees.set(key, items);
    return { sha, items };
  }
  const matched: { id: string; sha: string }[] = [];
  const unmatched: { id: string; reason: string }[] = [];
  console.log(`Backfill ${pending.length} unpinned skills. Dry run: ${dry}. Read-only GitHub GETs.`);
  for (const [id, source] of pending) {
    const local = gitBlobList(root, `skills/${id}`);
    const ref = source.ref || 'HEAD';
    process.stdout.write(`${id} ... `);
    try {
      const head = await headOf(source.repo, ref);
      const headSha = head.sha;
      const headFiles = head.items === 'truncated' ? await blobsAt(gh, source.repo, headSha, source.path, cache) : folderBlobs(head.items, source.path);
      let commitsChecked = 0;
      let resolved: string | null = headFiles && sameFiles(local, headFiles) ? headSha : null;
      if (!resolved) {
        const history = await pathCommits(gh, source.repo, ref, source.path);
        const loaded: PathCommit[] = [];
        let newerParent: string | null = null;
        for (const row of history) {
          commitsChecked++;
          const files = row.sha === headSha ? headFiles : await blobsAt(gh, source.repo, row.sha, source.path, cache);
          loaded.push({ sha: row.sha, parentSha: row.parents?.[0]?.sha ?? null, files });
          if (files && sameFiles(local, files)) {
            const parent = newerParentSha(loaded, row.sha) ?? newerParent;
            if (parent) {
              const parentFiles = await blobsAt(gh, source.repo, parent, source.path, cache);
              resolved = pickNewestPathMatch({ sha: headSha, files: headFiles }, local, loaded, candidate => candidate === parent ? parentFiles : null);
            } else {
              resolved = row.sha;
            }
            break;
          }
          newerParent = row.parents?.[0]?.sha ?? null;
        }
      }
      if (!resolved) {
        const reason = explainUnmatched({ repoMissing: false, headFiles, local, commitsChecked });
        unmatched.push({ id, reason });
        console.log(reason);
        continue;
      }
      sources[id] = { ...source, sha: resolved };
      matched.push({ id, sha: resolved });
      console.log(resolved.slice(0, 7));
    } catch (error) {
      const missing = error instanceof HttpError && (error.status === 404 || error.status === 422);
      const reason = missing ? explainUnmatched({ repoMissing: true, headFiles: null, local, commitsChecked: 0 }) : (error instanceof Error ? error.message : 'upstream request failed');
      unmatched.push({ id, reason });
      console.log(reason);
      if (error instanceof HttpError && error.status === 429) {
        console.error('GitHub rate limit reached. Wrote matches so far. Re-run to continue.');
        break;
      }
    }
  }
  console.log(`Matched ${matched.length}. Unmatched ${unmatched.length}. Total null before run ${pending.length}.`);
  for (const row of unmatched) console.log(`- ${row.id}: ${row.reason}`);
  if (!dry) writeFileSync(file, formatSources(sources));
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
