/**
 * Private tasks: a task kept local in a project that syncs to an outside service
 * (src/core/private-tasks/). The web task menu, the phone and the ops use the same routes.
 *
 *   POST /api/v1/tasks/:id/make-local      { outside?: 'keep'|'archive'|'neutralize' }
 *        A synced task stops syncing and stays in its project with all of its content; its outside
 *        copy is kept, archived (completed there) or neutralized (title and text replaced, then
 *        completed). A local task in a project that syncs is marked Local by choice.
 *   POST /api/v1/tasks/:id/sync-to-project { user_words? }
 *        A local task gets its project's outside source and is sent there. Sending a task out is
 *        the user's decision: only a session of the task itself may, with user_words quoting one
 *        message of his that Walnut's record holds (private-tasks/release-consent.ts).
 *        { ask: true, with?: [ids] } from a session sends nothing: one letter asks the user about
 *        the task and those in `with`, and their press sends them (private-tasks/ask-to-send.ts).
 *   POST /api/v1/tasks/:id/outside-only    {}
 *        A task the model kept from outside services says, by its own session alone, that it holds nothing
 *        private: other tasks may read it (private-tasks/agents-kept.ts) while its title and description are as
 *        they are now; it still syncs nowhere. Any other hold needs his own words. -> { task, outside_only }
 *   POST /api/v1/private-tasks/follows-parent [{ id, at }]
 *        Marks holds that only followed their parent's choice: whether other tasks may read each follows its parent's
 *        hold. Each must be its listed hold (`at`), `chosen` with no `asked`, not made of his words, under a parent
 *        whose hold is the model's finding; one that is not writes none (409 with each refused and why). Only the
 *        session of a task Walnut knows; logged with who and which. For one batch of older holds: removed after it.
 *        -> { written }
 *   POST /api/v1/tasks/:id/outside-copy    { action: 'archive'|'neutralize' }
 *        Change the outside copy a task turned local left behind.
 *   POST /api/v1/projects/:name/make-local { outside?: 'archive'|'keep', limit? }
 *        A project stops syncing, a batch at a time: each synced task is made local as above (its
 *        outside copy archived by default), and once none syncs the project itself turns Local.
 *        -> { done, processed, failed, remaining }
 *   POST /api/v1/private-tasks/test        { text, words?, provider?, ai?, ai_rule? }
 *        -> { match, invalid, ai?: { pass, reason } | { error } }
 *        Which hard rule (the given list, else the provider's) a text matches, and with `ai`
 *        whether it passes the AI rule (the given one, else the provider's) (Settings).
 *   GET  /api/v1/private-tasks/providers   -> { providers: [{ id, name, check, check_set,
 *        check_default, words, ai, ai_rule, ai_rule_default, icon_url? }] }
 *        Every loaded task provider and its rules (provider-rules.ts), defaults filled in.
 *
 * Writes answer 501 on a replica (the companion or a host): the primary owns task sources.
 */
import { withoutCredentials } from '../../core/credential-text.js'
import { Router, type Request, type Response } from 'express'
import { isFollower } from '../../core/server-role.js'
import { log } from '../../logging/index.js'
import { body, header, param, resolveTask, RouteError } from './board-v1.js'
import { callerSidOrOutside } from './changed-by.js'
import { sendV1Error as sendError } from './v1-control-relay.js'
import { sendOwnAnswer } from '../middleware/coded-refusal-answer.js'
import { clause } from '../../utils/format.js'
import type { Task } from '../../core/types.js'

export const privateTasksV1Router = Router()

const OUTSIDE = new Set(['keep', 'archive', 'neutralize'])
function route(fn: (req: Request, res: Response) => Promise<void>) {
  return (req: Request, res: Response) => {
    fn(req, res).catch((err: unknown) => {
      if (err instanceof RouteError) return sendError(res, err.status, err.code, err.message, err.extra)
      if (sendOwnAnswer(req, res, err)) return
      sendError(res, 500, 'internal', err instanceof Error ? err.message : String(err))
    })
  }
}

