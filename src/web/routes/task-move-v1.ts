/**
 * Move a task to another host in one step (core/sessions/engine-switch.ts, `move`), and
 * read every host's load (core/hosts/placement.ts).
 *
 *   POST /tasks/:id/move   { host, text?, engine?, model?, team?, when?, preview?, wait_ms?, user_request?, reason?, override_readiness?, check_only? }
 *                          → 200 done (same task id, its new session, what moved), 202 pending
 *                          (its turn ends first) or moving (still copying after wait_ms).
 *                          wait_ms 0: 202 switching once the move is checked and under way.
 *                          when 'now': a running turn is stopped and the new session goes on from it
 *                          (a move that already waits runs now). Default: it waits for the turn.
 *                          `preview: true`: nothing moves; what holds it, and what stops or stays behind.
 *                          `team: true` moves every open task under it with it, one after another.
 *   GET  /tasks/:id/move-check?host=&engine=   (the same answer as `check_only: true` on the move)
 *                          → what the move would meet there, asked before it: what blocks it, what the
 *                          new host lacks, what could not be read (core/transfer/move-check.ts). Changes nothing.
 *   GET  /tasks/:id/move-files?host=  { known, goes, stays, notes }: what of its files a move there would carry
 *                          and what would stay, with why. Nothing is packed or written (core/transfer/work-look.ts).
 *   GET  /hosts/load       { hosts: [...] } each host's numbers, whether it is over a cap and why
 */
import { Router, type Request, type Response, type NextFunction } from 'express'
import { thisMachine } from '../../core/own-machine.js'
import { isFollower } from '../../core/server-role.js'
import type { SessionEngine, SessionRecord, Task } from '../../core/types.js'
import { revokedWhy } from '../../core/session-channel/revoked-hosts.js'
import { log } from '../../logging/index.js'
import { endOfFailure, tellSwitchAsker, type SwitchEnd } from '../../core/sessions/switch-asker.js'
import { startRouteSource } from '../../core/sessions/send-sent-by.js'
import { callerUnprovenOf } from '../../lib/caller-unproven.js'
import { callerSid, sendSwitchError, switchWithin } from './session-switch-route.js'

export const taskMoveV1Router = Router()

const DEFAULT_TEXT = 'Your task moved to this host. Check that its work is set up here (the move note above says where), then carry on where it stood. If it was waiting on someone, say so and stop.'



function followerRefused(_req: Request, res: Response, next: NextFunction): void {
  if (!isFollower()) { next(); return }
  res.status(501).json({ error: 'A move runs on your Mac only', code: 'not_supported_cloud' })
}
taskMoveV1Router.use('/tasks/:id/move', followerRefused)

/** wait_ms 0 answers once the target was checked and the move is under way: the check's own bound, under the menu's 30 s. */
const CHECKED_WITHIN_MS = 28_000

/** The task, where its conversation runs and on what; answers the refusal itself and returns null when there is none. */
async function movable(req: Request, res: Response): Promise<{ task: Task; conversation: SessionRecord } | null> {
  const { getTask } = await import('../../core/task-manager.js')
  const task = await getTask(String(req.params.id)).catch(() => null)
  if (!task) { res.status(404).json({ error: 'Task not found', code: 'not_found' }); return null }
  const { taskConversation } = await import('../../core/sessions/task-session-claim.js')
  const conversation = await taskConversation(task.id)
  if (!conversation) {
    res.status(409).json({ error: 'This task has no session yet: start it with task_start and host instead', code: 'no_conversation' }); return null
  }
  return { task, conversation }
}

/** What a move of this task to `asked` would meet there (move-check.ts); changes nothing. */
async function answerCheck(req: Request, res: Response, asked: unknown, askedEngine: unknown): Promise<void> {
  if (typeof asked !== 'string' || !asked.trim()) {
    res.status(400).json({ error: `host names where the task would go (a host alias, or "local" for ${thisMachine()})`, code: 'host_required' }); return
  }
  const found = await movable(req, res)
  if (!found) return
  const { normalizeHost } = await import('../../core/transfer/planner.js')
  const { resolveEngine, isKnownEngine } = await import('../../core/agents/engine-registry.js')
  const host = normalizeHost(asked.trim())
  const fromHost = normalizeHost(found.conversation.host)
  if (host === fromHost) { res.status(400).json({ error: `This task already runs on ${host === '__local__' ? thisMachine() : host}`, code: 'same_host' }); return }
  if (host !== '__local__') {
    const { getConfig } = await import('../../core/config-manager.js')
    const hosts = (await getConfig()).hosts ?? {}
    const row = Object.hasOwn(hosts, host) ? hosts[host] as { enabled?: boolean } : undefined
    if (!row || row.enabled === false) { res.status(400).json({ error: `Unknown host: ${host}`, code: 'unknown_host' }); return }
    const revoked = revokedWhy(host, 'The task cannot move there')
    if (revoked) { res.status(403).json({ error: revoked, code: 'host_revoked' }); return }
  }
  const engine = typeof askedEngine === 'string' && isKnownEngine(askedEngine) ? askedEngine as SessionEngine : resolveEngine(found.conversation.engine)
  const { checkMove } = await import('../../core/transfer/move-check.js')
  res.json({ taskId: found.task.id, ...(await checkMove({ host, fromHost, engine, fromEngine: resolveEngine(found.conversation.engine), ...(found.conversation.cwd ? { cwd: found.conversation.cwd } : {}) })) })
}

