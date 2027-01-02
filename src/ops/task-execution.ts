import { DELEGATE_WORDS_SHORT } from '../core/delegate-words.js'
import { z } from 'zod'
import { handOffLine, type HandOffResult } from '../core/org/thread-handoff-line.js'
import { SESSION_EFFORT_IDS, SESSION_ENGINE_IDS, SESSION_MODE_IDS } from '../core/types.js'
import { engineCaps } from '../core/agents/engine-registry.js'
import { fallbackStartWords } from '../core/agents/fallback-engine-words.js'
import type { EngineFallbackNote } from '../core/types.js'
import type { ResultErrorKind, WalnutOp } from './registry.js'
import { REPLY_ARRIVES_HINT, SUBTASK_WATCH_HINT, withOutcome } from './outcome.js'
import { machineWanted, summaryAt } from '../core/user-status.js'
import { clause } from '../utils/format.js'
import { thisMachine } from '../core/own-machine.js'
import { answerPlatform } from './answer-platform.js'
import { FIXES_HOST_HINT, heldMessageLine, roomWaitFacts, type RoomWait } from '../lib/room-wait-words.js'
import { failureClass, safeCode } from '../core/usage-watch/normalize.js'
import { OUTCOME_SIDE, type OutcomeClass } from '../core/usage-watch/agg.js'
import { API_ERROR_OPENING } from './own-refusal.js'

type Call = Parameters<NonNullable<WalnutOp['handler']>>[1]

/**
 * One of the caller's Threads (Main or a lead) handed on with this work (core/org/thread-handoff-run.ts):
 * it stays on the caller's Threads, lists the task, and the task is told its id.
 */
export const THREAD_HANDOFF_ARG = z.string().regex(/^th-[a-f0-9]{6,32}$/).optional().describe(
  'Main or a lead: the thread of yours (th-...) whose work this task does. It stays yours and its card names the task to him as the one doing it; the task is told its id and writes its result there. '
  + 'Name it whenever you hand one of his asks on; not for a question, a check or news to a task that does other work, for he opens the card to see who is on it')

export const TASK_START_INPUT = {
  message: z.string().trim().min(1).optional().describe(`Instruction for the task; defaults to its description or title. ${DELEGATE_WORDS_SHORT}`),
  cwd: z.string().startsWith('/').optional().describe('Absolute working directory; omit to inherit task/project defaults'),
  host: z.string().optional().describe('Execution host alias. Omit it, and cwd, for new coding work: the project\'s default place is used, and where tasks get a pod of their own (a machine with room by itself), one you name keeps this task out of it. Name one only for what that machine or folder alone has. Or ask for what a host has: "@ios", "@browser" (the user\'s own signed-in browser), "@mcp:<server>", "@always-on", "@ios+always-on" for both: Walnut picks a connected host that has it (host_list shows each host\'s capabilities.tags) or refuses, saying which hosts have it'),
  model: z.string().optional().describe('Model id or provider model value; omit for the project\'s default model (with its default engine), else the engine\'s own'),
  mode: z.enum(SESSION_MODE_IDS).optional().describe('Permission mode; omitted = the project\'s default mode, else bypass. Leave it out for a new coding task: never plan except when the user asks for plan; the owner writes its own plan and carries on.'),
  engine: z.enum(SESSION_ENGINE_IDS).optional().describe('Coding engine. Omit it and Walnut picks: the task\'s project\'s default engine (its launch defaults) when it sets one, else the engine split (Settings > Sessions, "Share new tasks") when it is on, which spreads new work between engines and records each pick for the Usage & Costs comparison; else the default engine, claude when none is set. Name one only to override (a model or effort also keeps Claude Code)'),
  effort: z.enum(SESSION_EFFORT_IDS as [typeof SESSION_EFFORT_IDS[number], ...typeof SESSION_EFFORT_IDS[number][]]).optional().describe('Reasoning effort, the draft picker\'s Effort row (claude engine only; xhigh and max only on models that offer them). Omit for the project\'s or Walnut\'s default effort (Settings > Sessions), or with neither set Claude Code\'s own'),
  fixes_host: z.string().trim().min(1).optional().describe('Only for a task whose work is to relieve an overloaded host: that host\'s alias. It then never waits for room there: it starts on another host, or in the one reserved slot of that host, and says which. A person, Main, a VP or a lead only'),
  user_request: z.string().trim().min(10).optional().describe('The user\'s own words asking for this start now, quoted. Only when the user asked: the start goes ahead at once even when its host has no free slot, as the user\'s own start does. Never for work you decided on yourself'),
  create_cwd: z.boolean().optional().describe('Create cwd on its host first, the folder picker\'s "Create folder & start". Default false: a missing folder fails the start'),
  workspace: z.union([z.object({
    provider: z.string().min(1).describe('Provider id from workspace_providers'),
    inputs: z.record(z.string(), z.unknown()).optional().describe('The provider\'s inputs, as workspace_providers describes them'),
  }).strict(), z.literal(false)]).optional().describe('Start in an isolated workspace (the draft\'s "Isolated workspace" row): Walnut makes it on the host, then starts the session in it; the answer says preparing. '
    + 'Omitted: when isolated workspaces are on by default (Settings > Experimental, or the project\'s settings), a new task whose folder is in a git repository (or one a workspace plugin claims) gets one from the provider that claims it. '
    + 'false: work in the folder itself, for a task that must share its checkout (it edits files another task or the user has open there, or it only reads)'),
  expect_reply: z.boolean().optional().describe('Report back to the caller; defaults to true for a tracked caller. false opts out'),
  reply_timeout: z.number().int().min(60).max(86_400).optional().describe('Seconds before a no-reply notification (default 12h: the answer is the task done)'),
  hands_on: z.string().regex(/^rq-[a-f0-9]{6,}$/).optional().describe('A request you owe (rq-…) that you hand to this task instead of answering it now: its asker waits for this task\'s answer, is told where the work went, and gets that answer straight from it (handed to several tasks, the answers come to you to combine)'),
  start_attempt_id: z.string().uuid().optional().describe('Stable attempt identity for a confirmed launch'),
  thread: THREAD_HANDOFF_ARG,
}

