/**
 * What a start of a task made while the primary is away becomes: one decision for whoever answers it.
 *
 *   a host's own server (away-starts.ts)      asks its process manager with `follower.start`, keeps
 *                                             what it cannot run in that host's journal
 *   the cloud companion for its own machine   asks its process manager with `leader.start`, keeps
 *   (core/leader/start-here.ts)               what it cannot run in the companion's journal
 *
 * The write (`StartWrite`: its op id, the command that starts, the record that keeps) and the message
 * to a session already there (`send`) are the caller's; the rules are here alone:
 *   - never looser than the caller's own mode (the ceiling, before anything of the task is read);
 *   - a task has one start at a time, and one start that runs once however often it is asked (its
 *     session id comes from its op id);
 *   - a task with a session here continues it; one whose session is elsewhere is the primary's, and so is
 *     one whose create the primary has already, unless its answerer may start those too (`primaryTask`);
 *   - it starts here only when it is to run here: the machine the start names, else its project's;
 *   - what cannot start here is kept for the primary, once, and the answer says why; where the start may
 *     have run it is never kept too (`keeps`): a task has its session here or a kept start, not both. A start
 *     of the primary's own task is never kept: the primary takes a kept start for a task made away alone;
 *   - `check` asks all of it of a task that is not made yet, and makes and starts nothing.
 */
import crypto from 'node:crypto'
import { projectOrInbox } from '../core/inbox-project.js'
import { needsLeaderAnswer, refusalAnswer, type PortAnswer, type TaskRow, type WriteActor, type WritePort } from './write-port.js'
import type { ReplicaWrite, ReplicaWriteResult } from './dispatch.js'
import type { FreshClaudeStart } from '../core/sessions/fresh-claude-start.js'
import type { EngineFallbackNote } from '../core/types.js'
import type { StartCaller } from '../core/sessions/delegated-mode.js'
import type { SessionMode } from '../core/types.js'
import type { VouchedJob } from '../core/plugin-jobs/job-caller.js'
import type { PeerHandOff } from '../core/sessions/send-rules.js'
import { defaultCwdOnHost } from '../core/sessions/launch-place.js'
import { askedStartArgs } from '../lib/asked-start-args.js'
import { handOffOf } from '../core/sessions/send-rules.js'
import { keptStartAnswer } from '../core/leader/start-kept.js'
import { capAwayStart, type NoStartHere } from './start-ceiling.js'

/** The daemon capability a task start here needs (follower.start `run: 'task'`). */
export const TASK_START_CAP = 'follower-gateway-v1'
/** Each try of a start waits this long (a CLI start), as an ask's does. */
const START_TIMEOUT_MS = 45_000
const SESSIONS_TIMEOUT_MS = 3_000
/** The start inputs a start here takes; any other needs the Mac. */
// `create_thread`: the create's thread for a start kept for the Mac (ops/tasks.ts); a start here hands no thread.
const START_KEYS = new Set(['message', 'cwd', 'cwd_chosen', 'host', 'mode', 'model', 'effort', 'engine', 'no_workspace', 'create_thread', 'with_create'])

/** What a start here waits on, in the words both a start and the start check (start-ceiling.ts) say. */
const NO_START_CAP = 'This host\'s Walnut server cannot start a task\'s session yet; it updates on your Mac\'s next connect.'
const LIVE_UNREAD = 'This host could not count its live sessions just now'
const liveLimitWords = (live: number, limit: number) => `This host already runs ${live} live sessions, its limit (${limit})`

