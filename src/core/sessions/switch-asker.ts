/**
 * Telling the one who asked for an engine switch or a move that it did not happen, when their
 * call was already answered ("moving", "switching", "waits for the turn"). A refusal the call
 * itself answers needs none of this. Every other end without a new session does: a run in the
 * background that failed, one that waited for a turn, one a restart ran again, one a person
 * cancelled or a newer pick replaced. Until 2026-12-30 those were only written on the task
 * (`engine_switch`), so the asking agent waited for a session that never came, and the message it
 * had sent along reached nobody and nobody knew.
 *
 * The asker is told once, in its task's current session, with what became of its message. A person
 * who asked reads it on the task's session (web EngineSwitchLine); Walnut's own moves follow
 * their switch themselves. tests/core/sessions/switch-asker-guard.test.ts names every place a
 * switch can end this way.
 */
import { log } from '../../logging/index.js';
import { clause, errClause } from '../../utils/format.js';
import type { EngineSwitchState, SessionRecord } from '../types.js';

/** A switch or move that ended with no new session, as its asker is told it. */
export interface SwitchEnd {
  taskId: string;
  /** Who asked (EngineSwitchState.by): only 'task:<id>' and 'caller:<session>' have a session to tell. */
  by?: string;
  /** A move to `host`, a switch to `engine`, or a transfer (another folder, a brief: neither need be new). */
  kind: 'move' | 'switch' | 'transfer';
  host?: string;
  engine?: string;
  /** Why it did not happen, with no full stop needed. */
  error: string;
  /** The asker's own words that were to start the new session. Unset: it sent none. */
  text?: string;
  /** Those words went to the task's session after all. */
  delivered?: boolean;
}

/** The longest part of the asker's message repeated to it, enough to know which one it was. */
const TEXT_SHOWN = 300;

/** The switch a failure is on record for, by the error its run threw. `reason` null: not over, the next boot runs it again. */
const recorded = new WeakMap<object, { state: EngineSwitchState; reason: string | null }>();
/** Keep `answer` as the error of a failure that is on the task already: the switch as recorded, and its plain reason. */
export function noteRecordedFailure<T>(answer: T, state: EngineSwitchState, reason: string | null): T {
  if (typeof answer === 'object' && answer !== null) recorded.set(answer, { state, reason });
  return answer;
}
const recordOf = (err: unknown) => (typeof err === 'object' && err !== null ? recorded.get(err) : undefined);
export function isRecordedFailure(err: unknown): boolean {
  return !!recordOf(err);
}
/** `as`, an error a caller answers in place of `err`, stands for the same recorded failure. */
export function sameFailure<T>(as: T, err: unknown): T {
  const r = recordOf(err);
  return r ? noteRecordedFailure(as, r.state, r.reason) : as;
}

/** The end of the switch `state` records. */
export function endOfSwitch(taskId: string, state: EngineSwitchState, error: string): SwitchEnd {
  // A move's message is often Walnut's own handoff words (no `typed`): not the asker's to hear about.
  const text = !state.move || state.typed ? (state.display_text ?? state.message) : undefined;
  return {
    taskId, ...(state.by ? { by: state.by } : {}), kind: state.move ? 'move' : state.from_engine === state.to.engine ? 'transfer' : 'switch', ...(state.to.host ? { host: state.to.host } : {}),
    engine: state.to.engine, error, ...(text?.trim() ? { text } : {}),
  };
}

/**
 * The end `err` made: the switch as recorded when it is on the task (it may carry a message an earlier ask
 * left), else what was `asked`. Null when it is no end: this server stops, and the next boot runs it again.
 */
export function endOfFailure(err: unknown, asked: Omit<SwitchEnd, 'error'>): SwitchEnd | null {
  const r = recordOf(err);
  if (r) return r.reason === null ? null : endOfSwitch(asked.taskId, r.state, r.reason);
  return { ...asked, error: errClause(err) };
}

/** A run nobody waits for ended with `err`: its asker is told, unless a restart runs it again. Never throws. */
export async function tellSwitchFailed(taskId: string, state: EngineSwitchState, err: unknown): Promise<void> {
  // Cancelled (while its summary was written, say): told by whoever did.
  if ((err as { code?: unknown } | null)?.code === 'switch_cancelled') return;
  const end = endOfFailure(err, endOfSwitch(taskId, state, ''));
  if (end) await tellSwitchAsker([end]);
}