function refuseOnReplica(): void {
  if (isFollower()) throw new RouteError(501, 'not_supported_cloud', 'Task sources are changed on the primary box')
}

async function viewOf(taskId: string) {
  const { getTask } = await import('../../core/task-manager.js')
  const { projectTask } = await import('../../core/task-projection.js')
  return projectTask(await getTask(taskId))
}

privateTasksV1Router.post('/tasks/:id/make-local', route(async (req, res) => {
  refuseOnReplica()
  const task = await resolveTask(param(req.params.id))
  const b = body(req)
  const outside = b.outside === undefined ? 'keep' : b.outside
  if (typeof outside !== 'string' || !OUTSIDE.has(outside)) throw new RouteError(400, 'bad_request', 'outside must be keep, archive or neutralize')
  const { makeTaskLocal } = await import('../../core/task-manager.js')
  const { serviceName, settleHoldLetter } = await import('../../core/private-tasks/sync-gate.js')
  const sid = header(req, 'x-walnut-caller-sid')
  await settleHoldLetter(task.sync_hold, { how: 'made_local' }, task.id)
  const made = await makeTaskLocal(task.id, {
    state: 'chosen', by: 'user', at: new Date().toISOString(),
    reason: sid ? 'An agent made it local' : 'You made it local',
  }, outside as 'keep' | 'archive' | 'neutralize')
  const service = made.from ? await serviceName(made.from) : task.sync_hold && task.sync_hold.target !== 'local' ? await serviceName(task.sync_hold.target) : undefined
  log.web.info('private tasks: made local', { taskId: task.id, from: made.from, outside, bySession: !!sid })
  res.json({
    task: await viewOf(task.id),
    unlinked: made.unlinked,
    ...(made.from ? { from: made.from } : {}),
    ...(service ? { service } : {}),
    children: made.children,
    outside: made.outside,
    outcome: !made.unlinked
      ? 'The task was local already; it is now marked Local by choice.'
      : `The task no longer syncs to ${service}. ${made.outside.action === 'keep'
        ? `Its copy in ${service} is kept as it was and is no longer updated.`
        : made.outside.done
          ? `Its copy in ${service} was ${made.outside.action === 'archive' ? 'archived' : 'neutralized and archived'}.`
          : `Its copy in ${service} was not changed: ${clause(made.outside.error)}.`}`,
  })
}))

privateTasksV1Router.post('/tasks/:id/sync-to-project', route(async (req, res) => {
  refuseOnReplica()
  const task = await resolveTask(param(req.params.id))
  // Undefined is the person; a script or a call that names no session is no person (changed-by.ts).
  const sid = callerSidOrOutside(req)
  if (body(req).ask === true) {
    const asker = header(req, 'x-walnut-caller-sid')
    if (!asker) throw new RouteError(400, 'bad_request', 'ask is for a session: the person sends a task from its menu')
    const more = body(req).with
    if (more !== undefined && (!Array.isArray(more) || more.some((id) => typeof id !== 'string'))) throw new RouteError(400, 'bad_request', 'with is a list of task ids')
    const { askToSend } = await import('../../core/private-tasks/ask-to-send.js')
    const asked = await askToSend([task.id, ...((more as string[] | undefined) ?? [])], asker)
    if (!asked.ok) throw new RouteError(asked.code === 'bad_request' ? 400 : 409, asked.code, asked.refusal)
    const { ok: _ok, service, ...rest } = asked
    res.json({ released: false, service, asked: rest })
    return
  }
  const { releaseConsent } = await import('../../core/private-tasks/release-consent.js')
  const consent = await releaseConsent(task, sid, body(req).user_words)
  if (!consent.ok) {
    log.web.warn('private tasks: a release was refused', { taskId: task.id, callerSid: sid })
    throw new RouteError(403, 'user_decision', consent.refusal)
  }
  const { releaseSyncHold } = await import('../../core/task-manager.js')
  const { serviceName, settleHoldLetter } = await import('../../core/private-tasks/sync-gate.js')
  // A session's yes is for the mark it read: one set meanwhile (Local pressed again) stands.
  const out = await releaseSyncHold(task.id, sid ? (t) => t.sync_hold?.at === task.sync_hold?.at : undefined, 'user')
  if (!out.released) {
    const msg = out.reason === 'already_synced' ? 'The task already syncs to its project\'s service.'
      : out.reason === 'project_local' ? 'Its project does not sync to an outside service.'
      : out.reason === 'project_conflict' ? 'Its project is reserved for another service.'
      : out.reason === 'content_rejected' ? `Nothing was sent: ${(out.detail ?? 'its text breaks the service\'s rule').replace(/\.$/, '')}. Edit it, then choose Sync again.`
      : out.reason === 'target_changed' ? `Its project now syncs to ${await serviceName(out.task?.sync_hold?.target ?? '')}, so nothing was sent. Choose Sync again to send it there.`
      : `The task was not sent (${out.reason}).`
    throw new RouteError(409, out.reason ?? 'not_released', msg)
  }
  // Its letter is settled only once it went out: a refused release leaves the user's decision open.
  await settleHoldLetter(task.sync_hold, { how: sid ? 'agent_sent' : 'user_sent' }, task.id)
  log.web.info('private tasks: sent to its project\'s service', { taskId: task.id, source: out.task?.source, bySession: !!sid, ...(consent.saidAt ? { saidAt: consent.saidAt, saidIn: consent.where } : {}) })
  res.json({
    task: await viewOf(task.id),
    released: true,
    service: await serviceName(out.task!.source),
    ...(out.syncResult && !out.syncResult.success ? { sync_error: out.syncResult.error } : {}),
  })
}))

