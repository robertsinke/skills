import { marked } from './vendor/marked.esm.js';
import DOMPurify from './vendor/purify.es.mjs';

const FORBID_TAGS = ['script', 'style', 'iframe', 'object', 'embed', 'form', 'input', 'textarea', 'select', 'button'];
const FORBID_ATTR = ['style', 'srcset', 'srcdoc', 'xlink:href', 'formaction', 'poster', 'background'];

function stripFrontmatter(markdown) {
  const text = String(markdown ?? '').replace(/^\uFEFF/, '');
  if (!text.startsWith('---')) return text;
  const match = /^---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
  return match ? text.slice(match[0].length) : text;
}

/** CommonMark HTML blocks swallow following markdown, so a heading after <overview> stays raw text. */
function separateHtmlBlocks(markdown) {
  const lines = String(markdown ?? '').split(/\r?\n/);
  const htmlLine = /^\s*<\/?[A-Za-z][A-Za-z0-9:-]*(?:\s[^>]*)?\/?>\s*$/;
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const isHtml = htmlLine.test(line);
    if (isHtml && out.length && out[out.length - 1] !== '') out.push('');
    out.push(line);
    if (isHtml && i + 1 < lines.length && lines[i + 1] !== '') out.push('');
  }
  return out.join('\n');
}

function prepareSkillMarkdown(markdown) {
  return separateHtmlBlocks(stripFrontmatter(markdown));
}

function allowedSet(allowedFiles) {
  const set = new Set();
  for (const file of allowedFiles ?? []) {
    if (typeof file !== 'string' || !file) continue;
    set.add(file.replace(/^\.\//, ''));
  }
  return set;
}

function decodePath(value) {
  try { return decodeURIComponent(value); } catch { return value; }
}

function localImagePath(src) {
  if (typeof src !== 'string') return null;
  const trimmed = src.trim();
  if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('//')) return null;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) return null;
  const path = decodePath(trimmed.split('#')[0].split('?')[0]).replace(/^\.\//, '');
  if (!path || path.startsWith('/') || path.includes('\\') || path.split('/').some((part) => part === '' || part === '.' || part === '..')) return null;
  return path;
}

function allowedHref(href) {
  if (typeof href !== 'string') return null;
  const value = href.trim();
  if (!value) return null;
  if (value.startsWith('#')) return value;
  const lower = value.toLowerCase();
  if (lower.startsWith('javascript:') || lower.startsWith('data:') || lower.startsWith('vbscript:') || lower.startsWith('//')) return null;
  try {
    const url = new URL(value, 'https://skills.invalid');
    if (url.protocol === 'http:' || url.protocol === 'https:' || url.protocol === 'mailto:') return value;
  } catch { /* reject malformed URLs */ }
  return null;
}

function postProcess(html, allowedFiles) {
  const allowed = allowedSet(allowedFiles);
  const parser = new DOMParser();
  const doc = parser.parseFromString(`<div id="md-root">${html}</div>`, 'text/html');
  const root = doc.getElementById('md-root');
  if (!root) return '';

  for (const node of [...root.querySelectorAll('*')]) {
    for (const attr of [...node.attributes]) {
      const name = attr.name.toLowerCase();
      if (name.startsWith('on') || name === 'style') node.removeAttribute(attr.name);
    }
  }

  for (const anchor of [...root.querySelectorAll('a')]) {
    const href = allowedHref(anchor.getAttribute('href'));
    if (!href) {
      anchor.replaceWith(...anchor.childNodes);
      continue;
    }
    anchor.setAttribute('href', href);
    if (/^https?:/i.test(href)) {
      anchor.setAttribute('target', '_blank');
      anchor.setAttribute('rel', 'noopener noreferrer');
    } else {
      anchor.removeAttribute('target');
      anchor.removeAttribute('rel');
    }
  }

  for (const img of [...root.querySelectorAll('img')]) {
    const path = localImagePath(img.getAttribute('src'));
    if (!path || !allowed.has(path)) {
      const alt = img.getAttribute('alt') || '';
      img.replaceWith(doc.createTextNode(alt));
      continue;
    }
    img.setAttribute('src', path);
    img.removeAttribute('srcset');
  }

  return root.innerHTML;
}

/** Render SKILL.md to sanitized HTML. Safe to call from Vitest with a DOM. */
export function renderSkillMarkdown(markdown, allowedFiles) {
  const raw = marked.parse(prepareSkillMarkdown(markdown), { async: false, gfm: true });
  const clean = DOMPurify.sanitize(String(raw), {
    FORBID_TAGS,
    FORBID_ATTR,
    ALLOW_DATA_ATTR: false,
    ADD_ATTR: ['target', 'rel'],
  });
  return postProcess(clean, allowedFiles);
}