export function taskExecution(task: Record<string, unknown>): Record<string, unknown> {
  const slot = task.session_status ?? task.exec_session_status
  const status = slot && typeof slot === 'object' ? slot as Record<string, unknown> : undefined
  const sessionId = task.session_id || task.exec_session_id
  const attempt = task.last_start as { at?: string; state?: string; session_id?: string; error?: string } | undefined
  const beganAfterAttempt = !!attempt?.at && sessionId !== attempt.session_id
    && typeof status?.startedAt === 'string' && status.startedAt > attempt.at
  const confirmed = !!status && (!attempt || attempt.session_id === sessionId || beganAfterAttempt)
    && (typeof status.pid === 'number' && status.pid > 1
    || (SESSION_ENGINE_IDS.includes(status.engine as typeof SESSION_ENGINE_IDS[number])
      && engineCaps(status.engine as typeof SESSION_ENGINE_IDS[number]).idProvisioning === 'provider-issued'))
  // A start waiting for a free slot on its host (core/sessions/start-queue.ts), with no session yet,
  // or for a machine to come back (a `@tag`, a Mac); a resume held for a Mac (sessions/mac-resume-hold.ts)
  // is queued whatever its session's process does.
  const queue = task.start_queue as { at?: string; host?: string; reason?: string; mac_why?: string; held_session?: string } | null | undefined
  const liveSession = status && ['running', 'idle'].includes(String(status.process_status));
  if (queue && (!liveSession || queue.held_session) && !(attempt?.at && queue.at && attempt.at > queue.at && attempt.state !== 'failed')) {
    const why = queue.reason ? ` (${queue.reason})` : ''
    return {
      state: 'queued', ...(queue.at ? { queued_at: queue.at } : {}),
      waiting_for: queue.host?.startsWith('@')
        ? `${machineWanted(queue.host)} to come back${why}${queue.mac_why ? `, because ${queue.mac_why}` : ''}`
        : `room on ${!queue.host ? 'a host' : queue.host === '__local__' ? thisMachine(answerPlatform()) : queue.host}${why}`,
      ...(queue.host ? { waits_for_host: queue.host } : {}),
    }
  }
  const currentAttempt = attempt && !beganAfterAttempt && (!sessionId || !attempt.session_id || attempt.session_id === sessionId
    || attempt.state === 'starting')
  if (currentAttempt && !confirmed) {
    if (attempt.state === 'failed') return { state: 'error', error: attempt.error }
    if (attempt.state === 'unconfirmed') return { state: 'unknown', error: attempt.error }
    if (attempt.state === 'starting') return { state: 'starting' }
  }
  const state = task.session_status_unavailable ? 'unknown'
    : status?.process_status === 'error' ? 'error'
    : status?.status_reason === 'awaiting_spawn' && !confirmed ? 'starting'
    : status?.pendingPermissionTool ? 'waiting'
    : ['running', 'idle', 'stopped'].includes(String(status?.process_status)) ? status!.process_status
    : sessionId || (Array.isArray(task.session_ids) && task.session_ids.length) ? 'unknown'
    : typeof task.session_history_count === 'number' && task.session_history_count > 0 ? 'stopped'
    : attempt ? 'unknown' : Array.isArray(task.session_ids) ? 'not_started' : 'unknown'
  return { state, ...(status?.errorMessage ? { error: status.errorMessage } : {}) }
}

