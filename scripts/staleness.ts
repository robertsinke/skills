import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { GitHub } from '../src/github.js';
import { validateSources } from '../src/manage.js';
import { computeStaleness, type StalenessReport } from '../src/staleness.js';

const sources = validateSources(JSON.parse(readFileSync('skill-sources.json', 'utf8')));
let previousReport: StalenessReport | null = null;
if (existsSync('prev-staleness.json')) {
  try {
    const parsed: unknown = JSON.parse(readFileSync('prev-staleness.json', 'utf8'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && typeof (parsed as StalenessReport).generatedAt === 'string') {
      previousReport = parsed as StalenessReport;
    }
  } catch { /* previous report is optional */ }
}
const report = await computeStaleness(new GitHub(fetch, process.env.GITHUB_TOKEN), sources, new Date(), {
  previousReport,
  localSkillsDir: 'skills',
  doFetch: fetch,
});
writeFileSync('staleness.json', JSON.stringify(report, null, 2) + '\n');
console.log(`Checked ${Object.keys(report.skills).length} sources; ${Object.values(report.skills).filter(entry => entry.error).length} errors.`);
