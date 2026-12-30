/**
 * A move that would leave part of the conversation behind does not happen. A move that carries the
 * conversation as text cuts its oldest turns when it does not fit the new session's window, and a
 * conversation an earlier move carried is ONE turn there, so a second move could drop all of it and
 * say so only in a count. It is worked out before the old session is touched, for every way to ask
 * (web, phone, op), and once more over what the move really read (engine-switch.ts prepare).
 *
 * Not asked of: a switch of engine in place, a move that starts from a handoff brief (the user chose
 * it), one that continues the transcript itself (engine-switch-records.ts), and a lost host's (its
 * task has nowhere else to go on; its new session is told what is missing, host-lost.ts).
 */
import { log } from '../../logging/index.js';
import { thisMachine } from '../own-machine.js';
import { resolveEngine } from '../agents/engine-registry.js';
import { LOCAL_HOST } from '../transfer/planner.js';
import type { EngineSwitchState, SessionEngine, SessionRecord } from '../types.js';
import { CARRY_WINDOW_SHARE, estimateTokens, readActiveContext, renderCarriedContext, targetWindowTokens, type ActiveContext } from './engine-switch-context.js';
import { carriesRecords, resumeTranscriptOn } from './engine-switch-records.js';
import { CONVERSATION_LOSS_CODE } from './switch-flight.js';

/** What the header and the move's own lines around the turns may take. */
const HEADER_TOKENS = 2_000;

type MakeError = (message: string, status: number, code: string) => Error;

/** Why part of the conversation would stay behind; `words` say it. */
export interface Shortfall { why: 'too_long' | 'start_unreadable' | 'unread'; words: string }

/** Whether losing part of the conversation stops this run. */
export function guardsConversation(state: Pick<EngineSwitchState, 'move' | 'brief' | 'from_host_lost'>): boolean {
  return !!state.move && !state.brief && !state.from_host_lost;
}

const k = (tokens: number): string => `${Math.max(1, Math.round(tokens / 1000))}K`;

/**
 * Why `ctx` does not go whole into a window of `windowTokens`, or null when it does. `unread`: a context
 * an earlier switch left that the session never read; it goes along too.
 */
export async function carryShortfall(
  ctx: ActiveContext, o: { from?: SessionEngine; to: SessionEngine; windowTokens: number; unread?: string },
): Promise<Shortfall | null> {
  if (ctx.missing) return { why: 'start_unreadable', words: 'this conversation\'s file is too large to read back to its start, so its older part would be lost' };
  const meta = { fromEngine: resolveEngine(o.from), toEngine: o.to, compacted: ctx.compacted };
  const budget = Math.floor(o.windowTokens * CARRY_WINDOW_SHARE);
  const extra = HEADER_TOKENS + (o.unread ? estimateTokens(o.unread) : 0);
  // The very cut the new session's text would get (renderCarriedContext), so the two never disagree.
  if (extra < budget && !(await renderCarriedContext(ctx.messages, meta, budget - extra)).partial) return null;
  const needs = (await renderCarriedContext(ctx.messages, meta, Infinity)).tokens + extra;
  return { why: o.unread ? 'unread' : 'too_long', words: `this conversation is too long to go along whole (about ${k(needs)} tokens; the new session has room for ${k(budget)}), so its older part would be lost` };
}

/**
 * `short` as the task's failed switch says it (`words`) and as the caller's answer (`as`), each with a way on that is
 * true of this case. `late`: found once the work was copied; the session is put back, the copies stay.
 */
export function lossRefusal(short: Shortfall | null, host: string, make: MakeError, late = false): { words: Error; as: Error } {
  const where = host === LOCAL_HOST ? thisMachine() : host;
  const way = short?.why === 'unread'
    ? 'Part of it came with an earlier move and the session has not read it yet: send it a message first, then move it'
    : short?.why === 'start_unreadable'
      ? 'To move it without that part, choose "Start from a brief" in Transfer: the brief and the transcript file that goes along hold only the newest part, and the session\'s own file stays where it is'
      : 'To move it without that part, choose "Start from a brief" in Transfer: Walnut writes the brief from the newest part, and the whole transcript goes along as a file';
  const words = `${short?.words ?? 'this conversation is too long to go along whole, so its older part would be lost'}. The task stays where it was${late ? `, and what was already copied to ${where} is not used` : ''}. ${way}`;
  const agent = short?.why === 'unread' ? '' : ' (An agent: task_transfer with mode=brief.)';
  return { words: new Error(words), as: make(`The move to ${where} did not happen: ${words}.${agent}`, 409, CONVERSATION_LOSS_CODE) };
}

/** The move `state` that would lose part of the conversation, before anything changes; null when none would. */
export async function lossPreflight(
  old: SessionRecord, state: EngineSwitchState, to: { engine: SessionEngine; host: string }, model: () => Promise<string | undefined>, make: MakeError,
): Promise<{ words: Error; as: Error } | null> {
  if (!guardsConversation(state)) return null;
  // One that continues the transcript itself loses nothing. When that falls through later, prepare's own check holds.
  if (carriesRecords(state, old.engine, to.engine) && (await resumeTranscriptOn(to.host)).ok) return null;
  const { getSessionByClaudeId, getSessionsForTask } = await import('../session-tracker.js');
  const [ctx, named, rows, now] = await Promise.all([
    readActiveContext(old), model(), old.taskId ? getSessionsForTask(old.taskId) : [], getSessionByClaudeId(old.claudeSessionId),
  ]);
  const windowTokens = await targetWindowTokens(to.engine, named, to.host, rows);
  const short = await carryShortfall(ctx, { from: old.engine, to: to.engine, windowTokens, ...(now?.switchContext?.text ? { unread: now.switchContext.text } : {}) });
  if (!short) return null;
  log.session.warn('task move: refused, part of the conversation would be lost', { sessionId: old.claudeSessionId, switchId: state.id, to: to.host, windowTokens, why: short.words });
  return lossRefusal(short, to.host, make);
}