/** The live sessions on this host now, by the daemon's own list (null: it could not be read). */
async function liveHere(deps: Pick<StartCoreDeps<never>, 'request' | 'log'>): Promise<Array<{ sid?: unknown; state?: unknown }> | null> {
  try {
    const r = await deps.request('follower.sessions', {}, SESSIONS_TIMEOUT_MS)
    if (r.ok === false) throw new Error(String(r.error ?? 'refused'))
    const list = Array.isArray(r.sessions) ? r.sessions as Array<{ sid?: unknown; state?: unknown }> : []
    return list.filter((s) => s.state === 'working' || s.state === 'idle')
  } catch (err) {
    deps.log('warn', 'replica: this host\'s live sessions could not be read for a start', { error: err instanceof Error ? err.message : String(err) })
    return null
  }
}

/** One question of the daemon that changes nothing, its refusal read as a write's. */
async function askDaemon(deps: Pick<StartCoreDeps<never>, 'request'>, cmd: string, params: Record<string, unknown>): Promise<ReplicaWriteResult> {
  let r: Record<string, unknown>
  try { r = await deps.request(cmd, params, SESSIONS_TIMEOUT_MS) } catch (err) { r = { ok: false, error: err instanceof Error ? err.message : String(err) } }
  return r.ok === false
    ? { kind: 'refused', code: typeof r.errorKind === 'string' ? r.errorKind : 'refused', message: String(r.error ?? 'this host refused').replace(/^follower\.\w+: /, ''), detail: r.detail }
    : { kind: 'applied', reply: r }
}

/** Starts under way in this process: counted against the limit until the daemon lists them. */
let starting = 0

export interface NoStartHereDeps extends Pick<StartCoreDeps<never>, 'capabilities' | 'request' | 'log' | 'hostKey'> {
  liveLimit(): number
  /** The write port, whose own create says whether one would be made (createRefusal). */
  port: Pick<WritePort, 'createRefusal'>
}

/**
 * Whether this host would, without the leader, make a task now and start its session (null: it would), for
 * a caller that asks before it makes one. The task is one asked `local` under an `idempotency_key`, the most
 * a create can ask here: the port's own create and the daemon's own checks answer for it (`follower.op` and
 * `follower.start` with `check`, which keep and start nothing), then a place by the start's own brake.
 */
export async function noStartHere(deps: NoStartHereDeps, actor: WriteActor): Promise<NoStartHere | null> {
  if (deps.capabilities()?.includes(TASK_START_CAP) !== true) return { reason: NO_START_CAP }
  if (!deps.hostKey) return { reason: 'This host does not know its own name yet, so no start can name it; your Mac tells it on its next connect.' }
  const ask = (cmd: string, params: Record<string, unknown>) => askDaemon(deps, cmd, params)
  const create = await deps.port.createRefusal({ submit: (op, args, _base, by) => ask('follower.op', { op, args, actor: by, check: true }) }, actor)
  // The leader answers since this host last heard, so the next call is its own; or the caller's writes of this minute are spent.
  const back = (code: string) => (code === 'leader_answers' || code === 'throttled' ? { passing: true as const } : {})
  if (create) return { reason: create.message, ...back(create.code) }
  const start = await ask('follower.start', { run: 'task', check: true, unmade: true, sid: crypto.randomUUID(), actor })
  if (start.kind === 'refused') {
    const full = (start.detail as { why?: unknown } | undefined)?.why === 'machine_full'
    return { reason: start.message, ...(full ? { passing: true as const } : back(start.code)) }
  }
  const live = await liveHere(deps)
  if (!live) return { reason: `${LIVE_UNREAD}. Try again in a moment.`, passing: true }
  const limit = deps.liveLimit()
  return live.length + starting >= limit ? { reason: `${liveLimitWords(live.length + starting, limit)}. Try again once one ends.`, passing: true } : null
}

/** The write a start makes: its op id, the command that starts it, and the record that keeps it. */
export type StartWrite = Pick<ReplicaWrite, 'opId' | 'call' | 'submit'>

/** One start asked for: what it says, and who asks as its machine vouches for it. */
export interface StartAsk {
  taskId: string
  body: Record<string, unknown>
  actor: WriteActor
  caller: StartCaller
  /** Its machine could not prove the session it names (lib/caller-unproven.ts). */
  unproven: boolean
  /** `check` only: the task as it would be made. */
  pending?: TaskRow
}