taskMoveV1Router.use('/tasks/:id/move-check', followerRefused)
taskMoveV1Router.get('/tasks/:id/move-check', async (req: Request, res: Response, next: NextFunction) => {
  try { await answerCheck(req, res, req.query.host, req.query.engine) } catch (err) { sendSwitchError(res, err, next) }
})

/** The open tasks under `root` whose session is not on `host` yet, parents first. */
async function teamToMove(root: Task, host: string): Promise<Task[]> {
  const { listTasks } = await import('../../core/task-manager.js')
  const { teamOf } = await import('../../core/sessions/team-stop.js')
  const { taskConversation } = await import('../../core/sessions/task-session-claim.js')
  const { normalizeHost } = await import('../../core/transfer/planner.js')
  const out: Task[] = []
  for (const t of teamOf(root, await listTasks({}), false)) {
    const s = await taskConversation(t.id).catch(() => null)
    if (s && normalizeHost(s.host) !== host) out.push(t)
  }
  return out
}

taskMoveV1Router.post('/tasks/:id/move', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const body = (req.body ?? {}) as Record<string, unknown>
    if (body.check_only === true) { await answerCheck(req, res, body.host, body.engine); return }
    if (typeof body.host !== 'string' || !body.host.trim()) {
      res.status(400).json({ error: `host names where the task goes (a host alias, or "local" for ${thisMachine()})`, code: 'host_required' }); return
    }
    const { normalizeHost } = await import('../../core/transfer/planner.js')
    const host = normalizeHost(body.host.trim())
    const typed = typeof body.text === 'string' && !!body.text.trim()
    const text = typed ? body.text as string : DEFAULT_TEXT
    // Clicking Move did not type the default handoff. Its author is Walnut.
    const source = typed ? startRouteSource('api-v1', req) : 'task-move'
    const found = await movable(req, res)
    if (!found) return
    const { task, conversation } = found
    const { taskConversation } = await import('../../core/sessions/task-session-claim.js')
    const { resolveEngine, isKnownEngine } = await import('../../core/agents/engine-registry.js')
    const engine = typeof body.engine === 'string' && isKnownEngine(body.engine) ? body.engine as SessionEngine : resolveEngine(conversation.engine)
    if (body.when !== undefined && body.when !== 'now' && body.when !== 'turn_end') {
      res.status(400).json({ error: 'when is "now" (stop the running turn) or "turn_end" (wait for it, the default)', code: 'bad_when' }); return
    }
    const when = body.when as 'now' | 'turn_end' | undefined
    if (body.preview === true) {
      const { movePreview } = await import('../../core/sessions/left-running.js')
      res.json({ state: 'preview', taskId: task.id, host, fromHost: normalizeHost(conversation.host), ...await movePreview(conversation, host) })
      return
    }
    const { requestEngineSwitch } = await import('../../core/sessions/engine-switch.js')
    const caller = callerSid(req)
    const userWords = typeof body.user_request === 'string' ? body.user_request : undefined
    const reason = typeof body.reason === 'string' && body.reason.trim() ? body.reason : undefined
    const waitFor = Math.min(Math.max(Number(body.wait_ms ?? 25_000) || 0, 0), 180_000)
    // wait_ms 0 answers once the move is checked and under way: a refusal still answers as one.
    const override = body.override_readiness === true ? { overrideReadiness: true } : {}
    const ask = (id: string) => requestEngineSwitch({
      ...override, taskId: id, engine, host, message: text, ...(userWords ? { userWords } : {}), ...(reason ? { reason } : {}), ...(waitFor === 0 ? { detach: true } : {}), ...(when ? { when } : {}),
      ...(typeof body.model === 'string' && body.model ? { model: body.model } : {}),
      callerSid: caller, callerUnproven: callerUnprovenOf(req), source,
    })
    const asked = (taskId: string) => ({ taskId, kind: 'move' as const, host, ...(typed ? { text } : {}) })
    const team = body.team === true ? await teamToMove(task, host) : []
    const work = normalizeHost(conversation.host) === host && team.length > 0 ? null : ask(task.id)
    // The team follows one at a time: each move packs and copies on the same two hosts. Each member is recorded
    // first (`inLine`), so a restart that ends this line leaves none behind: the boot runs what is recorded.
    const followers = team.length ? (async () => {
      const line: Array<{ taskId: string; switchId: string }> = []
      // The call was answered before these: what is refused is told to its asker, in one notice.
      const refused: SwitchEnd[] = []
      for (const t of team) {
        try {
          const r = await requestEngineSwitch({
            ...override, taskId: t.id, engine: resolveEngine((await taskConversation(t.id))?.engine), host, message: text, inLine: true,
            ...(userWords ? { userWords } : {}), ...(reason ? { reason } : {}), callerSid: caller, callerUnproven: callerUnprovenOf(req), source,
          })
          line.push({ taskId: t.id, switchId: r.switchId })
        } catch (err) {
          log.session.warn('task move: a team member did not move', { root: task.id, taskId: t.id, error: err instanceof Error ? err.message : String(err) })
          const end = endOfFailure(err, { ...asked(t.id), ...(caller ? { by: `caller:${caller}` } : {}) })
          if (end) refused.push(end)
        }
      }
      await tellSwitchAsker(refused)
      if (work) await work.catch(() => {})
      // A detached move (wait_ms 0) answers while it still copies: the team waits for it to end.
      const { awaitSwitch, runLine } = await import('../../core/sessions/engine-switch.js')
      await awaitSwitch(task.id).catch(() => false)
      await runLine(line, { now: when === 'now' })
    })() : null
    followers?.catch(() => {})
    if (!work) {
      res.status(202).json({ state: 'moving', taskId: task.id, host, team: team.map((t) => ({ taskId: t.id, title: t.title })) })
      return
    }
    const outcome = await switchWithin(req, res, work, waitFor === 0 ? CHECKED_WITHIN_MS : waitFor, asked(task.id))
    const teamField = team.length ? { team: team.map((t) => ({ taskId: t.id, title: t.title })) } : {}
    if ('late' in outcome) {
      res.status(202).json({ state: 'moving', taskId: task.id, host, ...teamField })
      return
    }
    if ('e' in outcome) { sendSwitchError(res, outcome.e, next); return }
    res.status(outcome.r.state === 'pending' ? 202 : 200).json({ ...outcome.r, ...teamField })
  } catch (err) { sendSwitchError(res, err, next) }
})

