/**
 * Move a task to another host in one step (core/sessions/engine-switch.ts, `move`), and
 * read every host's load (core/hosts/placement.ts).
 *
 *   POST /tasks/:id/move   { host, text?, engine?, model?, team?, wait_ms?, user_request?, reason? }
 *                          → 200 done (same task id, its new session, what moved), 202 pending
 *                          (its turn ends first) or moving (still copying after wait_ms).
 *                          wait_ms 0: 202 switching once the move is checked and under way.
 *                          `team: true` moves every open task under it with it, one after another.
 *   GET  /hosts/load       { hosts: [...] } each host's numbers, whether it is over a cap and why
 */
import { Router, type Request, type Response, type NextFunction } from 'express'
import { thisMachine } from '../../core/own-machine.js'
import { isFollower } from '../../core/server-role.js'
import { isServerStopping } from '../../core/server-stopping.js'
import type { SessionEngine, Task } from '../../core/types.js'
import { log } from '../../logging/index.js'
import { endOfFailure, tellSwitchAsker, type SwitchEnd } from '../../core/sessions/switch-asker.js'
import { startRouteSource } from '../../core/sessions/send-sent-by.js'
import { callerUnprovenOf } from '../../lib/caller-unproven.js'
import { callerSid, sendSwitchError, switchWithin } from './session-switch-route.js'

export const taskMoveV1Router = Router()

const DEFAULT_TEXT = 'Your task moved to this host. Check that its work is set up here (the move note above says where), then carry on where it stood. If it was waiting on someone, say so and stop.'



taskMoveV1Router.use('/tasks/:id/move', (req: Request, res: Response, next: NextFunction) => {
  if (!isFollower()) { next(); return }
  res.status(501).json({ error: 'A move runs on your Mac only', code: 'not_supported_cloud' })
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
    if (typeof body.host !== 'string' || !body.host.trim()) {
      res.status(400).json({ error: `host names where the task goes (a host alias, or "local" for ${thisMachine()})`, code: 'host_required' }); return
    }
    const { normalizeHost } = await import('../../core/transfer/planner.js')
    const host = normalizeHost(body.host.trim())
    const typed = typeof body.text === 'string' && !!body.text.trim()
    const text = typed ? body.text as string : DEFAULT_TEXT
    // Clicking Move did not type the default handoff. Its author is Walnut.
    const source = typed ? startRouteSource('api-v1', req) : 'task-move'
    const { getTask } = await import('../../core/task-manager.js')
    const task = await getTask(String(req.params.id)).catch(() => null)
    if (!task) { res.status(404).json({ error: 'Task not found', code: 'not_found' }); return }
    const { taskConversation } = await import('../../core/sessions/task-session-claim.js')
    const conversation = await taskConversation(task.id)
    if (!conversation) {
      res.status(409).json({ error: 'This task has no session yet: start it with task_start and host instead', code: 'no_conversation' }); return
    }
    const { resolveEngine, isKnownEngine } = await import('../../core/agents/engine-registry.js')
    const engine = typeof body.engine === 'string' && isKnownEngine(body.engine) ? body.engine as SessionEngine : resolveEngine(conversation.engine)
    const { requestEngineSwitch } = await import('../../core/sessions/engine-switch.js')
    const caller = callerSid(req)
    const userWords = typeof body.user_request === 'string' ? body.user_request : undefined
    const reason = typeof body.reason === 'string' && body.reason.trim() ? body.reason : undefined
    const waitFor = Math.min(Math.max(Number(body.wait_ms ?? 25_000) || 0, 0), 180_000)
    // wait_ms 0 answers once the move is checked and under way: a refusal still answers as one.
    const ask = (id: string) => requestEngineSwitch({
      taskId: id, engine, host, message: text, ...(userWords ? { userWords } : {}), ...(reason ? { reason } : {}), ...(waitFor === 0 ? { detach: true } : {}),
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
            taskId: t.id, engine: resolveEngine((await taskConversation(t.id))?.engine), host, message: text, inLine: true,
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
      const { awaitSwitch, runInLine } = await import('../../core/sessions/engine-switch.js')
      await awaitSwitch(task.id).catch(() => false)
      for (const m of line) {
        // This server stops: the boot runs the rest.
        if (isServerStopping()) return
        await runInLine(m.taskId, m.switchId)
      }
    })() : null
    followers?.catch(() => {})
    if (!work) {
      res.status(202).json({ state: 'moving', taskId: task.id, host, team: team.map((t) => ({ taskId: t.id, title: t.title })) })
      return
    }
    const outcome = await switchWithin(req, res, work, waitFor, asked(task.id))
    const teamField = team.length ? { team: team.map((t) => ({ taskId: t.id, title: t.title })) } : {}
    if ('late' in outcome) {
      res.status(202).json({ state: 'moving', taskId: task.id, host, ...teamField })
      return
    }
    if ('e' in outcome) { sendSwitchError(res, outcome.e, next); return }
    res.status(outcome.r.state === 'pending' ? 202 : 200).json({ ...outcome.r, ...teamField })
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
