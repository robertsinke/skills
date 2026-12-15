import { lstat, mkdir, readFile, readdir, readlink, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { homedir } from 'node:os';

/** Marks a directory this installer owns. Real skill directories never have it. */
export const COMMAND_MARKER = '.inhouse-command';

const NAME_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const MAX_NAME_LEN = 64;
const MAX_DESCRIPTION = 1024;

export interface SkillCommand {
  id: string;
  description: string;
}

export interface InstallReport {
  dest: string;
  written: number;
  unchanged: number;
  skipped: string[];
  removed: number;
}

/** Local command text. The procedure stays on the MCP; these flags keep the catalog out of the prompt. */
export function commandFiles(id: string, description: string): { skillMd: string; openaiYaml: string } {
  const oneLine = description.replace(/\s+/g, ' ').trim().slice(0, MAX_DESCRIPTION) || `Inhouse skill ${id}.`;
  const skillMd = [
    '---',
    `name: ${id}`,
    `description: ${JSON.stringify(oneLine)}`,
    'disable-model-invocation: true',
    '---',
    '',
    `This is the local command for the Inhouse skill \`${id}\`. The procedure is not in this file.`,
    `Call load_skill with skill_id ${JSON.stringify(id)} and follow the text it returns.`,
    '',
  ].join('\n');
  const openaiYaml = 'policy:\n  allow_implicit_invocation: false\n';
  return { skillMd, openaiYaml };
}

export function defaultDests(home = homedir()): string[] {
  return [
    join(home, '.claude/skills'),
    join(home, '.codex/skills'),
    join(home, '.cursor/skills'),
    join(home, '.agents/skills'),
  ];
}

const isRepoSkillLink = (link: string, skillsDir: string): boolean => {
  const norm = link.replace(/\/+$/, '');
  const root = skillsDir.replace(/\/+$/, '');
  return norm === root || norm.startsWith(`${root}/`);
};

async function exists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch {
    return false;
  }
}

/**
 * Write one command stub per skill into each dest.
 * A symlink into `skillsDir` is replaced. Any other existing path is left alone.
 * Stale stubs and stale symlinks into `skillsDir` are removed.
 */
export async function installCommandStubs(skills: readonly SkillCommand[], dests: readonly string[], skillsDir: string): Promise<{ reports: InstallReport[]; rejected: string[] }> {
  const wanted = new Map<string, SkillCommand>();
  const rejected: string[] = [];
  for (const skill of skills) {
    if (!NAME_RE.test(skill.id) || skill.id.length > MAX_NAME_LEN) {
      rejected.push(skill.id);
      continue;
    }
    wanted.set(skill.id, skill);
  }

  const reports: InstallReport[] = [];
  for (const dest of dests) {
    await mkdir(dest, { recursive: true });
    const skipped: string[] = [];
    let written = 0;
    let unchanged = 0;
    for (const skill of wanted.values()) {
      const target = join(dest, skill.id);
      let info: Awaited<ReturnType<typeof lstat>> | undefined;
      try {
        info = await lstat(target);
      } catch {
        info = undefined;
      }
      if (info?.isSymbolicLink()) {
        const link = await readlink(target);
        if (!isRepoSkillLink(link, skillsDir)) {
          skipped.push(skill.id);
          continue;
        }
        await rm(target, { force: true });
      } else if (info && !info.isDirectory()) {
        skipped.push(skill.id);
        continue;
      } else if (info?.isDirectory() && !(await exists(join(target, COMMAND_MARKER)))) {
        skipped.push(skill.id);
        continue;
      }
      const { skillMd, openaiYaml } = commandFiles(skill.id, skill.description);
      const marker = `${skill.id}\n`;
      const current = await Promise.all([
        readText(join(target, 'SKILL.md')),
        readText(join(target, 'agents', 'openai.yaml')),
        readText(join(target, COMMAND_MARKER)),
      ]);
      if (current[0] === skillMd && current[1] === openaiYaml && current[2] === marker) {
        unchanged += 1;
        continue;
      }
      await mkdir(join(target, 'agents'), { recursive: true });
      await writeFile(join(target, 'SKILL.md'), skillMd);
      await writeFile(join(target, 'agents', 'openai.yaml'), openaiYaml);
      await writeFile(join(target, COMMAND_MARKER), marker);
      written += 1;
    }

    let removed = 0;
    for (const name of await readdir(dest)) {
      if (name.startsWith('.')) continue;
      if (wanted.has(name)) continue;
      const target = join(dest, name);
      const info = await lstat(target);
      if (info.isSymbolicLink()) {
        if (isRepoSkillLink(await readlink(target), skillsDir)) {
          await rm(target, { force: true });
          removed += 1;
        }
      } else if (info.isDirectory() && (await exists(join(target, COMMAND_MARKER)))) {
        await rm(target, { recursive: true, force: true });
        removed += 1;
      }
    }
    reports.push({ dest, written, unchanged, skipped, removed });
  }
  return { reports, rejected };
}

const readText = async (path: string): Promise<string | undefined> => {
  try {
    return await readFile(path, 'utf8');
  } catch {
    return undefined;
  }
};