/** A task directory of many files takes a while to walk; past this the answer is that it is not known. */
const FILES_LOOK_MS = 45_000

taskMoveV1Router.get('/tasks/:id/move-files', async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (isFollower()) { res.status(501).json({ error: 'A move runs on your Mac only', code: 'not_supported_cloud' }); return }
    const host = typeof req.query.host === 'string' ? req.query.host.trim() : ''
    if (!host) { res.status(400).json({ error: 'host names where the task would go', code: 'host_required' }); return }
    const { getTask } = await import('../../core/task-manager.js')
    if (!(await getTask(String(req.params.id)).catch(() => null))) { res.status(404).json({ error: 'No such task', code: 'not_found' }); return }
    const { lookAtMoveFiles } = await import('../../core/transfer/work-look.js')
    let timer: ReturnType<typeof setTimeout> | undefined
    const slow = new Promise<null>((r) => { timer = setTimeout(() => r(null), FILES_LOOK_MS) })
    const look = await Promise.race([lookAtMoveFiles(String(req.params.id), host), slow]).finally(() => clearTimeout(timer))
    res.json(look ?? { known: false, code: 'slow', error: `Looking at the task's files took longer than ${FILES_LOOK_MS / 1000} seconds` })
  } catch (err) { sendSwitchError(res, err, next) }
})

taskMoveV1Router.get('/hosts/load', async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const { hostLoads, placementCaps } = await import('../../core/hosts/host-loads.js')
    const { getConfig } = await import('../../core/config-manager.js')
    // The menu offers every host, the cloud box too: a connection kind never takes a host off it.
    res.json({ hosts: await hostLoads({ cloudBox: true }), caps: placementCaps(process.env, await getConfig()) })
  } catch (err) { next(err) }
})