/** The fields taskExecution reads, for an answer that leaves them out of its row (a task_update's: web/routes/api-v1.ts). */
export function executionFieldsOf(task: Record<string, unknown>): Record<string, unknown> {
  const keys = ['session_id', 'exec_session_id', 'session_ids', 'session_history_count', 'session_status', 'exec_session_status', 'session_status_unavailable', 'last_start', 'start_queue']
  return Object.fromEntries(keys.filter((k) => task[k] !== undefined).map((k) => [k, task[k]]))
}

export function taskView(task: Record<string, unknown>): Record<string, unknown> {
  const { status, session_status, exec_session_status, plan_session_status,
    session_id, exec_session_id, plan_session_id, session_ids, last_start,
    session_history_count, session_status_unavailable, agent_memory: _oldMemory, ...fields } = task
  // A completed task is verified: Done, with none of its last open words (as the v1 projection).
  if (fields.phase === 'COMPLETE' || status === 'done') {
    delete fields.status_report
    fields.user_status = { state: 'done' }
  }
  // A summary is the note's history: say when it was written, beside the live status (agentStatusView).
  const writtenAt = typeof fields.summary === 'string' && fields.summary ? summaryAt(fields) : undefined
  return { ...fields, ...(writtenAt ? { summary_at: writtenAt } : {}), execution: taskExecution(task) }
}

/** Launch fields newer than the oldest server this op may reach; the server names each one it honoured in `applied`. */
const NEWER_LAUNCH_FIELDS = ['effort', 'create_cwd', 'workspace', 'fixes_host'] as const

/**
 * What a start did NOT apply of the launch settings it was given: a continued
 * conversation keeps the settings it runs with (task_session_set changes them),
 * and a server older than a field answers without `applied` (it ignored it).
 */
function launchSettingsNote(body: Record<string, unknown>, started: Record<string, unknown>): string {
  const given = (k: string) => body[k] !== undefined && body[k] !== false && body[k] !== ''
  if (started.continued === true) {
    const kept = ['model', 'mode', 'effort'].filter(given)
    return kept.length ? ` Its running session keeps its own ${kept.join(', ')}; change them with task_session_set.` : ''
  }
  const asked = NEWER_LAUNCH_FIELDS.filter(given)
  if (!asked.length) return ''
  if (!Array.isArray(started.applied)) return ` This Walnut server is older and ignored ${asked.join(', ')}.`
  const missed = asked.filter((k) => !(started.applied as unknown[]).includes(k))
  return missed.length ? ` Not applied: ${missed.join(', ')} (the session does not run with it; task_get shows where it runs).` : ''
}

/** It started on the fallback engine: which, and why (core/agents/fallback-engine.ts). */
function fallbackNote(started: Record<string, unknown>): string {
  const note = started.fallback as EngineFallbackNote | undefined
  return note && typeof note.to === 'string' ? ` ${fallbackStartWords(note, Date.now())}` : ''
}

/** A workspace nobody asked for: the task is a code task (core/workspaces/default-isolation.ts). */
function isolationNote(started: Record<string, unknown>): string {
  const iso = started.isolation as { displayName?: string; byDefault?: boolean } | undefined
  if (!iso?.byDefault) return ''
  return ` Its folder is a repository, so it gets its own ${iso.displayName ?? 'workspace'} by default; to work in the folder itself (a checkout it must share), start it with workspace: false.`
}

/** Where placement by load put a first start (core/sessions/start-placement.ts), in its own words. */
function placementNote(started: Record<string, unknown>): string {
  const p = started.placement as { host?: string; moved?: boolean; reason?: string; cwd?: string } | undefined
  if (!p?.moved || !p.reason) return ''
  return ` Placed on ${p.host || thisMachine(answerPlatform())}: ${p.reason}${p.cwd ? `; it works in ${p.cwd}` : ''}.`
}