export interface TaskSession { sid: string; host?: string | null; startedAt?: string }

export interface StartCoreDeps<W extends StartWrite> {
  /**
   * The start's words to the task's session here (`text`, not framed): the port's send, or the companion's
   * delivery. `handOff`: the work a session hands on with them.
   */
  send(w: W, to: { sid: string; taskId: string; text: string; actor: WriteActor; job: VouchedJob | null; handOff?: PeerHandOff & { by: string } }): Promise<PortAnswer>
  /** A task as this replica shows it (copy plus overlay), or null. */
  task(id: string): Promise<TaskRow | null>
  /**
   * The answer for a start of a task `task` has not: its row source's (row-source.ts missing: a
   * copy's not found, or `needs_leader` while the cloud companion leads, which may hold it; a
   * slice's no_copy). Absent: not found.
   */
  missing?(id: string): PortAnswer
  /** The Mac's name for this host. */
  hostKey: string | null
  /** This machine in an answer, where its caller may be elsewhere (the person). Absent: `this host`. */
  machine?: string
  capabilities(): readonly string[] | null
  /** A follower link request (`follower.sessions`). */
  request(cmd: string, params: Record<string, unknown>, timeoutMs: number): Promise<Record<string, unknown>>
  /**
   * The task's sessions (the copy, and the ones this host started that the copy does not list yet).
   * Null: whether it has one here cannot be said now. Nothing is started or kept then (`notKnown`).
   */
  sessionsOfTask(taskId: string): Promise<TaskSession[] | null>
  /** The answer while the task's sessions are not known; with a sessionsOfTask that may say so. */
  notKnown?(taskId: string): PortAnswer
  /** The answer to a start with no words of a task with its session here (null: it needs the Mac, as absent). */
  startedAgain?(at: { sid: string; taskId: string; actor: WriteActor }): Promise<PortAnswer | null>
  /** A project's registry row (default_host, default_cwd, its session defaults), or null. */
  projectMeta(project: string): Promise<Record<string, unknown> | null>
  /** Whether this host's journal holds the task's create still (its first start here is the Mac's to adopt). */
  madeHere(taskId: string): boolean | Promise<boolean>
  /**
   * A task `madeHere` says no to: null when its first start may run here all the same (the primary said it
   * takes one, core/leader/primary-task.ts), else the answer. Absent: it never may.
   */
  primaryTask?(task: TaskRow): Promise<PortAnswer | null>
  /** Whether such a task may start here now, asked before anything else of it (a host: its switch and its process manager's word, away-starts.ts). Absent: where `primaryTask` is given, yes. */
  takesPrimaryTasks?(): Promise<boolean>
  /** A start of it is kept for the Mac already: said again, nothing starts here beside it. Absent: the journal's own dedupe says so. */
  keptAlready?(taskId: string): Promise<boolean>
  /** The Mac's words for a start of a task already started or starting (one-session-per-task.ts sessionExistsWords). */
  sessionExists(task: { id: string; title?: string }): string
  /**
   * This host's live session limit, from its own memory (never 0, never unlimited). Absent: whoever
   * starts it counts the machine's places itself, and its refusal is kept for the Mac (`keeps`).
   */
  liveLimit?(): number
  /**
   * Whether a refused start command certainly started nothing, so the start may be kept for the Mac.
   * Absent: its refusal is the answer. One that may have started is answered as refused, never kept.
   */
  keeps?(refused: Extract<ReplicaWriteResult, { kind: 'refused' }>): boolean
  /** The fresh start the Mac would make (null: not on Claude Code). Throws when its context cannot be built. */
  freshStart(o: { host: string; cwd: string; task: TaskRow; meta: Record<string, unknown> | null }): Promise<FreshClaudeStart | null>
  /** The first words as the caller's (send-frame.ts), never as a person's; `job`: the plugin job its host vouched for (frameAsCaller). */
  frame(text: string, actor: WriteActor, job?: VouchedJob | null): Promise<string>
  /** A session started here: its row shows at once and its turns reach the console (ask-launch.ts noteStarted). */
  started(row: { sid: string; taskId: string; cwd: string; mode: string; title: string; project: string }): void
  log(level: 'info' | 'warn', msg: string, data?: Record<string, unknown>): void
}

