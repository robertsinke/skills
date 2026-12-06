#!/usr/bin/env node
// Skill update digest. Uses gh only. Reads skill-sources.json from GitHub, not from a local checkout.

import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const MONOLOGUE_IDS = new Set([
  'clean-transcript',
  'customer-call-to-product-work',
  'monologue-notes',
  'morning-note-to-work-session',
  'topic-synthesis',
  'voice-inbox',
  'weekly-work-update',
]);

export function packName(id) {
  if (id.startsWith('ce-') || id === 'lfg') return 'ce';
  if (id.startsWith('kw_')) return 'kw';
  if (id.startsWith('ponytail')) return 'ponytail';
  if (MONOLOGUE_IDS.has(id)) return 'monologue';
  return null;
}

export function extractSpectorLines(text) {
  return String(text).split('\n').map(line => line.trim()).filter(line => /\[(HIGH|CRITICAL)\]/i.test(line) || /scan error/i.test(line));
}

export function ageDays(date, now) {
  const ms = Date.parse(date);
  if (!Number.isFinite(ms)) return '';
  const days = Math.floor((now - ms) / 86400000);
  return `${days}d`;
}

function short(sha) {
  return typeof sha === 'string' && sha.length >= 7 ? sha.slice(0, 7) : '';
}

/**
 * @param {object} input
 * @param {Record<string, {repo: string, path: string, ref: string, sha: string | null}>} input.sources
 * @param {Record<string, {sha: string, date?: string}>} input.upstream keyed by repo + newline + ref
 * @param {{number: number, title: string, head: string, url?: string, createdAt: string}[]} input.openPrs
 * @param {string[]} input.comments
 * @param {{name: string, conclusion: string, url?: string, createdAt: string}[]} input.runs
 * @param {number} input.now
 * @param {string} [input.note]
 */
export function buildDigest(input) {
  const groups = new Map();
  const unpinned = [];
  const stale = [];
  for (const [id, source] of Object.entries(input.sources)) {
    const ref = source.ref || 'HEAD';
    const key = `${source.repo}\n${ref}`;
    if (!groups.has(key)) groups.set(key, { repo: source.repo, ref, ids: [] });
    groups.get(key).ids.push(id);
    if (source.sha === null) unpinned.push({ id, repo: source.repo, ref });
  }
  for (const group of groups.values()) {
    const upstream = input.upstream[`${group.repo}\n${group.ref}`];
    if (!upstream?.sha) continue;
    const members = group.ids.filter(id => input.sources[id].sha !== null && input.sources[id].sha !== upstream.sha);
    if (members.length === 0) continue;
    const packIds = new Map();
    const singles = [];
    for (const id of members) {
      const pack = packName(id);
      if (!pack) singles.push(id);
      else {
        if (!packIds.has(pack)) packIds.set(pack, []);
        packIds.get(pack).push(id);
      }
    }
    for (const [pack, ids] of packIds) {
      const pins = [...new Set(ids.map(id => input.sources[id].sha))];
      stale.push({
        label: pins.length === 1 ? `pack ${pack}` : `pack ${pack} (${ids.join(', ')})`,
        repo: group.repo,
        ref: group.ref,
        pin: pins.length === 1 ? short(pins[0]) : pins.map(short).join(', '),
        upstream: short(upstream.sha),
        date: upstream.date || '',
        age: upstream.date ? ageDays(upstream.date, input.now) : '',
      });
    }
    for (const id of singles) {
      stale.push({
        label: id,
        repo: group.repo,
        ref: group.ref,
        pin: short(input.sources[id].sha),
        upstream: short(upstream.sha),
        date: upstream.date || '',
        age: upstream.date ? ageDays(upstream.date, input.now) : '',
      });
    }
  }
  const flags = [];
  let parsedComments = 0;
  for (const comment of input.comments) {
    if (!comment.includes('<!-- skillspector-report -->')) continue;
    parsedComments++;
    for (const line of extractSpectorLines(comment)) flags.push(line);
  }
  const failedRuns = input.runs.filter(run => ['failure', 'timed_out', 'cancelled'].includes(run.conclusion));
  for (const run of failedRuns) {
    if (!flags.some(line => line.includes(String(run.name)))) flags.push(`SkillSpector run ${run.conclusion}: ${run.name || 'scan'} ${run.url || ''}`.trim());
  }
  const openPrs = input.openPrs.filter(pr => pr.head.startsWith('skills-update/') || pr.title.startsWith('Update skill'));
  return { stale, unpinned, openPrs, flags, parsedComments, failedRuns, note: input.note || '' };
}

