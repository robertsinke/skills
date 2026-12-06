import { sameFiles, type BlobFile } from './updates.js';

export interface PathCommit {
  sha: string;
  parentSha: string | null;
  files: BlobFile[] | null;
}

/**
 * Newest commit whose folder matches `local`.
 * `pathCommits` is newest first and lists commits that touched the path.
 * When an older path commit matches, the parent of the newer path commit is
 * the newest commit that still has that folder (the branch tip may not have
 * touched the path itself).
 */
export function pickNewestPathMatch(
  head: { sha: string; files: BlobFile[] | null },
  local: readonly BlobFile[],
  pathCommits: readonly PathCommit[],
  parentFiles: (parentSha: string) => BlobFile[] | null,
): string | null {
  if (head.files && sameFiles(local, head.files)) return head.sha;
  let newer: PathCommit | null = null;
  for (const commit of pathCommits) {
    if (commit.files && sameFiles(local, commit.files)) {
      if (newer?.parentSha) {
        const files = parentFiles(newer.parentSha);
        if (files && sameFiles(local, files)) return newer.parentSha;
      }
      return commit.sha;
    }
    newer = commit;
  }
  return null;
}

/** Parent of the path commit just newer than `matchSha`, if that parent may still hold the matching tree. */
export function newerParentSha(pathCommits: readonly { sha: string; parentSha: string | null }[], matchSha: string): string | null {
  let newer: { parentSha: string | null } | null = null;
  for (const commit of pathCommits) {
    if (commit.sha === matchSha) return newer?.parentSha ?? null;
    newer = commit;
  }
  return null;
}

export function explainUnmatched(input: {
  repoMissing: boolean;
  headFiles: BlobFile[] | null;
  local: readonly BlobFile[];
  commitsChecked: number;
}): string {
  if (input.repoMissing) return 'upstream deleted';
  if (input.headFiles === null) return 'path moved upstream';
  const headPaths = new Set(input.headFiles.map(file => file.path));
  const overlap = input.local.filter(file => headPaths.has(file.path)).length;
  if (overlap === 0) return 'path moved upstream';
  if (!sameFiles(input.local, input.headFiles)) return 'local edits';
  return `no exact match in the last ${input.commitsChecked} commits`;
}
