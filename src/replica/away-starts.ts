/**
 * A task's start, made by this host's own `walnut` calls while the Mac is away (the
 * `host-local-calls` capability; local-calls.ts runs the calls; a message is away-sends.ts's). Only
 * those callers reach here: the route table answers a phone or a browser `needs_leader` on
 * these routes as before (route-table.ts `localAway`).
 *
 *   POST /v1/tasks/:id/start   (task_start, and task_create's start)
 *     only where the task would run: a task that has a session on this host continues it
 *     (a message to it while it runs); a task with none starts here only when this host's
 *     journal still holds its create (the Mac adopts such a task's session alone: apply-session.ts) and its
 *     project's default host is this host, in the project's default folder (or the folder named), from
 *     the Mac's plain-session template (host-start-core.ts planTask), built as the Mac
 *     builds a fresh Claude Code start (fresh-claude-start.ts). The daemon journals its
 *     `session` record (`run: 'task'`) for the Mac's `task-start` drain, which adopts it as
 *     the task's own session. A task the Mac made itself starts here too, when it is placed on this host and the
 *     cloud companion gives it to this machine (the experiment `hosts_start_while_away`; the daemon asks,
 *     providers/start-given-core.ts; a refusal is never kept). Anywhere else: `needs_leader` with why, except a session's start of a
 *     task this host's journal made (another host, an engine, a field only the Mac takes): that one is
 *     kept in the journal for the Mac (`start-asked`), which starts it when it is back
 *     (core/offline-merge/asked-starts.ts), and answered 202 `kept_for_mac` (keepForMac).
 *     The brake: this host already runs, or is starting, as many live sessions as its own
 *     memory allows (live-sessions.ts memoryLiveLimit, never the Mac's setting): `throttled`,
 *     retry later, nothing started. A start's session id comes from its op id, so a retry
 *     of the same call (a lost answer, this replica restarted) is the same start: the daemon
 *     starts one session per id. The session shows here at once (ask-launch.ts noteStarted).
 *     One start of a task at a time, as the Mac's pending starts: a second under another op id
 *     while one runs hears the Mac's 409 session_exists, and starts nothing.
 *     The mode, under the Mac's start-mode ceiling (start-ceiling.ts): a session starts work at most
 *     as loose as its own mode, a plugin job its daemon did not vouch for at most 'default'. A looser
 *     mode asked for is the Mac's 403 before anything else, final; none asked for is the caller's own
 *     mode under a ceiling, else the project's.
 */

import type { NextFunction, Request, RequestHandler, Response } from 'express'
import type { ReplicaWrite } from './dispatch.js'
import { needsLeaderAnswer, refusalAnswer, type PortAnswer, type TaskRow, type WriteActor, type WritePort } from './write-port.js'
import { log } from '../logging/index.js'
import { memoryLiveLimit } from '../core/sessions/live-sessions.js'
import { sessionExistsWords } from '../core/sessions/one-session-per-task.js'
import { awayStartCaller, replicaStartCaller, type StartCallerDeps } from './start-ceiling.js'
import { callerUnprovenOf } from '../lib/caller-unproven.js'
import { messageIdOfStart } from '../lib/op-call-id.js'
import { awayStartCore, type StartCoreDeps, type TaskSession } from './start-core.js'
import type { VouchedJob } from '../core/plugin-jobs/job-caller.js'

export { TASK_START_CAP, startSessionId, type TaskSession } from './start-core.js'

/** The daemon capability the first start of a task the Mac made needs (follower.start `primaryTask`). */
export const START_GIVEN_CAP = 'start-given-v1'
/** Whether this host starts such a task: its daemon can ask the companion (an older one cannot), and the user's switch is on. */
export async function startsPrimaryTasks(capabilities: readonly string[] | null, switchOn: () => Promise<boolean>): Promise<boolean> {
  return capabilities?.includes(START_GIVEN_CAP) === true && await switchOn()
}

