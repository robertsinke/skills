const LABELS = {
  path_moved: 'Moved in repo',
  path_renamed: 'Renamed in repo',
  path_removed: 'Removed upstream',
  repo_deleted_or_private: 'Repo deleted',
  repo_renamed: 'Repo renamed',
  branch_gone: 'Branch gone',
  upstream_error: 'Could not check upstream',
};

export function ownerOf(repo) {
  return String(repo || '').split('/')[0] || '';
}

export function thirdPartyLabel(owner) {
  return `from ${owner}, not your original source`;
}

export function candidateIsThirdParty(candidate, sourceRepo, renamedRepo) {
  if (!candidate || typeof candidate !== 'object') return false;
  if (candidate.thirdParty === true) return true;
  if (typeof candidate.thirdPartyLabel === 'string' && candidate.thirdPartyLabel) return true;
  if (candidate.sameOwner === false) return true;
  const owner = ownerOf(candidate.repo).toLowerCase();
  const sourceOwner = ownerOf(sourceRepo).toLowerCase();
  const renamedOwner = ownerOf(renamedRepo).toLowerCase();
  if (owner && sourceOwner && owner === sourceOwner) return false;
  if (owner && renamedOwner && owner === renamedOwner) return false;
  return !!owner;
}

export function onlyThirdPartyCopies(candidates, sourceRepo, renamedRepo) {
  const list = Array.isArray(candidates) ? candidates : [];
  return list.length > 0 && list.every((item) => candidateIsThirdParty(item, sourceRepo, renamedRepo));
}

export function isHiddenLowThirdParty(candidate, sourceRepo, renamedRepo) {
  return !!candidate && candidate.confidence === 'low' && candidateIsThirdParty(candidate, sourceRepo, renamedRepo);
}

export function visibleReattachCandidates(candidates, sourceRepo, renamedRepo) {
  const list = Array.isArray(candidates) ? candidates : [];
  return list.filter((item) => item && !isHiddenLowThirdParty(item, sourceRepo, renamedRepo));
}

export function goneReasonLabel(reason) {
  return LABELS[reason] || 'Source gone';
}

export function goneStatusText(skill) {
  return goneReasonLabel(skill?.staleness?.goneReason);
}

export const THIRD_PARTY_SUGGESTIONS_NOTE = 'These come from other owners. Check the diff before you reattach.';

export function reattachSuggestionsNote(candidates, sourceRepo, renamedRepo) {
  return onlyThirdPartyCopies(candidates, sourceRepo, renamedRepo) ? THIRD_PARTY_SUGGESTIONS_NOTE : '';
}

export function gonePanelNote(skill, candidates) {
  const thirdPartyNote = reattachSuggestionsNote(candidates, skill?.source?.repo, skill?.staleness?.suggestedRepo);
  if (thirdPartyNote) return thirdPartyNote;
  if (typeof skill?.staleness?.goneDetail === 'string' && skill.staleness.goneDetail) return skill.staleness.goneDetail;
  const path = skill?.source?.path || skill?.folder || 'This path';
  const repo = skill?.source?.repo || 'the upstream repository';
  return `${path} was removed or renamed in ${repo}. Your pinned copy continues to be served until you keep it as standalone.`;
}

export function confidenceLabel(confidence) {
  if (confidence === 'high') return 'High';
  if (confidence === 'medium') return 'Medium';
  return 'Low';
}

export function matchConfidenceLabel(confidence) {
  return `${confidenceLabel(confidence)} match`;
}

export function matchReasonLabel(reason) {
  if (reason === 'same_repo_moved') return 'moved within the same repo';
  if (reason === 'same_repo_renamed') return 'renamed within the same repo';
  if (reason === 'same_repo_same_name') return 'same name in the same repo';
  if (reason === 'same_repo_similar_name') return 'similar name in the same repo';
  if (reason === 'same_repo_similar') return 'similar content in the same repo';
  if (reason === 'repo_renamed') return 'found in the renamed repo';
  if (reason === 'skills_sh') return 'found via skills.sh';
  return reason || 'possible match';
}

function folderOf(path) {
  const parts = String(path || '').split('/').filter(Boolean);
  return parts[parts.length - 1] || '';
}