/** The line of a hold's reason that says its task said it holds nothing private, put after the reason it had. */
const SAID_NOTHING_PRIVATE = ' Its own session said'

privateTasksV1Router.post('/tasks/:id/outside-only', route(async (req, res) => {
  refuseOnReplica()
  const task = await resolveTask(param(req.params.id))
  const sid = callerSidOrOutside(req)
  const { callerTaskOf } = await import('../../core/sessions/user-spoke.js')
  if (sid === undefined || await callerTaskOf(sid) !== task.id) {
    throw new RouteError(403, 'own_session_only', `Only a session of the task itself (${task.id}) may say it holds nothing private.`)
  }
  const { judgedTextHash, modelFoundPrivate } = await import('../../core/private-tasks/agents-kept.js')
  const hold = task.sync_hold
  if (!hold || !modelFoundPrivate(hold) || hold.from_parent || hold.follows_parent) {
    throw new RouteError(409, 'user_decision', 'Only a task the model kept from outside services may say this itself. Any other private mark is lifted only with the user\'s own words: ask the user.')
  }
  const said = { at: new Date().toISOString(), sid, hash: judgedTextHash(task) }
  const base = (hold.reason ?? '').split(SAID_NOTHING_PRIVATE)[0]!
  const { setTaskSyncHold } = await import('../../core/task-manager.js')
  // Its state, its time and its outside services stay: only what other tasks may read changes, and the reason he reads says who said it, when.
  const written = await setTaskSyncHold(task.id, (t) => ({ ...t.sync_hold!, outside_only: said, reason: `${base}${SAID_NOTHING_PRIVATE} at ${said.at.slice(0, 16).replace('T', ' ')} UTC that it holds nothing private: other tasks may read it.` }),
    (t) => t.sync_hold?.at === hold.at && modelFoundPrivate(t.sync_hold))
  if (!written) throw new RouteError(409, 'hold_changed', 'Its private mark changed meanwhile: read the task again.')
  log.web.info('private tasks: a task said it holds nothing private', { taskId: task.id, callerSid: sid, hash: said.hash })
  res.json({ task: task.id, outside_only: said })
}))