export function formatDigest(report, now) {
  const lines = ['## Stale pins', ''];
  if (report.stale.length === 0) lines.push('None.', '');
  else {
    const byRepo = new Map();
    for (const row of report.stale) {
      const key = `${row.repo} @ ${row.ref}`;
      if (!byRepo.has(key)) byRepo.set(key, []);
      byRepo.get(key).push(row);
    }
    for (const [key, rows] of byRepo) {
      const age = rows[0].age ? `, ${rows[0].date.slice(0, 10)} (${rows[0].age})` : '';
      lines.push(`### ${key}`, '', `upstream \`${rows[0].upstream}\`${age}`, '');
      for (const row of rows) lines.push(`- \`${row.label}\`: pin \`${row.pin}\` -> \`${row.upstream}\``);
      lines.push('');
    }
  }
  lines.push('## Unpinned (sha null)', '');
  if (report.unpinned.length === 0) lines.push('None.', '');
  else for (const row of report.unpinned) lines.push(`- \`${row.id}\` (${row.repo} @ ${row.ref})`);
  lines.push('', '## Open update PRs', '');
  if (report.openPrs.length === 0) lines.push('None.', '');
  else for (const pr of report.openPrs) {
    const age = ageDays(pr.createdAt, now);
    lines.push(`- #${pr.number} ${pr.title} (${age}) ${pr.url || pr.head}`);
  }
  lines.push('', '## SkillSpector (14 days)', '');
  if (report.flags.length === 0) lines.push('No HIGH, CRITICAL, or scan error lines parsed.', '');
  else for (const flag of report.flags) lines.push(`- ${flag}`);
  lines.push('', '## Totals', '');
  if (report.note) lines.push(report.note, '');
  lines.push(`${report.stale.length} stale, ${report.unpinned.length} unpinned, ${report.openPrs.length} open update PRs, ${report.flags.length} SkillSpector flags.`);
  return lines.join('\n');
}

function parseArgs(argv) {
  let repo = 'robertsinke/skills';
  let json = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--json') json = true;
    else if (arg === '--repo') repo = argv[++i] || repo;
    else if (arg.startsWith('--repo=')) repo = arg.slice('--repo='.length);
  }
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) {
    console.error('Invalid --repo. Use owner/name.');
    process.exit(1);
  }
  return { repo, json };
}