export function candidateEvidenceLabel(candidate, skillFolder) {
  const reason = candidate?.matchReason;
  if (reason === 'same_repo_renamed' || candidate?.historyRename === true) return 'renamed in git history';
  if (reason === 'same_repo_moved' || candidate?.sameNameMove === true) return 'same-name move';
  if (reason === 'same_repo_same_name' || candidate?.nameMatch === true) return 'same name';
  if (reason === 'same_repo_similar_name' || candidate?.closeVariant === true) return 'close folder variant';
  const folder = folderOf(candidate?.path);
  const skill = String(skillFolder || '');
  if (folder && skill && folder.toLowerCase() === skill.toLowerCase()) return 'same name';
  return '';
}

export function focusPickedReattachRadio(root = document) {
  const picked = root.querySelector('#reattach-radios [role="radio"][aria-checked="true"]');
  if (picked && typeof picked.focus === 'function') picked.focus();
  return picked;
}

export function candidateQuietLine(candidate, sourceRepo, renamedRepo, skillFolder) {
  const confidence = matchConfidenceLabel(candidate?.confidence);
  const similarity = similarityText(candidate);
  const evidence = candidateEvidenceLabel(candidate, skillFolder);
  if (evidence) return `${confidence} · ${evidence} · ${similarity}`;
  if (candidateIsThirdParty(candidate, sourceRepo, renamedRepo)) return `${confidence} · ${similarity}`;
  return `${confidence} · ${similarity} · ${matchReasonLabel(candidate?.matchReason)}`;
}

export function similarityText(candidate) {
  if (candidate?.identical) return 'Identical';
  const score = typeof candidate?.score === 'number' ? candidate.score : 0;
  return `${Math.round(Math.max(0, Math.min(1, score)) * 100)}% similar`;
}

export function reattachExplainText(repo, path, ref) {
  const target = path ? `${repo}/${path}` : repo;
  return `Opens a pull request updating skill-sources.json to ${target} (${ref || 'HEAD'}). Nothing changes until merged.`;
}

export function bestReattachCandidate(candidates) {
  const list = Array.isArray(candidates) ? candidates : [];
  return list.find((item) => item && (item.confidence === 'high' || item.confidence === 'medium')) || null;
}

export function sourcePathLabel(repo, path) {
  const ownerRepo = String(repo || '');
  const folder = String(path || '');
  if (ownerRepo && folder) return `${ownerRepo}/${folder}`;
  return ownerRepo || folder;
}

export function bulkReattachQuietReason(candidate) {
  if (candidate?.matchReason === 'same_repo_moved' || candidate?.sameNameMove === true) return 'moved in repo';
  if (candidate?.matchReason === 'same_repo_renamed' || candidate?.historyRename === true) return 'renamed in repo';
  const evidence = candidateEvidenceLabel(candidate);
  if (evidence) return evidence;
  return matchReasonLabel(candidate?.matchReason);
}

export function bulkReattachEvidence(candidate) {
  const confidence = matchConfidenceLabel(candidate?.confidence);
  return `${confidence} · ${bulkReattachQuietReason(candidate)}`;
}

export function autoReattachedNote(skill) {
  const source = skill?.source;
  if (!source || typeof source !== 'object') return '';
  if (source.autoReattachedReason === 'moved_in_repo' || source.autoReattachedAt) return 'Reattached automatically, moved in repo';
  return '';
}

export const REATTACH_RADIO_GROUP_LABEL = 'Suggested new source';

export function reattachRadioChecked(picked) {
  return picked ? 'true' : 'false';
}

export function reattachRadioTabIndex(picked) {
  return picked ? 0 : -1;
}

export function isReattachRadioMoveKey(key) {
  return key === 'ArrowUp' || key === 'ArrowDown' || key === 'ArrowLeft' || key === 'ArrowRight';
}

export function isReattachRadioPickKey(key) {
  return key === 'Enter' || key === ' ' || key === 'Spacebar';
}

export function nextReattachRadioIndex(index, key, count) {
  const n = Number(count) || 0;
  if (n <= 0) return -1;
  const current = Number.isFinite(index) ? Math.max(0, Math.min(n - 1, Math.trunc(index))) : 0;
  if (key === 'ArrowDown' || key === 'ArrowRight') return (current + 1) % n;
  if (key === 'ArrowUp' || key === 'ArrowLeft') return (current - 1 + n) % n;
  return current;
}

export function reattachPrBody(id, candidate) {
  return { id, repo: candidate.repo, path: candidate.path, ref: candidate.ref };
}
