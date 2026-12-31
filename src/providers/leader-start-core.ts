/**
 * The cloud companion, leading, starts the session of a task on its own machine ('leader-start-v1'):
 * `leader.start`, and `leader.sessions`, the sessions started so that the primary has not taken over yet.
 *
 * One starter for every start made away: follower-entry-core.ts start, with its own checks, limits and
 * records. This module only decides whether the companion may ask it, which is on its own machine alone:
 *   - it holds the lead, at its epoch;
 *   - its claim said it is this machine's own Walnut server, and the primary's slice names this machine
 *     the companion's own (offline-host-core.ts onCompanionMachine), so a companion that claims more than
 *     it is starts nothing on another host;
 *   - for a start, the primary said it takes over a session whose task another journal made
 *     (`task-start-companion`), and no session of the task is known here, running, stopped or starting.
 *
 * What settles whether a task started here is its `session` record in this journal. So a refusal says
 * `nothingStarted` when it came before anything was written for this very start, and only then may the
 * companion keep it for the primary: a task has a session record here or a kept start there, never both.
 * Whether the task has a session is looked at first of all that can refuse on this machine, so
 * `nothingStarted` from it says that too; a caller refused before that (a lead it lost, not its machine)
 * is told of its own call alone.
 *
 * One function, every helper inside it, types only imported.
 */
import type { LeaderBook } from './leader-core.js'
import type { OfflineHost } from './offline-host-core.js'
import type { FollowerAnswer, FollowerEntry } from './follower-entry-core.js'

export interface LeaderStartDeps {
  leaderBook: Pick<LeaderBook, 'fence' | 'backupLead' | 'drainsFor'>
  offline: Pick<OfflineHost, 'onCompanionMachine' | 'hostOf' | 'sessionsOfTask' | 'startedRuns'>
  entry: Pick<FollowerEntry, 'start' | 'sessions'>
  /** The permission mode a live session runs in now. */
  modeOf(sid: string): string | undefined
  log(level: 'info' | 'warn' | 'error', msg: string, data?: Record<string, unknown>): void
}

export function createLeaderStart(deps: LeaderStartDeps) {
  const no = (error: string, extra: Record<string, unknown>): FollowerAnswer => ({ ok: false, error, extra })
  /** Starts under way here by task: until its record is kept no list names such a session but `starting` (sessions). */
  const underWay = new Map<string, string>()

  /**
   * The home the companion asks for, on its own machine; else why not. A start needs the claim's word that the
   * machine is its own (`ownServer`). The list does not (`lists`): a companion that restarted with the switch
   * off still has to see, and stop, what it started here before.
   */
  function ownHome(cmd: Record<string, unknown>, speaksFor: (home: string) => boolean, lists = false): { home: string } | FollowerAnswer {
    const lead = deps.leaderBook.fence(cmd.walnutId, cmd.epoch)
    if (!lead.ok) return no(lead.message, { errorKind: lead.code, ...(lead.epoch !== undefined ? { epoch: lead.epoch } : {}) })
    if (!speaksFor(lead.home)) return no('another Walnut\'s companion', { errorKind: 'refused' })
    if ((!lists && deps.leaderBook.backupLead(lead.home)?.ownServer !== true) || !deps.offline.onCompanionMachine(lead.home)) {
      return no('this is not the cloud companion\'s own machine', { errorKind: 'not_own_machine' })
    }
    return { home: lead.home }
  }

  /**
   * One start. Everything up to the starter's own first write is one step with no await (its
   * start() runs so far too), so two calls of one moment never both find the task free.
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
    const other = underWay.get(key) ?? there.find((s) => s !== sid)
    if (other !== undefined && other !== sid) return no('this task has a session on this machine already', { errorKind: 'session_exists', existing: other })
    // This very start, asked again, is not refused here: the starter answers it from its record.
    if (!there.includes(sid) && !underWay.has(key) && !(deps.leaderBook.drainsFor(home) ?? []).includes('task-start-companion')) {
      return before('your Mac runs an older Walnut that cannot take over a session started on the cloud companion\'s machine', { errorKind: 'needs_leader', detail: { why: 'mac_too_old' } })
    }
    // The first ask of this start clears the mark; asked again meanwhile, it is that same start.
    const first = !underWay.has(key)
    if (first) underWay.set(key, sid)
    try {
      const r = await deps.entry.start(home, {
        run: 'task', sid, taskId, title: cmd.title, cwd: cmd.cwd, mode: cmd.mode, modeNamed: cmd.modeNamed, model: cmd.model, effort: cmd.effort,
        context: cmd.context, taskToken: cmd.taskToken, firstMessage: cmd.firstMessage, messageId: cmd.messageId,
        host: deps.offline.hostOf(home), ...(cmd.actor !== undefined ? { actor: cmd.actor } : {}),
      }, { person: cmd.person === true })
      if (r.ok) return r
      const { ran, ...extra } = r.extra ?? {}
      const error = r.error.replace(/^follower\.start: /, '')
      // `internal`: the start broke off after its pending file was written, and `ran`: after its process ran.
      const began = ran === true || (extra.errorKind ?? 'internal') === 'internal'
      deps.log('info', 'leader.start: the session of a task did not start here', { home, sid, taskId, code: extra.errorKind, began, error })
      return began ? no(error, extra) : before(error, extra)
    } finally {
      if (first) underWay.delete(key)
    }
  }

  /**
   * The runs of tasks started here that this journal still holds for the primary, with how each one is now,
   * and the mode each live session of this Walnut runs in: who asks for a start is held to its own.
   * `starting`: the starts under way, in no journal yet. A start in neither list is not here, and a companion
   * that lost its answer, or restarted meanwhile, knows it by that.
   */
  function sessions(cmd: Record<string, unknown>, speaksFor: (home: string) => boolean): FollowerAnswer {
    const own = ownHome(cmd, speaksFor, true)
    if ('ok' in own) return own
    const live = new Map((deps.entry.sessions(own.home).sessions as Array<Record<string, unknown> & { sid: string }>).map((s) => [s.sid, s]))
    const modes: Record<string, string> = {}
    for (const [sid, s] of live) {
      const mode = s.state === 'stopped' ? undefined : deps.modeOf(sid)
      if (mode) modes[sid] = mode
    }
    return {
      ok: true,
      result: {
        sessions: deps.offline.startedRuns(own.home).map((r) => {
          const now = live.get(r.sid)
          return {
            sid: r.sid, taskId: r.taskId, title: r.title, cwd: r.cwd, mode: modes[r.sid] ?? r.mode, startedAt: r.startedAt,
            ...(r.model ? { model: r.model } : {}), ...(r.effort ? { effort: r.effort } : {}),
            state: now?.state ?? 'stopped', ...(now?.lastActiveAt ? { lastActiveAt: now.lastActiveAt } : {}),
          }
        }),
        starting: [...underWay].filter(([key]) => key.startsWith(`${own.home}\n`)).map(([key, sid]) => ({ sid, taskId: key.slice(own.home.length + 1) })),
        modes,
      },
    }
  }

  return { start, sessions }
}