/** It named no place and ran where an earlier start of the task was to run (core/sessions/kept-start.ts). */
function keptPlaceNote(started: Record<string, unknown>): string {
  const p = started.keptPlace as { host?: string; cwd?: string } | undefined
  if (!p?.host) return ''
  return ` It runs on ${p.host === '__local__' ? thisMachine(answerPlatform()) : p.host}${p.cwd ? ` in ${p.cwd}` : ''}, the place chosen for it before it had started.`
}

/** The engine split's pick (core/agents/engine-split.ts), with how to override it. */
function enginePickNote(started: Record<string, unknown>): string {
  const p = started.enginePick as { key?: string; shares?: Record<string, number>; skipped?: { key: string; reason: string }[]; reused?: boolean } | undefined
  if (!p?.key) return ''
  if (p.reused) return ` It runs on ${p.key}, the engine split's pick from its first start.`
  const shares = p.shares ? Object.entries(p.shares).map(([k, n]) => `${k} ${n}`).join(', ') : ''
  const skipped = p.skipped?.length ? ` Left out: ${p.skipped.map((x) => `${x.key} (${x.reason})`).join(', ')}.` : ''
  return ` The engine split gave it ${p.key}${shares ? ` (picks in the last 14 days before this one: ${shares})` : ''}; name engine to choose one yourself.${skipped}`
}

/**
 * The words of a start queued for a free slot on its host (core/sessions/start-queue.ts). Never
 * tells the caller to do the work itself: a lead whose job is to delegate read "do this part with
 * your own tools" in an old refusal and did the work (2026-11-03).
 */
export function queuedOutcome(taskId: string, queued: { position?: number; host?: string; reason?: string; running?: unknown[]; cap?: number; since?: string; ahead?: number }): [string, string] {
  const facts = roomWaitFacts(queued)
  const place = facts ? ` (${facts})` : typeof queued.position === 'number' && queued.position > 1 ? ` (number ${queued.position} in the waiting list)` : ''
  if (typeof queued.host === 'string' && queued.host.startsWith('@')) {
    const what = queued.host.slice(1).split('+').join(' and ')
    return [
      `Task ${taskId} is waiting for a machine with ${what}${place}${typeof queued.reason === 'string' && queued.reason ? `: ${clause(queued.reason)}` : ''}. It has not started. Walnut starts it automatically on the first machine with ${what} that comes back, for up to 12 hours.`,
      'Do not retry the start, and do not do its work yourself: it runs as its own task. task_get shows execution.state '
        + '"queued" until it starts; if the wait ends first, you are told why.',
    ]
  }
  // Its own pod is being opened (core/pods/start.ts): no line to wait in.
  if (typeof queued.host === 'string' && queued.host.startsWith('pod-')) {
    return [
      `Task ${taskId} gets a pod of its own in the user's Kubernetes cluster, which is opening now (about 4 minutes). Walnut starts it there by itself, or on its usual host when the pod does not open.`,
      'Do not retry the start, and do not do its work yourself: it runs as its own task. pods_list shows how far the pod is.',
    ]
  }
  // An older server's queue said how many of the caller's subtasks ran, against its cap.
  const host = typeof queued.host === 'string' && queued.host ? queued.host === '__local__' ? thisMachine(answerPlatform()) : queued.host : ''
  const why = host ? `${host} has no room${typeof queued.reason === 'string' && queued.reason ? ` (${queued.reason})` : ''}`
    : Array.isArray(queued.running) ? `${queued.running.length} subtasks of your task are running${typeof queued.cap === 'number' ? ` (at most ${queued.cap} run at once)` : ''}`
    : 'no host has room'
  return [
    `Task ${taskId} is waiting for a free slot${place}: ${clause(why)}. It has not started. Walnut starts it automatically when a host that can run it has room, highest priority first.`,
    'Do not retry the start, and do not do its work yourself: it runs as its own task. task_get shows execution.state '
      + '"queued", with waiting_for and waits_for_host, until it starts. When the user asked for it to start now, task_start '
      + `with user_request quoting their words starts it at once. ${FIXES_HOST_HINT}`,
  ]
}

const waitHost = (w: RoomWait): string => (w.host === '__local__' ? thisMachine(answerPlatform()) : w.host ?? 'its host')

