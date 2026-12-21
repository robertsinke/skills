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

export function canMergePr(pr) {
  return !!pr
    && pr.state === 'open'
    && pr.draft !== true
    && pr.mergeable === true
    && pr.checks?.requiredPassed === true;
}

export function mergeButtonState(pr) {
  if (!pr || typeof pr !== 'object') return { enabled: false, hint: '' };
  return { enabled: canMergePr(pr), hint: '' };
}

export function isReattachPr(pr) {
  return pr?.kind === 'reattach' || pr?.kind === 'bulk_reattach' || pr?.kind === 'auto_reattach';
}

export function isUpdatePr(pr) {
  return pr?.kind === 'update' || pr?.kind === 'bulk_update';
}

export function prChecksPhase(pr) {
  const checks = pr?.checks;
  if (!checks || typeof checks !== 'object') return 'running';
  if ((checks.failed ?? 0) > 0) return 'failed';
  if ((checks.pending ?? 0) > 0) return 'running';
  if (checks.requiredPassed === true || ((checks.passed ?? 0) > 0 && (checks.failed ?? 0) === 0 && (checks.pending ?? 0) === 0)) {
    return 'passed';
  }
  return 'running';
}

export function openPrStatusLine(pr) {
  const number = pr?.number;
  if (!Number.isInteger(number) || number < 1 || pr?.state !== 'open') return '';
  const phase = prChecksPhase(pr);
  if (isReattachPr(pr)) return `Reattaching · checks ${phase}`;
  if (isUpdatePr(pr)) return `Updating · checks ${phase}`;
  return `Pending PR #${number} · checks ${phase}`;
}

export function prLooksMerged(pr, mergeState) {
  if (pr?.state === 'merged') return true;
  return !!pr && mergeState?.status === 'done' && mergeState.number === pr.number;
}

export function mergedPrStatusLine(skill, pr, mergeState) {
  if (!prLooksMerged(pr, mergeState)) return '';
  if (skill?.status === 'up_to_date' || skill?.status === 'local_only') return '';
  return isUpdatePr(pr) ? 'Updated · deploying' : 'Reattached · deploying';
}

export function skillIdFromCheckText(text) {
  const match = /(?:^|[^\w./-])skills\/([a-z0-9][a-z0-9_-]{0,63})(?:\/|$)/.exec(String(text || ''));
  return match?.[1] || '';
}

export function formatFailedCheckSummary(summary, options = {}) {
  const text = String(summary || '').trim();
  if (!text) return '';
  const fromPath = skillIdFromCheckText(text);
  const ids = Array.isArray(options.pr?.skillIds) ? options.pr.skillIds.filter((id) => typeof id === 'string' && id) : [];
  const opened = typeof options.skillId === 'string' ? options.skillId : '';
  const fallback = fromPath || (ids.length === 1 ? ids[0] : '') || opened;
  let body = text;
  if (fromPath) {
    body = body.replace(new RegExp(`\\s*\\(skills/${fromPath}/[^)]+\\)\\s*$`), '').trim() || body;
  }
  if (fallback && !body.toLowerCase().startsWith(`${fallback.toLowerCase()}:`)) return `${fallback}: ${body}`;
  return body;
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

const STATUS_DOT = {
  update_available: 'dot-update',
  source_gone: 'dot-gone',
  up_to_date: 'dot-ok',
  local_only: 'dot-local',
  needs_attention: 'dot-update',
};

export function skillStatusDotClass(skill, prs, mergeState) {
  const tracked = trackedPrForSkill(skill, prs);
  if (mergedPrStatusLine(skill, tracked, mergeState)) return 'dot-ok';
  const open = openPrForSkill(skill, prs);
  if (open && prChecksPhase(open) === 'failed') return 'dot-gone';
  if (skillHasOpenPr(skill, prs)) return 'dot-update';
  return STATUS_DOT[skill?.status] || '';
}

export function skillRowPrSubtitle(skill, prs, mergeState) {
  const tracked = trackedPrForSkill(skill, prs);
  const merged = mergedPrStatusLine(skill, tracked, mergeState);
  if (merged) return merged;
  const open = openPrForSkill(skill, prs);
  if (open) return openPrStatusLine(open);
  const pending = Array.isArray(skill?.pendingPrs) ? skill.pendingPrs[0] : 0;
  if (Number.isInteger(pending) && pending > 0) return `Pending PR #${pending}`;
  return '';
}

export function skillRowShowsGoneReason(skill, prs, mergeState) {
  if (skill?.status !== 'source_gone') return false;
  return !skillRowPrSubtitle(skill, prs, mergeState);
}

export function openTrackedPrs(prs) {
  return (Array.isArray(prs) ? prs : []).filter((pr) => pr?.state === 'open');
}

export function applyPrList(payload) {
  const prs = Array.isArray(payload?.prs) ? payload.prs : [];
  return { prs, updatedAt: payload?.updatedAt || null, pollingMs: payload?.pollingMs ?? 0 };
}
