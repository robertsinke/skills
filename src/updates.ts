import { execFileSync } from 'node:child_process';
import { isScript, type GitHub, type TreeItem } from './github.js';
import { formatSources, type Source } from './manage.js';

export interface BlobFile { path: string; mode: string; sha: string }

export const UPDATE_CAP = 5;
export const UPDATE_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
export const REVIEW_ITEMS = [
  'Tests must pass.',
  'The SkillSpector comment must show no new HIGH or CRITICAL finding.',
  'A human must approve anything that adds network calls or new exec (scripts, curl, npx, uvx).',
  'NO auto-merge.',
] as const;

const MONOLOGUE_IDS = new Set([
  'clean-transcript',
  'customer-call-to-product-work',
  'monologue-notes',
  'morning-note-to-work-session',
  'topic-synthesis',
  'voice-inbox',
  'weekly-work-update',
]);

const BRANCH_RE = /^skills-update\/[A-Za-z0-9][A-Za-z0-9._-]*-[0-9a-f]{7}$/;
const byPath = (a: BlobFile, b: BlobFile): number => a.path < b.path ? -1 : a.path > b.path ? 1 : 0;

export function normalizeMode(mode: string | undefined): string {
  if (mode === '100755') return '100755';
  if (!mode || mode === '100644') return '100644';
  return mode;
}

/** Blobs under `folder` (repo-relative, '' = whole tree). Null when the folder is absent. */
export function folderBlobs(items: readonly Pick<TreeItem, 'path' | 'type' | 'mode' | 'sha'>[], folder: string): BlobFile[] | null {
  const root = folder.replace(/\/$/, '');
  const prefix = root === '' ? '' : `${root}/`;
  const blobs = items.filter(it => it.type === 'blob' && it.sha && !it.path.split('/').includes('.git') && (root === '' || it.path.startsWith(prefix)));
  if (root !== '' && blobs.length === 0) return null;
  return blobs.map(it => ({
    path: root === '' ? it.path : it.path.slice(prefix.length),
    mode: normalizeMode(it.mode),
    sha: it.sha as string,
  })).filter(f => f.path.length > 0).sort(byPath);
}

export function sameFiles(a: readonly BlobFile[], b: readonly BlobFile[]): boolean {
  if (a.length !== b.length) return false;
  const left = [...a].sort(byPath);
  const right = [...b].sort(byPath);
  return left.every((f, i) => {
    const other = right[i];
    return !!other && f.path === other.path && f.mode === other.mode && f.sha === other.sha;
  });
}

export function changedFiles(before: readonly BlobFile[], after: readonly BlobFile[]): { path: string; status: 'added' | 'removed' | 'modified' }[] {
  const old = new Map(before.map(f => [f.path, f]));
  const next = new Map(after.map(f => [f.path, f]));
  const paths = [...new Set([...old.keys(), ...next.keys()])].sort();
  const out: { path: string; status: 'added' | 'removed' | 'modified' }[] = [];
  for (const path of paths) {
    const a = old.get(path);
    const b = next.get(path);
    if (!a && b) out.push({ path, status: 'added' });
    else if (a && !b) out.push({ path, status: 'removed' });
    else if (a && b && (a.sha !== b.sha || a.mode !== b.mode)) out.push({ path, status: 'modified' });
  }
  return out;
}

/** Pack id for skills that must move together, or null when the skill is its own unit. */
export function packName(id: string): string | null {
  if (id.startsWith('ce-') || id === 'lfg') return 'ce';
  if (id.startsWith('kw_')) return 'kw';
  if (id.startsWith('ponytail')) return 'ponytail';
  if (MONOLOGUE_IDS.has(id)) return 'monologue';
  return null;
}

export interface UnitGroup {
  slug: string;
  pack: boolean;
  repo: string;
  ref: string;
  members: { id: string; source: Source }[];
}

/** One unit per pack (grouped by upstream repo and ref) and one unit per other skill. */
export function groupUnits(sources: Record<string, Source>): UnitGroup[] {
  const buckets = new Map<string, UnitGroup>();
  for (const id of Object.keys(sources).sort()) {
    const source = sources[id];
    if (!source) continue;
    const pack = packName(id);
    const key = pack ? `pack:${pack}\0${source.repo}\0${source.ref}` : `skill:${id}`;
    let group = buckets.get(key);
    if (!group) {
      group = { slug: pack ?? id, pack: pack !== null, repo: source.repo, ref: source.ref, members: [] };
      buckets.set(key, group);
    }
    group.members.push({ id, source });
  }
  const groups = [...buckets.values()];
  const packCounts = new Map<string, number>();
  for (const group of groups) if (group.pack) packCounts.set(group.slug, (packCounts.get(group.slug) ?? 0) + 1);
  for (const group of groups) {
    if (group.pack && (packCounts.get(group.slug) ?? 0) > 1) group.slug = `${group.slug}-${group.repo.replace(/[^A-Za-z0-9._-]+/g, '-')}`;
  }
  for (const group of groups) group.members.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  groups.sort((a, b) => a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0);
  return groups;
}

