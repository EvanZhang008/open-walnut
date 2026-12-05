/**
 * The old leader's server writes the final mark and then closes its stores: its databases' checkpoints rewrite
 * usage.sqlite and the other files, and their -wal and -shm files go away, 13 to 185 ms after the mark (inotify on the old
 * home, 2026-12-05, base 164e9f9ace and the branch alike). That is the old server's own stop, not a writer the stop
 * missed. A read of the old home "at the final mark" that starts in those milliseconds sees half of it: the mark written
 * 16:26:10.049, seen 10.064, the walk 10.064 to 10.166, against closes up to 10.2: red; seen 27, 58 and 88 ms after the
 * mark: green. The status of the old server does not tell (its listener is down at the mark while its stores still close),
 * and the process does not exit (it goes on as a standby). So the read waits for the stores to be closed, which a store
 * shows by its -wal and -shm files being gone: from then on "nothing may change" says something about every writer.
 */

/** A file name of the old home that shows an open database (SQLite's write-ahead log, its shared memory, a rollback journal). */
export const OPEN_DB_FILE = /\.sqlite-(wal|shm|journal)$/

export interface OldHomeClosed { closed: boolean; waitedMs: number; open: string[] }

/**
 * Polls `listFiles` (the old home's file paths, null when it could not be read) until the old server's stores are closed:
 * no file of an open database is left, or the ones left (a plugin's own database, reopened by another process) have not
 * changed for `settleMs` while the closes of the stores, which end within 200 ms of the mark, are over. After `boundMs`
 * it gives up and says which were still there (the read is then taken anyway and the check names them).
 */
export async function waitOldHomeClosed(listFiles: () => Promise<readonly string[] | null>, o: { boundMs?: number; everyMs?: number; settleMs?: number; sleep?: (ms: number) => Promise<void> } = {}): Promise<OldHomeClosed> {
  const bound = o.boundMs ?? 20_000
  const every = o.everyMs ?? 100
  const settle = o.settleMs ?? 700
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  const t0 = Date.now()
  let lastKey = ''
  let sameSince = t0
  for (;;) {
    const files = await listFiles().catch(() => null)
    const open = (files ?? []).filter((f) => OPEN_DB_FILE.test(f)).sort()
    const now = Date.now()
    if (files) {
      if (!open.length) return { closed: true, waitedMs: now - t0, open: [] }
      const key = open.join('\0')
      if (key !== lastKey) { lastKey = key; sameSince = now }
      if (now - sameSince >= settle) return { closed: true, waitedMs: now - t0, open: open.slice(0, 8) }
    }
    if (now - t0 > bound) return { closed: false, waitedMs: now - t0, open: open.slice(0, 8) }
    await sleep(every)
  }
}
