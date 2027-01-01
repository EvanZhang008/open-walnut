/**
 * A transfer keeps its task (decided 2026-12-18): it never continues in a different one.
 *
 * The Transfer dialog and task_transfer pick an engine, a host, a folder, how the
 * conversation goes and the model, effort and mode. Each pick maps onto a path that
 * works inside the task, so its id, conversation, requests, queue and Board stay:
 *
 *   another host                    -> a move (engine-switch.ts, as task_move), work and all
 *   another engine                  -> an engine switch, on the same host
 *   another folder, or a brief      -> a new session of the same engine in the same task
 *   only model, effort or mode      -> applied to the running session, no new session
 *   nothing differs                 -> 400 nothing_to_transfer
 *
 * planner.ts still checks the pick (host, engine on that host, folder, effort and mode);
 * the switch's own checks follow (sign-in, a setting, a running turn).
 */
import { randomUUID } from 'node:crypto';
import { log } from '../../logging/index.js';
import type { Task } from '../types.js';
import { LOCAL_HOST, normalizeHost, planTransfer, TransferError, type TransferRequest } from './planner.js';
import { expandHome, hostLabel, type TransferResult } from './transfer.js';
import { hostDisplayNameFor, inHostNames } from '../hosts/host-display-name.js';
import { readHostProfile } from '../hosts/host-profile.js';
import { sameFailure } from '../sessions/switch-asker.js';

/** What a host move starts with when the asker typed nothing. A finished task gets none: it moves without a turn. */
const MOVE_TEXT = 'Continue the work from where it stood.';

export async function transferInTask(req: TransferRequest, transferId = `xf-${randomUUID()}`): Promise<TransferResult> {
  const tm = await import('../task-manager.js');
  let task: Task;
  try {
    task = await tm.getTask(req.taskId);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new TransferError(msg, msg.includes('No task found') ? 404 : 400, 'task_not_found');
  }
  const { taskConversation } = await import('../sessions/task-session-claim.js');
  const session = await taskConversation(task.id);
  if (!session) throw new TransferError('This task has no conversation to move yet. Start it first, then move it.', 409, 'no_conversation', { detail: 'task_move sets the host it will start on, task_start starts it' });
  const { getConfig } = await import('../config-manager.js');
  const hosts = (await getConfig()).hosts ?? {};
  const known = new Set(Object.entries(hosts).filter(([, h]) => (h as { enabled?: boolean }).enabled !== false).map(([k]) => k));
  // A `~/` folder is the target host's home (as the old transfer read it), before it is compared or used.
  const targetHost = normalizeHost(req.host !== undefined ? req.host : session.host);
  const named = req.cwd && req.cwd !== 'auto' && req.cwd.startsWith('~') ? expandHome(req.cwd, targetHost, await readHostProfile(targetHost).catch(() => null)) : req.cwd;
  const plan = planTransfer(task, session, { ...req, ...(named ? { cwd: named } : {}) }, known);
  // A session cannot loosen the task's mode past its own through a transfer (delegated-mode.ts).
  if ((req.callerSid || req.callerUnproven) && req.permissionMode && req.permissionMode !== session.mode) {
    const { capStartMode } = await import('../sessions/delegated-mode.js');
    try { await capStartMode(req.callerSid, req.permissionMode, { unproven: req.callerUnproven }); }
    catch (err) { throw new TransferError(err instanceof Error ? err.message : String(err), 403, 'mode_above_caller'); }
  }
  // A task kept local goes to a machine other people use only on the user's word (private-consent.ts): task_move takes it.
  if ((req.callerSid || req.callerUnproven) && plan.changesHost) {
    const { PRIVATE_NEEDS_OK, newOnSharedHost } = await import('./private-consent.js');
    if (await newOnSharedHost(task, plan.target.host)) throw new TransferError('This task is kept local and other people use that machine too, so it moves there only on the user\'s own word.', 403, PRIVATE_NEEDS_OK, { hint: 'Move it with task_move and the user\'s words for it in user_request.' });
  }
  const cwd = plan.target.cwd === 'auto' ? undefined : plan.target.cwd;
  const newFolder = !!cwd && cwd !== plan.source.cwd;
  const brief = plan.mode === 'brief';
  const base = { taskId: task.id, title: task.title, sourceTaskId: task.id, sourceCompleted: false, sameTask: true as const };
  log.session.info('transfer: in the task', {
    transferId, taskId: task.id, sessionId: session.claudeSessionId,
    from: { engine: plan.source.engine, host: plan.source.host, cwd: plan.source.cwd },
    to: { engine: plan.target.engine, host: plan.target.host, cwd: plan.target.cwd }, brief,
  });

  if (!plan.changesHost && !plan.changesEngine && !newFolder && !brief) {
    return { ...base, ...(await applyLive(session.claudeSessionId, req, !!req.callerSid)), target: { engine: plan.target.engine, host: plan.target.host, cwd: plan.source.cwd } };
  }

  // A move into a named folder runs the session in a folder that already holds the work there (a checkout
  // of its own); a folder the host lacks would be an empty one beside the work the move set up.
  if (plan.changesHost && cwd) {
    const { pathsOnHost } = await import('../hosts/named-paths.js');
    const seen = await pathsOnHost(plan.target.host, [cwd]).catch(() => null);
    if (seen?.missing.includes(cwd)) {
      throw new TransferError(`${cwd} does not exist on ${plan.target.host === LOCAL_HOST ? hostLabel(LOCAL_HOST) : await hostDisplayNameFor(plan.target.host)}. Pick "Let Walnut choose": the move sets the task's work up in its task directory there.`, 400, 'bad_cwd');
    }
  }
  const { requestEngineSwitch, EngineSwitchError } = await import('../sessions/engine-switch.js');
  const { defaultCarry } = await import('../sessions/engine-switch-loss.js');
  const message = req.message?.trim() ? req.message : plan.changesHost && task.phase !== 'COMPLETE' ? MOVE_TEXT : undefined;
  try {
    const r = await requestEngineSwitch({
      taskId: task.id, engine: plan.target.engine,
      ...(plan.changesHost ? { host: plan.target.host } : {}),
      ...(cwd && (newFolder || plan.changesHost) ? { cwd } : {}),
      ...(brief ? { brief: true } : req.mode ? {} : await defaultCarry()),
      ...(req.model ? { model: req.model } : {}),
      ...(req.effort ? { effort: req.effort } : {}),
      ...(req.permissionMode ? { permissionMode: req.permissionMode } : {}),
      ...(message ? { message } : {}),
      ...(req.callerSid ? { callerSid: req.callerSid } : {}),
      ...(req.callerUnproven ? { callerUnproven: true } : {}),
      // Who asked, as the route judged it; the default move words are Walnut's own (as task_move's Move).
      source: !req.message?.trim() && plan.changesHost ? 'task-move' : req.source ?? 'transfer',
    });
    const now = r.state === 'done' && r.sessionId ? await taskConversation(task.id).catch(() => null) : null;
    // While it waits for the running turn nothing is decided yet: where it lands and how the conversation goes come with the result.
    const waits = r.state === 'pending';
    // Where it runs: as the task reads it once done, the folder asked for, else the old one only on the same host.
    const landed = now?.cwd ?? cwd ?? (waits || plan.changesHost ? undefined : plan.source.cwd);
    return {
      ...base, switchState: r.state, switchId: r.switchId,
      ...(r.sessionId ? { sessionId: r.sessionId } : {}),
      ...(waits ? {} : { history: brief || r.summary ? 'brief' as const : r.resumed ? 'resumed' as const : 'carried' as const }),
      target: {
        engine: r.engine, host: r.host, ...(landed ? { cwd: landed } : {}),
        ...(req.model ? { model: req.model } : {}), ...(req.effort ? { effort: req.effort } : {}),
        ...(req.permissionMode ? { permissionMode: req.permissionMode } : {}),
      },
      ...(r.transcriptPath ? { transcriptPath: r.transcriptPath } : {}),
      ...(r.moved?.length ? { moved: r.moved } : {}),
    };
  } catch (err) {
    // The switch's refusals keep their words, status and code (a sign-in, a running switch, a setting).
    if (err instanceof EngineSwitchError) throw sameFailure(new TransferError(err.message, err.status, err.code, err.detail), err);
    // Written below for a log: the hosts by the names a person knows them by.
    if (err instanceof Error) {
      const said = await inHostNames(err.message, [plan.source.host, plan.target.host]);
      if (said !== err.message) err.message = said;
    }
    throw err;
  }
}