export interface MemberView {
  id: string;
  source: Source;
  upstreamSha: string;
  upstreamFiles: BlobFile[] | null;
  pinnedFiles: BlobFile[] | null;
  pinUnreadable: boolean;
  localFiles: BlobFile[];
}

export interface FileChange { skill: string; path: string; status: 'added' | 'removed' | 'modified' }

export interface ClassifiedUnit {
  slug: string;
  pack: boolean;
  repo: string;
  ref: string;
  upstreamSha: string;
  memberIds: string[];
  action: 'current' | 'drift' | 'unpinned' | 'stale' | 'pin' | 'blocked';
  reason: string;
  contentIds: string[];
  fileChanges: FileChange[];
  scripts: string[];
  localChanges: string[];
}

export function classifyUnit(group: UnitGroup, views: readonly MemberView[]): ClassifiedUnit {
  const byId = new Map(views.map(v => [v.id, v]));
  const members = group.members.map(m => {
    const view = byId.get(m.id);
    if (!view) throw new Error(`Missing view for ${m.id}.`);
    return view;
  });
  const upstreamSha = members[0]?.upstreamSha ?? '';
  const base: ClassifiedUnit = {
    slug: group.slug,
    pack: group.pack,
    repo: group.repo,
    ref: group.ref,
    upstreamSha,
    memberIds: group.members.map(m => m.id),
    action: 'current',
    reason: '',
    contentIds: [],
    fileChanges: [],
    scripts: [],
    localChanges: [],
  };
  const problems: string[] = [];
  for (const member of members) {
    if (member.upstreamFiles === null) problems.push(`${member.id}: upstream path missing (${member.source.path || '/'} at ${member.upstreamSha.slice(0, 7)})`);
    if (member.source.sha !== null && member.pinUnreadable) problems.push(`${member.id}: pinned commit ${member.source.sha.slice(0, 7)} could not be read`);
  }
  if (problems.length) return { ...base, action: 'blocked', reason: problems.join('; ') };

  const unpinnedMismatch: string[] = [];
  const unpinnedMatch: string[] = [];
  const content: string[] = [];
  const drift: string[] = [];
  for (const member of members) {
    const upstream = member.upstreamFiles ?? [];
    if (member.source.sha === null) {
      if (sameFiles(member.localFiles, upstream)) unpinnedMatch.push(member.id);
      else unpinnedMismatch.push(member.id);
      continue;
    }
    if (member.source.sha === member.upstreamSha) continue;
    if (sameFiles(member.pinnedFiles ?? [], upstream)) drift.push(member.id);
    else content.push(member.id);
  }
  if (unpinnedMismatch.length) {
    return { ...base, action: 'unpinned', reason: unpinnedMismatch.map(id => `${id}: unpinned and local files differ from upstream`).join('; ') };
  }
  const fileChanges: FileChange[] = [];
  const scripts: string[] = [];
  const localChanges: string[] = [];
  for (const id of content) {
    const member = byId.get(id);
    if (!member?.upstreamFiles) continue;
    const pinned = member.pinnedFiles ?? [];
    for (const change of changedFiles(pinned, member.upstreamFiles)) {
      fileChanges.push({ skill: id, path: change.path, status: change.status });
      if (change.status !== 'removed') {
        const mode = member.upstreamFiles.find(f => f.path === change.path)?.mode;
        if (isScript(change.path, mode)) scripts.push(`skills/${id}/${change.path}`);
      }
    }
    for (const change of changedFiles(pinned, member.localFiles)) localChanges.push(`skills/${id}/${change.path}`);
  }
  if (content.length) {
    return { ...base, action: 'stale', reason: `upstream files changed for ${content.join(', ')}`, contentIds: content, fileChanges, scripts, localChanges };
  }
  if (unpinnedMatch.length) return { ...base, action: 'pin', reason: `local files match upstream for ${unpinnedMatch.join(', ')}` };
  if (drift.length) return { ...base, action: 'drift', reason: `pin moved but upstream files are unchanged for ${drift.join(', ')}` };
  return { ...base, action: 'current', reason: 'up to date' };
}

export interface PullRef {
  number: number;
  title: string;
  head: string;
  createdAt: string;
  state: 'open' | 'closed';
  url?: string;
}

export function updateBranch(slug: string, upstreamSha: string): string {
  return `skills-update/${slug}-${upstreamSha.slice(0, 7)}`;
}

export function updateTitle(unit: Pick<ClassifiedUnit, 'slug' | 'pack' | 'memberIds'>): string {
  if (unit.pack || unit.memberIds.length > 1) return `Update skills: ${unit.slug}`;
  return `Update skill: ${unit.memberIds[0] ?? unit.slug}`;
}