privateTasksV1Router.post('/private-tasks/follows-parent', route(async (req, res) => {
  refuseOnReplica()
  const sid = callerSidOrOutside(req)
  const { callerTaskOf } = await import('../../core/sessions/user-spoke.js')
  const caller = header(req, 'x-walnut-caller-sid') && sid !== undefined ? await callerTaskOf(sid) : undefined
  if (!caller) throw new RouteError(403, 'session_only', 'Only the session of a task Walnut knows may mark holds that follow their parent.')
  const raw = Array.isArray(req.body) ? req.body : body(req).tasks
  if (!Array.isArray(raw) || !raw.length || raw.some((r) => !r || typeof r.id !== 'string' || typeof r.at !== 'string')) throw new RouteError(400, 'bad_request', 'send a list of { id, at }: each task and the time of its hold')
  const want = new Map((raw as Array<{ id: string; at: string }>).map((r) => [r.id, r.at]))
  const { getTask, setTaskSyncHolds } = await import('../../core/task-manager.js')
  const { modelFoundPrivate } = await import('../../core/private-tasks/agents-kept.js')
  // Only a hold that is a choice nobody asked for, not made of his words, under a parent the model kept: what
  // following that parent opens is what the model's own finding would. Any other hold makes the whole list write nothing.
  const misfit = (t: Readonly<Task> | undefined, rowOf: (id: string) => Readonly<Task> | undefined): string | undefined => {
    const h = t?.sync_hold
    if (!t || !h) return 'no such task with a hold'
    if (h.at !== want.get(t.id)) return 'its hold is not the listed one (its time)'
    if (h.state !== 'chosen' || h.asked || h.by === 'words') return 'its hold is not a choice nobody asked for'
    if (h.from_parent || h.follows_parent) return 'it follows its parent already'
    const above = t.parent_task_id ? rowOf(t.parent_task_id)?.sync_hold : undefined
    if (!above || !modelFoundPrivate(above)) return 'its parent is not one the model kept'
    return undefined
  }
  const written = await setTaskSyncHolds([...want.keys()], (t) => ({ ...t.sync_hold!, follows_parent: true }), (t, rowOf) => !misfit(t, rowOf), { allOrNone: true })
  if (written.length !== want.size) {
    const rows = new Map<string, Readonly<Task> | undefined>()
    const rowOf = (id: string) => rows.get(id)
    for (const id of want.keys()) {
      const t = await getTask(id).catch(() => undefined)
      rows.set(id, t)
      if (t?.parent_task_id && !rows.has(t.parent_task_id)) rows.set(t.parent_task_id, await getTask(t.parent_task_id).catch(() => undefined))
    }
    const refused = [...want.keys()].map((id) => ({ id, why: misfit(rows.get(id), rowOf) })).filter((r) => r.why)
    log.web.warn('private tasks: holds to follow their parent refused, nothing written', { callerTask: caller, callerSid: sid, tasks: [...want.keys()], refused })
    throw new RouteError(409, 'not_as_listed', 'Nothing was written: each hold must be the listed one, a choice nobody asked for and not made of his words, under a parent the model kept.', { refused })
  }
  log.web.info('private tasks: holds marked to follow their parent', { callerTask: caller, callerSid: sid, written: written.length, tasks: written.map((t) => t.id) })
  res.json({ written: written.length })
}))

privateTasksV1Router.post('/tasks/:id/outside-copy', route(async (req, res) => {
  refuseOnReplica()
  const task = await resolveTask(param(req.params.id))
  const action = body(req).action
  if (action !== 'archive' && action !== 'neutralize') throw new RouteError(400, 'bad_request', 'action must be archive or neutralize')
  const { actOnOutsideCopy } = await import('../../core/task-manager.js')
  const r = await actOnOutsideCopy(task.id, action)
  if (!r.done) throw new RouteError(409, 'outside_copy_unchanged', r.error ?? 'The outside copy was not changed')
  res.json({ task: await viewOf(task.id), done: true, action })
}))

/** Tasks one call turns local at most: each is a store write, so a big project goes in batches. */
const PROJECT_BATCH_DEFAULT = 25
const PROJECT_BATCH_MAX = 200

