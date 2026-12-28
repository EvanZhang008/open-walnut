/**
 * The leader changed the task of a session its host runs: that host is told, and told again until it
 * took it.
 *
 * A deleted task takes its link off its sessions, and a merged one points them at the survivor
 * (session-tracker.ts retaskSessionRows). Both write the leader's own row; the host that runs the
 * session keeps a row of its own, and went on naming the deleted task. 2026-12-28: a session's task
 * was deleted on 12-25, its host sent the whole row three days later (a restart), and Walnut Health
 * counted it as a host that names sessions that are not its own.
 *
 *   changed   retaskSessionRows committed: each of the rows a host judges is told to that host.
 *   named     a host's record named another task than the leader's row (applyHostChannelBatch kept
 *             the leader's). The host missed the change (it was away, this server restarted, it is
 *             from before this file): it is told again. Counted (refused-sessions.ts) is only a host
 *             that took the leader's task twice and names another all the same, or that itself
 *             refused it at the last of TELL_TRIES asks: that one is broken.
 *
 * A host that cannot be told now (not connected, a service with no SESSION_BIND_CAP, a call that
 * failed) keeps its sessions in `waiting`, and its next report tells them (session-binding.ts
 * noteHostBindsSessions). Memory only: after a restart of this server the host's next whole row
 * names the old task, which is `named`.
 */
import { log } from '../../logging/index.js'
import { isFollower } from '../server-role.js'

/** A host took the leader's task this long ago or less: a record naming another was on its way already. */
export const TOLD_SETTLE_MS = 60_000
/** A host that was asked this often in vain is asked no more until it names another task again. */
export const TELL_TRIES = 5
const MAX_KEPT = 5_000

/** sid -> the task its host took, when, and how often it was told that same task. */
const told = new Map<string, { taskId: string; at: number; times: number }>()
/** A session still to be told: how often it was asked in vain, and the host key whose record named another task. */
interface Waiting { tries: number; namedBy: string | null }
/** host -> its sessions still to be told. */
const waiting = new Map<string, Map<string, Waiting>>()
/** One run per host: its sessions are told one after another, never a burst of calls. */
const running = new Map<string, Promise<void>>()

function queue(host: string, sid: string, namedBy: string | null): void {
  let of = waiting.get(host)
  if (!of) waiting.set(host, of = new Map())
  // Naming it once more starts no new count of tries: a host that refuses every ask is counted in the end.
  const tries = namedBy ? of.get(sid)?.tries ?? 0 : 0
  if (of.size < MAX_KEPT || of.has(sid)) of.set(sid, { tries, namedBy })
}

/** What the host of `sid` took before no longer says what it holds: another binding was asked of it (session-binding.ts bindOnHost). */
export function forgetHostTask(sid: string): void {
  told.delete(sid)
}

function countBroken(hostKey: string, sids: readonly string[]): void {
  void import('../session-channel/refused-sessions.js').then((m) => m.noteRefusedSessions(hostKey, sids, 'task')).catch(() => {})
}

/** The leader gave these sessions another task, or none. */
export function hostTasksChanged(rows: ReadonlyArray<{ sid: string; host: string }>): void {
  if (isFollower()) return
  for (const { sid, host } of rows) {
    forgetHostTask(sid)
    queue(host, sid, null)
  }
  for (const host of new Set(rows.map((r) => r.host))) void tellWaiting(host)
}

/**
 * `hostKey`'s records named another task for these sessions of its own than the leader's rows,
 * which were kept. `host` is the name each row carries (one machine can have several).
 */
export function hostNamedOtherTask(
  hostKey: string, rows: ReadonlyArray<{ sid: string; host: string; taskId: string }>, now = Date.now(),
): void {
  if (isFollower()) return
  const broken: string[] = []
  const hosts = new Set<string>()
  for (const { sid, host, taskId } of rows) {
    const took = told.get(sid)
    if (took && took.taskId === taskId) {
      if (now - took.at <= TOLD_SETTLE_MS) continue
      // Told once more first: records of before may come late (this machine slept meanwhile).
      if (took.times > 1) { broken.push(sid); continue }
    }
    queue(host, sid, hostKey)
    hosts.add(host)
  }
  if (broken.length > 0) countBroken(hostKey, broken)
  if (hosts.size > 0) {
    log.session.info('host channel: a host named another task for sessions of its own; the leader\'s was kept, and the host is told once it can take it', {
      hostId: hostKey, sessionIds: rows.slice(0, 20).map((r) => r.sid), count: rows.length,
    })
  }
  for (const host of hosts) void tellWaiting(host)
}

/** Tell `host` the task of each session that waits for it, one run at a time. */
export function tellWaiting(host: string): Promise<void> {
  const before = running.get(host)
  if (before) return before
  if (!waiting.get(host)?.size) return Promise.resolve()
  // After this tick: the caller may stand inside a write section or an apply.
  const run = new Promise<void>((resolve) => { setImmediate(resolve) })
    .then(() => tellAll(host))
    .catch((err: unknown) => {
      log.session.warn('binding: telling a host its sessions\' tasks failed', { host, error: err instanceof Error ? err.message : String(err) })
    })
  running.set(host, run)
  return run
}

async function tellAll(host: string): Promise<void> {
  try {
    const { hostBindsSessions, hostRefusedBinding, tellHostItsTask } = await import('./session-binding.js')
    const of = waiting.get(host)
    if (!of) return
    /** Asked in this run: a failure waits for the host's next report, never a loop here. */
    const asked = new Set<string>()
    for (;;) {
      if (!hostBindsSessions(host)) return
      const sid = [...of.keys()].find((s) => !asked.has(s))
      if (sid === undefined) break
      asked.add(sid)
      const { tries, namedBy } = of.get(sid)!
      of.delete(sid)
      try {
        const taskId = await tellHostItsTask(sid)
        if (taskId === null) continue
        const before = told.get(sid)
        if (told.size >= MAX_KEPT) told.clear()
        told.set(sid, { taskId, at: Date.now(), times: before?.taskId === taskId ? before.times + 1 : 1 })
        log.session.info('binding: the host took the task the leader gave its session', { sessionId: sid, host, taskId })
      } catch (err) {
        const since = of.get(sid)
        // Changed again while it was asked: that ask stands, with its own tries.
        if (since && since.namedBy === null) continue
        const by = since?.namedBy ?? namedBy
        if (tries + 1 < TELL_TRIES) { of.set(sid, { tries: tries + 1, namedBy: by }); continue }
        of.delete(sid)
        log.session.warn('binding: a host never took the task of its session; not asked again until it names another', { sessionId: sid, host, error: err instanceof Error ? err.message : String(err) })
        // A lost answer or a session side that is down says nothing of the host: its next whole row has it told again.
        if (by && hostRefusedBinding(err)) countBroken(by, [sid])
      }
    }
    if (of.size === 0) waiting.delete(host)
  } finally {
    // In the same step as the last look at the queue: a session queued after it starts a run of its own.
    running.delete(host)
  }
}

/** Tests only: every run under way ended. */
export async function _hostTasksToldForTesting(): Promise<void> {
  while (running.size > 0) await Promise.all(running.values())
}

export function _resetHostTaskToldForTesting(): void {
  told.clear()
  waiting.clear()
}
