/**
 * A task the primary made, started on this host while the primary is away ('start-given-v1'): this host's own
 * Walnut server asks with `follower.start` and `primaryTask`, and the cloud companion, leading, gives the start
 * to one machine alone.
 *
 * A host sees its own sessions and the primary's last copy. It cannot know that the companion, or another
 * host, starts the same task in the same minute, and the primary, back, would take one of the two and have a
 * second agent at the same work. So:
 *   1. every check of the start runs here first, and starts nothing;
 *   2. the companion is asked (`start.give`, the task's id alone). It keeps the answer in its own journal
 *      before it says yes (core/leader/start-given.ts), and says yes to one machine per task;
 *   3. after the yes, in one step with this host's first write, the same companion still leads at the same
 *      epoch and the primary is still silent here. A yes that came late, or from a lead that ended, starts nothing.
 *      Where the starter waits first, for a start of the primary's that is coming up here, both are asked once more
 *      after that wait (`led`), in the step that writes.
 * The start itself is this host's own, with the words, mode and folder its server sent: none of them leaves here.
 *
 * Asked again (an answer lost, a server that restarted), the same start is found by its session id: one under
 * way is waited for, one that ran is answered from its record, one that never began asks again and hears the same yes.
 *
 * A start under way is held in the same place as the companion's own on this machine (leader-start-core.ts
 * hold): two starts of one task never both go on, and the primary's drain hears that a record is still to come.
 *
 * Nothing refused here is kept: the primary has the task, and the same call is safe again later.
 *
 * One function, every helper inside it, types only imported.
 */
import type { LeaderBook } from './leader-core.js'
import type { OfflineHost } from './offline-host-core.js'
import type { FollowerAnswer, FollowerEntry } from './follower-entry-core.js'
import type { LeaderStart } from './leader-start-core.js'

/** What the companion answers `start.give` with, or why it could not be asked. */
export type GiveAnswer =
  | { ok: true; result?: { given?: unknown; why?: unknown; message?: unknown } | null }
  | { ok: false; error?: { code?: unknown; message?: unknown } | null }

export interface StartGivenDeps {
  leaderBook: Pick<LeaderBook, 'backupLead' | 'drainsFor'>
  offline: Pick<OfflineHost, 'sessionsOfTask'>
  entry: Pick<FollowerEntry, 'start' | 'primaryAnswers'>
  starts: Pick<LeaderStart, 'otherOf' | 'hold'>
  /** No process of that session, of any engine, ever ran on this machine. */
  neverRan(sid: string): boolean
  /** Asks the companion that leads `home`, within a deadline. Null: none leads, or there is no link to it. */
  ask(home: string, taskId: string): Promise<GiveAnswer> | null
  log(level: 'info' | 'warn' | 'error', msg: string, data?: Record<string, unknown>): void
}

