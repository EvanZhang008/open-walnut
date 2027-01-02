/**
 * The cloud companion, leading, starts the session of a task on its own machine ('leader-start-v1'):
 * `leader.start`, and `leader.sessions`, the sessions of tasks started there that the primary has not taken over yet.
 *
 * The list is told of every machine the companion leads ('leader-host-sessions-v1'), not of its own alone: a
 * host's own server starts sessions there too (a plugin's worker, a session's task_start), their names are in
 * no copy the companion holds, and it already lists, writes to and stops every other session of that Walnut on
 * that machine. It is told to the holder of that machine's lead only, at its epoch, of that Walnut's runs only,
 * and of a task this machine's copy holds or this journal made (offline-host-core.ts runsForLeader): one the
 * primary keeps to itself is not named. It starts nothing.
 *
 * One starter for every start made away: follower-entry-core.ts start, with its own checks, limits and
 * records. This module only decides whether the companion may ask it, which is on its own machine alone:
 *   - it holds the lead, at its epoch;
 *   - its claim said it is this machine's own Walnut server, and the primary's slice names this machine
 *     the companion's own (offline-host-core.ts onCompanionMachine), so a companion that claims more than
 *     it is starts nothing on another host;
 *   - for a start, the primary said it takes over a session whose task another journal made
 *     (`task-start-companion`), or, for a task of the primary's own (`primaryTask`), that it takes one of
 *     those (`task-start-primary`), and no session of the task is known here, running, stopped or starting.
 *
 * `check: true` runs every check of a start and starts nothing: the companion asks it before it makes the
 * task a press is for, so a start refused here leaves no task behind.
 *
 * What settles whether a task started here is its `session` record in this journal. So a refusal says
 * `nothingStarted` when it came before anything was written for this very start, and only then may the
 * companion keep it for the primary: a task has a session record here or a kept start there, never both.
 * Whether the task has a session is looked at first of all that can refuse on this machine, so
 * `nothingStarted` from it says that too; a caller refused before that (a lead it lost, not its machine)
 * is told of its own call alone.
 *
 * A start under way here has no record yet, so the primary's drain hears that more is to come (`leftOnItsWay`), and is
 * told to drain again once the last one is over (`ended`): it starts no task of its own before that. A start the
 * companion gave this machine's own server (start-given-core.ts) is held in the same place (`hold`).
 *
 * One function, every helper inside it, types only imported.
 */
import type { LeaderBook } from './leader-core.js'
import type { OfflineHost } from './offline-host-core.js'
import type { FollowerAnswer, FollowerEntry } from './follower-entry-core.js'

export interface LeaderStartDeps {
  leaderBook: Pick<LeaderBook, 'fence' | 'backupLead' | 'drainsFor' | 'primaryAgeMs'>
  offline: Pick<OfflineHost, 'onCompanionMachine' | 'hostOf' | 'sessionsOfTask' | 'startedRuns' | 'runsForLeader'>
  entry: Pick<FollowerEntry, 'start' | 'sessions'>
  /** The permission mode a live session runs in now. */
  modeOf(sid: string): string | undefined
  /** The tasks' sessions of this Walnut that were started here at `since` or later, by whoever asked, as they are now. */
  startedSince?(home: string, since: number): StartedHere[]
  /** No start is under way here any more, and a drain of the primary was told that one is. */
  ended?(home: string): void
  log(level: 'info' | 'warn' | 'error', msg: string, data?: Record<string, unknown>): void
}

/** A session started here, by this machine's own record of the spawn, which outlives a process manager. */
export interface StartedHere { sid: string; taskId: string; cwd?: string; mode?: string; startedAt: number; state: 'working' | 'idle' | 'stopped' }

/** How long before the primary fell silent a session of its own may be in no copy yet: a copy takes a few seconds. */
const NOT_COPIED_MS = 60_000