const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '')

/** A task whose conversation is on another machine: it goes on there, never in a second session here. */
function goesOnElsewhere(s: TaskSession): string {
  const host = str(s.host)
  return !host || host === 'local' || host === '__local__'
    ? 'This task has its session on your Mac, which is away, and a start here would be a second one. It waits for your Mac.'
    : `This task has its session on ${host}, and a start here would be a second one. Send your words to the task with task_send: they reach that session while your Mac is away. Starting it again needs your Mac.`
}

/** What becomes of a start that cannot run here: kept for the primary where it may be, else its refusal. */
type Keep = (refusal: PortAnswer) => Promise<PortAnswer>
/** Where a start runs here, and how. */
interface Place {
  host: string; cwd: string; meta: Record<string, unknown> | null; mode: SessionMode | undefined; job: VouchedJob | null
  keep: Keep; primaryTask: boolean; check: boolean
}

/**
 * A start's session id, from its op id: the same call asked again (its call id gives the same op
 * id) names the same session, which the daemon starts once (follower.start dedupes by id).
 */
export function startSessionId(opId: string, taskId: string): string {
  const h = crypto.createHash('sha256').update(`task-start\0${opId}\0${taskId}`).digest('hex')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-${(8 + (parseInt(h[16]!, 16) & 3)).toString(16)}${h.slice(17, 20)}-${h.slice(20, 32)}`
}

export interface StartCore<W extends StartWrite> {
  start(w: W, ask: StartAsk): Promise<PortAnswer>
  /** Whether a start of a task not made yet (`ask.pending`) would run here: 200 when it would, else its answer. Writes nothing. */
  check(w: W, ask: StartAsk & { pending: TaskRow }): Promise<PortAnswer>
}

export function awayStartCore<W extends StartWrite>(deps: StartCoreDeps<W>): StartCore<W> {
  const machine = deps.machine ?? 'this host'
  const here = (s: TaskSession) => !!deps.hostKey && str(s.host) === deps.hostKey
  const latest = (list: TaskSession[]) => [...list].sort((a, b) => str(b.startedAt).localeCompare(str(a.startedAt)))[0]

  /** The starts answered "it may have been started", by op id: the same one asked again hears the same, and its words never follow that session's first ones. */
  const unsure = new Map<string, PortAnswer>()
  function unsureStart(w: W, r: { code: string; message: string; detail?: unknown }, row: Omit<Parameters<StartCoreDeps<W>['started']>[0], 'sid'>): PortAnswer {
    const answer = refusalAnswer(r.code, r.message, r.detail)
    const sid = str((r.detail as { sessionId?: unknown } | null | undefined)?.sessionId)
    // Its session is the task's here from now on: a message, or another start with words, goes on in it.
    if (!sid) return answer
    deps.started({ sid, ...row })
    unsure.set(w.opId, answer)
    if (unsure.size > 200) unsure.delete(unsure.keys().next().value as string)
    return answer
  }

  /** The start of a task under way here, by task: its session id (the Mac's pending starts). */
  const holding = new Map<string, string>()

  async function start(w: W, ask: StartAsk): Promise<PortAnswer> {
    const { taskId, caller } = ask
    // The Mac's ceiling first, as its task start caps the mode before anything else (task-start.ts).
    const capped = await capAwayStart(caller, str(ask.body.mode), { unproven: ask.unproven })
    if ('refused' in capped) {
      deps.log('warn', 'replica: a task start asked for a mode looser than its caller may start', { taskId, opId: w.opId })
      return capped.refused
    }
    // The job the ceiling found vouched for is also who the start's words are from (frameAsCaller).
    const job = caller.kind === 'plugin-job' ? { plugin: caller.plugin, job: caller.job, host: caller.host } : null
    // Held before anything of the task is read, so a second start under another op id never reads the task
    // as free while this one is under way. The same op asked again goes on: the daemon starts
    // one session per id.
    const told = unsure.get(w.opId)
    if (told) return told
    const sid = startSessionId(w.opId, taskId)
    const held = holding.get(taskId)
    if (held !== undefined && held !== sid) {
      const task = await deps.task(taskId)
      return { answered: false, status: 409, body: { error: { code: 'session_exists', message: deps.sessionExists({ id: taskId, title: str(task?.title) }) }, existing_session_id: held } }
    }
    if (held === undefined) holding.set(taskId, sid)
    try {
      return await startFree(w, ask, capped.mode, job)
    } finally {
      if (held === undefined) holding.delete(taskId)
    }
  }

  async function check(w: W, ask: StartAsk & { pending: TaskRow }): Promise<PortAnswer> {
    const capped = await capAwayStart(ask.caller, str(ask.body.mode), { unproven: ask.unproven })
    if ('refused' in capped) return capped.refused
    return runHere(w, ask, { mode: capped.mode, job: null, task: ask.pending, primaryTask: false })
  }

  async function startFree(w: W, asked: StartAsk, capped: SessionMode | undefined, job: VouchedJob | null): Promise<PortAnswer> {
    const { body: b, actor, taskId } = asked
    const task = await deps.task(taskId)
    if (!task) return deps.missing ? deps.missing(taskId) : refusalAnswer('not_found', `Task ${taskId} not found`)
    const message = str(b.message)
    const sessions = await deps.sessionsOfTask(taskId)
    if (!sessions) return deps.notKnown?.(taskId) ?? refusalAnswer('internal', 'This task\'s sessions could not be read; nothing was started.')
    const own = sessions.filter(here)
    if (own.length) {
      // The task has its session here: a start with words continues it, as the Mac's does.
      const s = latest(own)!
      // This very start asked again (its answer lost, or this replica restarted): started once.
      const same = own.find((x) => x.sid === startSessionId(w.opId, taskId))
      if (same) return { answered: false, status: 200, body: { taskId, sessionId: same.sid, started: true, offline: true, duplicate: true } }
      if (!message) return await deps.startedAgain?.({ sid: s.sid, taskId, actor }) ?? needsLeaderAnswer('session_resume_needs_mac', `This task already has its session on ${machine}; starting it again with no message needs your Mac.`)
      // A session's start hands its work on as the Mac's start route does (task-v1.ts handOffThread: the
      // thread it names and hands_on, or that it asks for work unless it said thread_handed):
      // journaled with the delivery, and the Mac hands the thread on when it drains it.
      const handed = b.thread_handed === true
      const hands = actor.kind === 'session' ? handOffOf({ thread: b.thread, hands_on: b.hands_on }, !handed) : undefined
      const a = await deps.send(w, { sid: s.sid, taskId, text: message, actor, job, ...(hands && actor.kind === 'session' ? { handOff: { ...hands, by: actor.sid } } : {}) })
      // The create's own start: the primary recorded a session of it that never came here, so it starts below (one-start-core.ts).
      const neverCame = b.with_create === true && !a.answered && a.status === 404
      if (!neverCame) return a.answered || a.status >= 300 ? a : { answered: false, status: 200, body: { taskId, sessionId: s.sid, continued: true, started: true, offline: true } }
      deps.log('info', 'replica: the session the Mac recorded for this create never came to this host; started here', { taskId, recorded: s.sid, opId: w.opId })
    }
    if (sessions.length > own.length) return needsLeaderAnswer('task_runs_elsewhere', await deps.takesPrimaryTasks?.() ? goesOnElsewhere(latest(sessions)!) : 'This task\'s session runs on another machine; starting it needs your Mac.')
    // A task whose create this host's journal still holds, or one of the Mac's own that it said it takes a session of.
    const primaryTask = !(await deps.madeHere(taskId))
    if (primaryTask) {
      if (!deps.primaryTask || await deps.takesPrimaryTasks?.() === false) return needsLeaderAnswer('task_made_on_mac', 'This task was made on your Mac, or your Mac has its create already; its first start needs your Mac.')
    }
    if (await deps.keptAlready?.(taskId)) return { answered: false, status: 202, body: { ...keptStartAnswer(taskId, 'its start was kept for your Mac already'), offline: true } }
    return runHere(w, asked, { mode: capped, job, task, primaryTask })
  }

  /** A task with no session anywhere that may start here: where it is to run, and what cannot be kept for the Mac. */
  async function runHere(w: W, asked: StartAsk, o: { mode: SessionMode | undefined; job: VouchedJob | null; task: TaskRow; primaryTask: boolean }): Promise<PortAnswer> {
    const { body: b, actor, taskId } = asked
    const { mode: capped, job, task, primaryTask } = o
    const message = str(b.message)
    // `expect_reply: false` asks for nothing: no reply is what a start here gives anyway.
    const extra = Object.keys(b).filter((k) => !START_KEYS.has(k) && b[k] !== undefined && !(k === 'expect_reply' && b[k] === false))
    // From here on the task is this host's own create, and a start it cannot run here is kept for the Mac (keepForMac):
    // with the caller's unproven mark, so the Mac's start meets the same ceiling as online, and a mode
    // only when the body named one (the ceiling above passed it): an implied mode stays implied, for the Mac.
    const ask: Record<string, unknown> = { ...askedStartArgs(b), ...(asked.unproven ? { unproven: true } : {}) }
    if (ask.mode !== undefined) { if (capped) ask.mode = capped; else delete ask.mode }
    // Nothing is kept of a task that is not made yet, nor of one the Mac made (asked-starts.ts takes a start of its writer's own).
    const keep: Keep = asked.pending || primaryTask ? async (refusal) => refusal : (refusal) => keepForMac(w, actor, taskId, ask, refusal)
    const mac = keep
    if (extra.length) return mac(needsLeaderAnswer('start_needs_mac', `${extra.join(', ')} can only be used while your Mac answers; nothing was started.`, { fields: extra }))
    if (str(b.host) && str(b.host) !== deps.hostKey) return mac(needsLeaderAnswer('task_runs_elsewhere', 'Starting on another machine needs your Mac.'))
    const engine = str(b.engine)
    if (engine && engine !== 'claude' && engine !== 'claude-code') return mac(needsLeaderAnswer('engine_needs_mac', `Only a Claude Code session starts on ${machine} while your Mac is away.`))
    const project = str(task.project)
    // The Inbox ('' on an older row) has settings like any project.
    const meta = await deps.projectMeta(projectOrInbox(project))
    // The machine the start names, else the one the primary recorded for its own task (the folder it was given
    // lives there), else its project's.
    const own = primaryTask ? str((task.cwd_place as { host?: unknown } | null | undefined)?.host) : ''
    if (!deps.hostKey || (str(b.host) || own || str(meta?.default_host)) !== deps.hostKey) {
      return mac(needsLeaderAnswer('task_runs_elsewhere', `This task${own ? '' : '\'s project'} runs its sessions on another machine; starting it needs your Mac.`))
    }
    const cwd = str(b.cwd) || (own === deps.hostKey ? str(task.cwd) : '') || str(defaultCwdOnHost(meta as { default_cwd?: string; default_host?: string } | null, deps.hostKey))
    if (!cwd) return mac(needsLeaderAnswer('no_folder', `This task's project names no folder on ${machine}; starting it needs your Mac.`))
    const no = primaryTask ? await deps.primaryTask?.(task) : null
    if (no) return no
    if (deps.capabilities()?.includes(TASK_START_CAP) !== true) return mac(needsLeaderAnswer('daemon_needs_upgrade', NO_START_CAP))
    // The brake: no more live sessions here, counting the starts under way, than this host's
    // memory allows. Counted and taken with no await between, so two starts never share a slot.
    const at: Place = { host: deps.hostKey, cwd, meta, mode: capped, job, keep, primaryTask, check: !!asked.pending }
    if (!deps.liveLimit) return startHere(w, actor, b, task, taskId, message, at)
    const limit = deps.liveLimit()
    const list = await liveHere(deps)
    if (!list) return refusalAnswer('throttled', `${LIVE_UNREAD}; nothing was started. Try again in a moment.`, { why: 'live_count_unread' }, 5_000)
    // This very start already runs (a retry right after this replica restarted, before it lists
    // the session again): done, never held by the brake it already passed.
    const sid = startSessionId(w.opId, taskId)
    if (list.some((x) => x.sid === sid)) return { answered: false, status: 200, body: { taskId, sessionId: sid, started: true, offline: true, duplicate: true } }
    const live = list.length
    if (live + starting >= limit) {
      // Full, and the Mac may have started this very task here just before it went away: that takes no place.
      // An older daemon only says `checked`, and the brake answers as before.
      const title = str(task.title) || taskId
      const ran = await askDaemon(deps, 'follower.start', { run: 'task', check: true, started: true, sid, taskId, title, opId: w.opId, actor })
      if (ran.kind === 'refused' && ran.code === 'start_unconfirmed') return unsureStart(w, ran, { taskId, cwd, mode: capped ?? 'default', title, project })
      if (ran.kind === 'applied' && ran.reply.checked !== true && typeof ran.reply.sid === 'string') {
        deps.started({ sid: ran.reply.sid, taskId, cwd, mode: capped ?? 'default', title, project })
        return { answered: false, status: 200, body: { taskId, sessionId: ran.reply.sid, started: true, offline: true, duplicate: true } }
      }
      deps.log('warn', 'replica: a task start was held, this host runs its live session limit', { taskId, live, starting, limit })
      return refusalAnswer('throttled', `${liveLimitWords(live + starting, limit)}; nothing was started. Try again once one ends.`, { why: 'live_limit' }, 60_000)
    }
    starting++
    try {
      return await startHere(w, actor, b, task, taskId, message, at)
    } finally {
      starting--
    }
  }

  /**
   * A session's start of a task this host's journal made, which this host cannot run (`refusal`): kept in
   * the journal for the Mac (`follower.op` task_start, kind `start-asked`), which starts it when it is
   * back (core/offline-merge/asked-starts.ts), answered 202 `kept_for_mac`. Anyone else's start, and one
   * the daemon does not keep (an older daemon or Mac: needs_leader), keeps the refusal as before.
   * `ask`: the start's arguments (lib/asked-start-args.ts) with the capped mode and `unproven` (startFree).
   */
  async function keepForMac(w: W, actor: WriteActor, taskId: string, ask: Record<string, unknown>, refusal: PortAnswer): Promise<PortAnswer> {
    if (actor.kind !== 'session' || refusal.answered) return refusal
    const why = str((refusal.body.error as { message?: unknown } | undefined)?.message).replace(/\.$/, '')
    const r = await w.submit('task_start', { id: taskId, ...ask }, undefined, actor)
    if (r.kind === 'answered') return { answered: true }
    if (r.kind === 'refused') {
      deps.log('info', 'replica: a start this host cannot run was not kept for the Mac', { taskId, opId: w.opId, code: r.code })
      return refusal
    }
    deps.log('info', 'replica: a start this host cannot run is kept for the Mac', { taskId, opId: w.opId, why })
    return { answered: false, status: 202, body: { ...keptStartAnswer(taskId, why || 'your Mac is away'), offline: true } }
  }

  async function startHere(w: W, actor: WriteActor, b: Record<string, unknown>, task: TaskRow, taskId: string, message: string, at: Place): Promise<PortAnswer> {
    const { host, cwd, meta } = at
    let fresh: FreshClaudeStart | null
    try {
      fresh = await deps.freshStart({ host, cwd, task, meta })
    } catch (err) {
      deps.log('warn', 'replica: a task start could not build its session context', { taskId, error: err instanceof Error ? err.message : String(err) })
      return at.keep(needsLeaderAnswer('context_needs_mac', `${machine.charAt(0).toUpperCase()}${machine.slice(1)} could not build the task's session context; starting it needs your Mac.`))
    }
    if (!fresh) return at.keep(needsLeaderAnswer('engine_needs_mac', 'This task\'s project runs another engine; starting it needs your Mac.'))
    const first = message || str(task.description) || str(task.title)
    // The ceiling's mode (the one asked for, or the caller's own under a ceiling) is named; else the project's.
    const mode = at.mode ?? fresh.mode
    const model = str(b.model) && str(b.model) !== 'default' ? str(b.model) : fresh.model
    const effort = str(b.effort) || fresh.effort
    const sid = startSessionId(w.opId, taskId)
    const { START_TASK_TOKEN } = await import('../providers/trigger-clock-core.js')
    const r = await w.call('follower.start', {
      run: 'task', sid, taskId, title: str(task.title) || taskId, cwd, mode, modeNamed: at.mode !== undefined || fresh.modeNamed,
      ...(model ? { model } : {}), ...(effort ? { effort } : {}),
      // The first words framed with their source (deps.frame: a job's App or automation, a session's peer note).
      ...(fresh.insteadOf ? { insteadOf: fresh.insteadOf } : {}),
      context: fresh.context, taskToken: START_TASK_TOKEN, firstMessage: await deps.frame(first, actor, at.job),
      host, actor, ...(at.primaryTask ? { primaryTask: true } : {}), ...(at.check ? { check: true } : {}),
      // It names its machine or folder, so the primary would start it there too, whatever its load (start-placement.ts).
      ...(str(b.host) || str(b.cwd) ? { placed: true } : {}),
    }, { timeoutMs: START_TIMEOUT_MS })
    if (r.kind === 'answered') return { answered: true }
    if (at.check) return r.kind === 'refused' ? refusalAnswer(r.code, r.message, r.detail, r.retryAfterMs) : { answered: false, status: 200, body: { checked: true } }
    if (r.kind === 'refused') {
      deps.log('warn', 'replica: a task start was refused by the host', { taskId, sessionId: sid, code: r.code, error: r.message })
      if (r.code === 'start_unconfirmed') return unsureStart(w, r, { taskId, cwd, mode, title: str(task.title) || taskId, project: str(task.project) })
      const refusal = refusalAnswer(r.code, r.message, r.detail, r.retryAfterMs)
      return deps.keeps?.(r) ? at.keep(refusal) : refusal
    }
    const startedSid = typeof r.reply.sid === 'string' ? r.reply.sid : sid
    deps.started({ sid: startedSid, taskId, cwd, mode, title: str(task.title) || taskId, project: str(task.project) })
    deps.log('info', 'replica: a task\'s session started on this host while the Mac is away', { taskId, sessionId: startedSid, opId: w.opId })
    // As a start on the fallback engine says it online (ops/task-execution.ts fallbackNote).
    const fallback: EngineFallbackNote | null = fresh.insteadOf ? { from: fresh.insteadOf, to: 'claude', why: 'mac_away', host, at: new Date().toISOString() } : null
    return { answered: false, status: 200, body: { taskId, sessionId: startedSid, started: true, offline: true, ...(fallback ? { fallback } : {}) } }
  }

  return { start, check }
}
