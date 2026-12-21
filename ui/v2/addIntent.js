const SLUG = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const SSH = /^git@github\.com:[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+(?:\.git)?$/i;

export function detectIntent(raw) {
  const text = String(raw ?? '').trim();
  if (!text) return { kind: 'empty', source: '' };
  if (isGithubIntent(text)) return { kind: 'github', source: text };
  return { kind: 'skillssh', source: text };
}

export function isGithubIntent(raw) {
  const text = String(raw ?? '').trim();
  if (!text) return false;
  if (SSH.test(text)) return true;
  if (SLUG.test(text)) return true;
  if (/github\.com[/:]/i.test(text)) return true;
  return false;
}

export function intentLabel(kind) {
  if (kind === 'github') return 'GitHub';
  if (kind === 'skillssh') return 'skills.sh';
  if (kind === 'upload') return 'Upload';
  return '';
}
