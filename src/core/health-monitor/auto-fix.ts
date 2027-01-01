/**
 * The health monitor's auto-fixes: steps that are safe to take without asking,
 * because each only redoes what Walnut already does on its own clock (sooner)
 * and touches nothing but Walnut's own rebuildable files and records.
 *
 *  - `disk-sweep`: a low-disk round of this machine alone (finished tasks'
 *    directories and their build output, idle build output of tasks in use and of
 *    kept workspaces, rebuildable tool and compile caches; never a repo with work
 *    found nowhere else), and the data home's old ad-hoc copies compressed
 *    (data-copy-compact.ts, lossless). Its line says what went, by kind, the data
 *    disk's free space before and after, and how long it took; it is no success
 *    while a step of it did not finish.
 *  - `status-recheck`: the status check now, which re-derives what it can.
 *  - `host-reconnect`: a host link that is down and waiting out its backoff dials
 *    now (the human's Connect now). It never tears down a working link or its
 *    SSH master: a master that outlives an expired sign-in is what keeps a host
 *    working (ssh-control-master.ts, 2026-10-07), so a rebuild could cost the
 *    user a login. A link that is up, or one that waits on a sign-in, is left alone.
 */

import fsp from 'node:fs/promises'
import { armAwake, awakeSinceMs } from '../../lib/awake-deadline.js'
import type { SweepRow } from '../task-dir-sweep.js'

const GiB = 1024 ** 3