export interface AwayStartsDeps extends Omit<StartCoreDeps<ReplicaWrite>, 'send' | 'keeps' | 'keptAlready' | 'liveLimit'> {
  port: WritePort
  actorOf(req: Request): WriteActor | null
  /** This host's live session limit, from its own memory (never 0, never unlimited). */
  liveLimit(): number
  /** Who the caller is for the start-mode ceiling: a session's mode, a vouched plugin job (start-ceiling.ts). */
  startCaller: StartCallerDeps
  /** A message delivered to a session here started a turn: it is watched again (ask-launch.ts watch). */
  continued?(sid: string): void
}

function bodyOf(req: Request): Record<string, unknown> {
  const b = req.body as unknown
  return b && typeof b === 'object' && !Array.isArray(b) ? b as Record<string, unknown> : {}
}

export function awayStarts(deps: AwayStartsDeps): RequestHandler {
  const core = awayStartCore<ReplicaWrite>({
    ...deps,
    async send(w, { sid, taskId, text, actor, job, handOff }) {
      const a = await deps.port.send(w, sid, await deps.frame(text, actor, job), messageIdOfStart(w.opId) ?? undefined, { framed: true, ...(handOff ? { handOff } : {}) })
      if (a.answered || a.status >= 300) return a
      deps.continued?.(sid)
      deps.log('info', 'replica: a message to a task on this host was delivered while the Mac is away', { taskId, sessionId: sid, opId: w.opId })
      return { answered: false, status: 200, body: { ...a.body, taskId, targetTaskId: taskId, targetSessionId: sid } }
    },
  })

  return (req: Request, res: Response, next: NextFunction): void => {
    const w = req.replicaWrite
    if (!w || req.method.toUpperCase() !== 'POST') { next(); return }
    const path = req.path.replace(/\/+$/, '')
    const startHit = /^\/v1\/tasks\/([^/]+)\/start$/.exec(path)
    if (!startHit) { next(); return }
    const actor = deps.actorOf(req)
    const answer = (a: PortAnswer) => {
      if (a.answered || res.headersSent) return
      if (a.status === 503 || a.status === 429) {
        const retry = (a.body.error as { retryAfter?: unknown } | undefined)?.retryAfter
        if (typeof retry === 'number') res.setHeader('retry-after', String(retry))
      }
      res.status(a.status).json(a.body)
    }
    if (!actor || actor.kind === 'device') { answer(needsLeaderAnswer('needs_mac', 'This needs your Mac, which is not answering right now.')); return }
    let id: string
    try { id = decodeURIComponent(startHit[1]!) } catch { id = startHit[1]! }
    const run = async (): Promise<PortAnswer> => core.start(w, {
      taskId: id, body: bodyOf(req), actor, caller: await awayStartCaller(req, actor, deps.startCaller), unproven: !!callerUnprovenOf(req),
    })
    run().then(answer, (err: unknown) => {
      deps.log('warn', 'replica: a local call failed here', { path, opId: w.opId, error: err instanceof Error ? err.message : String(err) })
      if (!res.headersSent) answer(refusalAnswer('internal', 'This host could not do it.'))
    })
  }
}

/** A task's sessions as this replica holds them (the copy, and the ones this host started that it does not list yet). */
export async function taskSessions(taskId: string): Promise<TaskSession[]> {
  const { getSessionsForTask } = await import('../core/session-tracker.js')
  return (await getSessionsForTask(taskId)).map((r) => ({ sid: r.claudeSessionId, host: r.host ?? null, startedAt: r.startedAt }))
}

/** Words delivered here as the caller's (send-frame.ts), never as a person's: a job's automation, a session's peer note. */
/**
 * A caller's words framed as the Mac frames them. A plugin job its host's daemon vouched for (`job`,
 * start-ceiling.ts vouchedActorJob, naming this actor) is its App's job, as on the Mac (send-frame.ts);
 * one only named by its headers stays an automation. `callerRow`: where the asking session's row is
 * read (the cloud companion: its copy, not its own sessions); absent, this server's sessions.
 */