privateTasksV1Router.post('/projects/:name/make-local', route(async (req, res) => {
  refuseOnReplica()
  const b = body(req)
  const outside = b.outside === undefined ? 'archive' : b.outside
  if (outside !== 'archive' && outside !== 'keep') throw new RouteError(400, 'bad_request', 'outside must be archive or keep')
  const limit = b.limit === undefined ? PROJECT_BATCH_DEFAULT : b.limit
  if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > PROJECT_BATCH_MAX) {
    throw new RouteError(400, 'bad_request', `limit must be an integer from 1 to ${PROJECT_BATCH_MAX}`)
  }
  const tm = await import('../../core/task-manager.js')
  const { serviceName } = await import('../../core/private-tasks/sync-gate.js')
  const record = await tm.getProjectRecord(param(req.params.name))
  if (!record) throw new RouteError(404, 'not_found', `No project "${param(req.params.name)}"`)
  if (record.source === 'local') {
    res.json({ project: record.name, done: true, processed: [], failed: [], remaining: 0, outcome: `"${record.name}" is a local project already.` })
    return
  }
  const from = record.source
  const service = await serviceName(from)
  const synced = () => tm.listTasks({ project: record.name }).then((ts) => ts.filter((t) => t.source === from))
  // Parents first: a parent takes its same-service subtasks with it.
  const batch = (await synced()).sort((a, c) => Number(!!a.parent_task_id) - Number(!!c.parent_task_id)).slice(0, limit)
  const processed: Array<{ id: string; outside: string; children: number }> = []
  const failed: Array<{ id: string; error: string }> = []
  const at = new Date().toISOString()
  for (const t of batch) {
    const now = await tm.getTask(t.id).catch(() => null)
    if (!now || now.source !== from) continue // went local with its parent
    // A finished task's copy too: an edit after it finished may never have reached the service,
    // and completing a completed item changes nothing.
    const action = outside
    try {
      // via 'project': the hold only stops the sync, so the project turning Local clears it (hold-owner.ts).
      const made = await tm.makeTaskLocal(t.id, { state: 'chosen', by: 'user', via: 'project', at, reason: `Its project stopped syncing to ${service}` }, action)
      if (!made.outside.done) failed.push({ id: t.id, error: `local now, but its copy in ${service} was not closed: ${made.outside.error}` })
      processed.push({ id: t.id, outside: made.outside.done ? action : 'unchanged', children: made.children.length })
    } catch (err) {
      failed.push({ id: t.id, error: err instanceof Error ? err.message : String(err) })
    }
  }
  const remaining = (await synced()).length
  let done = false
  let holdsCleared = 0
  if (remaining === 0) {
    const flipped = await tm.setProjectLocal(record.name)
    done = !!flipped
    holdsCleared = flipped?.holdsCleared ?? 0
  }
  log.web.info('private tasks: project batch made local', {
    project: record.name, from, processed: processed.length, failed: failed.length, remaining, done,
    bySession: !!header(req, 'x-walnut-caller-sid'),
  })
  res.json({
    project: record.name, from, service, done, processed, failed, remaining, holds_cleared: holdsCleared,
    outcome: done
      ? `"${record.name}" no longer syncs to ${service}: every task in it is local.${failed.length ? ` ${failed.length} copy(ies) in ${service} were not closed; see failed.` : ''}`
      : `${processed.length} task(s) turned local in this call, ${remaining} still sync to ${service}. Call again to continue.`,
  })
}))

