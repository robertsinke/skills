const COMMIT_PREFIX = /^[a-z]+(\([^)]*\))?!?:\s*/i;

export function stripCommitPrefix(subject) {
  return String(subject ?? '').replace(COMMIT_PREFIX, '');
}

export function hasDiffStats(staleness) {
  if (staleness?.diffPending) return false;
  const files = staleness?.filesChanged;
  const additions = staleness?.additions;
  const deletions = staleness?.deletions;
  return (typeof files === 'number' && files > 0)
    || (typeof additions === 'number' && additions > 0)
    || (typeof deletions === 'number' && deletions > 0);
}

export function whyCareHeadline(commits) {
  const count = Array.isArray(commits) ? commits.length : 0;
  const word = count === 1 ? 'commit' : 'commits';
  return `${count} upstream ${word} since your pin`;
}

export function recentCommitSubjects(commits, limit = 3) {
  return (Array.isArray(commits) ? commits : [])
    .map((commit) => stripCommitPrefix(commit?.subject))
    .filter(Boolean)
    .slice(0, limit);
}

export function whyCareSummaryText(commits, filesChanged, additions, deletions) {
  const list = Array.isArray(commits) ? commits : [];
  const subjects = recentCommitSubjects(list);
  const stats = hasDiffStats({ filesChanged, additions, deletions });
  let head = whyCareHeadline(list);
  if (stats) {
    const files = typeof filesChanged === 'number' ? filesChanged : 0;
    const add = typeof additions === 'number' ? additions : 0;
    const del = typeof deletions === 'number' ? deletions : 0;
    const fileWord = files === 1 ? 'file' : 'files';
    head = `${head}, ${files} ${fileWord} (+${add} / -${del} lines)`;
  }
  return subjects.length ? `${head}: ${subjects.join('; ')}.` : `${head}.`;
}
