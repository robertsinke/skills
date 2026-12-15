import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';

const path = '.github/workflows/category-auto-merge.yml';
const text = readFileSync(path, 'utf8');
const workflow = parse(text) as {
  on: { workflow_run?: { workflows: string[]; types: string[] }; pull_request_target?: unknown };
  permissions: { contents: string; 'pull-requests': string; checks: string };
  jobs: { merge: { steps: Array<{ uses?: string; run?: string; with?: Record<string, unknown> }> } };
};

describe('category auto-merge workflow', () => {
  it('runs from the default branch after the unprivileged checks, not pull_request_target', () => {
    expect(text).not.toMatch(/^\s*pull_request_target\s*:/m);
    expect(workflow.on.pull_request_target).toBeUndefined();
    expect(workflow.on.workflow_run).toEqual({ workflows: ['CI', 'SkillSpector'], types: ['completed'] });
    expect(workflow.permissions).toMatchObject({ contents: 'write', 'pull-requests': 'write', checks: 'read' });
  });

  it('checks out the trusted commit and never executes the pull request', () => {
    const checkout = workflow.jobs.merge.steps.find(step => step.uses?.startsWith('actions/checkout@'));
    expect(checkout?.with).toMatchObject({ ref: '${{ github.sha }}', 'persist-credentials': false, 'fetch-depth': 0 });
    expect(text).not.toContain('download-artifact');
    expect(text).not.toContain('github.event.pull_request');
    expect(text).not.toMatch(/ref:\s*\$\{\{\s*github\.event\.workflow_run\.head_sha\s*\}\}/);
    expect(text).toContain('git fetch --no-tags origin "$HEAD_SHA"');
    expect(text).toContain('npm ci --ignore-scripts');
    expect(text).toContain("pr.user.login !== 'robertsinke'");
    expect(text).toContain("pr.head.repo?.full_name !== repository");
    expect(text).toContain('skills-ui/edit-skill-');
  });
});