privateTasksV1Router.post('/private-tasks/test', route(async (req, res) => {
  const b = body(req)
  if (typeof b.text !== 'string') throw new RouteError(400, 'bad_request', 'text must be a string')
  if (b.words !== undefined && (!Array.isArray(b.words) || b.words.some((w) => typeof w !== 'string'))) {
    throw new RouteError(400, 'bad_request', 'words must be an array of strings')
  }
  if (b.provider !== undefined && typeof b.provider !== 'string') throw new RouteError(400, 'bad_request', 'provider must be a string')
  if (b.ai_rule !== undefined && typeof b.ai_rule !== 'string') throw new RouteError(400, 'bad_request', 'ai_rule must be a string')
  const { MAX_AI_RULE } = await import('../../core/private-tasks/provider-rules.js')
  if (typeof b.ai_rule === 'string' && b.ai_rule.length > MAX_AI_RULE) throw new RouteError(400, 'bad_request', `ai_rule is longer than ${MAX_AI_RULE} characters`)
  if (b.text.length > 20_000) throw new RouteError(400, 'bad_request', 'text is longer than 20000 characters')
  const { matchPrivateWords, invalidPrivateWords } = await import('../../core/private-tasks/private-words.js')
  const { syncRulesFor } = await import('../../core/private-tasks/provider-rules.js')
  const config = await (await import('../../core/config-manager.js')).getConfig()
  const rules = await syncRulesFor(config, (b.provider as string | undefined) ?? '')
  const words = (b.words as string[] | undefined) ?? (b.provider ? rules.words : config.private_tasks?.words ?? [])
  const out: Record<string, unknown> = { match: matchPrivateWords(words, [b.text]), invalid: invalidPrivateWords(words) }
  // The AI rule only when asked (Settings' Ask AI): one fast-model call, pass or fail with a reason.
  if (b.ai === true && b.text.trim()) {
    const { judgeTaskPrivacy } = await import('../../core/private-tasks/privacy-judge.js')
    const { serviceName } = await import('../../core/private-tasks/sync-gate.js')
    try {
      const verdict = await judgeTaskPrivacy({
        title: withoutCredentials(b.text.slice(0, 500)), rule: ((b.ai_rule as string | undefined) ?? '').trim() || rules.aiRule,
        ...(b.provider ? { service: await serviceName(b.provider as string) } : {}),
      })
      out.ai = { pass: !verdict.private, reason: verdict.reason }
    } catch (err) {
      out.ai = { error: err instanceof Error ? err.message : String(err) }
    }
  }
  res.json(out)
}))

/** Every loaded task provider (a plugin that syncs tasks), by name. */
async function taskProviders() {
  const { registry } = await import('../../core/integration-registry.js')
  return registry.getAll().filter((p) => p.id !== 'local' && p.hasSync !== false).sort((a, b) => a.name.localeCompare(b.name))
}

privateTasksV1Router.get('/private-tasks/providers', route(async (_req, res) => {
  const { getConfig } = await import('../../core/config-manager.js')
  const { DEFAULT_AI_RULE, resolveSyncRules } = await import('../../core/private-tasks/provider-rules.js')
  const { findPluginIcon, pluginIconUrl } = await import('../../core/plugins/plugin-icon.js')
  const config = await getConfig()
  const providers = await Promise.all((await taskProviders()).map(async (p) => {
    const r = resolveSyncRules(config, p.id, p.syncAudience)
    // The plugin's own icon, as Settings › Plugins draws it; none is fine (a monogram).
    const icon = p.pluginDir ? await findPluginIcon(p.pluginDir).catch(() => null) : null
    return {
      id: p.id, name: p.name, check: r.check, check_set: r.checkSet, check_default: r.checkDefault,
      words: r.words, ai: r.ai, ai_rule: r.aiRule, ai_rule_default: DEFAULT_AI_RULE,
      ...(icon?.ok ? { icon_url: pluginIconUrl(p.id, icon) } : {}),
    }
  }))
  res.json({ providers })
}))

/** The earlier shape of the list above (a window opened before 2026-11-02 still asks for it). */
privateTasksV1Router.get('/private-tasks/services', route(async (_req, res) => {
  const { getConfig } = await import('../../core/config-manager.js')
  const { resolveSyncRules } = await import('../../core/private-tasks/provider-rules.js')
  const config = await getConfig()
  const services = (await taskProviders()).map((p) => {
    const r = resolveSyncRules(config, p.id, p.syncAudience)
    return { id: p.id, name: p.name, audience: r.check ? 'shared' : 'self', default: r.checkDefault ? 'shared' : 'self', set: r.checkSet }
  })
  res.json({ services })
}))
