/**
 * Switch a task's engine inside the task (core/sessions/engine-switch.ts), and
 * list the sessions a task held over its life, oldest first.
 *
 *   GET    /tasks/:id/sessions         { taskId, activeSessionId, sessions: [...] } every session
 *                                      of the task in order (the active one last, `active: true`)
 *   POST   /tasks/:id/switch-engine    { engine, text, model?, effort?, permission_mode? }
 *                                      → 200 done (the new session), 202 pending (the running turn
 *                                      ends first) or switching (still starting after wait_ms);
 *                                      409 engine_not_on_host when the task's host cannot run it
 *                                      (a switch never moves the work to another host)
 *   DELETE /tasks/:id/switch-engine    cancel a switch that has not stopped the old session yet, and the picks
 *                                      waiting behind it; `deliver: true` sends its message to the current session
 *                                      instead. `only`: the id of the one switch or waiting pick it means.
 *                                      `to_box`: a page with the message box open takes back what waited for the
 *                                      switch (`back`); without it that goes to the session that stays
 */
import { Router, type Request, type Response, type NextFunction } from 'express'
import { isKnownEngine } from '../../core/agents/engine-registry.js'
import { isFollower } from '../../core/server-role.js'
import type { SessionEffort, SessionEngine, SessionMode, SessionRecord, SwitchResume, Task } from '../../core/types.js'
import { missingIsNull } from '../../lib/id-ref.js'
import { endForGoneClient } from '../client-gone.js'
import { neverGotMessage } from '../../core/sessions/turn-evidence.js'
import { startRouteSource } from '../../core/sessions/send-sent-by.js'
import { callerUnprovenOf } from '../../lib/caller-unproven.js'
import { NEEDS_MAIN_COMPUTER, callerSid, sendSwitchError, switchWithin } from './session-switch-route.js'

export const engineSwitchV1Router = Router()



/** What of the conversation went along into `r`, null when its record does not say (an older Walnut's). */
function carriedInto(s: NonNullable<SessionRecord['engineSwitch']>): 'whole' | 'summary' | 'part' | null {
  if (s.partial || s.trimmedTurns > 0) return 'part'
  if (s.carriedAs === 'brief') return s.newestOnly ? 'part' : 'summary'
  return s.carriedAs ? 'whole' : null
}

const resumeRow = (x: SwitchResume, idNow: (id: string) => string) => ({
  session_id: idNow(x.fromSessionId), engine: x.fromEngine ?? 'claude', at: x.at, carried_turns: x.carriedTurns, from_turns: x.fromTurns ?? null,
})

/** One row of GET /tasks/:id/sessions. `message_count` counts starts of its process, not messages: never shown. */
export function sessionHistoryRow(r: SessionRecord, activeId: string | undefined, idNow: (id: string) => string = (id) => id) {
  return {
    session_id: r.claudeSessionId,
    engine: r.engine ?? 'claude',
    model: r.cliModel || r.model || r.acpModel || null,
    // The name an ACP engine lists that model by, as the picker shows it.
    ...(r.acpModelName && !r.cliModel && (!r.model || r.model === r.acpModel) ? { model_name: r.acpModelName } : {}),
    host: r.host || null,
    cwd: r.cwd ?? null,
    started_at: r.startedAt ?? null,
    last_active_at: r.lastActiveAt ?? null,
    message_count: r.messageCount ?? 0,
    process_status: r.process_status,
    active: r.claudeSessionId === activeId,
    ...(r.supersededBy ? { superseded_by: idNow(r.supersededBy) } : {}),
    ...(neverGotMessage(r) ? { no_turns: true } : {}),
    ...(r.engineSwitch ? {
      switched_from: {
        session_id: idNow(r.engineSwitch.fromSessionId), engine: r.engineSwitch.fromEngine ?? 'claude',
        model: r.engineSwitch.fromModel ?? null, at: r.engineSwitch.at,
        carried_turns: r.engineSwitch.carriedTurns, trimmed_turns: r.engineSwitch.trimmedTurns,
        carried: carriedInto(r.engineSwitch), from_turns: r.engineSwitch.fromTurns ?? null,
        compacted: r.engineSwitch.compacted === true, transcript_path: r.engineSwitch.transcriptPath ?? null,
      },
    } : {}),
    ...(r.resumedBySwitch ? {
      resumed: resumeRow(r.resumedBySwitch, idNow),
      // Every resume, oldest first: where in its conversation each stretch on another engine stands.
      resumes: [...(r.resumedBySwitch.earlier ?? []), r.resumedBySwitch].map((x) => resumeRow(x, idNow)),
    } : {}),
  }
}

/**
 * The answer of GET /tasks/:id/sessions for a task row: the route's, and a host replica's for a
 * task its journal made while the Mac is away (replica/away-reads.ts), whose sessions run there.
 */
