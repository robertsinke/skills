// Premerge check: tsx scripts/check-catalog.ts [--base <git-ref>]
// Validates the real catalog.ts.yaml against schema and skills/ folders, and with --base flags
// catalog entries deleted while their folder remains. Exits 1 on any problem.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { validateSources } from '../src/manage.js';
import { checkParity, unexpectedDeletions } from '../src/catalogCheck.js';

const root = resolve(import.meta.dirname, '..');
const catalogFile = join(root, 'catalog.ts.yaml');
const skillsDir = join(root, 'skills');
const baseIdx = process.argv.indexOf('--base');
const base = baseIdx > 0 ? process.argv[baseIdx + 1] : undefined;

const problems: string[] = [];
try { validateSources(JSON.parse(readFileSync(join(root, "skill-sources.json"), "utf8"))); } catch (error) { problems.push(`skill-sources.json: ${(error as Error).message}`); }
const parity = await checkParity(catalogFile, skillsDir);
problems.push(...parity.problems);

if (base) {
  let baseText: string | undefined;
  try {
    baseText = execFileSync('git', ['show', `${base}:catalog.ts.yaml`], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (exc) {
    problems.push(`cannot read catalog.ts.yaml at ${base}: ${(exc as Error).message.split('\n')[0]}`);
  }
  if (baseText !== undefined) {
    problems.push(...unexpectedDeletions(baseText, readFileSync(catalogFile, 'utf8'), (id) => existsSync(join(skillsDir, id))));
  }
}

if (problems.length > 0) {
  console.error(`catalog check FAILED (${problems.length}):\n- ${problems.join('\n- ')}`);
  process.exit(1);
}
console.log(`catalog check ok: ${parity.entries} entries, ${parity.folders} skill folders${base ? `, no unexpected deletions vs ${base}` : ''}`);
