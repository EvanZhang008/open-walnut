/**
 * The old leader's server, once it has written the final mark, exits within tens of milliseconds, and closing its databases
 * then rewrites files of the old home (a database's checkpoint, its -wal and -shm going away): the server's own exit, not a
 * writer the stop missed. A read of the old home "at the final mark" that starts in those milliseconds sees half of it
 * (2026-12-05: the mark written 16:26:10.049, seen 16:26:10.064, the walk 10.064 to 10.166 against the exit's closes: red;
 * seen 27, 58 and 88 ms after it: green). So the read waits for the server to be gone, which is the point from which
 * "nothing may change" is a statement about writers other than that server.
 */

/** What the old leader's `GET /api/leader/status` says, or null when nothing answers (the process is gone). */
export type OldLeaderStatus = { state?: string } | null

export interface OldServerGone { gone: boolean; waitedMs: number; via: 'down' | 'standby' | 'timeout' }

/** Waits until the status stops answering (the process exited), or answers `standby` (the handed-over home runs as a standby). */
export async function waitOldServerGone(statusOf: () => Promise<OldLeaderStatus>, o: { boundMs?: number; everyMs?: number; sleep?: (ms: number) => Promise<void> } = {}): Promise<OldServerGone> {
  const bound = o.boundMs ?? 60_000
  const every = o.everyMs ?? 100
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  const t0 = Date.now()
  for (;;) {
    const s = await statusOf().catch(() => null)
    if (s === null) return { gone: true, waitedMs: Date.now() - t0, via: 'down' }
    if (s.state === 'standby') return { gone: true, waitedMs: Date.now() - t0, via: 'standby' }
    if (Date.now() - t0 > bound) return { gone: false, waitedMs: Date.now() - t0, via: 'timeout' }
    await sleep(every)
  }
}
