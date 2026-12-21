import { describe, expect, it } from 'vitest';
import { dropPrivileges, parseNodeIdentity, type DropPrivilegesIo } from '../src/dropPrivileges.js';

const PASSWD_NODE = 'root:x:0:0:root:/root:/bin/bash\nnode:x:1000:1000:Node.js user,,,:/home/node:/bin/bash\n';
const USAGE_DIR = '/data/usage';

class ExitError extends Error {
  constructor(readonly code: number) {
    super(`exit ${code}`);
  }
}

interface Harness {
  io: DropPrivilegesIo;
  logs: string[];
  calls: string[];
  uid: number;
  gid: number;
}

const harness = (over: Partial<DropPrivilegesIo> & { startUid?: number; startGid?: number } = {}): Harness => {
  const logs: string[] = [];
  const calls: string[] = [];
  const state = { uid: over.startUid ?? 0, gid: over.startGid ?? 0 };
  const io: DropPrivilegesIo = {
    getuid: () => state.uid,
    getgid: () => state.gid,
    initgroups: (user, extraGid) => { calls.push(`initgroups:${user}:${extraGid}`); },
    setgroups: (groups) => { calls.push(`setgroups:${groups.join(',')}`); },
    setgid: (id) => { calls.push(`setgid:${id}`); state.gid = id; },
    setuid: (id) => { calls.push(`setuid:${id}`); state.uid = id; },
    mkdirSync: (path) => { calls.push(`mkdir:${path}`); },
    chownSync: (path, uid, gid) => { calls.push(`chown:${path}:${uid}:${gid}`); },
    readdirSync: (path) => {
      calls.push(`readdir:${path}`);
      return path === USAGE_DIR ? ['2026-12-21.json'] : [];
    },
    lstatSync: (path) => ({
      isDirectory: () => path === USAGE_DIR,
      isSymbolicLink: () => false,
    }),
    readFileSync: () => PASSWD_NODE,
    log: (msg) => { logs.push(msg); },
    exit: (code) => { throw new ExitError(code); },
    ...over,
  };
  return { io, logs, calls, get uid() { return state.uid; }, get gid() { return state.gid; } };
};

describe('parseNodeIdentity', () => {
  it('reads uid and gid for the node user', () => {
    expect(parseNodeIdentity('root:x:0:0:root:/root:/bin/bash\nnode:x:1001:1002:n:/home/node:/bin/bash\n')).toEqual({ uid: 1001, gid: 1002 });
  });

  it('falls back to 1000/1000 when node is missing or the row is invalid', () => {
    expect(parseNodeIdentity('root:x:0:0:root:/root:/bin/bash\n')).toEqual({ uid: 1000, gid: 1000 });
    expect(parseNodeIdentity('node:x:not-a-uid:1000:n:/home/node:/bin/bash\n')).toEqual({ uid: 1000, gid: 1000 });
    expect(parseNodeIdentity('')).toEqual({ uid: 1000, gid: 1000 });
  });
});

