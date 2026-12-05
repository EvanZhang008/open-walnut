/**
 * Which SQLite locks another process sees on a database, asked the way a second SQLite would ask
 * (fcntl F_GETLK, which only queries and takes nothing). It must be another process: POSIX locks
 * never conflict with their own process's, so a process cannot see its own from inside.
 *
 * Why it matters: when a process closes ANY descriptor of a file, POSIX drops every fcntl lock that
 * process holds on that file, SQLite's own included. A plain fs open and close of a database or its
 * -shm in a process that has the database open leaves SQLite there unlocked; the next process to
 * open it thinks it is alone, truncates the -shm and the first process dies of SIGBUS
 * (2026-12-05: the production server, three times in 13 hours).
 */
import { spawnSync } from 'node:child_process'

/** SQLite's dead-man-switch byte in the -shm (UNIX_SHM_BASE 120 + SQLITE_SHM_NLOCK 8), shared by every connection. */
const SHM_DMS_BYTE = 128

const PROBE = String.raw`
import fcntl, os, struct, sys
F_GETLK = 7 if sys.platform == 'darwin' else 5
F_RDLCK, F_UNLCK, F_WRLCK = (1, 2, 3) if sys.platform == 'darwin' else (0, 2, 1)
def pack(start, length):
    if sys.platform == 'darwin':
        return struct.pack('qqihh', start, length, 0, F_WRLCK, 0)
    return struct.pack('hhqqixxxx', F_WRLCK, 0, start, length, 0)
def unpack(b):
    if sys.platform == 'darwin':
        start, length, pid, typ, wh = struct.unpack('qqihh', b)
    else:
        typ, wh, start, length, pid = struct.unpack('hhqqixxxx', b)
    return typ, pid
path, start = sys.argv[1], int(sys.argv[2])
fd = os.open(path, os.O_RDONLY)
try:
    typ, pid = unpack(fcntl.fcntl(fd, F_GETLK, pack(start, 1)))
    print('none' if typ == F_UNLCK else str(pid))
finally:
    os.close(fd)
`

/** Whether python3 is there to ask with (every CI runner and dev host has it). */
export function lockProbeAvailable(): boolean {
  return spawnSync('python3', ['-c', 'import fcntl'], { encoding: 'utf-8' }).status === 0
}

/** The pid that holds a lock on `file`'s byte `at` as another process sees it, or null when none does. */
export function lockHolder(file: string, at: number): number | null {
  const r = spawnSync('python3', ['-I', '-c', PROBE, file, String(at)], { encoding: 'utf-8' })
  if (r.status !== 0) throw new Error(`the lock probe failed on ${file}: ${r.stderr.trim()}`)
  const out = r.stdout.trim()
  return out === 'none' ? null : Number(out)
}

/** The pid holding the -shm's shared dead-man-switch lock of WAL database `file`, or null when no process does. */
export function shmLockHolder(file: string): number | null {
  return lockHolder(`${file}-shm`, SHM_DMS_BYTE)
}

/** The first byte of SQLite's shared-lock range in a database file (PENDING_BYTE 0x40000000 + 2). */
const DB_SHARED_FIRST = 0x40000002

/** The pid holding a shared lock on database `file` itself (every WAL connection holds one while open), or null. */
export function dbLockHolder(file: string): number | null {
  return lockHolder(file, DB_SHARED_FIRST)
}
