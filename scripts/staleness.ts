import { readFileSync, writeFileSync } from 'node:fs';
import { GitHub } from '../src/github.js';
import { validateSources } from '../src/manage.js';
import { computeStaleness } from '../src/staleness.js';

const sources = validateSources(JSON.parse(readFileSync('skill-sources.json', 'utf8')));
const report = await computeStaleness(new GitHub(fetch, process.env.GITHUB_TOKEN), sources);
writeFileSync('staleness.json', JSON.stringify(report, null, 2) + '\n');
console.log(`Checked ${Object.keys(report.skills).length} sources; ${Object.values(report.skills).filter(entry => entry.error).length} errors.`);