const count = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`

const size = (bytes: number): string => bytes >= 0.05 * GiB ? `${(bytes / GiB).toFixed(1)} GB` : `${Math.max(1, Math.round(bytes / 1024 ** 2))} MB`

/**
 * What a low-disk round took, by kind, and the free space before and after it. Free space is not
 * "freed": other programs write meanwhile (2026-12-22: "0.0 GB freed" said nothing of what was done).
 */
export function diskSweepDetail(rows: readonly SweepRow[], copies: ReadonlyArray<{ before: number; after: number }>, freeBefore: number, freeAfter: number): string {
  const sum = (f: (r: SweepRow) => number): number => rows.reduce((n, r) => n + f(r), 0)
  const builds = (p: SweepRow['pruned']): number => (p ?? []).reduce((n, x) => n + x.builds.length, 0)
  const repos = (p: SweepRow['pruned']): number => (p ?? []).reduce((n, x) => n + x.repos.length, 0)
  const removed = sum((r) => r.removed?.length ?? 0)
  const checkouts = sum((r) => repos(r.pruned) + repos(r.reposPruned))
  const outputs = sum((r) => builds(r.pruned) + builds(r.buildsPruned) + (r.workspaceBuilds ?? 0))
  const caches = sum((r) => r.cachesPruned?.bytes ?? 0)
  const parked = sum((r) => (r.parked ?? []).reduce((n, p) => n + p.repos.length, 0))
  const packed = sum((r) => (r.filesPacked ?? []).reduce((n, p) => n + p.fromBytes - p.toBytes, 0))
  const saved = copies.reduce((n, c) => n + Math.max(0, c.before - c.after), 0) / GiB
  const did = [
    ...(removed > 0 ? [`${count(removed, 'directory', 'directories')} removed`] : []),
    ...(checkouts > 0 ? [`${count(checkouts, 'idle checkout')} removed`] : []),
    ...(parked > 0 ? [`${count(parked, 'idle checkout')} put away`] : []),
    ...(packed > 0 ? [`${size(packed)} saved by compressing idle files`] : []),
    ...(outputs > 0 ? [`${count(outputs, 'build folder')} removed`] : []),
    ...(caches > 0 ? [`${size(caches)} of caches removed`] : []),
    ...(copies.length > 0 ? [`${count(copies.length, 'data copy', 'data copies')} compressed (${saved.toFixed(1)} GB saved)`] : []),
  ]
  // A step that failed or was cut short is said, never read as nothing to clean.
  const notFinished = rows.flatMap((r) => r.notFinished ?? [])
  const leftAlone = rows.flatMap((r) => r.leftAlone ?? [])
  const gap = `${notFinished.length > 0 ? `; not finished: ${notFinished.join(', ')}` : ''}${leftAlone.length > 0 ? `; left alone: ${leftAlone.join(', ')}` : ''}`
  return `cleaned this machine: ${did.length > 0 ? did.join(', ') : notFinished.length > 0 ? 'nothing removed' : 'nothing idle to remove was found'}${gap}; free space ${(freeBefore / GiB).toFixed(1)} GB before, ${(freeAfter / GiB).toFixed(1)} GB after`
}

const span = (ms: number): string => ms < 90_000 ? `${Math.max(1, Math.round(ms / 1000))} s` : `${Math.round(ms / 60_000)} minutes`

/** How long a round took awake, and over how long, when this machine slept in it. */
export function tookWords(awakeMs: number, wallMs: number): string {
  return wallMs - awakeMs > 60_000
    ? `; took ${span(awakeMs)} awake (this machine slept the rest of ${span(wallMs)})`
    : `; took ${span(awakeMs)}`
}

export async function runAutoFix(id: string, dataDir: string, labels?: Record<string, string>): Promise<{ ok: boolean; detail: string }> {
  if (id === 'disk-sweep') {
    const free = async () => { const s = await fsp.statfs(dataDir); return s.bavail * s.bsize }
    const began = armAwake()
    const before = await free()
    const [{ sweepTaskDirsNow }, { compactDataCopies }] = await Promise.all([import('../task-dir-sweep.js'), import('../data-copy-compact.js')])
    // The alarm rings, so the disk is low whatever the sweep's own floor says (task-dir-sweep.ts localDiskLow).
    // The round compresses the data home's copies too; this call joins that pass to read what it did.
    const [rows, copies] = await Promise.all([sweepTaskDirsNow({ lowDisk: true }), compactDataCopies()])
    const after = await free()
    // Cut short is no success: the alarm's record says so, and the next low-disk round asks again.
    const ok = !rows.some((r) => (r.notFinished?.length ?? 0) > 0)
    return { ok, detail: diskSweepDetail(rows, copies, before, after) + tookWords(awakeSinceMs(began), Date.now() - began.wall) }
  }
  if (id === 'status-recheck') {
    const { runStatusCheck } = await import('../status-consistency.js')
    const found = await runStatusCheck()
    return { ok: true, detail: `ran the status check again: ${found.length} mismatch${found.length === 1 ? '' : 'es'} found and re-derived` }
  }
  if (id === 'host-reconnect') return reconnectHost(labels?.host)
  return { ok: false, detail: `no auto-fix named ${id}` }
}

const RECONNECT_WAIT_MS = 20_000

async function reconnectHost(host: string | undefined): Promise<{ ok: boolean; detail: string }> {
  if (!host) return { ok: false, detail: 'no host named' }
  const { peekDaemonConnection, reconnectHostNow } = await import('../../providers/daemon-connection.js')
  const { getReconnectCause } = await import('../../providers/daemon-reconnect-cause.js')
  const conn = peekDaemonConnection(host)
  if (!conn) return { ok: false, detail: `no link to ${host} is open` }
  if (conn.connected) return { ok: true, detail: `the link to ${host} is up now; left its SSH connection as it is` }
  const cause = getReconnectCause(host)
  if (cause?.standing) return { ok: false, detail: `the link to ${host} waits on ${cause.summary}; not dialled again` }
  const dial = reconnectHostNow(host)
  if (!dial) return { ok: false, detail: `the link to ${host} is already dialling` }
  const timer = new Promise<'slow'>((r) => { const t = setTimeout(() => r('slow'), RECONNECT_WAIT_MS); t.unref?.() })
  const out = await Promise.race([dial.then(() => 'done' as const, (err: unknown) => (err instanceof Error ? err.message : String(err))), timer])
  if (out === 'done' && conn.connected) return { ok: true, detail: `reconnected ${host} now instead of waiting out its backoff` }
  if (out === 'slow') return { ok: true, detail: `asked ${host} to reconnect now; still dialling` }
  return { ok: false, detail: `reconnecting ${host} failed: ${out === 'done' ? 'still not connected' : out}` }
}
