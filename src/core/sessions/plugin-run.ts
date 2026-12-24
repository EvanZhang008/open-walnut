/**
 * A program's run that a plugin runs inside Walnut (types.ts PLUGIN_RUN_TAG), one task per unit of its
 * work. Such a task reads and reports exactly like an imported program run (isProgramRunTask) while
 * nobody but that program has written to it. No op takes a flag for it: the tag and the caller say it,
 * so a plugin works the same against a server or a follower that knows nothing of it (one stores the
 * tag as a plain tag, and the follower's away starts and sends take no new key).
 *
 * The program is a program's call with no session and no person behind it (isProgramCall):
 *   - a call that names its plugin: its server half's (server-api.ts callPluginOp: `plugin:<id>`) or a
 *     job's (an outside caller with `x-walnut-plugin-id`), on the leader and on its host's own replica
 *     alike. The host's daemon names the job from its own record of the run (the relay's `caller`); its
 *     replica takes it (journal-actor.ts), the leader only for an anonymous call naming a job it gives
 *     that host now (daemon-connection.ts handleGatewayRequest, plugin-jobs relayedJobOf). A name is for
 *     the record: only `vouched` (the standalone daemon saw the call's process inside the run) proves it;
 *   - the daemon gateway's anonymous caller, the literal sid `external` with no sender label: a job's
 *     call from a daemon older than that, or one the leader did not keep the job of.
 * A session working a program's run writes for that program too (worksProgramRun): nobody asked for
 * its task either, so its message into another program run is the program's work going on.
 * Not the program: an unknown sid or a session an engine switch replaced (they resolve to an outside
 * caller, under a sid of their own), a script on the Mac that names itself (messages-v1.ts callerLabel),
 * a session of a regular task (one a person wrote to included), a person.
 *
 *   task_create with the tag in `tags`   the task is born with the marker; from anyone else the
 *     (or walnut.tasks.create)           create is refused (POST /tasks; task-manager.ts addTask)
 *   task_send / task_start from the      the program's own message (phase.ts PROGRAM_RUN_SEND_SOURCE,
 *     program, or from a session         programSendSource): never adopts; into an imported program run
 *     working a program's run, into      it takes the run over (external-session-import.ts adoptImportedTask)
 *     a program run
 *   a person's own message (the        adopts it (phase.ts inputAdoptsPluginRun): the marker comes off
 *     console, the phone, the CLI, a     (adoptPluginRun) and it is a regular task from then on
 *     chat, a letter's answer)
 *   anyone else's message (a regular    leaves it the program's run: nobody took it over, so its result
 *     task's session's, its reply to a  is nobody's to read (2026-12-17: 11 finished runs a lead's note
 *     request the run asked, Walnut's)  or a reply had adopted read To read in the user's Needs you)
 *
 * No tag write can put the marker on or take it off (types.ts keepPluginRunMarker).
 *
 * Idle sweep: a NEED_ACTION run whose stored status is the program-run wait (user-status.ts
 * isProgramRunWait: its turn ended with nothing asked), idle past the importer's window in a project
 * the sweep covers, with nothing else holding it open (sessions/program-run-holds.ts: a turn running,
 * an open subtask, a request it asked, work outliving its turn, a job that still wakes it, something
 * waiting on the user), is completed by the importer's tick (external-session-import.ts
 * sweepIdleImports), the row only: its session's process is the idle reaper's. It keeps the marker,
 * so the program's next send reopens it as its run.
 *
 * Known edges: a host's daemon names only a plugin job's calls to the leader, so a `walnut` typed in a
 * host's terminal and a trigger's check still reach it as the same anonymous `external`, and their
 * message into a program run is the program's too (it never adopts, and into an imported program run
 * it takes it over); any plugin's own call counts, so one plugin's message into another plugin's run
 * does not adopt it either, and neither does a session's that works another plugin's run; a session
 * that calls a person's own route (POST /sessions/:id/messages, the chat routes: 'api-agent',
 * send-sent-by.ts routeSource) is another task's message and adopts no program run; and a host's
 * replayed delivery with no sender and no person's mark into a plugin's run counts as the program's
 * (programRunDelivery): a job's, or a person's from a host older than 2026-12-04, which kept no mark.
 * A person's message a host or the companion delivered while the Mac was away carries that mark and
 * adopts the run when it is drained (person-delivery.ts).
 */
import { log } from '../../logging/index.js'
import { PLUGIN_RUN_TAG, isPluginRunTask, isProgramRunTask, type Task } from '../types.js'
import { PROGRAM_RUN_SEND_SOURCE } from '../phase.js'
import { EXTERNAL_CALLER_SID } from '../../providers/gateway-core.js'
import type { CallerIdentity } from './session-send-core.js'

/** The refusal a create with the marker gets from anyone but a program's own call (isProgramCall). */
export const PROGRAM_RUN_SESSION_REFUSAL =
  'The walnut:plugin-run tag marks a plugin\'s own run: only a program\'s own call (a plugin\'s job or its server half, with no session or person behind it) can create a task with it. A session, a person or a script that names itself cannot, and no one can put it on or take it off later. Nothing was done; call again without that tag.'

/** Who made a call, beside its resolved caller: the raw caller sid, the plugin it names, its sender label. */
export interface CallOrigin { sid?: string; pluginId?: string; label?: string }

/**
 * A program's call with no session and no person behind it (see the head of this file): an outside
 * caller that names its plugin (`plugin:<id>`, caller.app; or `x-walnut-plugin-id`), or the daemon
 * gateway's anonymous caller (the literal EXTERNAL_CALLER_SID) that names no sender.
 * The anonymous branch serves a daemon that names no job, and a job the leader did not keep; a job
 * its host's daemon vouched for (plugin-jobs/job-caller.ts vouchedPluginJob) is the exact form of that call.
 */
