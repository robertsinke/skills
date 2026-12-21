import { hasDiffStats } from './whycare.js';

export function bulkUpdateExplain(count) {
  const n = Number.isInteger(count) && count > 0 ? count : 0;
  const noun = n === 1 ? 'skill' : 'skills';
  return `Opens 1 pull request updating ${n} ${noun} (files and skill-sources.json) so everything deploys in one merge.`;
}

export function bulkUpdatePrBody(ids) {
  return { ids: Array.isArray(ids) ? ids.filter((id) => typeof id === 'string' && id) : [] };
}

export function skillPinLabel(skill) {
  const from = skill?.source?.sha ? String(skill.source.sha).slice(0, 7) : 'unknown';
  const to = skill?.staleness?.upstreamSha ? String(skill.staleness.upstreamSha).slice(0, 7) : 'latest';
  return `${from} -> ${to}`;
}

export function skillHasCompleteStats(skill) {
  if (skill?.staleness?.diffTruncated) return false;
  return hasDiffStats(skill?.staleness);
}

export function skillDeltaLabel(skill) {
  if (!skillHasCompleteStats(skill)) return '–';
  const add = skill.staleness.additions ?? 0;
  const del = skill.staleness.deletions ?? 0;
  return `+${add} / -${del}`;
}

export function combinedDiffSummary(skills) {
  const list = Array.isArray(skills) ? skills : [];
  let filesChanged = 0;
  let additions = 0;
  let deletions = 0;
  let withStats = 0;
  const rows = list.map((skill) => {
    const complete = skillHasCompleteStats(skill);
    if (complete) {
      filesChanged += skill.staleness.filesChanged ?? 0;
      additions += skill.staleness.additions ?? 0;
      deletions += skill.staleness.deletions ?? 0;
      withStats += 1;
    }
    return {
      id: typeof skill?.folder === 'string' && skill.folder ? skill.folder : (skill?.id || ''),
      pin: skillPinLabel(skill),
      delta: skillDeltaLabel(skill),
      truncated: !complete,
      additions: complete ? (skill.staleness.additions ?? 0) : null,
      deletions: complete ? (skill.staleness.deletions ?? 0) : null,
      filesChanged: complete ? (skill.staleness.filesChanged ?? 0) : null,
    };
  });
  return { count: list.length, filesChanged, additions, deletions, withStats, rows };
}

export function combinedDiffSummaryText(summary) {
  const count = summary?.count ?? 0;
  const noun = count === 1 ? 'skill' : 'skills';
  if (!summary?.withStats) return `${count} ${noun} to update. Diff stats unavailable.`;
  const files = summary.filesChanged ?? 0;
  const fileWord = files === 1 ? 'file' : 'files';
  return `${count} ${noun} to update, ${files} ${fileWord} changed (+${summary.additions ?? 0} / -${summary.deletions ?? 0}).`;
}
