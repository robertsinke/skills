import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const SCRIPT = 'skills/distractless/focus-block.sh';
const matches = (url: string, site: string): boolean =>
  spawnSync('bash', ['-c', 'FOCUS_LIB_ONLY=1 . "$1"; url_matches "$2" "$3"', '_', SCRIPT, url, site]).status === 0;

describe('distractless site matching', () => {
  it.each([
    ['https://x.com', 'x.com'],
    ['https://x.com/home', 'x.com'],
    ['http://X.COM/', 'x.com'],
    ['https://www.x.com/a?b=1', 'x.com'],
    ['https://mobile.twitter.x.com/', 'x.com'],
    ['https://x.com:8443/p', 'x.com'],
    ['https://user@x.com/p', 'x.com'],
    ['https://x.com./p', 'x.com'],
    ['https://x.com?q=1', 'x.com'],
    ['https://x.com#frag', 'x.com'],
    ['https://www.x.com/', 'https://x.com/ignored'],
    ['https://x.com/', '.x.com'],
  ])('blocks %s for %s', (url, site) => expect(matches(url, site)).toBe(true));

  it.each([
    ['https://x.company/', 'x.com'],
    ['https://x.com.evil.test/', 'x.com'],
    ['https://notx.com/', 'x.com'],
    ['https://box.com/', 'x.com'],
    ['https://example.org/?u=x.com', 'x.com'],
    ['https://example.org/x.com', 'x.com'],
    ['https://example.org/#//x.com', 'x.com'],
    ['https://example.org/?r=https://x.com/', 'x.com'],
    ['https://evil.test/@x.com', 'x.com'],
    ['https://x.com@evil.test/', 'x.com'],
    ['https://evil.test:80/.x.com', 'x.com'],
    ['about:blank', 'x.com'],
    ['x.com', 'x.com'],
    ['', 'x.com'],
    ['https://x.com/', ''],
  ])('keeps %s open for %s', (url, site) => expect(matches(url, site)).toBe(false));
});

describe('distractless AppleScript inputs', () => {
  const src = readFileSync(SCRIPT, 'utf8') + readFileSync('skills/distractless/focus-pomodoro.sh', 'utf8');
  it('never splices shell variables into AppleScript text', () => {
    for (const line of src.split('\n').filter((l) => l.includes('osascript'))) {
      expect(line, line).not.toMatch(/osascript[^']*-e\s+"/);
    }
    expect(src).not.toMatch(/contains \\"/);
  });
  it('passes a hostile name as one argv entry, not code', () => {
    const outFile = join(mkdtempSync(join(tmpdir(), 'dl-')), 'argv.txt');
    const evil = 'A" & (do shell script "id") & "';
    const r = spawnSync('bash', ['-c', 'osascript() { for a in "$@"; do printf "[%s]\\n" "$a"; done > "$OUT"; }; OUT="$3"; FOCUS_LIB_ONLY=1 . "$1"; notify "$2"', '_', SCRIPT, evil, outFile]);
    expect(r.status).toBe(0);
    const out = readFileSync(outFile, 'utf8');
    expect(out).toContain(`[${evil}]`);
    expect(out).not.toMatch(/\[[^\]]*-e[^\]]*do shell script/);
  });
});
