/**
 * The end of a server that a restart follows: the process ends without closing its databases, so
 * each one's WAL is left as it is for the server that starts next.
 *
 * Why (2026-12-24): bun closes every open database as the process ends, and SQLite's last close of a
 * file copies all of its WAL into it. On Apple silicon each 4 KB page copied costs the disk 16 KB, so
 * one stop of a busy server wrote 116 to 154 MB in half a second (69 to 92 MB of it these copies),
 * about a hundred times a day, and the checkpointer's hour between two copies of a file
 * (core/sqlite-wal-checkpoint.ts CHECKPOINT_GAP_MS) never ran its course.
 *
 * Nothing is lost: a commit is in the WAL file before it returns, which is what SQLite reads back
 * after any crash; a first open of a 44 MB WAL took 13 ms. The WALs are synced to the disk before the
 * end, as the close would have (synchronous=NORMAL syncs no commit by itself), so a power cut after a
 * restart loses no more than it did. Every 'exit' listener runs first, as process.exit() runs them. A stop that no restart follows (a quit, a signal, a leader switch) still
 * closes its databases, so a home at rest is whole in its .sqlite files.
 */
import { createRequire } from 'node:module'
import fs from 'node:fs'
import { VM_PAGE_BYTES } from '../core/observability/disk-writes.js'
import { walFilesOpen } from './sqlite.js'

type RawExit = (code: number) => void
interface BunFfi { dlopen(path: string, symbols: { _exit: { args: string[]; returns: string } }): { symbols: { _exit(code: number): void } } }

/** Pages the system still holds in memory reach the disk now. A -wal carries none of SQLite's locks, so its own handle is safe. Throws when one could not be synced. */
function syncWals(): void {
  for (const file of walFilesOpen()) {
    let fd: number | undefined
    try { fd = fs.openSync(file, 'r+') } catch (err) {
      // No -wal: nothing waits there.
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') continue
      throw err
    }
    try { fs.fsyncSync(fd) } finally { fs.closeSync(fd) }
  }
}

function rawExit(): RawExit | null {
  try {
    // A name in a variable: the type check has no types for this module (loop-thread-qos.ts).
    const ffiModule = 'bun:ffi'
    const { dlopen } = createRequire(import.meta.url)(ffiModule) as BunFfi
    const lib = dlopen(process.platform === 'darwin' ? '/usr/lib/libSystem.B.dylib' : 'libc.so.6', { _exit: { args: ['i32'], returns: 'void' } })
    return (code) => { lib.symbols._exit(code) }
  } catch { return null }
}

/**
 * Ends the process with `code`. Only where a page copied costs more than itself (`always`: tests);
 * elsewhere, and when anything here fails, it is process.exit().
 */
export function exitLeavingWals(code: number, opts: { always?: boolean } = {}): never {
  const exit = opts.always || VM_PAGE_BYTES > 4096 ? rawExit() : null
  if (exit) {
    process.exitCode = code
    try {
      // First: a WAL that cannot be synced is one the ordinary exit's close must copy.
      syncWals()
      process.emit('exit', code)
      exit(code)
    } catch { /* not synced, or a listener threw: the ordinary exit closes every database */ }
  }
  process.exit(code)
}
