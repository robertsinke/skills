import { describe, expect, it } from 'vitest';
import { mkdtemp, mkdir, readFile, symlink, writeFile, lstat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { commandFiles, installCommandStubs } from '../src/linkSkills.js';
import { commandsFromList } from '../src/liveCatalog.js';
import { resolveSkillsAuth } from '../src/skillsAuth.js';

describe('local skill commands', () => {
  it('keeps the procedure out of the command file and disables model invocation', () => {
    const { skillMd, openaiYaml } = commandFiles('ce-debug', 'Find the bug.\nThen explain it.');
    expect(skillMd).toContain('disable-model-invocation: true');
    expect(skillMd).toContain('name: ce-debug');
    expect(skillMd).toContain('"Find the bug. Then explain it."');
    expect(skillMd).not.toContain('Then explain it.\n');
    expect(skillMd).toContain('load_skill');
    expect(openaiYaml).toContain('allow_implicit_invocation: false');
  });

  it('replaces repo symlinks, leaves other directories, and drops stale commands', async () => {
    const root = await mkdtemp(join(tmpdir(), 'link-skills-'));
    const skillsDir = join(root, 'skills');
    const dest = join(root, 'dest');
    await mkdir(join(skillsDir, 'alpha'), { recursive: true });
    await mkdir(join(dest, 'walle'), { recursive: true });
    await writeFile(join(dest, 'walle', 'SKILL.md'), 'local');
    await symlink(join(skillsDir, 'alpha'), join(dest, 'alpha'));
    await symlink(join(skillsDir, 'gone'), join(dest, 'gone'));
    await mkdir(join(dest, 'retired'), { recursive: true });
    await writeFile(join(dest, 'retired', '.inhouse-command'), 'retired\n');

    const { reports, rejected } = await installCommandStubs(
      [{ id: 'alpha', description: 'Alpha skill' }, { id: 'Bad_Name', description: 'nope' }],
      [dest],
      skillsDir,
    );

    expect(rejected).toEqual(['Bad_Name']);
    expect(reports).toEqual([{ dest, written: 1, unchanged: 0, skipped: [], removed: 2 }]);
    expect((await lstat(join(dest, 'alpha'))).isSymbolicLink()).toBe(false);
    expect(await readFile(join(dest, 'alpha', 'SKILL.md'), 'utf8')).toContain('disable-model-invocation: true');
    expect(await readFile(join(dest, 'alpha', 'agents', 'openai.yaml'), 'utf8')).toContain('allow_implicit_invocation: false');
    expect(await readFile(join(dest, 'walle', 'SKILL.md'), 'utf8')).toBe('local');
    await expect(lstat(join(dest, 'gone'))).rejects.toThrow();
    await expect(lstat(join(dest, 'retired'))).rejects.toThrow();

    const before = await lstat(join(dest, 'alpha', 'SKILL.md'));
    const again = await installCommandStubs([{ id: 'alpha', description: 'Alpha skill' }], [dest], skillsDir);
    expect(again.reports[0]).toMatchObject({ written: 0, unchanged: 1, removed: 0 });
    expect((await lstat(join(dest, 'alpha', 'SKILL.md'))).mtimeMs).toBe(before.mtimeMs);

    const changed = await installCommandStubs([{ id: 'alpha', description: 'Updated skill' }], [dest], skillsDir);
    expect(changed.reports[0]?.written).toBe(1);
    expect(await readFile(join(dest, 'alpha', 'SKILL.md'), 'utf8')).toContain('Updated skill');
  });

  it('reads the live list as ids and descriptions, and schedules a refresh against that server', () => {
    expect(commandsFromList([{ id: 'alpha', description: 'A' }, { description: 'no id' }, { id: '' }])).toEqual([{ id: 'alpha', description: 'A' }]);
    const auth = resolveSkillsAuth({ MCP_API_KEY: 'local-key', CF_ACCESS_CLIENT_ID: 'id.access', CF_ACCESS_CLIENT_SECRET: 'secret' }, '', '');
    expect(auth.url).toBe('https://skills.inhouse.works/mcp');
    expect(auth.headers.Authorization).toBe('Bearer local-key');
  });
});