export async function startTask(id: string, body: Record<string, unknown>, call: Call): Promise<Record<string, unknown>> {
  // An op never fills a folder in: one it names was chosen (a VP's or lead's start keeps it only
  // on a person's request with no caller session; core/sessions/org-own-folder.ts personNamedCwd).
  const named = typeof body.cwd === 'string' && body.cwd ? { ...body, cwd_chosen: true } : body
  // `workspace: false` goes as no_workspace, which a server older than the default simply ignores.
  const { workspace: asked, ...rest } = named
  const sent = asked === false ? { ...rest, no_workspace: true } : named
  const started = await call('POST', `/tasks/${encodeURIComponent(id)}/start`, sent) as Record<string, unknown> | undefined
  if (!started || typeof started.taskId !== 'string') {
    throw new Error(`Start response was incomplete. Read task_get for ${id} before retrying; do not create another task.`)
  }
  // Kept for your Mac, which starts it when it is back (core/offline-merge/asked-starts.ts): accepted,
  // not started, and never to be started again by the caller (2026-12-03: told to start it once the
  // Mac answered, a caller never did, and the task sat not started).
  if (started.kept_for_mac === true) return startTaskKeptOutcome(started.taskId, started, body)
  const queued = started.queued as Parameters<typeof queuedOutcome>[1] | undefined
  if (queued && typeof queued === 'object') {
    // A start waiting for a host slot handed its thread on all the same: its outcome says so too.
    const [said, next] = queuedOutcome(String(started.taskId), queued)
    return withOutcome({ ...started, execution: { state: 'queued' } }, said + (started.thread_handoff ? ` ${handOffLine(started.thread_handoff as HandOffResult)}` : ''), next)
  }
  // Old servers only confirm that the request was accepted; a pre-assigned id does not prove the process has started.
  const state = started.waits ? 'queued' : started.started === true ? 'running' : 'starting'
  return withOutcome(
    { ...started, execution: { state } },
    (started.continued === true
      ? `Task ${started.taskId} already had its conversation; the message continued it (a task has one active session; task_switch_engine changes its engine).${started.waits ? ` ${heldMessageLine(started.waits as RoomWait, waitHost(started.waits as RoomWait))}` : ''}${typeof started.personStoppedAt === 'string' ? ` The user stopped that session (${started.personStoppedAt}): the message waits there for the user's next words, and nothing else starts it.` : ''}`
      : started.preparing === true ? `Task ${started.taskId}'s isolated workspace is being made; its session starts in it once the workspace is ready.${isolationNote(started)}`
      : state === 'running' ? `Task ${started.taskId} started.`
      : started.starting === true ? `Task ${started.taskId}'s session is still starting (its engine takes longer than this answer waits); it has not failed so far, and task_get shows it running once it is up.`
      : `Start accepted for task ${started.taskId}; execution is not yet confirmed.`) + launchSettingsNote(body, started) + placementNote(started) + keptPlaceNote(started) + fallbackNote(started) + enginePickNote(started)
      + (started.thread_handoff ? ` ${handOffLine(started.thread_handoff as HandOffResult)}` : ''),
    typeof started.requestId === 'string'
      ? `Reply request: ${started.requestId}. ${REPLY_ARRIVES_HINT} ${SUBTASK_WATCH_HINT}`
      : `Read task_get for its execution state. Add context with task_send using task id ${started.taskId}.`,
  )
}

/**
 * A start kept for your Mac while it is away (the start route's 202 `kept_for_mac`, core/leader/start-kept.ts
 * keptStartAnswer): accepted, not started; the Mac starts it when it is back (core/offline-merge/asked-starts.ts).
 */
export function startTaskKeptOutcome(taskId: string, started: Record<string, unknown>, body: Record<string, unknown>): Record<string, unknown> {
  const given = typeof started.kept_why === 'string' && started.kept_why ? clause(started.kept_why) : 'your Mac is away'
  // A refusal's sentence goes on after a colon: its first word is no longer a sentence's first.
  const why = /^[A-Z][a-z]/.test(given) ? given[0]!.toLowerCase() + given.slice(1) : given
  return withOutcome(
    { ...started, execution: { state: 'not_started', kept_for_mac: true } },
    `Task ${taskId} did not start yet: ${clause(why)}. Your Mac starts it when it is back, with these start settings.`,
    `Do not start it again and do not create another task: your Mac starts ${taskId} once it answers`
      + `${body.expect_reply === false ? '' : ', and its reply comes to you then'}. Do not do its work yourself.`,
  )
}

