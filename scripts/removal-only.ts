import { execFileSync } from 'node:child_process';
import { isRemovalOnly, type DiffFile } from '../src/removalOnly.js';

const [base, head] = process.argv.slice(2);
if (!base || !head || !/^[a-f0-9]{40}$/.test(base) || !/^[a-f0-9]{40}$/.test(head)) {
  throw new Error('Expected base and head commit SHAs');
}
const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8' });
const mergeBase = git('merge-base', base, head).trim();
const parts = git('diff', '--name-status', '--no-renames', '-z', mergeBase, head, '--').split('\0');
if (parts.at(-1) === '') parts.pop();
if (parts.length % 2 !== 0) throw new Error('Unexpected git diff name-status output');
const files: DiffFile[] = [];
for (let i = 0; i < parts.length; i += 2) files.push({ status: parts[i]!, path: parts[i + 1]! });
const show = (spec: string) => git('show', `${mergeBase}:${spec}`);
const result = isRemovalOnly(files, show('catalog.ts.yaml'), git('show', `${head}:catalog.ts.yaml`), show('skill-sources.json'), git('show', `${head}:skill-sources.json`));
console.log(result ? 'true' : 'false');