/**
 * The session that reads for the asker now, or null (an outside caller, a session gone). An asker that is
 * on the move itself gets it on the session it leaves, whose messages go with it (conversationToContinue).
 */
async function askerSession(by: string): Promise<SessionRecord | null> {
  const { conversationToContinue } = await import('./task-session-claim.js');
  if (by.startsWith('task:')) return (await conversationToContinue(by.slice('task:'.length)))?.record ?? null;
  const sid = by.slice('caller:'.length);
  const { getSessionByClaudeId } = await import('../session-tracker.js');
  const taskId = (await getSessionByClaudeId(sid).catch(() => null))?.taskId;
  const { resolveReplyDestination } = await import('./reply-routing.js');
  return (taskId ? (await conversationToContinue(taskId))?.record : undefined) ?? (await resolveReplyDestination(sid))?.session ?? null;
}

/** One end in words: what did not happen and why, where the task is now, and what became of the message. */
async function endLine(end: SwitchEnd): Promise<string> {
  const { getTask } = await import('../task-manager.js');
  const { conversationToContinue } = await import('./task-session-claim.js');
  const { hostLabel } = await import('../transfer/transfer.js');
  const { normalizeHost } = await import('../transfer/planner.js');
  const { engineCaps, resolveEngine } = await import('../agents/engine-registry.js');
  const title = (await getTask(end.taskId).catch(() => null))?.title;
  const now = (await conversationToContinue(end.taskId).catch(() => undefined))?.record;
  const engine = (e: string | undefined) => engineCaps(resolveEngine(e as never)).displayName;
  const what = `The ${end.kind} of ${title ? `"${title}" (${end.taskId})` : end.taskId}`
    + (end.kind === 'move' ? ` to ${hostLabel(normalizeHost(end.host))}` : end.kind === 'switch' ? ` to ${engine(end.engine)}` : '');
  const stays = now ? ` It is still on ${end.kind === 'switch' ? engine(now.engine) : hostLabel(normalizeHost(now.host))}.` : '';
  const text = end.text?.trim();
  const shown = text && text.length > TEXT_SHOWN ? `${text.slice(0, TEXT_SHOWN)}...` : text;
  const words = !shown ? '' : end.delivered ? ' The message you sent with it went to its current session.'
    : ` The message you sent with it reached nobody: "${shown}"`;
  return `${what}, which you asked for, did not happen: ${clause(end.error)}.${stays}${words}`;
}

/**
 * Tell the asker of `ends` (one asker's: a team move has several) in one notice that starts a turn,
 * for it counted on them. The session told, or null when there is none. Never throws.
 */
export async function tellSwitchAsker(ends: readonly SwitchEnd[]): Promise<string | null> {
  const first = ends[0];
  // A person reads the task's own line; Walnut's own moves follow theirs.
  if (!first?.by || !/^(?:task|caller):/.test(first.by)) return null;
  try {
    const target = await askerSession(first.by);
    if (!target) {
      log.session.warn('engine switch: it did not happen, and its asker has no session to tell', { taskIds: ends.map((e) => e.taskId), by: first.by });
      return null;
    }
    const lines = await Promise.all(ends.map(endLine));
    const lost = ends.some((e) => e.text && !e.delivered);
    const { buildWalnutMessage } = await import('../peers/walnut-message-tag.js');
    const text = buildWalnutMessage({
      kind: 'notification',
      attrs: {
        from: 'Walnut', 'about-task': first.taskId, outcome: first.kind === 'move' ? 'move-failed' : 'switch-failed', note: 'automated Walnut status notice',
      },
      body: `${lines.join('\n')}\nNothing tries it again by itself: ask again if it is still wanted${lost ? ', or give the message to the task where it is with task_send' : ''}.`,
    });
    const { deliverToSession } = await import('./session-send-core.js');
    await deliverToSession(target, { busText: text, enqueueText: text, source: 'walnut-notify', ...(target.taskId ? { taskId: target.taskId } : {}) });
    log.session.info('engine switch: its asker was told it did not happen', { taskIds: ends.map((e) => e.taskId), by: first.by, sessionId: target.claudeSessionId });
    return target.claudeSessionId;
  } catch (err) {
    log.session.warn('engine switch: its asker could not be told it did not happen', { taskIds: ends.map((e) => e.taskId), by: first.by, error: err instanceof Error ? err.message : String(err) });
    return null;
  }
}
