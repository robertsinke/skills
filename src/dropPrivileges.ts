import { chownSync, lstatSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const NODE_USER = 'node';
const FALLBACK_ID = 1000;

export interface NodeIdentity {
  uid: number;
  gid: number;
}

export interface DropPrivilegesIo {
  getuid?: (() => number) | undefined;
  getgid?: (() => number) | undefined;
  initgroups?: ((user: string, extraGid: number) => void) | undefined;
  setgroups?: ((groups: ReadonlyArray<string | number>) => void) | undefined;
  setgid?: ((id: number) => void) | undefined;
  setuid?: ((id: number) => void) | undefined;
  mkdirSync?: (path: string, opts: { recursive: true }) => void;
  chownSync?: (path: string, uid: number, gid: number) => void;
  readdirSync?: (path: string) => string[];
  lstatSync?: (path: string) => { isDirectory(): boolean; isSymbolicLink(): boolean };
  readFileSync?: (path: string, encoding: 'utf8') => string;
  log?: (msg: string) => void;
  exit?: (code: number) => never;
}

/** Parse `/etc/passwd` for the `node` user. Missing or invalid rows fall back to 1000/1000. */
export function parseNodeIdentity(passwd: string): NodeIdentity {
  for (const line of passwd.split('\n')) {
    if (!line || line.startsWith('#')) continue;
    const parts = line.split(':');
    if (parts[0] !== NODE_USER) continue;
    const uid = Number(parts[2]);
    const gid = Number(parts[3]);
    if (Number.isInteger(uid) && Number.isInteger(gid) && uid > 0 && gid > 0) return { uid, gid };
  }
  return { uid: FALLBACK_ID, gid: FALLBACK_ID };
}

function chownTree(
  path: string,
  uid: number,
  gid: number,
  fs: Required<Pick<DropPrivilegesIo, 'chownSync' | 'readdirSync' | 'lstatSync'>>,
): void {
  fs.chownSync(path, uid, gid);
  const st = fs.lstatSync(path);
  if (!st.isDirectory() || st.isSymbolicLink()) return;
  for (const name of fs.readdirSync(path)) chownTree(join(path, name), uid, gid, fs);
}

/**
 * If this process is root, give the usage directory to `node` and drop to that user.
 * Non-root (or platforms without getuid) only log the current uid.
 */
export function dropPrivileges(cfg: { usageDataDir: string }, io: DropPrivilegesIo = {}): void {
  const getuid = 'getuid' in io ? io.getuid : process.getuid?.bind(process);
  const log = io.log ?? ((msg: string) => { console.error(msg); });
  const exit = io.exit ?? ((code: number): never => { process.exit(code); });

  const startUid = typeof getuid === 'function' ? getuid() : undefined;
  if (startUid === undefined || startUid !== 0) {
    if (startUid !== undefined) log(`running as uid ${startUid}`);
    return;
  }

  const fatal = (reason: string): never => {
    log(`FATAL: could not drop root privileges: ${reason}`);
    return exit(1);
  };

  let passwd = '';
  try {
    passwd = (io.readFileSync ?? ((path, encoding) => readFileSync(path, encoding)))('/etc/passwd', 'utf8');
  } catch {
    passwd = '';
  }
  const { uid, gid } = parseNodeIdentity(passwd);

  try {
    (io.mkdirSync ?? ((path, opts) => { mkdirSync(path, opts); }))(cfg.usageDataDir, { recursive: true });
    chownTree(cfg.usageDataDir, uid, gid, {
      chownSync: io.chownSync ?? chownSync,
      readdirSync: io.readdirSync ?? ((path) => readdirSync(path)),
      lstatSync: io.lstatSync ?? lstatSync,
    });
  } catch (exc) {
    log(`WARN: could not chown ${cfg.usageDataDir} to uid ${uid}: ${(exc as Error).message}`);
  }

  try {
    const initgroups = 'initgroups' in io ? io.initgroups : process.initgroups?.bind(process);
    const setgroups = 'setgroups' in io ? io.setgroups : process.setgroups?.bind(process);
    if (typeof initgroups === 'function') {
      try {
        initgroups(NODE_USER, gid);
      } catch (exc) {
        if (typeof setgroups !== 'function') throw exc;
        setgroups([]);
      }
    } else if (typeof setgroups === 'function') {
      setgroups([]);
    } else {
      throw new Error('initgroups and setgroups are unavailable');
    }

    const setgid = 'setgid' in io ? io.setgid : process.setgid?.bind(process);
    const setuid = 'setuid' in io ? io.setuid : process.setuid?.bind(process);
    if (typeof setgid !== 'function') throw new Error('setgid is unavailable');
    if (typeof setuid !== 'function') throw new Error('setuid is unavailable');
    setgid(gid);
    setuid(uid);

    const getgid = 'getgid' in io ? io.getgid : process.getgid?.bind(process);
    const afterUid = typeof getuid === 'function' ? getuid() : undefined;
    const afterGid = typeof getgid === 'function' ? getgid() : undefined;
    if (afterUid === undefined || afterUid === 0) throw new Error(`still running as uid ${afterUid ?? 'unknown'}`);
    if (afterGid === undefined || afterGid === 0) throw new Error(`still running as gid ${afterGid ?? 'unknown'}`);
    log(`running as uid ${afterUid}`);
  } catch (exc) {
    fatal((exc as Error).message);
  }
}