describe('dropPrivileges', () => {
  it('does nothing except log the uid when getuid is unavailable', () => {
    const h = harness({ getuid: undefined, startUid: 0 });
    dropPrivileges({ usageDataDir: USAGE_DIR }, h.io);
    expect(h.calls).toEqual([]);
    expect(h.logs).toEqual([]);
  });

  it('does nothing except log the uid when not root', () => {
    const h = harness({ startUid: 1000, startGid: 1000 });
    dropPrivileges({ usageDataDir: USAGE_DIR }, h.io);
    expect(h.calls).toEqual([]);
    expect(h.logs).toEqual(['running as uid 1000']);
  });

  it('as root, mkdirs, chowns existing files, drops, and logs the new uid', () => {
    const h = harness();
    dropPrivileges({ usageDataDir: USAGE_DIR }, h.io);
    expect(h.calls).toEqual([
      `mkdir:${USAGE_DIR}`,
      `chown:${USAGE_DIR}:1000:1000`,
      `readdir:${USAGE_DIR}`,
      `chown:${USAGE_DIR}/2026-12-21.json:1000:1000`,
      'initgroups:node:1000',
      'setgid:1000',
      'setuid:1000',
    ]);
    expect(h.uid).toBe(1000);
    expect(h.gid).toBe(1000);
    expect(h.logs).toEqual(['running as uid 1000']);
  });

  it('uses uid and gid from /etc/passwd for the node user', () => {
    const h = harness({
      readFileSync: () => 'node:x:1001:1002:n:/home/node:/bin/bash\n',
    });
    dropPrivileges({ usageDataDir: USAGE_DIR }, h.io);
    expect(h.calls).toContain('chown:/data/usage:1001:1002');
    expect(h.calls).toContain('initgroups:node:1002');
    expect(h.calls).toContain('setgid:1002');
    expect(h.calls).toContain('setuid:1001');
    expect(h.logs).toEqual(['running as uid 1001']);
  });

  it('falls back to 1000/1000 when passwd cannot be read', () => {
    const h = harness({
      readFileSync: () => { throw new Error('ENOENT'); },
    });
    dropPrivileges({ usageDataDir: USAGE_DIR }, h.io);
    expect(h.calls).toContain('setuid:1000');
    expect(h.calls).toContain('setgid:1000');
    expect(h.logs).toEqual(['running as uid 1000']);
  });

  it('warns once and still drops when chown fails', () => {
    const h = harness({
      chownSync: () => { throw new Error('EPERM'); },
    });
    dropPrivileges({ usageDataDir: USAGE_DIR }, h.io);
    expect(h.logs).toEqual([
      'WARN: could not chown /data/usage to uid 1000: EPERM',
      'running as uid 1000',
    ]);
    expect(h.calls).toContain('initgroups:node:1000');
    expect(h.calls).toContain('setgid:1000');
    expect(h.calls).toContain('setuid:1000');
    expect(h.uid).toBe(1000);
  });

  it('warns once and still drops when mkdir fails', () => {
    const h = harness({
      mkdirSync: () => { throw new Error('EACCES'); },
    });
    dropPrivileges({ usageDataDir: USAGE_DIR }, h.io);
    expect(h.logs[0]).toBe('WARN: could not chown /data/usage to uid 1000: EACCES');
    expect(h.logs).toContain('running as uid 1000');
    expect(h.uid).toBe(1000);
  });

  it('falls back to setgroups([]) when initgroups throws', () => {
    const h = harness({
      initgroups: () => { throw new Error('unknown user'); },
    });
    dropPrivileges({ usageDataDir: USAGE_DIR }, h.io);
    expect(h.calls).toContain('setgroups:');
    expect(h.calls).toContain('setgid:1000');
    expect(h.calls).toContain('setuid:1000');
    expect(h.logs).toEqual(['running as uid 1000']);
  });

  it('exits non-zero when setuid fails', () => {
    const h = harness({
      setuid: () => { throw new Error('EPERM'); },
    });
    expect(() => dropPrivileges({ usageDataDir: USAGE_DIR }, h.io)).toThrow(ExitError);
    expect(h.logs).toEqual(['FATAL: could not drop root privileges: EPERM']);
    expect(h.uid).toBe(0);
  });

  it('exits non-zero when still root after the drop', () => {
    const h = harness({
      setuid: () => {},
      setgid: () => {},
    });
    expect(() => dropPrivileges({ usageDataDir: USAGE_DIR }, h.io)).toThrow(ExitError);
    try {
      dropPrivileges({ usageDataDir: USAGE_DIR }, h.io);
    } catch (exc) {
      expect(exc).toBeInstanceOf(ExitError);
      expect((exc as ExitError).code).toBe(1);
    }
    expect(h.logs.some((line) => line.startsWith('FATAL: could not drop root privileges:'))).toBe(true);
    expect(h.logs.some((line) => line.startsWith('running as uid'))).toBe(false);
  });
});