export function isProgramCall(caller: CallerIdentity, from: CallOrigin): boolean {
  if (caller.kind !== 'external') return false
  if (caller.app || from.pluginId?.trim()) return true
  return from.sid?.trim() === EXTERNAL_CALLER_SID && !from.label?.trim()
}

/**
 * A session working a program's run (its own task is one, isProgramRunTask): what it writes to another
 * program run is that program's, as its job's own message is. 2026-11-22: two ticket runs of one plugin
 * shared a finding, the receiving run became a regular task, and its result went to the user's To read.
 * Once a person wrote to the sender's own run it is a regular task, and its messages are a regular
 * task's: they adopt no program run, and into an imported one they take it over. Only for a message
 * (a send, a start, an answer to a request: session-send-core.ts): a session never creates a run
 * (programRunRefusal). Any program's run counts, another plugin's too, as any plugin's own call
 * does (the known edges above).
 */
async function worksProgramRun(caller: CallerIdentity): Promise<boolean> {
  if (caller.kind !== 'session' || !caller.record.taskId) return false
  const { getTask } = await import('../task-manager.js')
  const own = await getTask(caller.record.taskId).catch(() => null)
  return !!own && isProgramRunTask(own)
}

/** PROGRAM_RUN_SESSION_REFUSAL unless the call is a program's own (isProgramCall), else null. */
export async function programRunRefusal(from: CallOrigin): Promise<string | null> {
  const { resolveCaller } = await import('./session-send-core.js')
  const caller = await resolveCaller(from.sid).catch(() => null)
  return caller && isProgramCall(caller, from) ? null : PROGRAM_RUN_SESSION_REFUSAL
}

/**
 * The source an op-level send or start goes with when it is the program's own (PROGRAM_RUN_SEND_SOURCE):
 * a program's call (isProgramCall), or a session working a program's run (worksProgramRun), that names
 * no source of its own, into a task that is a program run.
 * Else null, and the send keeps the source it has today ('peer', another task's: it adopts no program
 * run, and takes an imported one over). `named`: the source the caller gave (the router's
 * 'api-agent'); a start's route source is not one (programStartSource).
 */
export async function programSendSource(caller: CallerIdentity, from: CallOrigin, named: string | undefined, taskId: string | undefined): Promise<string | null> {
  // A start the route already found to be the program's own (programStartSource) keeps that source as it
  // continues the run's conversation, where the caller's plugin no longer rides; never for a person or a
  // regular task's session.
  if (named === PROGRAM_RUN_SEND_SOURCE && caller.kind === 'external') return PROGRAM_RUN_SEND_SOURCE
  if ((named && named !== PROGRAM_RUN_SEND_SOURCE) || !taskId) return null
  // A session that names the program's source is held to the same two facts as one that names none.
  const programs = (!named && isProgramCall(caller, from)) || await worksProgramRun(caller)
  if (!programs) return null
  const { getTask } = await import('../task-manager.js')
  const task = await getTask(taskId).catch(() => null)
  return task && isProgramRunTask(task) ? PROGRAM_RUN_SEND_SOURCE : null
}

/** programSendSource for a start through POST /tasks/:id/start, whose own source only says an agent called. */
export async function programStartSource(from: CallOrigin, taskId: string | undefined): Promise<string | null> {
  if (!from.sid?.trim()) return null
  const { resolveCaller } = await import('./session-send-core.js')
  const caller = await resolveCaller(from.sid).catch(() => null)
  return caller ? programSendSource(caller, from, undefined, taskId) : null
}

/**
 * A host's recorded delivery made while the Walnut that leads was away (offline-handover.ts) is the
 * program's own by the sender the host recorded. Never asked for one that carries the person's mark
 * (person-delivery.ts personRecord): that is the person's, and adopts.
 *   - `external` or `plugin:<id>`: as online (isProgramCall), into any program run;
 *   - '' (follower.send without that mark: a job's, sent through its host's replica): the program's
 *     only in a plugin's run (PLUGIN_RUN_TAG); in an imported program run it is someone else's and
 *     adopts;
 *   - the sid of a session working a program's run (worksProgramRun): the program's, into any program run;
 *   - any other session's sid or an unknown one: someone else's, a task's (phase.ts
 *     OFFLINE_PEER_DELIVERY_SOURCE), which adopts no program run.
 */
export async function programRunDelivery(fromSessionId: string | undefined, task: Task): Promise<boolean> {
  const sid = fromSessionId?.trim() ?? ''
  if (!sid) return isPluginRunTask(task)
  if (!isProgramRunTask(task)) return false
  const { resolveCaller } = await import('./session-send-core.js')
  const caller = await resolveCaller(sid).catch(() => null)
  return !!caller && (isProgramCall(caller, { sid }) || await worksProgramRun(caller))
}

/**
 * A person wrote to the program's run: it is theirs, a regular task from now on.
 * Idempotent; a no-op for a task without the marker. Called from applySessionPhase's session:input
 * only (phase.ts), beside the importer's adoption.
 */
export async function adoptPluginRun(taskId: string, via: string): Promise<boolean> {
  const { getTask, updateTask } = await import('../task-manager.js')
  const task = await getTask(taskId).catch(() => null)
  if (!task || !isPluginRunTask(task)) return false
  await updateTask(taskId, { remove_tags: [PLUGIN_RUN_TAG] }, { source: 'plugin-run-adopt', pluginRunMarker: true })
  log.session.info('a program run was written to: it is a regular task now', { taskId, via })
  return true
}
