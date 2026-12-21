export function confirmMatchesSkillId(typed, skillId) {
  return typeof typed === 'string' && typeof skillId === 'string' && skillId.length > 0 && typed === skillId;
}

export function removeSkillId(skill) {
  if (!skill || typeof skill !== 'object') return '';
  if (typeof skill.folder === 'string' && skill.folder) return skill.folder;
  return typeof skill.id === 'string' ? skill.id : '';
}

export function removePrBody(skillId, typed) {
  return { id: skillId, confirm: typed };
}

export function removeExplainText(skillId) {
  return `Opens a pull request that deletes skills/${skillId} and its catalog entry. Nothing is removed until the PR is merged.`;
}