export function createLeaderStart(deps: LeaderStartDeps) {
  const no = (error: string, extra: Record<string, unknown>): FollowerAnswer => ({ ok: false, error, extra })
  /** Starts under way here by task: until its record is kept no list names such a session but `starting` (sessions). */
  const underWay = new Map<string, string>()
  const ofHome = (home: string) => [...underWay].filter(([key]) => key.startsWith(`${home}\n`))
  /** The homes whose drain was told of one. */
  const toldDrain = new Set<string>()

  /** Another session of the task than `sid`: of a start under way here, else one that is or was here. */
  function otherOf(home: string, taskId: string, sid: string): string | undefined {
    const other = underWay.get(`${home}\n${taskId}`) ?? deps.offline.sessionsOfTask(home, taskId).find((s) => s !== sid)
    return other === sid ? undefined : other
  }

  /** Holds the task's start here as under way until the answer is called. Asked again meanwhile, it is that same start: the first hold ends it. */
  function hold(home: string, taskId: string, sid: string): () => void {
    const key = `${home}\n${taskId}`
    const first = !underWay.has(key)
    if (first) underWay.set(key, sid)
    return () => {
      if (first) underWay.delete(key)
      if (toldDrain.has(home) && !ofHome(home).length) { toldDrain.delete(home); deps.ended?.(home) }
    }
  }

  /** The home the companion leads here, at the epoch it names, over a bridge that speaks for it; else why not. */
  function ledHome(cmd: Record<string, unknown>, speaksFor: (home: string) => boolean): { home: string } | FollowerAnswer {
    const lead = deps.leaderBook.fence(cmd.walnutId, cmd.epoch)
    if (!lead.ok) return no(lead.message, { errorKind: lead.code, ...(lead.epoch !== undefined ? { epoch: lead.epoch } : {}) })
    if (!speaksFor(lead.home)) return no('another Walnut\'s companion', { errorKind: 'refused' })
    return { home: lead.home }
  }

  /** The same for a start: on the companion's own machine alone, by the claim's word (`ownServer`) and the primary's copy. */
  function ownHome(cmd: Record<string, unknown>, speaksFor: (home: string) => boolean): { home: string } | FollowerAnswer {
    const led = ledHome(cmd, speaksFor)
    if ('ok' in led) return led
    if (deps.leaderBook.backupLead(led.home)?.ownServer !== true || !deps.offline.onCompanionMachine(led.home)) {
      return no('this is not the cloud companion\'s own machine', { errorKind: 'not_own_machine' })
    }
    return led
  }

  /**
   * One start. Everything up to the starter's own first write is one step with no await (its
   * start() runs so far too), so two calls of one moment never both find the task free. Where the starter waits
   * first, for a start of the primary's coming up here, the task is held meanwhile and the lead is asked again (`led`).
   */
  async function start(cmd: Record<string, unknown>, speaksFor: (home: string) => boolean): Promise<FollowerAnswer> {
    const before = (error: string, extra: Record<string, unknown>) => no(error, { ...extra, nothingStarted: true })
    const own = ownHome(cmd, speaksFor)
    if ('ok' in own) return own.ok ? own : before(own.error, own.extra ?? {})
    const { home } = own
    const sid = typeof cmd.sid === 'string' ? cmd.sid : ''
    const taskId = typeof cmd.taskId === 'string' ? cmd.taskId : ''
    if (!sid || !taskId) return before('leader.start needs sid and taskId', { errorKind: 'bad_request' })
    const key = `${home}\n${taskId}`
    const there = deps.offline.sessionsOfTask(home, taskId)
    const other = otherOf(home, taskId, sid)
    if (other !== undefined) return no('this task has a session on this machine already', { errorKind: 'session_exists', existing: other })
    const primaryTask = cmd.primaryTask === true
    // This very start, asked again, is not refused here: the starter answers it from its record.
    if (!there.includes(sid) && !underWay.has(key) && !(deps.leaderBook.drainsFor(home) ?? []).includes(primaryTask ? 'task-start-primary' : 'task-start-companion')) {
      return before(`your Mac runs an older Walnut that cannot take over a session started on the cloud companion's machine${primaryTask ? ' for a task it made itself' : ''}`, { errorKind: 'needs_leader', detail: { why: 'mac_too_old' } })
    }
    const fields = {
      run: 'task', sid, taskId, title: cmd.title, cwd: cmd.cwd, mode: cmd.mode, modeNamed: cmd.modeNamed, model: cmd.model, effort: cmd.effort,
      context: cmd.context, taskToken: cmd.taskToken, firstMessage: cmd.firstMessage, messageId: cmd.messageId,
      ...(cmd.insteadOf !== undefined ? { insteadOf: cmd.insteadOf } : {}),
      host: deps.offline.hostOf(home), ...(cmd.actor !== undefined ? { actor: cmd.actor } : {}),
    }
    const led = (): FollowerAnswer | null => { const now = ownHome(cmd, speaksFor); return 'ok' in now ? now : null }
    const by = { person: cmd.person === true, ...(primaryTask ? { primaryTask } : {}) }
    if (cmd.check === true) {
      const r = await deps.entry.start(home, { ...fields, check: true }, by)
      return r.ok ? r : before(r.error.replace(/^follower\.start: /, ''), r.extra ?? {})
    }
    const release = hold(home, taskId, sid)
    try {
      const r = await deps.entry.start(home, fields, { ...by, led })
      if (r.ok) return r
      const { ran, ...extra } = r.extra ?? {}
      const error = r.error.replace(/^follower\.start: /, '')
      // `internal`: the start broke off after its pending file was written, and `ran`: after its process ran.
      const began = ran === true || (extra.errorKind ?? 'internal') === 'internal'
      deps.log('info', 'leader.start: the session of a task did not start here', { home, sid, taskId, code: extra.errorKind, began, error })
      return began ? no(error, extra) : before(error, extra)
    } finally {
      release()
    }
  }

  /**
   * The runs of tasks started here that this journal still holds for the primary, with how each one is now.
   * On the companion's own machine also the mode each live session of this Walnut runs in (who asks for a
   * start there is held to its own; elsewhere it starts nothing, and hears of the runs it is told alone), and
   * whatever the switch says: a companion that restarted with it off still sees, and stops, what it started.
   * `starting`: the starts under way, in no journal yet. A start in neither list is not here, and a companion
   * that lost its answer, or restarted meanwhile, knows it by that.
   * `made`: the records of a run's task, when this journal made it: no copy the companion holds has it.
   * On that machine also each session the primary itself started right before it fell silent (`primary: true`):
   * its name may be in no copy, and its task's. The companion names one only when it knows its task. `since` (this
   * machine's clock): what was started later may be in no copy it holds. This process manager knows when it heard the
   * primary last only since its own start, so after a restart that alone left out a session still at work here.
   */
  function sessions(cmd: Record<string, unknown>, speaksFor: (home: string) => boolean): FollowerAnswer {
    const led = ledHome(cmd, speaksFor)
    if ('ok' in led) return led
    const { home } = led
    const own = deps.offline.onCompanionMachine(home)
    const runs: ReturnType<OfflineHost['runsForLeader']> = own ? deps.offline.startedRuns(home).map((run) => ({ run })) : deps.offline.runsForLeader(home)
    const told = own ? null : new Set(runs.map((r) => r.run.sid))
    const live = new Map((deps.entry.sessions(home).sessions as Array<Record<string, unknown> & { sid: string }>).map((s) => [s.sid, s]))
    const modes: Record<string, string> = {}
    for (const [sid, s] of live) {
      const mode = s.state === 'stopped' || (told && !told.has(sid)) ? undefined : deps.modeOf(sid)
      if (mode) modes[sid] = mode
    }
    const listed = new Set(runs.map((r) => r.run.sid))
    const since = (): number => Math.min(Date.now() - deps.leaderBook.primaryAgeMs(home), typeof cmd.since === 'number' && cmd.since > 0 ? cmd.since : Infinity) - NOT_COPIED_MS
    const fresh = own ? (deps.startedSince?.(home, since()) ?? []).filter((s) => !listed.has(s.sid)) : []
    for (const s of fresh) if (s.state !== 'stopped' && s.mode) modes[s.sid] = s.mode
    return {
      ok: true,
      result: {
        sessions: [...runs.map(({ run: r, made }) => {
          const now = live.get(r.sid)
          return {
            sid: r.sid, taskId: r.taskId, title: r.title, cwd: r.cwd, mode: modes[r.sid] ?? r.mode, startedAt: r.startedAt,
            ...(r.model ? { model: r.model } : {}), ...(r.effort ? { effort: r.effort } : {}),
            state: now?.state ?? 'stopped', ...(now?.lastActiveAt ? { lastActiveAt: now.lastActiveAt } : {}),
            ...(made ? { made } : {}),
          }
        }), ...fresh.map((s) => ({ ...s, primary: true }))],
        starting: ofHome(home).map(([key, sid]) => ({ sid, taskId: key.slice(home.length + 1) })),
        modes,
      },
    }
  }

  /** Asked by every drain of the primary: whether a start is under way here, its record still to come. */
  function leftOnItsWay(home: string): boolean {
    if (!ofHome(home).length) return false
    toldDrain.add(home)
    return true
  }

  return { start, sessions, leftOnItsWay, otherOf, hold }
}

export type LeaderStart = ReturnType<typeof createLeaderStart>
