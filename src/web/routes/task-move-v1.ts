/**
 * Move a task to another host in one step (core/sessions/engine-switch.ts, `move`), and
 * read every host's load (core/hosts/placement.ts).
 *
 *   POST /tasks/:id/move   { host, text?, engine?, model?, carry?, team?, same_conversation?, leave?, when?, preview?, wait_ms?, user_request?, reason?, override_readiness?, check_only?, only_unstarted? }
 *                          → 200 done (same task id, its new session, what moved), 202 pending
 *                          (its turn ends first) or moving (still copying after wait_ms).
 *                          wait_ms 0: 202 switching once the move is checked and under way.
 *                          when 'now': a running turn is stopped and the new session goes on from it
 *                          (a move that already waits runs now). Default: it waits for the turn.
 *                          `preview: true`: nothing moves; what holds it, and what stops or stays behind.
 *                          `same_conversation: true`: the new session continues the old transcript itself, or the
 *                          move is refused (409 conversation_not_continued) and the task stays.
 *                          A task with no session yet: 200 placed (its start goes there; nothing runs now).
 *                          `only_unstarted: true`: refused (409 already_started) once it has a session.
 *                          A finished task moves without a turn. `team: true` moves every open task under
 *                          it with it, one after another (`team`), and names the ones it leaves (`team_left`).
 *   GET  /tasks/:id/move-check?host=&engine=   (the same answer as `check_only: true` on the move)
 *                          → what the move would meet there, asked before it: what blocks it, what the
 *                          new host lacks, what could not be read (core/transfer/move-check.ts). Changes nothing.
 *   GET  /tasks/:id/move-files?host=  { known, goes, stays, notes }: what of its files a move there would carry
 *                          and what would stay, with why. Nothing is packed or written (core/transfer/work-look.ts).
 *   POST /tasks/:id/move/cancel  { cancelled: [taskId] } those of the last team move not under way yet
 *                          (Task.team_move) do not move; one that arrived stays
 *   GET  /tasks/:id/carry-plan?host=&engine=&model=   { carries: 'whole' | 'summary' | 'part' | 'refused', why? }: how a move would take the conversation
 *   GET  /hosts/load       { hosts: [...] } each host's numbers, whether it is over a cap and why
 */
import path from 'node:path'
import { Router, type Request, type Response, type NextFunction } from 'express'
import { thisMachine } from '../../core/own-machine.js'
import { isFollower } from '../../core/server-role.js'
import type { SessionEngine, Task } from '../../core/types.js'
import { revokedWhy } from '../../core/session-channel/revoked-hosts.js'
import { log } from '../../logging/index.js'
import { endOfFailure, tellSwitchAsker, type SwitchEnd } from '../../core/sessions/switch-asker.js'
import { startRouteSource } from '../../core/sessions/send-sent-by.js'
import { callerUnprovenOf } from '../../lib/caller-unproven.js'
import { PRIVATE_NEEDS_OK, PRIVATE_WORDS, privateFirstTime } from '../../core/transfer/private-consent.js'
import { FINISHED } from '../../core/sessions/team-move.js'
import { callerSid, sendSwitchError, switchWithin } from './session-switch-route.js'

export const taskMoveV1Router = Router()

const DEFAULT_TEXT = 'Your task moved to this host. Check that its work is set up here (the move note above says where), then carry on where it stood. If it was waiting on someone, say so and stop.'

/** A conversation of hundreds of MB is read in about a second; a host slow to answer must not hold the page. */
const CARRY_PLAN_MS = 20_000


function followerRefused(_req: Request, res: Response, next: NextFunction): void {
  if (!isFollower()) { next(); return }
  res.status(501).json({ error: 'A move runs on your Mac only', code: 'not_supported_cloud' })
}
taskMoveV1Router.use('/tasks/:id/move', followerRefused)

/** wait_ms 0 answers once the target was checked and the move is under way: the check's own bound, under the menu's 30 s. */
const CHECKED_WITHIN_MS = 28_000

