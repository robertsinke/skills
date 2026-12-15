import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { Library } from '../src/library.js';
import { fetchLiveSkills } from '../src/liveCatalog.js';
import { defaultDests, installCommandStubs, type SkillCommand } from '../src/linkSkills.js';
import { resolveSkillsAuth } from '../src/skillsAuth.js';

const root = join(import.meta.dirname, '..');
const skillsDir = join(root, 'skills');
const local = process.argv.includes('--local');
const quiet = process.argv.includes('--quiet');

const skills: SkillCommand[] = local ? await localSkills() : await liveSkills();
const { reports, rejected } = await installCommandStubs(skills, defaultDests(), skillsDir);
const changed = reports.reduce((sum, report) => sum + report.written + report.removed, 0);
if (!quiet) {
  if (changed === 0 && reports.every((report) => report.skipped.length === 0)) {
    console.log(`menu matches ${local ? 'this clone' : 'the live library'} (${skills.length} commands)`);
  } else {
    for (const report of reports) {
      console.log(`updated ${report.written} commands in ${report.dest} (${report.unchanged} unchanged)`);
      if (report.skipped.length > 0) console.log(`  left in place: ${report.skipped.join(' ')}`);
      if (report.removed > 0) console.log(`  removed ${report.removed}`);
    }
  }
}
if (rejected.length > 0) {
  console.error(`skipped ${rejected.length} skills with a name these menus cannot use: ${rejected.join(' ')}`);
  process.exitCode = 1;
}

async function localSkills(): Promise<SkillCommand[]> {
  const lib = await Library.load(skillsDir, join(root, 'catalog.ts.yaml'));
  return (await lib.listSkills()).map((skill) => ({ id: skill.id, description: skill.description }));
}

async function liveSkills(): Promise<SkillCommand[]> {
  const dir = join(homedir(), '.config', 'skills-mcp');
  const read = async (name: string) => readFile(join(dir, name), 'utf8').catch(() => '');
  const auth = resolveSkillsAuth(process.env, await read('api_key'), await read('cf_access'));
  return fetchLiveSkills(auth);
}
