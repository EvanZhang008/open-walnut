/**
 * Ratchet: the backup code never opens a live database file with a plain open.
 *
 * The server holds its databases open through SQLite. POSIX drops every fcntl lock a process holds
 * on a file when the process closes ANY descriptor of it, so a plain open and close of a database
 * (a header read, a copy, a hash) leaves SQLite unlocked there: the next process to open it thinks
 * it is alone, truncates the -shm, and this one dies of SIGBUS (2026-12-05, src/lib/sqlite.ts
 * fileConnections). A live database's bytes are read through readHeld (src/lib/held-file-handle.ts)
 * or SQLite itself. 2026-12-17: the kept-copy refresh read each database's header with a plain open.
 *
 * Every plain open in src/core/backup/ (fs.open, readFile, createReadStream, copyFile and their
 * sync forms) must name its file with an argument listed below for its module, with why that file is
 * never a database the server has open. A new one fails here until it is listed or goes through
 * readHeld.
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '../../..');
const DIR = path.join(ROOT, 'src/core/backup');

const OPEN = /\b(?:fs|fsp|fs\.promises)\.(?:open|openSync|readFile|readFileSync|createReadStream|copyFile|copyFileSync)\(\s*([^,)]+)|(?<![.\w])createReadStream\(\s*([^,)]+)/g;

/** Module (backup-relative) -> the first arguments its plain opens may have, and why each is no live database. */
const ALLOWED: Record<string, Record<string, string>> = {
  'sqlite-mirror.ts': {
    stateFile: 'the kept copy\'s state file (JSON)',
    copy: 'the kept copy itself, which no connection of this process holds when it is synced',
  },
  'repo/backup-run.ts': {
    local: 'a scanned file (scan.ts never lists a .sqlite, -wal or -shm) or a kept copy of a database',
  },
  'repo/chunk-worker.ts': { file: 'the same files as backup-run.ts, chunked off the loop' },
  'repo/restore.ts': { dest: 'a file written into the fresh restore folder' },
  's3-backup.ts': { localPath: 'a scanned file or a staging copy of a database' },
  'restore-drill-checks.ts': {
    file: 'a restored file in the drill\'s own folder',
    'path.join(target': 'a restored note in the drill\'s own folder',
  },
  'restore-drill-boot.ts': {
    file: 'the restored config.yaml',
    logFile: 'the trial server\'s log',
    infoFile: 'the trial server\'s info file',
    'path.join(input.target': 'a restored note',
  },
  'restore-drill.ts': { 'path.join(dir': 'the drill folder\'s owner file', 'drillRecordPath(': 'the last drill\'s record' },
  'restore-switch.ts': {
    'switchMarkerPath(': 'the restore switch marker', 'switchDonePath(': 'the restore switch result',
    'switchErrorPath(': 'the restore switch error', 'fileOf(': 'a marker of the switch',
  },
  'local-state.ts': { 'machineIdPath(': 'the machine id', 'runLockPath(': 'the run lock', file: 'the run lock', aside: 'the run lock moved aside' },
  'recovery-key.ts': { 'recoveryKeyPath(': 'the recovery key', file: 'the recovery key' },
  'stores/local-store.ts': { 'this.pathOf(': 'an object of a local backup folder' },
};

function sources(dir: string): string[] {
  const out: string[] = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...sources(full));
    else if (e.name.endsWith('.ts')) out.push(full);
  }
  return out;
}

describe('the backup code and live database files', () => {
  it('opens no file with a plain open but the ones listed, none of them a live database', () => {
    const problems: string[] = [];
    let seen = 0;
    for (const file of sources(DIR)) {
      const rel = path.relative(DIR, file).split(path.sep).join('/');
      const text = fs.readFileSync(file, 'utf8');
      for (const m of text.matchAll(OPEN)) {
        seen++;
        const arg = (m[1] ?? m[2]).trim();
        const allowed = Object.keys(ALLOWED[rel] ?? {});
        if (!allowed.some((a) => arg === a || arg.startsWith(a))) {
          const line = text.slice(0, m.index).split('\n').length;
          problems.push(`src/core/backup/${rel}:${line}: a plain open of ${arg}: read a live database through readHeld, or list why this file is none`);
        }
      }
    }
    expect(seen, 'the scan finds the opens it knows').toBeGreaterThan(10);
    expect(problems).toEqual([]);
  });

  it('reads a database header through readHeld', () => {
    const text = fs.readFileSync(path.join(DIR, 'sqlite-mirror.ts'), 'utf8');
    expect(text).toMatch(/readHeld\(file, 20, 0\)/);
  });
});