/** What a move of this task to `asked` would meet there (move-check.ts); changes nothing. */
async function answerCheck(req: Request, res: Response, asked: unknown, askedEngine: unknown): Promise<void> {
  if (typeof asked !== 'string' || !asked.trim()) {
    res.status(400).json({ error: `host names where the task would go (a host alias, or "local" for ${thisMachine()})`, code: 'host_required' }); return
  }
  const { getTask } = await import('../../core/task-manager.js')
  const task = await getTask(String(req.params.id)).catch(() => null)
  if (!task) { res.status(404).json({ error: 'Task not found', code: 'not_found' }); return }
  const { taskConversation } = await import('../../core/sessions/task-session-claim.js')
  const conversation = await taskConversation(task.id)
  const { normalizeHost } = await import('../../core/transfer/planner.js')
  const { resolveEngine, isKnownEngine } = await import('../../core/agents/engine-registry.js')
  const host = normalizeHost(asked.trim())
  // One with no session yet moves from where it would start now.
  const { placeNow } = await import('../../core/transfer/move-unstarted.js')
  const now = conversation ? { host: normalizeHost(conversation.host), cwd: conversation.cwd } : await placeNow(task)
  const fromHost = now.host
  if (host === fromHost) { res.status(400).json({ error: `This task ${conversation ? 'already runs' : 'starts already'} on ${host === '__local__' ? thisMachine() : host}`, code: 'same_host' }); return }
  if (host !== '__local__') {
    const { getConfig } = await import('../../core/config-manager.js')
    const hosts = (await getConfig()).hosts ?? {}
    const row = Object.hasOwn(hosts, host) ? hosts[host] as { enabled?: boolean } : undefined
    if (!row || row.enabled === false) { res.status(400).json({ error: `Unknown host: ${host}`, code: 'unknown_host' }); return }
    const revoked = revokedWhy(host, 'The task cannot move there')
    if (revoked) { res.status(403).json({ error: revoked, code: 'host_revoked' }); return }
  }
  const engine = typeof askedEngine === 'string' && isKnownEngine(askedEngine) ? askedEngine as SessionEngine : resolveEngine(conversation?.engine)
  const { checkMove } = await import('../../core/transfer/move-check.js')
  res.json({ taskId: task.id, ...(await checkMove({ host, fromHost, engine, fromEngine: resolveEngine(conversation?.engine), ...(conversation ? {} : { unstarted: true }), ...(now.cwd ? { cwd: now.cwd } : {}) })) })
}

taskMoveV1Router.use(['/tasks/:id/move-check', '/tasks/:id/carry-plan'], followerRefused)
taskMoveV1Router.get('/tasks/:id/move-check', async (req: Request, res: Response, next: NextFunction) => {
  try { await answerCheck(req, res, req.query.host, req.query.engine) } catch (err) { sendSwitchError(res, err, next) }
})

interface TeamPlan {
  /** Those with a conversation on another host, parents first. */
  move: Task[]
  /** Those with no session yet: only where they will start is set. */
  place: Task[]
  /** Those on that host already. */
  here: Task[]
  /** Those that stay as they are, each with why: said in the answer, never left out of it silently. */
  left: Array<{ taskId: string; title: string; why: string; code: string }>
}

/** What a team move does with every task under `root`. */
async function planTeam(root: Task, host: string, privateOk: ReadonlySet<string>): Promise<TeamPlan> {
  const { listTasks } = await import('../../core/task-manager.js')
  const { teamOf } = await import('../../core/sessions/team-stop.js')
  const { taskConversation } = await import('../../core/sessions/task-session-claim.js')
  const { normalizeHost } = await import('../../core/transfer/planner.js')
  const plan: TeamPlan = { move: [], place: [], here: [], left: [] }
  for (const t of teamOf(root, await listTasks({}), false, { finished: true })) {
    const stays = (why: string, code: string) => plan.left.push({ taskId: t.id, title: t.title, why, code })
    let s: Awaited<ReturnType<typeof taskConversation>>
    try { s = await taskConversation(t.id) } catch (err) {
      stays(`Whether it has a session could not be read (${err instanceof Error ? err.message : String(err)}): try it again`, 'unread'); continue
    }
    // Not started, and moved there already: its start goes there.
    if (!s && !isFinished(t) && t.start_host?.host === host && !t.start_move) { plan.here.push(t); continue }
    if (s && normalizeHost(s.host) === host) { if (!isFinished(t)) plan.here.push(t); continue }
    if (isFinished(t)) { if (s) stays('finished, so it stays where it ran; move it by its own id if you need it there', FINISHED) }
    else if (!privateOk.has(t.id) && await privateFirstTime(t, host)) stays(PRIVATE_WORDS, PRIVATE_NEEDS_OK)
    else if (s) plan.move.push(t)
    else plan.place.push(t)
  }
  return plan
}