export async function taskSessionsAnswer(
  task: Pick<Task, 'id' | 'session_id' | 'legacy_session_ids' | 'engine_switch'>,
  /** The task's sessions, when they are not in this server's own store (the companion's copy of the primary's). */
  sessionsOf?: (taskId: string) => Promise<SessionRecord[]>,
): Promise<Record<string, unknown>> {
  const { getSessionsForTask: own, getAcpIdentityReplacementTarget } = await import('../../core/session-tracker.js')
  const getSessionsForTask = sessionsOf ?? own
  const { taskConversation } = await import('../../core/sessions/task-session-claim.js')
  const all = await getSessionsForTask(task.id)
  // A session an engine gave another id (an ACP thread started anew) is one session, under its newest id: the row
  // of the old id is left out, and what names it (the switch that left it) names the session it goes on in.
  const replaced = new Map(all.flatMap((r) => { const to = getAcpIdentityReplacementTarget(r); return to ? [[r.claudeSessionId, to] as const] : [] }))
  const idNow = (id: string): string => { let at = id; for (let hops = 0; replaced.has(at) && hops < replaced.size; hops++) at = replaced.get(at)!; return at }
  const rows = all
    .filter((r) => !replaced.has(r.claudeSessionId))
    .sort((a, b) => (a.startedAt ?? '').localeCompare(b.startedAt ?? ''))
  // A task started while the primary is away: its row names no session until the primary took it.
  const active = (await taskConversation(task.id))?.claudeSessionId ?? task.session_id ?? (sessionsOf ? rows.filter((r) => !r.archived).at(-1)?.claudeSessionId : undefined)
  return {
    taskId: task.id,
    activeSessionId: active ?? null,
    sessions: rows.map((r) => sessionHistoryRow(r, active, idNow)),
    // Sessions an older Walnut split off the task (history only, not linked).
    legacySessionIds: task.legacy_session_ids ?? [],
    ...(task.engine_switch ? { engineSwitch: { ...task.engine_switch, message: undefined, held_rows: undefined } } : {}),
  }
}

engineSwitchV1Router.get('/tasks/:id/sessions', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { getTask } = await import('../../core/task-manager.js')
    const task = await getTask(String(req.params.id)).catch(missingIsNull)
    if (!task) { res.status(404).json({ error: 'Task not found', code: 'not_found' }); return }
    const { fromOwnMachine } = await import('../../replica/companion-own-reads.js')
    if (await fromOwnMachine(req)) {
      // Every session of it the primary has, archived and long stopped ones too: a history with rows left out reads as whole.
      res.json(await taskSessionsAnswer(task, (await import('../../core/companion-sessions.js')).companionTaskSessionRows))
      return
    }
    res.json(await taskSessionsAnswer(task))
  } catch (err) { next(err) }
})

engineSwitchV1Router.use('/tasks/:id/switch-engine', (req: Request, res: Response, next: NextFunction) => {
  if (!isFollower()) { next(); return }
  res.status(501).json({ error: NEEDS_MAIN_COMPUTER, code: 'not_supported_cloud' })
})

engineSwitchV1Router.post('/tasks/:id/switch-engine', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const body = (req.body ?? {}) as Record<string, unknown>
    if (typeof body.engine !== 'string' || !isKnownEngine(body.engine)) {
      res.status(400).json({ error: 'engine must be one of the engines Walnut offers', code: 'bad_engine' }); return
    }
    const text = typeof body.text === 'string' ? body.text : typeof body.message === 'string' ? body.message : ''
    if (body.when !== undefined && body.when !== 'now' && body.when !== 'turn_end') {
      res.status(400).json({ error: 'when is "now" or "turn_end"', code: 'bad_when' }); return
    }
    const [{ requestEngineSwitch }, { defaultCarry }] = await Promise.all([import('../../core/sessions/engine-switch.js'), import('../../core/sessions/engine-switch-loss.js')])
    const waitFor = Math.min(Math.max(Number(body.wait_ms ?? 25_000) || 0, 0), 180_000)
    const carry = await defaultCarry()
    // An empty text (the picker closed on another engine): the new session starts with the carried context alone.
    const work = requestEngineSwitch({
      taskId: String(req.params.id), engine: body.engine as SessionEngine, message: text, ...carry,
      ...(body.when === 'now' || body.when === 'turn_end' ? { when: body.when } : {}),
      ...(body.detach === true ? { detach: true } : {}),
      ...(typeof body.model === 'string' && body.model ? { model: body.model } : {}),
      ...(typeof body.effort === 'string' ? { effort: body.effort as SessionEffort } : {}),
      ...(typeof body.permission_mode === 'string' ? { permissionMode: body.permission_mode as SessionMode } : {}),
      ...(typeof body.reason === 'string' && body.reason.trim() ? { reason: body.reason } : {}),
      callerSid: callerSid(req), callerUnproven: callerUnprovenOf(req), source: startRouteSource('api-v1', req),
    })
    const outcome = await switchWithin(req, res, work, waitFor, {
      taskId: String(req.params.id), kind: 'switch', engine: body.engine, ...(text.trim() ? { text } : {}),
    })
    if ('late' in outcome) {
      res.status(202).json({ state: 'switching', taskId: String(req.params.id) })
      return
    }
    if ('e' in outcome) { sendSwitchError(res, outcome.e, next); return }
    res.status(outcome.r.state === 'pending' ? 202 : 200).json(outcome.r)
  } catch (err) { sendSwitchError(res, err, next) }
})

engineSwitchV1Router.delete('/tasks/:id/switch-engine', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const body = (req.body ?? {}) as Record<string, unknown>
    const { cancelPendingSwitch, sendInstead } = await import('../../core/sessions/engine-switch.js')
    const deliver = body.deliver === true || req.query.deliver === '1'
    const only = typeof req.query.only === 'string' && req.query.only ? req.query.only : undefined
    const asker = req.query.to_box === '1' ? await (await import('./session-extras-v1.js')).rowCallerOf(req) : undefined
    // Only a person's page has a message box (or a browser under test): what a session or a script would be handed is lost.
    const { automatedRowCaller, callerIsPerson } = await import('../../core/sessions/person-row-guard.js')
    const toBox = asker && (callerIsPerson(asker) || await automatedRowCaller('api')) ? asker : undefined
    const out = await cancelPendingSwitch(String(req.params.id), { deliver, callerSid: callerSid(req), ...(only ? { only } : {}), ...(toBox ? { toBox } : {}) })
    // The page went away before it had them: they go to the session, as with no box open.
    if (out.back && res.destroyed) { await sendInstead(String(req.params.id), out.back); endForGoneClient(res); return }
    res.json(out)
  } catch (err) { sendSwitchError(res, err, next) }
})
