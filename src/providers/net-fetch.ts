/**
 * The walnut-net download of the supervisor (net-core.ts): no walnut-net of this version here (a new
 * install, or a daemon that moved to a newer version), so it is downloaded (net-binary.ts, the pinned
 * release build), then started. A machine that joined has a config and no one else to ask, so this
 * never waits for the server; a failed download is tried again, at most every 30 minutes. An older
 * download keeps running meanwhile, and is replaced once this version is in.
 *
 * Bundled with net-core.ts into the binary daemon and its net-core.cjs sidecar.
 */
import type { ChildProcess } from 'node:child_process'

export interface NetFetchDeps {
  bin: () => string | null
  fetchBin: () => Promise<string>
  log: (level: 'info' | 'warn', msg: string, fields?: Record<string, unknown>) => void
  child: () => ChildProcess | null
  /** The child runs an older download (it moves to this version once it is in). */
  onPrevious: () => boolean
  stopping: () => boolean
  stopChild: () => Promise<void>
  spawnChild: () => void
  /** A download failed: its reason becomes the supervisor's last error. */
  noteError: (why: string) => void
  /** A retry failed with nothing running: its reason, and whoever waits for a start is told. */
  nothingRuns: (why: string) => void
}

export function createNetFetch(f: NetFetchDeps) {
  let fetching = false
  let fetchFailures = 0
  let fetchTimer: ReturnType<typeof setTimeout> | null = null
  // One download at a time: two would write the same `.part` file.
  let downloading: Promise<string> | null = null

  /** The executable, downloaded the first time this host needs one. */
  async function haveBin(): Promise<string> {
    const found = f.bin()
    if (found) return found
    if (process.env.WALNUT_NET_NO_DOWNLOAD === '1') throw new Error('walnut-net is not installed on this host')
    downloading ??= (async () => {
      try {
        await f.fetchBin()
      } catch (err) {
        const why = `walnut-net is not installed on this host, and its download failed: ${(err as Error).message}`
        f.noteError(why)
        throw new Error(why)
      }
      const got = f.bin()
      if (!got) throw new Error('walnut-net downloaded, but it is not where Walnut on this host looks')
      return got
    })().finally(() => { downloading = null })
    return downloading
  }

  function fetchThenSpawn(): void {
    if (fetching || f.stopping() || fetchTimer) return
    fetching = true
    haveBin().then(() => {
      fetching = false
      fetchFailures = 0
      if (!f.child()) { f.spawnChild(); return }
      if (f.onPrevious()) {
        f.log('info', 'walnut-net: this version downloaded; moving to it')
        void f.stopChild().then(() => f.spawnChild())
      }
    }, (err: Error) => {
      fetching = false
      if (!f.child()) f.nothingRuns(err.message)
      f.log('warn', 'walnut-net: download failed', { error: err.message })
      const wait = Math.min(60_000 * 2 ** fetchFailures++, 30 * 60_000)
      if (f.stopping()) return
      fetchTimer = setTimeout(() => { fetchTimer = null; if (f.child()) fetchThenSpawn(); else f.spawnChild() }, wait)
      fetchTimer.unref?.()
    })
  }

  return {
    haveBin,
    fetchThenSpawn,
    /** The daemon stops: no retry is left armed. */
    cancel(): void { if (fetchTimer) { clearTimeout(fetchTimer); fetchTimer = null } },
  }
}