/** The task ids a request says the user confirmed (`private_ok`). */
const confirmed = (body: Record<string, unknown>): ReadonlySet<string> => new Set(Array.isArray(body.private_ok) ? body.private_ok.filter((x): x is string => typeof x === 'string') : [])

const isFinished = (t: Task): boolean => t.phase === 'COMPLETE' || t.status === 'done'

/** The task directory's folders a move leaves behind (`leave`), as plain relative paths; null for anything else. */
function leaveOf(v: unknown): string[] | null {
  if (v === undefined) return []
  if (!Array.isArray(v)) return null
  const out = v.map((x) => (typeof x === 'string' ? path.posix.normalize(x.trim()).replace(/^\.\/|\/+$/g, '') : ''))
  return out.every((p) => p && p !== '.' && !p.startsWith('..') && !path.posix.isAbsolute(p)) ? out : null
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
    // Clicking Move did not type the default handoff. Its author is Walnut.
    const source = typed ? startRouteSource('api-v1', req) : 'task-move'
    const { getTask } = await import('../../core/task-manager.js')
    const task = await getTask(String(req.params.id)).catch(() => null)
    if (!task) { res.status(404).json({ error: 'Task not found', code: 'not_found' }); return }
    if (body.when !== undefined && body.when !== 'now' && body.when !== 'turn_end') {
      res.status(400).json({ error: 'when is "now" (stop the running turn) or "turn_end" (wait for it, the default)', code: 'bad_when' }); return
    }
    const when = body.when as 'now' | 'turn_end' | undefined
    const { taskConversation } = await import('../../core/sessions/task-session-claim.js')
    const conversation = await taskConversation(task.id)
    // Asked for where a task starts, and it started meanwhile: moving its session is not what was asked.
    if (conversation && body.only_unstarted === true) {
      res.status(409).json({ error: 'This task has started, so it was not moved: transfer it from its session', code: 'already_started' }); return
    }
    // It moves nothing, so it asks for no consent. A task with no session has nothing that stops or stays.
    if (body.preview === true) {
      const { movePreview } = await import('../../core/sessions/left-running.js')
      const { placeNow } = await import('../../core/transfer/move-unstarted.js')
      res.json({ state: 'preview', taskId: task.id, host, ...(conversation
        ? { fromHost: normalizeHost(conversation.host), ...await movePreview(conversation, host) }
        : { fromHost: (await placeNow(task)).host, running: [] }) })
      return
    }
    // Only a person confirms a private task (private-consent.ts); an agent that moves one quotes the user's words for it.
    const byAgent = !!callerSid(req) || !!callerUnprovenOf(req)
    if (byAgent && body.private_ok !== undefined) {
      res.status(403).json({ error: 'private_ok is the user\'s own word: only they confirm that a private task goes to a new host', code: 'private_ok_person_only' }); return
    }
    if (byAgent && !(typeof body.user_request === 'string' && body.user_request.trim()) && await privateFirstTime(task, host)) {
      res.status(403).json({ error: 'This task is private and never ran on that host: move it only when the user asked for it, with their words in user_request', code: PRIVATE_NEEDS_OK }); return
    }
    // A move sets where a task with no session starts and starts nothing, so words and a model have no session to go to.
    if (!conversation && (typed || body.engine || body.model)) {
      res.status(409).json({ error: 'This task has no session yet, so a move only sets where it will start: leave out text, engine and model, or start it there now with task_start and host', code: 'no_conversation' }); return
    }
    // A finished task moves as it is: Walnut's own words would make it work again (no message, no turn).
    const textFor = (t: Task): string => typed ? body.text as string : isFinished(t) ? '' : DEFAULT_TEXT
    const { resolveEngine, isKnownEngine } = await import('../../core/agents/engine-registry.js')
    const engine = typeof body.engine === 'string' && isKnownEngine(body.engine) ? body.engine as SessionEngine : resolveEngine(conversation?.engine)
    const { requestEngineSwitch } = await import('../../core/sessions/engine-switch.js')
    const { defaultCarry } = await import('../../core/sessions/engine-switch-loss.js')
    const caller = callerSid(req)
    const userWords = typeof body.user_request === 'string' ? body.user_request : undefined
    const reason = typeof body.reason === 'string' && body.reason.trim() ? body.reason : undefined
    const same = body.same_conversation === true ? { sameConversation: true } : {}
    const waitFor = Math.min(Math.max(Number(body.wait_ms ?? 25_000) || 0, 0), 180_000)
    // wait_ms 0 answers once the move is checked and under way: a refusal still answers as one.
    const leave = leaveOf(body.leave)
    if (leave === null) { res.status(400).json({ error: 'leave names folders of the task directory, relative to it, never one above it', code: 'bad_leave' }); return }
    if (leave.length && !conversation) { res.status(409).json({ error: 'leave works on a task that has a conversation: this one has not started, and its whole task directory moves', code: 'leave_unstarted' }); return }
    const override = body.override_readiness === true ? { overrideReadiness: true } : {}
    if (body.carry !== undefined && body.carry !== 'whole' && body.carry !== 'summary') {
      res.status(400).json({ error: 'carry is whole or summary', code: 'bad_carry' }); return
    }
    const carry = body.carry === 'summary' ? { brief: true } : body.carry === 'whole' ? { carry: 'whole' as const } : body.same_conversation === true ? {} : await defaultCarry()
    const ask = () => requestEngineSwitch({
      ...override, taskId: task.id, engine, host, message: textFor(task), ...carry, ...(userWords ? { userWords } : {}), ...(reason ? { reason } : {}), ...(waitFor === 0 ? { detach: true } : {}), ...(when ? { when } : {}), ...same, ...(leave.length ? { leave } : {}),
      ...(typeof body.model === 'string' && body.model ? { model: body.model } : {}),
      callerSid: caller, callerUnproven: callerUnprovenOf(req), source,
    })
    const { askUnstarted, moveUnstarted } = await import('../../core/transfer/move-unstarted.js')
    const askPlace = (id: string) => askUnstarted(id, { host, ...override, ...(caller ? { by: `caller:${caller}` } : {}) })
    const asked = (taskId: string) => ({ taskId, kind: 'move' as const, host, ...(typed ? { text: body.text as string } : {}) })
    const plan: TeamPlan = body.team === true ? await planTeam(task, host, confirmed(body)) : { move: [], place: [], here: [], left: [] }
    // Checked and recorded before anything is answered: a refusal answers as one, and a restart runs it again.
    if (!conversation) await askPlace(task.id)
    const team = [...plan.move, ...plan.place]
    const { startTeamMove, setTeamMember, stillNext } = await import('../../core/sessions/team-move.js')
    const teamId = body.team === true ? await startTeamMove(task.id, host, [
      ...team.map((t) => ({ taskId: t.id, title: t.title, state: 'next' as const })),
      ...plan.here.map((t) => ({ taskId: t.id, title: t.title, state: 'there' as const })),
      ...plan.left.map(({ why, ...m }) => ({ ...m, state: 'skipped' as const, words: why })),
    ], caller ? `caller:${caller}` : 'human') : undefined
    const work: Promise<{ state: string }> | null = !conversation ? moveUnstarted(task.id) : normalizeHost(conversation.host) === host && team.length + plan.left.length > 0 ? null : ask()
    // The team follows one at a time: each move packs and copies on the same two hosts. Each member is recorded
    // first (`inLine`), so a restart that ends this line leaves none behind: the boot runs what is recorded.
    const followers = team.length ? (async () => {
      const line: Array<{ taskId: string; switchId: string }> = []
      // The call was answered before these: what is refused is told to its asker, in one notice.
      const refused: SwitchEnd[] = []
      const refuse = async (t: Task, err: unknown) => {
        const code = (err as { code?: unknown }).code
        if (teamId) await setTeamMember(task.id, teamId, t.id, { state: 'failed', words: err instanceof Error ? err.message : String(err), ...(typeof code === 'string' ? { code } : {}) }).catch(() => {})
        log.session.warn('task move: a team member did not move', { root: task.id, taskId: t.id, error: err instanceof Error ? err.message : String(err) })
        const end = endOfFailure(err, { ...asked(t.id), ...(caller ? { by: `caller:${caller}` } : {}) })
        if (end) refused.push(end)
      }
      for (const t of plan.move) {
        if (teamId && !await stillNext(task.id, teamId, t.id)) continue
        try {
          const r = await requestEngineSwitch({
            ...override, taskId: t.id, engine: resolveEngine((await taskConversation(t.id))?.engine), host, message: textFor(t), inLine: true, ...carry, ...same,
            ...(userWords ? { userWords } : {}), ...(reason ? { reason } : {}), callerSid: caller, callerUnproven: callerUnprovenOf(req), source,
          })
          line.push({ taskId: t.id, switchId: r.switchId })
        } catch (err) { await refuse(t, err) }
      }
      // Before the copies: a start of one of these waits for its place, and no session has to end first.
      const placing: Task[] = []
      for (const t of plan.place) {
        if (teamId && !await stillNext(task.id, teamId, t.id)) continue
        try { await askPlace(t.id); placing.push(t) } catch (err) { await refuse(t, err) }
      }
      for (const t of placing) {
        // A cancel takes its record away: nothing to tell anyone.
        await moveUnstarted(t.id).catch((err: unknown) => ((err as { code?: unknown }).code === 'switch_cancelled' ? undefined : refuse(t, err)))
      }
      await tellSwitchAsker(refused)
      if (work) await work.catch(() => {})
      // A detached move (wait_ms 0) answers while it still copies: the team waits for it to end.
      const { awaitSwitch, runLine } = await import('../../core/sessions/engine-switch.js')
      await awaitSwitch(task.id).catch(() => false)
      await runLine(line, { now: when === 'now' })
    })() : null
    followers?.catch(() => {})
    const teamField = {
      ...(team.length ? { team: team.map((t) => ({ taskId: t.id, title: t.title, ...(plan.place.includes(t) ? { starts_there: true } : {}) })) } : {}),
      ...(plan.left.length ? { team_left: plan.left } : {}),
    }
    if (!work && !team.length) {
      // It is there already, and what is not has to be confirmed or stays: nothing moves.
      res.json({ state: 'there', taskId: task.id, host, ...teamField })
      return
    }
    if (!work) {
      res.status(202).json({ state: 'moving', taskId: task.id, host, ...teamField })
      return
    }
    const outcome = await switchWithin(req, res, work, waitFor === 0 ? CHECKED_WITHIN_MS : waitFor, asked(task.id))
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

/** How a move to `host` would take the conversation: { carries: 'whole' | 'summary' | 'part' | 'refused', why? } (`part`: its host is lost, so only the newest part goes; `refused`: too long, and the experiment `move_writes_summary` is off). Changes nothing. */
taskMoveV1Router.get('/tasks/:id/carry-plan', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const asked = (k: string) => (typeof req.query[k] === 'string' && (req.query[k] as string).trim() ? (req.query[k] as string).trim() : undefined)
    const to = asked('host')
    if (!to) { res.status(400).json({ error: 'host names where the task would go', code: 'host_required' }); return }
    const { getTask } = await import('../../core/task-manager.js')
    const task = await getTask(String(req.params.id)).catch(() => null)
    if (!task) { res.status(404).json({ error: 'Task not found', code: 'not_found' }); return }
    const { taskConversation } = await import('../../core/sessions/task-session-claim.js')
    const conversation = await taskConversation(task.id)
    if (!conversation) { res.status(409).json({ error: 'This task has no session yet', code: 'no_conversation' }); return }
    const { carryPlan } = await import('../../core/sessions/engine-switch.js')
    const { isKnownEngine } = await import('../../core/agents/engine-registry.js')
    const engine = asked('engine')
    const plan = carryPlan(conversation, { host: to, ...(engine && isKnownEngine(engine) ? { engine: engine as SessionEngine } : {}), ...(asked('model') ? { model: asked('model')! } : {}) })
    const late = new Promise<null>((resolve) => { setTimeout(() => resolve(null), CARRY_PLAN_MS).unref() })
    const answer = await Promise.race([plan, late])
    if (!answer) { plan.catch(() => {}); res.status(504).json({ error: 'The conversation could not be read in time', code: 'carry_plan_late' }); return }
    res.json(answer)
  } catch (err) { sendSwitchError(res, err, next) }
})

taskMoveV1Router.post('/tasks/:id/move/cancel', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { getTask } = await import('../../core/task-manager.js')
    const task = await getTask(String(req.params.id)).catch(() => null)
    if (!task) { res.status(404).json({ error: 'Task not found', code: 'not_found' }); return }
    const { cancelTeamMove } = await import('../../core/sessions/team-move.js')
    res.json({ taskId: task.id, cancelled: await cancelTeamMove(task.id, callerSid(req)) })
  } catch (err) { next(err) }
})

taskMoveV1Router.get('/hosts/load', async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const { hostLoads, placementCaps } = await import('../../core/hosts/host-loads.js')
    const { getConfig } = await import('../../core/config-manager.js')
    // The menu offers every host, the cloud box too: a connection kind never takes a host off it.
    res.json({ hosts: await hostLoads({ cloudBox: true }), caps: placementCaps(process.env, await getConfig()) })
  } catch (err) { next(err) }
})