/** Only the model, effort or mode differ: the running session takes them, no new session. */
async function applyLive(sessionId: string, req: TransferRequest, byAgent: boolean): Promise<Pick<TransferResult, 'history' | 'sessionId' | 'switchState'>> {
  const { SessionControlError } = await import('../sessions/session-controls.js');
  const asTransfer = (err: unknown): unknown =>
    err instanceof SessionControlError ? new TransferError(err.message, err.statusCode, 'control_refused') : err;
  if (!req.model && !req.effort && !req.permissionMode) {
    throw new TransferError('Nothing would change: pick another engine, host, folder, model, effort or permission mode.', 400, 'nothing_to_transfer');
  }
  // One after another (the effort a model takes depends on the model): a refusal says what already changed.
  const done: string[] = [];
  const step = async (what: string, run: () => Promise<unknown>) => {
    try { await run(); done.push(what); } catch (err) {
      if (done.length && err instanceof Error) err.message = `${err.message} (already changed: ${done.join(', ')})`;
      throw asTransfer(err);
    }
  };
  const controls = await import('../sessions/session-controls.js');
  if (req.model) await step(`the model to ${req.model}`, () => controls.applySessionModelChange(sessionId, req.model, { choice: byAgent ? 'agent' : 'person' }));
  if (req.effort) await step(`the effort to ${req.effort}`, () => controls.applySessionEffortChange(sessionId, req.effort));
  if (req.permissionMode) {
    const { changeSessionModeOf } = await import('../sessions/session-lifecycle.js');
    await step(`the mode to ${req.permissionMode}`, () => changeSessionModeOf(sessionId, req.permissionMode!));
  }
  // The words typed with it go to the session that now runs with them, as any message to it.
  if (req.message?.trim()) {
    const { performSessionSend } = await import('../sessions/session-send-core.js');
    await performSessionSend({
      to: sessionId, text: req.message, expectReply: false, title: 'The next step after the settings change',
      ...(req.callerSid ? { callerSid: req.callerSid } : {}), ...(req.source ? { source: req.source } : {}),
    }).catch((err: unknown) => {
      const why = err instanceof Error ? err.message : String(err);
      throw new TransferError(`The message was not sent: ${why} (already changed: ${done.join(', ')})`, (err as { status?: number }).status ?? 502, 'message_not_sent');
    });
  }
  return { history: 'live', sessionId, switchState: 'done' };
}
