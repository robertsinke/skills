import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

describe('runtime skill-sources.json', () => {
  it('copies skill-sources.json into the final Docker stage', () => {
    const dockerfile = readFileSync('Dockerfile', 'utf8');
    const stages = dockerfile.split(/^FROM /m).filter(Boolean);
    const finalStage = stages.at(-1) ?? '';
    expect(finalStage).toMatch(/COPY package\.json catalog\.ts\.yaml skill-sources\.json \.\//);
  });
});

describe('diskSources', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.resetModules();
  });

  it('warns once and returns {} when skill-sources.json is missing', async () => {
    vi.resetModules();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { diskSources } = await import('../src/api.js');
    const catalogFile = join(mkdtempSync(join(tmpdir(), 'skills-sources-')), 'catalog.yaml');

    expect(diskSources(catalogFile)).toEqual({});
    expect(diskSources(catalogFile)).toEqual({});
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).toMatch(/^WARN:/);
  });
});