/**
 * A start task_create made that did not run, as its answer keeps it (its `execution`): the facts
 * only (its code, the status the start route answered, a lost answer, no server answering); whose
 * it is, startFailureKind says. 2026-12-19: one start refused because the Mac's 7 slots were taken
 * (hosts_full) failed a task_create watch as "new error code: start_failed" (rq-d500337ec5ea).
 */
export interface StartFailure { code?: string; status?: number; lost?: true; unreachable?: true }

/** Codes of a start refused by design: no host has room, the start needs your Mac, the running-subtask cap. */
export const START_REFUSED_BY_DESIGN: ReadonlySet<string> = new Set(['hosts_full', 'needs_leader', 'not_supported_cloud', 'too_many_running_subtasks'])

/** The facts of the start failure `err` (the op's self-call error, executor.ts SelfCallError), under `code` when its branch named one. */
export function startFailureOf(err: unknown, code?: string): StartFailure {
  const e = (err && typeof err === 'object' ? err : {}) as { code?: unknown; status?: unknown; lost?: unknown; unreachable?: unknown; message?: unknown }
  const opened = typeof e.message === 'string' && e.message.startsWith(API_ERROR_OPENING) ? safeCode(e.message.slice(API_ERROR_OPENING.length).split(')')[0]) : undefined
  const named = code ?? safeCode(e.code) ?? opened
  return {
    ...(named ? { code: named } : {}),
    ...(typeof e.status === 'number' ? { status: e.status } : {}),
    ...(e.lost === true ? { lost: true as const } : {}),
    ...(e.unreachable === true ? { unreachable: true as const } : {}),
  }
}

/** A start the server refused on purpose: the caller's side (a design refusal, a 4xx, a 501), never a start left unconfirmed. */
export function startRefusedByDesign(f: StartFailure): boolean {
  const k = startFailureKind({ execution: f })
  return !k.fault && k.away !== true
}

/**
 * Whose task_create's failed start is (WalnutOp.resultErrorKind), counted as task_start's own
 * failure is (usage-watch normalize.ts failureClass): a refusal by design or one the start route
 * answered (a 4xx, 501) is the caller's side; no server answering, or one away (502, 503, 507), is
 * neither side; a 5xx, an answer lost or an error thrown is Walnut's own.
 */
export function startFailureKind(result: unknown): ResultErrorKind {
  const x = ((result as { execution?: unknown } | undefined)?.execution ?? {}) as StartFailure
  const code = safeCode(x.code)
  if (code && START_REFUSED_BY_DESIGN.has(code)) return { code, fault: false }
  if (x.unreachable === true) return { code: code ?? 'unreachable', fault: false, away: true }
  if (x.lost === true) return { code: code ?? 'lost', fault: true }
  // A throw the start route never answered (an incomplete answer): Walnut's own.
  if (typeof x.status !== 'number') return { code: code ?? 'start_failed', fault: true }
  const f = failureClass({ status: x.status, ...(code ? { code } : {}) })
  const side = OUTCOME_SIDE[f.cls as Exclude<OutcomeClass, 'ok'>]
  return { code: f.code, fault: side === 'own', ...(side === 'neither' ? { away: true } : {}) }
}

/**
 * The words of a start its server refused with `needs_leader` before anything ran (a host's own
 * server while the Mac is away: the start needs the Mac), or null for any other failure.
 */
export function startNeedsLeaderWords(err: unknown): string | null {
  if (!err || typeof err !== 'object' || (err as { code?: unknown }).code !== 'needs_leader') return null
  const message = err instanceof Error ? err.message.replace(/^Walnut API error \(needs_leader\):\s*/, '').trim() : ''
  return message || 'starting it needs your Mac.'
}

/**
 * The words of a start refused by a server that runs no session starts (`not_supported_cloud`: the
 * cloud companion answering while your Mac is away, task-v1.ts), or null for any other failure. A
 * definite "no" for a task that exists, never an unconfirmed start (2026-12-02: a create there said
 * "starting work was not confirmed" and its task read "no such task" on the caller's host).
 */
export function startRunsOnMacWords(err: unknown): string | null {
  if (!err || typeof err !== 'object' || (err as { code?: unknown }).code !== 'not_supported_cloud') return null
  return 'your Mac is away, and the cloud companion that answers meanwhile runs no sessions. Your Mac takes the task in when it is back.'
}
