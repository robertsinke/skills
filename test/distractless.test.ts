import { describe, it, expect } from 'vitest';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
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

const POMO = 'skills/distractless/focus-pomodoro.sh';

// Fake HOME with stub ~/.focus-block.sh (records calls, exits at once) and a stub osascript on PATH.
function fakeHome(): { home: string; env: NodeJS.ProcessEnv } {
  const home = mkdtempSync(join(tmpdir(), 'dl-home-'));
  const bin = join(home, 'bin');
  mkdirSync(bin);
  writeFileSync(join(home, '.focus-block.sh'), '#!/bin/bash\necho "blocker $*" >> "$HOME/calls"\n', { mode: 0o755 });
  writeFileSync(join(bin, 'osascript'), '#!/bin/bash\necho "notify $*" >> "$HOME/notes"\n', { mode: 0o755 });
  return { home, env: { ...process.env, HOME: home, PATH: `${bin}:${process.env.PATH}` } };
}
const lines = (p: string): string[] => (existsSync(p) ? readFileSync(p, 'utf8').split('\n').filter(Boolean) : []);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('distractless argument validation', () => {
  it.each([[[]], [['abc']], [['--apps', 'Slack']]])('focus-block.sh rejects %j with usage and exit 2', (args) => {
    const { home, env } = fakeHome();
    const r = spawnSync('bash', [SCRIPT, ...args], { env, encoding: 'utf8' });
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/^usage: ~\/\.focus-block\.sh <end-epoch-seconds>/);
    expect(existsSync(join(home, '.focus-block.pid'))).toBe(false);
  });
  it.each([[[]], [['abc', '1', '1']], [['1', 'x', '1']], [['1', '1', 'y']], [['0', '1', '1']], [['2', '1']]])(
    'focus-pomodoro.sh rejects %j with usage and exit 2',
    (args) => {
      const { home, env } = fakeHome();
      const r = spawnSync('bash', [POMO, ...args], { env, encoding: 'utf8' });
      expect(r.status).toBe(2);
      expect(r.stderr).toMatch(/^usage: ~\/\.focus-pomodoro\.sh <rounds> <focus-min> <break-min>/);
      expect(existsSync(join(home, '.focus-pomodoro.pid'))).toBe(false);
      expect(lines(join(home, 'notes'))).toEqual([]);
    },
  );
});

describe('distractless pomodoro break stop', () => {
  it('ends the session within a few seconds when stopped during a break', async () => {
    const { home, env } = fakeHome();
    // focus 0 min so each round's blocker returns at once; break 10 min
    const child = spawn('bash', [POMO, '3', '0', '10', '--apps', 'Slack'], { env });
    const exited = new Promise<number | null>((r) => child.on('exit', (code) => r(code)));
    // wait until the break notification shows the break has started
    for (let i = 0; i < 50 && !lines(join(home, 'notes')).some((l) => l.includes('Break:')); i++) await sleep(100);
    expect(lines(join(home, 'notes')).some((l) => l.includes('Break:'))).toBe(true);
    const t0 = Date.now();
    writeFileSync(join(home, '.focus-block.stop'), '');
    const code = await Promise.race([exited, sleep(8000).then(() => 'timeout' as const)]);
    expect(code).toBe(0);
    expect(Date.now() - t0).toBeLessThan(6000);
    expect(lines(join(home, 'calls')).length).toBe(1); // no further round started
    expect(existsSync(join(home, '.focus-pomodoro.pid'))).toBe(false);
  }, 15000);
});