function stripAnsi(text) {
  return text.replace(/\u001b\[[0-9;]*m/g, '');
}

function gh(args) {
  const result = spawnSync('gh', args, {
    encoding: 'utf8',
    env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0', GH_FORCE_TTY: '0', CLICOLOR: '0' },
  });
  const stderr = result.stderr || '';
  const stdout = result.stdout || '';
  if (result.error) {
    console.error(result.error.message);
    process.exit(1);
  }
  if (result.status !== 0) {
    const text = `${stderr}\n${stdout}`;
    if (/rate limit/i.test(text) || /API rate limit exceeded/i.test(text)) {
      console.log('GitHub rate limit reached. Try again after the reset.');
      process.exit(0);
    }
    console.error(text.trim() || `gh exited ${result.status}`);
    process.exit(result.status || 1);
  }
  return stdout;
}

function ghJson(args) {
  const text = stripAnsi(gh(args)).trim();
  if (!text) return null;
  return JSON.parse(text);
}

export function main(argv = process.argv.slice(2)) {
  const { repo, json } = parseArgs(argv);
  const now = Date.now();
  const since = new Date(now - 14 * 86400000).toISOString();
  const contents = ghJson(['api', `repos/${repo}/contents/skill-sources.json`, '--jq', '{content: .content, encoding: .encoding}']);
  if (!contents || contents.encoding !== 'base64') {
    console.error('Could not read skill-sources.json from GitHub.');
    process.exit(1);
  }
  const sources = JSON.parse(Buffer.from(contents.content, 'base64').toString('utf8'));
  const groups = new Map();
  for (const source of Object.values(sources)) {
    const ref = source.ref || 'HEAD';
    groups.set(`${source.repo}\n${ref}`, { repo: source.repo, ref });
  }
  const upstream = {};
  let note = '';
  for (const group of groups.values()) {
    const [owner, name] = group.repo.split('/');
    const ref = encodeURIComponent(group.ref === 'HEAD' ? 'HEAD' : group.ref);
    const result = spawnSync('gh', ['api', `repos/${owner}/${name}/commits/${ref}`], {
      encoding: 'utf8',
      env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0', GH_FORCE_TTY: '0', CLICOLOR: '0' },
    });
    const text = `${result.stderr || ''}\n${result.stdout || ''}`;
    if (result.status !== 0) {
      if (/rate limit/i.test(text)) note = 'GitHub rate limit reached during upstream lookups. Some repos were skipped. Try again after the reset.';
      else if (!note) note = `Upstream lookup failed for ${group.repo} @ ${group.ref}.`;
      continue;
    }
    const commit = JSON.parse(stripAnsi(result.stdout));
    upstream[`${group.repo}\n${group.ref}`] = { sha: commit.sha, date: commit.commit?.committer?.date || commit.commit?.author?.date || '' };
  }
  const pulls = ghJson(['api', `repos/${repo}/pulls?state=open&per_page=100`]) || [];
  const openPrs = pulls.map(pr => ({
    number: pr.number,
    title: pr.title || '',
    head: pr.head?.ref || '',
    url: pr.html_url || '',
    createdAt: pr.created_at || '',
  }));
  let comments = [];
  const ghEnv = { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0', GH_FORCE_TTY: '0', CLICOLOR: '0' };
  const commentResult = spawnSync('gh', ['api', `repos/${repo}/issues/comments?since=${encodeURIComponent(since)}&per_page=100&sort=created&direction=desc`], { encoding: 'utf8', env: ghEnv });
  if (commentResult.status === 0 && commentResult.stdout.trim()) comments = JSON.parse(stripAnsi(commentResult.stdout)).map(row => row.body || '');
  else if (/rate limit/i.test(`${commentResult.stderr || ''}${commentResult.stdout || ''}`)) note = note || 'GitHub rate limit reached while reading SkillSpector comments.';
  else note = note || 'SkillSpector comments could not be read.';
  let runs = [];
  const runResult = spawnSync('gh', ['api', `repos/${repo}/actions/workflows/skillspector.yml/runs?per_page=20`], { encoding: 'utf8', env: ghEnv });
  if (runResult.status === 0 && runResult.stdout.trim()) {
    const body = JSON.parse(stripAnsi(runResult.stdout));
    runs = (body.workflow_runs || []).filter(run => Date.parse(run.created_at) >= now - 14 * 86400000).map(run => ({
      name: run.display_title || run.name || '',
      conclusion: run.conclusion || '',
      url: run.html_url || '',
      createdAt: run.created_at || '',
    }));
  } else if (runResult.status !== 0) note = note || 'SkillSpector workflow runs could not be read.';
  const report = buildDigest({ sources, upstream, openPrs, comments, runs, now, note });
  if (json) console.log(JSON.stringify(report, null, 2));
  else console.log(formatDigest(report, now));
}

const invoked = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (invoked) main();
