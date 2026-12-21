const FAILED = new Set(['failure', 'cancelled', 'timed_out', 'action_required', 'startup_failure', 'stale', 'error']);
const PASSED = new Set(['success', 'skipped', 'neutral']);

export const PR_POLL_MS = 15000;
export const AUTO_REATTACH_NOTE = 'Reattached automatically, moved in repo';

export function autoReattachedNote(skill) {
  const source = skill?.source;
  if (!source || typeof source !== 'object') return '';
  if (source.autoReattachedReason === 'moved_in_repo' || source.autoReattachedAt) return AUTO_REATTACH_NOTE;
  return '';
}

export function formatCheckDuration(seconds) {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0) return '';
  const whole = Math.round(seconds);
  if (whole < 60) return `${whole}s`;
  const minutes = Math.floor(whole / 60);
  const rest = whole % 60;
  return rest ? `${minutes}m ${rest}s` : `${minutes}m`;
}

export function checkRunBucket(run) {
  const status = typeof run?.status === 'string' ? run.status : '';
  const conclusion = typeof run?.conclusion === 'string' ? run.conclusion : null;
  if (status && status !== 'completed') return status === 'queued' ? 'queued' : 'running';
  if (conclusion === 'skipped') return 'skipped';
  if (conclusion && PASSED.has(conclusion)) return 'pass';
  if (conclusion && FAILED.has(conclusion)) return 'fail';
  if (!status && !conclusion) return 'queued';
  return 'running';
}

export function checkRunLabel(run) {
  const bucket = checkRunBucket(run);
  if (bucket === 'pass') return 'pass';
  if (bucket === 'fail') return 'fail';
  if (bucket === 'skipped') return 'skipped';
  if (bucket === 'queued') return 'queued';
  return 'running';
}

export function prStateLabel(pr) {
  if (pr?.state === 'merged') return 'Merged';
  if (pr?.state === 'closed') return 'Closed';
  return 'Open';
}

export function prMergeableHint(pr) {
  if (!pr || pr.state !== 'open') return '';
  if (pr.draft) return 'Draft';
  const checks = pr.checks || {};
  if ((checks.failed ?? 0) > 0) return 'Checks failed';
  if ((checks.pending ?? 0) > 0) return 'Checks running';
  if (pr.mergeableState === 'behind') return 'Branch behind';
  if (pr.mergeableState === 'dirty' || pr.mergeable === false) return 'Conflicts';
  if (pr.mergeable !== true) return 'Not mergeable';
  return '';
}

export function mergeButtonState(pr) {
  if (!pr || typeof pr !== 'object') return { enabled: false, hint: 'No pull request' };
  if (pr.state === 'merged') return { enabled: false, hint: 'Already merged' };
  if (pr.state === 'closed') return { enabled: false, hint: 'Pull request is closed' };
  if (pr.state !== 'open') return { enabled: false, hint: 'Pull request is not open' };
  if (pr.draft) return { enabled: false, hint: 'Draft pull requests cannot be merged here' };
  const checks = pr.checks || {};
  if ((checks.failed ?? 0) > 0) return { enabled: false, hint: 'Checks failed' };
  if ((checks.pending ?? 0) > 0) return { enabled: false, hint: 'Checks running' };
  if (pr.mergeableState === 'behind') return { enabled: false, hint: 'Branch behind' };
  if (pr.mergeableState === 'dirty' || pr.mergeable === false) return { enabled: false, hint: 'Conflicts' };
  if (pr.mergeable !== true) return { enabled: false, hint: 'Pull request is not mergeable' };
  const requiredPassed = checks.requiredPassed === true
    && (checks.failed ?? 0) === 0
    && (checks.pending ?? 0) === 0
    && ((checks.passed ?? 0) >= 1 || checks.requiredPassed === true);
  if (!requiredPassed) return { enabled: false, hint: 'Required checks have not passed' };
  return { enabled: true, hint: '' };
}

export function pendingPrRowLabel(pr) {
  const number = pr?.number;
  if (!Number.isInteger(number) || number < 1) return '';
  const checks = pr.checks || {};
  if ((checks.failed ?? 0) > 0) return `Pending PR #${number} · checks failed`;
  if ((checks.pending ?? 0) > 0) return `Pending PR #${number} · checks running`;
  if (checks.requiredPassed === true || ((checks.passed ?? 0) > 0 && (checks.failed ?? 0) === 0 && (checks.pending ?? 0) === 0)) {
    return `Pending PR #${number} · checks passed`;
  }
  return `Pending PR #${number}`;
}

export function skillKeys(skill) {
  const keys = [];
  if (typeof skill?.folder === 'string' && skill.folder) keys.push(skill.folder);
  if (typeof skill?.id === 'string' && skill.id && skill.id !== skill.folder) keys.push(skill.id);
  return keys;
}

export function prsForSkill(skill, prs) {
  const keys = new Set(skillKeys(skill));
  const pending = Array.isArray(skill?.pendingPrs) ? skill.pendingPrs : [];
  return (Array.isArray(prs) ? prs : []).filter((pr) => {
    if (!pr || typeof pr !== 'object') return false;
    if (pending.includes(pr.number)) return true;
    return (pr.skillIds || []).some((id) => keys.has(id));
  });
}

export function openPrForSkill(skill, prs) {
  return prsForSkill(skill, prs).find((pr) => pr.state === 'open') || null;
}

export function trackedPrForSkill(skill, prs) {
  const list = prsForSkill(skill, prs);
  return list.find((pr) => pr.state === 'open') || list.find((pr) => pr.state === 'merged' || pr.state === 'closed') || null;
}

export function skillHasOpenPr(skill, prs) {
  if (openPrForSkill(skill, prs)) return true;
  return Array.isArray(skill?.pendingPrs) && skill.pendingPrs.length > 0;
}

export function openTrackedPrs(prs) {
  return (Array.isArray(prs) ? prs : []).filter((pr) => pr?.state === 'open');
}

export function applyPrList(payload) {
  const prs = Array.isArray(payload?.prs) ? payload.prs : [];
  return { prs, updatedAt: payload?.updatedAt || null, pollingMs: payload?.pollingMs ?? 0 };
}