/** True when `head` is `skills-update/<slug>-` plus a 7 character sha, and nothing more. */
export function branchMatchesUnit(head: string, slug: string): boolean {
  const prefix = `skills-update/${slug}-`;
  if (!head.startsWith(prefix)) return false;
  return /^[0-9a-f]{7}$/.test(head.slice(prefix.length));
}

export function unitHasOpenPr(unit: Pick<ClassifiedUnit, 'slug' | 'memberIds'>, prs: readonly PullRef[]): PullRef | undefined {
  return prs.find(pr => pr.state === 'open' && (
    branchMatchesUnit(pr.head, unit.slug)
    || pr.title === `Update skills: ${unit.slug}`
    || unit.memberIds.some(id => pr.title === `Update skill: ${id}`)
  ));
}

export function recentUpdatePrCount(prs: readonly PullRef[], now: number): number {
  const cutoff = now - UPDATE_WINDOW_MS;
  return prs.filter(pr => pr.head.startsWith('skills-update/') && Date.parse(pr.createdAt) >= cutoff).length;
}

export interface Schedule {
  open: ClassifiedUnit[];
  skipped: { unit: ClassifiedUnit; pr: PullRef }[];
  deferred: ClassifiedUnit[];
  unpinned: ClassifiedUnit[];
  blocked: ClassifiedUnit[];
  drift: ClassifiedUnit[];
  used: number;
  room: number;
}

export function scheduleUnits(units: readonly ClassifiedUnit[], prs: readonly PullRef[], now: number): Schedule {
  const actionable = units.filter(unit => unit.action === 'stale' || unit.action === 'pin').sort((a, b) => a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0);
  const skipped: Schedule['skipped'] = [];
  const ready: ClassifiedUnit[] = [];
  for (const unit of actionable) {
    const pr = unitHasOpenPr(unit, prs);
    if (pr) skipped.push({ unit, pr });
    else ready.push(unit);
  }
  const used = recentUpdatePrCount(prs, now);
  const room = Math.max(0, UPDATE_CAP - used);
  return {
    open: ready.slice(0, room),
    skipped,
    deferred: ready.slice(room),
    unpinned: units.filter(unit => unit.action === 'unpinned'),
    blocked: units.filter(unit => unit.action === 'blocked'),
    drift: units.filter(unit => unit.action === 'drift'),
    used,
    room,
  };
}

export function updatePrBody(unit: ClassifiedUnit, sources: Record<string, Source>): string {
  const lines: string[] = [];
  if (unit.memberIds.length === 1) {
    const id = unit.memberIds[0] ?? unit.slug;
    const source = sources[id];
    lines.push(`Source: https://github.com/${unit.repo}/tree/${unit.upstreamSha}/${source?.path ?? ''}`);
    lines.push(`From: ${source?.sha ?? 'Unknown imported commit'}`);
    lines.push(`To: ${unit.upstreamSha}`);
  } else {
    lines.push(`Source: https://github.com/${unit.repo}/tree/${unit.upstreamSha}`);
    lines.push('From:');
    for (const id of unit.memberIds) {
      const source = sources[id];
      lines.push(`- ${id}: ${source?.sha ?? 'unpinned'} (${source?.path ?? ''})`);
    }
    lines.push(`To: ${unit.upstreamSha}`);
  }
  lines.push('', 'Changed files:');
  if (unit.fileChanges.length === 0) lines.push('- pin only: skill-sources.json');
  else for (const change of unit.fileChanges) lines.push(`- ${change.status}: skills/${change.skill}/${change.path}`);
  lines.push('', 'Scripts to review:');
  if (unit.scripts.length === 0) lines.push('- None');
  else for (const script of unit.scripts) lines.push(`- ${script}`);
  lines.push('', 'Local changes that will be overwritten:');
  if (unit.localChanges.length === 0) lines.push('- None');
  else for (const path of unit.localChanges) lines.push(`- ${path}`);
  lines.push('', '### Review checklist');
  for (const item of REVIEW_ITEMS) lines.push(`- ${item}`);
  return lines.join('\n');
}

export function withUpdatedPins(sources: Record<string, Source>, unit: Pick<ClassifiedUnit, 'memberIds' | 'upstreamSha'>): Record<string, Source> {
  const next: Record<string, Source> = { ...sources };
  for (const id of unit.memberIds) {
    const current = next[id];
    if (current) next[id] = { ...current, sha: unit.upstreamSha };
  }
  return next;
}

