/**
 * The disk a `web --ephemeral` test server may take, under the floor every heavy temporary writer
 * keeps (src/core/disk-reserve.ts): the launcher reserves it before it makes the copy, hands the
 * reservation to the server it starts, and the server ends itself once the disk falls under the
 * stop floor (its copy goes with it, as on every exit).
 *
 * What a server writes on a copy-on-write copy: the search and notes indexes it builds again from
 * the snapshot (they are never copied, ephemeral-snapshot-stores.ts), the pages of the stores it
 * changes, its logs. Measured on the maintainer's Mac (2026-12-19): a run of a browser spec against
 * such a server took 0.9 to 2.5 GiB of free space while it ran (the server, the browser and its
 * video), and gave it back when it ended. Without copy-on-write the copy itself is written too.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { diskStopReason, freeBytesAt, reserveDisk, testRunFloors, type ReserveResult } from '../core/disk-reserve.js'
import { canClone, copyCapBytes, measureTopLevel } from './ephemeral-snapshot-copy.js'
import { SNAPSHOT_SQLITE_INDEXES, snapshotSqliteStores } from './ephemeral-snapshot-stores.js'
import { snapshotFilter } from './ephemeral-snapshot.js'

/** What a server writes beside the indexes it rebuilds: changed store pages, logs, a browser's files. */
export const EPHEMERAL_RUN_BYTES = 1024 ** 3

export const EPHEMERAL_DISK_LABEL = 'A test server on a copy of the data (web --ephemeral)'

function size(file: string): number {
  try { return fs.statSync(file).size } catch { return 0 }
}

/**
 * What one test server on a copy of `home` is expected to write, in bytes: the indexes it builds
 * again (a follower's search index lives in cache/, which the snapshot leaves out too), its run,
 * and, where the volume cannot copy on write (the same probe the copy makes), the copy itself:
 * the tree up to its cap and the stores, which are written whole then.
 */
export function ephemeralNeedBytes(home: string, opts: { clone?: boolean; tmpRoot?: string } = {}): number {
  let indexes = 0
  for (const name of [...SNAPSHOT_SQLITE_INDEXES, path.join('cache', 'search-replica.sqlite')]) indexes += size(path.join(home, name)) + size(path.join(home, `${name}-wal`))
  const filter = snapshotFilter(home)
  if (opts.clone ?? canClone(home, opts.tmpRoot ?? os.tmpdir(), filter)) return indexes + EPHEMERAL_RUN_BYTES
  const tree = [...measureTopLevel(home, filter).values()].reduce((a, b) => a + b, 0)
  const stores = snapshotSqliteStores(home).reduce((n, rel) => n + size(path.join(home, rel)), 0)
  return indexes + EPHEMERAL_RUN_BYTES + Math.min(tree, copyCapBytes()) + stores
}

/** The launcher's reservation, before the copy is made in `tmpRoot`. */
export function reserveEphemeralDisk(home: string, tmpRoot: string): Promise<ReserveResult> {
  const { startBytes, stopBytes } = testRunFloors()
  return reserveDisk({ path: tmpRoot, needBytes: ephemeralNeedBytes(home, { tmpRoot }), label: EPHEMERAL_DISK_LABEL, floorBytes: startBytes, stopBytes })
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
    void diskStopReason(snapshotDir, 'This test server', freeBytesAt, testRunFloors().stopBytes).then((why) => { if (why && !done) { done = true; stop(why) } })
  }, everyMs)
  t.unref?.()
  return () => { done = true; clearInterval(t) }
}
