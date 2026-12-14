import { execFileSync } from 'node:child_process';
import { isCategoryOnly } from '../src/categoryOnly.js';

const [base, head] = process.argv.slice(2);
if (!base || !head || !/^[a-f0-9]{40}$/.test(base) || !/^[a-f0-9]{40}$/.test(head)) {
  throw new Error('Expected base and head commit SHAs');
}
const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8' });
const mergeBase = git('merge-base', base, head).trim();
const files = git('diff', '--name-only', '-z', mergeBase, head, '--').split('\0').filter(Boolean);
const result = isCategoryOnly(files, git('show', `${mergeBase}:catalog.ts.yaml`), git('show', `${head}:catalog.ts.yaml`));
console.log(result ? 'true' : 'false');