export function formatPlan(schedule: Schedule): string {
  const line = (unit: ClassifiedUnit): string => `- ${unit.slug} [${unit.action}] ${unit.upstreamSha.slice(0, 7)} ${unit.reason}`;
  const lines = [
    'Stale units:',
    ...(schedule.open.length ? schedule.open.map(line) : ['- none']),
    'Skipped because open PR:',
    ...(schedule.skipped.length ? schedule.skipped.map(row => `- ${row.unit.slug} (#${row.pr.number} ${row.pr.title})`) : ['- none']),
    'Deferred by cap:',
    ...(schedule.deferred.length ? schedule.deferred.map(line) : ['- none']),
    `Cap: ${schedule.used} update PRs in the last 7 days, ${schedule.room} slots left (max ${UPDATE_CAP}).`,
    'Unpinned:',
    ...(schedule.unpinned.length ? schedule.unpinned.map(line) : ['- none']),
  ];
  if (schedule.blocked.length) lines.push('Blocked:', ...schedule.blocked.map(line));
  if (schedule.drift.length) lines.push('Pin moved, files unchanged (no PR):', ...schedule.drift.map(line));
  return lines.join('\n');
}

/** Refuse any write that is not a new skills-update/* branch. */
export function assertUpdateBranch(branch: string, base: string): void {
  const name = branch.startsWith('refs/heads/') ? branch.slice('refs/heads/'.length) : branch;
  if (name === base || name === 'main' || name === 'master') throw new Error(`Refusing to write the base branch (${base}).`);
  if (!BRANCH_RE.test(name)) throw new Error(`Refusing to write branch ${name}. Only skills-update/* branches are allowed.`);
}

export interface TreeWrite { path: string; mode: string; type: 'blob'; sha?: string | null; content?: string }

export function assertUpdateEntries(entries: readonly TreeWrite[]): void {
  for (const entry of entries) {
    if (entry.path === 'catalog.ts.yaml' || entry.path.startsWith('catalog.') || entry.path.startsWith('.github/')) {
      throw new Error(`Refusing to change ${entry.path} in an update PR.`);
    }
    if (entry.path !== 'skill-sources.json' && !entry.path.startsWith('skills/')) {
      throw new Error(`Refusing to change ${entry.path} in an update PR.`);
    }
  }
}

export async function publishUpdate(opts: {
  gh: GitHub;
  targetRepo: string;
  base: string;
  baseSha: string;
  baseTree: string;
  branch: string;
  title: string;
  body: string;
  entries: TreeWrite[];
}): Promise<{ url: string; number: number; branch: string }> {
  assertUpdateBranch(opts.branch, opts.base);
  assertUpdateEntries(opts.entries);
  const post = <T>(path: string, data: unknown): Promise<T> => opts.gh.api<T>(`/repos/${opts.targetRepo}${path}`, opts.title, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(data),
  });
  const tree = await post<{ sha: string }>('/git/trees', { base_tree: opts.baseTree, tree: opts.entries });
  const commit = await post<{ sha: string }>('/git/commits', { message: opts.title, tree: tree.sha, parents: [opts.baseSha] });
  const ref = `refs/heads/${opts.branch}`;
  assertUpdateBranch(ref, opts.base);
  await post('/git/refs', { ref, sha: commit.sha });
  const pr = await post<{ html_url: string; number: number }>('/pulls', {
    title: opts.title,
    body: opts.body,
    head: opts.branch,
    base: opts.base,
    maintainer_can_modify: true,
  });
  return { url: pr.html_url, number: pr.number, branch: opts.branch };
}

export function pinFileContent(sources: Record<string, Source>, unit: Pick<ClassifiedUnit, 'memberIds' | 'upstreamSha'>): string {
  return formatSources(withUpdatedPins(sources, unit));
}

/** Committed files under prefix. Blob shas come from git hash-object. Modes come from the index. */
export function gitBlobList(repoRoot: string, prefix: string): BlobFile[] {
  const listed = execFileSync('git', ['ls-files', '-s', '-z', '--', prefix], { cwd: repoRoot, encoding: 'utf8' });
  if (!listed) return [];
  const root = prefix.replace(/\/$/, '');
  const parsed = listed.split('\0').filter(Boolean).map(record => {
    const tab = record.indexOf('\t');
    const meta = record.slice(0, tab);
    const fullPath = record.slice(tab + 1);
    const mode = meta.split(' ')[0] ?? '100644';
    const rel = fullPath.startsWith(`${root}/`) ? fullPath.slice(root.length + 1) : fullPath;
    return { fullPath, rel, mode: normalizeMode(mode) };
  });
  if (parsed.length === 0) return [];
  const hashes = execFileSync('git', ['hash-object', '--stdin-paths'], {
    cwd: repoRoot,
    input: parsed.map(file => file.fullPath).join('\n') + '\n',
    encoding: 'utf8',
  }).trim().split('\n');
  return parsed.map((file, i) => ({ path: file.rel, mode: file.mode, sha: hashes[i] ?? '' })).sort(byPath);
}