export async function frameAsCaller(text: string, actor: WriteActor, task: (id: string) => Promise<TaskRow | null>, job?: VouchedJob | null, callerRow?: (sid: string) => Promise<{ taskId?: string; host?: string | null } | null>): Promise<string> {
  const { frameStartText } = await import('../core/sessions/send-frame.js')
  if (actor.kind === 'plugin-job') {
    return job && job.plugin === actor.plugin && job.job === actor.job
      ? frameStartText(text, { source: 'api-agent', job })
      : frameStartText(text, { source: `automation:plugin job ${actor.plugin}/${actor.job}` })
  }
  // A device never starts here (needs_leader first); named all the same, as the console's start names it.
  if (actor.kind !== 'session') {
    const { startRouteSource } = await import('../core/sessions/send-sent-by.js')
    return frameStartText(text, { source: startRouteSource('quick-start', { headers: {} }) })
  }
  const find = callerRow ?? (await import('../core/session-tracker.js')).getSessionByClaudeId
  const rec = await find(actor.sid).catch(() => null)
  if (!rec) return frameStartText(text, { source: 'api-agent', callerSid: actor.sid })
  const title = rec.taskId ? String((await task(rec.taskId))?.title ?? '') : ''
  return frameStartText(text, { source: 'api-agent', caller: { title, claudeSessionId: actor.sid, ...(rec.taskId ? { taskId: rec.taskId } : {}), ...(rec.host ? { host: rec.host } : {}) } })
}

/** The real dependencies on a host replica (server.ts mounts the handler before away.writes). */
export function wireAwayStarts(o: {
  away: { port: WritePort; actorOf(req: Request): WriteActor | null; task(id: string): Promise<TaskRow | null>; missing?(id: string): PortAnswer; overlay: { createPending(id: string): boolean } }
  hostKey: string | null
  started: AwayStartsDeps['started']
  continued?: AwayStartsDeps['continued']
  capabilities(): readonly string[] | null
  request(cmd: string, params: Record<string, unknown>, timeoutMs: number): Promise<Record<string, unknown>>
}): RequestHandler {
  return awayStarts({
    port: o.away.port,
    actorOf: (req) => o.away.actorOf(req),
    task: (id) => o.away.task(id),
    ...(o.away.missing ? { missing: (id: string) => o.away.missing!(id) } : {}),
    hostKey: o.hostKey,
    capabilities: o.capabilities,
    request: o.request,
    sessionsOfTask: taskSessions,
    projectMeta: async (project) => (await import('../core/task-manager.js')).getProjectMetadata(project),
    sessionExists: (task) => sessionExistsWords(task).message,
    // The overlay's creates: pending in this host's journal, or taken by the Mac and not in the copy yet.
    // Still in this host's journal: a create the Mac already took may have been refused there,
    // and a session started for it now would be refused too (it answers needs_leader instead).
    madeHere: (taskId) => o.away.overlay.createPending(taskId),
    takesPrimaryTasks: async () => startsPrimaryTasks(o.capabilities(), (await import('../core/leader/start-given.js')).givesStarts),
    // What the task allows is the companion's to say, asked by the daemon once its own checks passed.
    primaryTask: async () => null,
    // This machine's memory only: the copied config is the Mac's (its own local_live_limit).
    liveLimit: () => memoryLiveLimit(),
    freshStart: async ({ host, cwd, task, meta }) => {
      const [{ getConfig }, { freshClaudeStart }, { readProjectLaunchDefaults }] = await Promise.all([
        import('../core/config-manager.js'), import('../core/sessions/fresh-claude-start.js'), import('../core/sessions/project-launch-defaults.js'),
      ])
      return freshClaudeStart({
        config: await getConfig(), host, cwd,
        task: task as unknown as Parameters<typeof freshClaudeStart>[0]['task'],
        defaults: readProjectLaunchDefaults(meta),
      })
    },
    frame: (text, actor, job) => frameAsCaller(text, actor, (id) => o.away.task(id), job),
    startCaller: replicaStartCaller,
    started: (row) => o.started(row),
    continued: (sid) => o.continued?.(sid),
    log: (level, msg, data) => log.web[level](msg, data),
  })
}
