#!/usr/bin/env node
// Render a MECE outline to Mermaid + standalone HTML with Pele.
// The outline is the single source: same text goes in chat and here.
// Usage: node render.mjs <outline.txt> <out.html> [title]
// Outline: first line = problem (root). Each level indents 2 spaces.
//   Trailing " *" marks a priority leaf. " — test: ..." is dropped from the node.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { pathToFileURL } from 'node:url';

const [src, out, titleArg] = process.argv.slice(2);
if (!src || !out) {
  console.error('usage: render.mjs <outline.txt> <out.html> [title]');
  process.exit(2);
}

const lines = readFileSync(src, 'utf8').split('\n').filter((l) => l.trim());
const nodes = []; // {id, label, depth, parent, pri}
const stack = [];
for (const raw of lines) {
  const indent = raw.match(/^ */)[0].length;
  if (indent % 2) { console.error(`odd indent: "${raw}"`); process.exit(1); }
  const depth = indent / 2;
  if (depth > stack.length || (nodes.length === 0 && depth !== 0) || (nodes.length > 0 && depth === 0)) {
    console.error(`bad nesting (one root, +1 level per step): "${raw}"`); process.exit(1);
  }
  let label = raw.trim();
  const pri = / \*$/.test(label);
  label = label.replace(/ \*$/, '').replace(/\s+[—-]+\s+test:.*$/i, '').replace(/"/g, "'");
  const node = { id: `n${nodes.length}`, label, depth, parent: depth ? stack[depth - 1] : null, pri };
  nodes.push(node);
  stack.length = depth;
  stack[depth] = node.id;
}
if (!nodes.length) { console.error('empty outline'); process.exit(1); }

const mmd = [
  'flowchart LR',
  ...nodes.map((n) => `  ${n.id}["${n.label}"]`),
  ...nodes.filter((n) => n.parent).map((n) => `  ${n.parent} --> ${n.id}`),
  '  classDef pri fill:#fff3cd,stroke:#b8860b',
  ...(nodes.some((n) => n.pri) ? [`  class ${nodes.filter((n) => n.pri).map((n) => n.id).join(',')} pri`] : []),
].join('\n');

const peleEntry = process.env.PELE_PATH ?? '/Users/robert/node_modules/pele/dist/pele.js';
const { render } = await import(pathToFileURL(peleEntry).href);
let svg;
try {
  ({ svg } = render(mmd));
} catch (e) {
  console.error(`Pele render failed: ${e.message}\n${mmd}`);
  process.exit(1);
}

const title = titleArg ?? nodes[0].label;
const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out.replace(/\.html$/, '') + '.mmd', mmd + '\n');
writeFileSync(out, `<!doctype html>
<html lang="en"><meta charset="utf-8"><title>${esc(title)}</title>
<style>
  :root { color-scheme: light dark; --pele-bg:#fffcf0; --pele-fg:#100f0f; --pele-muted:#6f6e69; --pele-line:#100f0f;
    --pele-surface:#f2f0e5; --pele-surface-alt:#e6e4d9; --pele-border:#cecdc3; --pele-accent:#205ea6; --pele-font:system-ui,sans-serif; }
  @media (prefers-color-scheme: dark) { :root { --pele-bg:#100f0f; --pele-fg:#cecdc3; --pele-muted:#878580; --pele-line:#cecdc3;
    --pele-surface:#1c1b1a; --pele-surface-alt:#282726; --pele-border:#343331; --pele-accent:#4385be; } }
  body { margin:0; padding:2rem; background:var(--pele-bg); color:var(--pele-fg); font:16px var(--pele-font); }
  h1 { font-size:1.1rem; margin:0 0 1.5rem; }
  svg { display:block; margin:auto; }
</style>
<h1>${esc(title)}</h1>
${svg}
</html>
`);
console.log(out);