export function createStartGiven(deps: StartGivenDeps) {
  const no = (message: string, why: string, retryAfterMs?: number): FollowerAnswer => ({
    ok: false, error: 'follower.start: ' + message,
    extra: { errorKind: 'needs_leader', detail: { why, nothingStarted: true }, ...(retryAfterMs ? { retryAfterMs } : {}) },
  })
  /** The starts under way here by session id: the same call asked again hears the first one's answer. */
  const going = new Map<string, Promise<FollowerAnswer>>()
  const BY = { primaryTask: true, given: true } as const
  const AGAIN = 'Nothing was started and nothing was kept; the same call is safe to send again.'

  async function start(home: string, cmd: Record<string, unknown>): Promise<FollowerAnswer> {
    const sid = typeof cmd.sid === 'string' ? cmd.sid : ''
    const taskId = typeof cmd.taskId === 'string' ? cmd.taskId : ''
    if (!sid || !taskId || cmd.run !== 'task') return { ok: false, error: 'follower.start: a task of your Mac\'s needs run, sid and taskId', extra: { errorKind: 'bad_request' } }
    const first = going.get(sid)
    if (first) {
      const a = await first
      return a.ok ? { ok: true, result: { ...a.result, duplicate: true } } : a
    }
    // Its session is here: this very start ran, and its record answers.
    if (deps.offline.sessionsOfTask(home, taskId).includes(sid)) return deps.entry.start(home, cmd, BY)
    const other = deps.starts.otherOf(home, taskId, sid)
    // One the primary recorded as it was cut, in the copy alone: the companion's copy names it too, so it gives no other start of the task.
    if (other !== undefined && deps.offline.sessionsOfTask(home, taskId).includes(other) && deps.neverRan(other)) {
      return no(`your Mac recorded session ${other} for this task before it went away, and that session never started on this machine. The task has its session there, so its start needs your Mac. Nothing was started; once your Mac answers, the same call is safe to send again.`, 'session_not_started')
    }
    if (other !== undefined) return { ok: false, error: 'follower.start: this task has a session on this machine already', extra: { errorKind: 'session_exists', existing: other } }
    if (cmd.check === true) return deps.entry.start(home, cmd, BY)
    const release = deps.starts.hold(home, taskId, sid)
    const answer = askAndStart(home, cmd, sid, taskId).finally(() => { going.delete(sid); release() })
    going.set(sid, answer)
    return answer
  }

  async function askAndStart(home: string, cmd: Record<string, unknown>, sid: string, taskId: string): Promise<FollowerAnswer> {
    if (!(deps.leaderBook.drainsFor(home) ?? []).includes('start-given')) {
      return no('this task was made on your Mac, which runs an older Walnut that cannot take over a session started on this machine while it is away; its first start needs your Mac.', 'mac_too_old')
    }
    const lead = deps.leaderBook.backupLead(home)
    if (!lead) return no(`this task was made on your Mac. While your Mac is away it starts here only once the cloud companion gives it to this machine, and the companion does not lead here yet. ${AGAIN}`, 'start_not_given', 10_000)
    // Everything this host would refuse is refused before the companion gives anything.
    const checked = await deps.entry.start(home, { ...cmd, check: true, started: true }, BY)
    if (!checked.ok || checked.result.checked !== true) return checked
    const asked = deps.ask(home, taskId)
    const said = asked ? await asked.catch((err: unknown): GiveAnswer => ({ ok: false, error: { message: err instanceof Error ? err.message : String(err) } })) : null
    if (!said?.ok) {
      deps.log('info', 'start given: the companion could not be asked', { home, sid, taskId, code: said?.error?.code, error: said?.error?.message })
      return no(`this task was made on your Mac, and the cloud companion, which decides where it starts meanwhile, did not answer. ${AGAIN}`, 'start_not_given', 10_000)
    }
    if (said.result?.given !== true) {
      const why = typeof said.result?.why === 'string' ? said.result.why : 'start_not_given'
      deps.log('info', 'start given: the companion did not give the start', { home, sid, taskId, why })
      return no(typeof said.result?.message === 'string' ? said.result.message : `the cloud companion did not give this start to this machine. ${AGAIN}`, why)
    }
    const led = (): FollowerAnswer | null => {
      if (deps.entry.primaryAnswers(home)) {
        return { ok: false, error: 'follower.start: your Mac answers again; start the task through it', extra: { errorKind: 'leader_answers' } }
      }
      const now = deps.leaderBook.backupLead(home)
      if (now && now.epoch === lead.epoch && now.walnutId === lead.walnutId) return null
      deps.log('info', 'start given: the lead moved after the yes, nothing started', { home, sid, taskId, epoch: lead.epoch, now: now?.epoch })
      return no(`who leads changed while the start was asked for. ${AGAIN}`, 'start_not_given', 10_000)
    }
    // No await from this look to the starter's first write: entry.start runs so far in this very step, and after the one
    // wait it can make before that (a start of the primary's coming up here) it asks `led` again and goes on in that step.
    return led() ?? deps.entry.start(home, cmd, { ...BY, led })
  }

  return { start }
}

export type StartGiven = ReturnType<typeof createStartGiven>
