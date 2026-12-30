/**
 * A RecordsIo (src/core/transfer/engine-records.ts) over plain folders of this machine, one per host:
 * `~/` is that host's home folder, every other path is taken as it is (tests keep them under a temp root).
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type { RecordsIo } from '../../src/core/transfer/engine-records.js';

export interface FolderHosts {
  homes: Record<string, string>;
  /** Paths whose write fails (a full disk, a lost link), and renames that fail. */
  failWrite?: Set<string>;
  failRename?: Set<string>;
  /** Every write and rename, in order: `<host>:<path>`. */
  writes: string[];
}

export function folderRecordsIo(h: FolderHosts): RecordsIo {
  const at = (host: string, p: string) => {
    const home = h.homes[host];
    if (!home) throw new Error(`no such host ${host}`);
    const f = p === '~' ? home : p.startsWith('~/') ? path.join(home, p.slice(2)) : p;
    if (!f.startsWith(path.dirname(home))) throw new Error(`${f} is outside the test hosts`);
    return f;
  };
  const sha = (b: Buffer) => crypto.createHash('sha256').update(b).digest('hex');
  return {
    find: async (host, sid) => {
      const root = at(host, '~/.claude/projects');
      if (!fs.existsSync(root)) return { kind: 'none' };
      const hits = fs.readdirSync(root).map((d) => path.join(root, d, `${sid}.jsonl`)).filter((f) => fs.existsSync(f));
      return hits.length === 1 ? { kind: 'one', path: hits[0] } : { kind: hits.length ? 'many' : 'none' };
    },
    realpath: async (host, p) => fs.realpathSync(at(host, p)),
    list: async (host, dir) => {
      const d = at(host, dir);
      if (!fs.existsSync(d)) return null;
      return fs.readdirSync(d, { withFileTypes: true }).map((e) => ({
        name: e.name, type: e.isDirectory() ? 'directory' : 'file', ...(e.isFile() ? { size: fs.statSync(path.join(d, e.name)).size } : {}),
      }));
    },
    read: async (host, p, max) => {
      const f = at(host, p);
      if (!fs.existsSync(f)) return null;
      if (fs.statSync(f).size > max) throw new Error('too large');
      return fs.readFileSync(f);
    },
    write: async (host, p, data) => {
      h.writes.push(`${host}:${p}`);
      if (h.failWrite?.has(p)) throw new Error('the write failed');
      const f = at(host, p);
      fs.mkdirSync(path.dirname(f), { recursive: true });
      fs.writeFileSync(f, data);
      return sha(fs.readFileSync(f));
    },
    create: async (host, p, data) => {
      const f = at(host, p);
      if (fs.existsSync(f)) throw new Error('fs.write failed: file already exists (EEXIST)');
      h.writes.push(`${host}:${p}`);
      if (h.failWrite?.has(p)) throw new Error('the write failed');
      fs.mkdirSync(path.dirname(f), { recursive: true });
      fs.writeFileSync(f, data, { flag: 'wx' });
      return sha(data);
    },
    relay: async (from, fp, to, tp) => {
      const b = fs.readFileSync(at(from, fp));
      h.writes.push(`${to}:${tp}`);
      if (h.failWrite?.has(tp)) throw new Error('the relay failed');
      const f = at(to, tp);
      fs.mkdirSync(path.dirname(f), { recursive: true });
      fs.writeFileSync(f, b);
      return { bytes: b.length, sha256: sha(b) };
    },
    rename: async (host, a, b) => {
      h.writes.push(`${host}:${a} -> ${b}`);
      if (h.failRename?.has(a)) throw new Error('the rename failed');
      fs.renameSync(at(host, a), at(host, b));
    },
    // Above the test hosts there is nothing, as a host answers of a path it does not hold (a repository is looked for upward).
    exists: async (host, p) => (path.dirname(h.homes[host]!) + '/').startsWith(path.dirname(p) + '/') || path.dirname(p) === '/' ? false : fs.existsSync(at(host, p)),
    engineDirOn: async (host) => fs.realpathSync(at(host, '~/.claude')),
    moveDir: (host, moveId) => path.join(h.homes[host], '.open-walnut-transfers', moveId),
  };
}
