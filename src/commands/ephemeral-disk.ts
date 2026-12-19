/**
 * The disk a `web --ephemeral` test server may take, under the floor every heavy temporary writer
 * keeps (src/core/disk-reserve.ts): the launcher reserves it before it makes the copy, hands the
 * reservation to the server it starts, and the server ends itself once the disk falls under the
 * stop floor (its copy goes with it, as on every exit).
 *
 * What a server writes on a copy-on-write copy: the search and notes indexes it builds again from
 * the snapshot (they are never copied, ephemeral-snapshot-stores.ts), the pages of the stores it
 * changes, its logs. Measured on the maintainer's Mac (2026-12-19): a real-data run took about
 * 2.5 GiB of free space at its peak (its search index rebuilt toward the live one's 1.6 GB, the
 * browser and its video), all of it back when it ended. Without copy-on-write the copy itself is
 * written too, up to its cap (ephemeral-snapshot-copy.ts).
 */
import fs from 'node:fs'
import path from 'node:path'
import { diskStopReason, reserveDisk, type ReserveResult } from '../core/disk-reserve.js'
import { copyCapBytes } from './ephemeral-snapshot-copy.js'
import { SNAPSHOT_SQLITE_INDEXES } from './ephemeral-snapshot-stores.js'

/** What a server writes beside the indexes it rebuilds: changed store pages, logs, a browser's files. */
export const EPHEMERAL_RUN_BYTES = 1024 ** 3

export const EPHEMERAL_DISK_LABEL = 'A test server on a copy of the data (web --ephemeral)'

function size(file: string): number {
  try { return fs.statSync(file).size } catch { return 0 }
}

/** What one test server on a copy of `home` is expected to write, in bytes. */
export function ephemeralNeedBytes(home: string, opts: { clone?: boolean } = {}): number {
  let indexes = 0
  for (const name of SNAPSHOT_SQLITE_INDEXES) indexes += size(path.join(home, name)) + size(path.join(home, `${name}-wal`))
  // A volume that cannot copy on write gets a real copy, up to its cap (unbounded: not counted).
  const cap = copyCapBytes()
  const copy = (opts.clone ?? process.platform === 'darwin') || !Number.isFinite(cap) ? 0 : cap
  return indexes + EPHEMERAL_RUN_BYTES + copy
}

/** The launcher's reservation, before the copy is made in `tmpRoot`. */
export function reserveEphemeralDisk(home: string, tmpRoot: string): Promise<ReserveResult> {
  return reserveDisk({ path: tmpRoot, needBytes: ephemeralNeedBytes(home), label: EPHEMERAL_DISK_LABEL })
}

/** How often a running test server reads the disk against the stop floor. */
export const EPHEMERAL_DISK_CHECK_MS = 30_000

/**
 * The server's watch: calls `stop` with the reason once the disk where its copy is falls under
 * the stop floor. Returns the function that ends the watch.
 */
export function watchEphemeralDisk(snapshotDir: string, stop: (reason: string) => void, everyMs = EPHEMERAL_DISK_CHECK_MS): () => void {
  let done = false
  const t = setInterval(() => {
    void diskStopReason(snapshotDir, 'This test server').then((why) => { if (why && !done) { done = true; stop(why) } })
  }, everyMs)
  t.unref?.()
  return () => { done = true; clearInterval(t) }
}
