/**
 * How a move takes the conversation along: whole when it fits the new session's window, else as a summary the
 * session itself writes first (handoff-summary.ts, the `move_writes_summary` experiment). With no summary to
 * write (the experiment off, neither writer could), a move that would leave part of it behind does not happen:
 * text that does not fit loses its oldest part, and a count of turns in the result told nobody. It is worked
 * out before the old session is touched, for every way to ask (web, phone, op), and once more over what the
 * move really read (engine-switch.ts prepare).
 *
 * A lost host's conversation (host-lost.ts) never holds its move: its task has nowhere else to go on, so with
 * no summary its newest part goes and the new session is told what is missing. A switch of engine in place is
 * never refused for it. A move that continues the transcript itself (engine-switch-records.ts) takes it whole.
 */
import { log } from '../../logging/index.js';
import { thisMachine } from '../own-machine.js';
import { resolveEngine } from '../agents/engine-registry.js';
import { LOCAL_HOST } from '../transfer/planner.js';
import type { EngineSwitchState, SessionEngine, SessionRecord } from '../types.js';
import { carryBudget, readActiveContext, readCachedContext, renderCarriedContext, targetWindowTokens, type ActiveContext } from './engine-switch-context.js';
import { carriesRecords, continuesOn } from './engine-switch-records.js';
import { CONVERSATION_LOSS_CODE } from './switch-flight.js';
import { estimateTokens } from './token-estimate.js';

/** What the header and the move's own lines around the turns may take. */
const HEADER_TOKENS = 2_000;

type MakeError = (message: string, status: number, code: string) => Error;

/** Why the conversation does not go whole; `words` say it. */
export interface Shortfall { why: 'too_long' | 'start_unreadable' | 'unread' | 'no_copy'; words: string }

/**
 * Whether losing part of the conversation stops this run. A lost host's never does, unless its asker wants all of it
 * or nothing (`carry: 'whole'`).
 */
export function guardsConversation(state: Pick<EngineSwitchState, 'move' | 'brief' | 'from_host_lost' | 'carry'>): boolean {
  return !!state.move && !state.brief && (!state.from_host_lost || state.carry === 'whole');
}

/** Whether a conversation that does not go whole is summarised first instead of refused. */
export async function writesSummary(): Promise<boolean> {
  try {
    const [{ getConfig }, { experimentalEnabled }] = await Promise.all([import('../config-manager.js'), import('../experimental.js')]);
    return experimentalEnabled((await getConfig({ view: true })).experimental, 'move_writes_summary');
  } catch { return false; }
}

/**
 * How a move, a transfer or a person's switch of engine whose asker picked no way takes the conversation (the `move_summary_first` experiment):
 * `summary`, as a pick of its own (never `brief`, someone's own choice), so a summary nobody could write leaves it whole.
 */
export async function defaultCarry(): Promise<{ carry?: 'summary' }> {
  try {
    const [{ getConfig }, { experimentalEnabled }] = await Promise.all([import('../config-manager.js'), import('../experimental.js')]);
    const flags = (await getConfig()).experimental;
    return experimentalEnabled(flags, 'move_summary_first') && experimentalEnabled(flags, 'move_writes_summary') ? { carry: 'summary' } : {};
  } catch { return {}; }
}

/** Whether this run's session writes a summary though the conversation may fit: a lost host's cannot, so what Walnut holds goes as it is. */
export function summaryFirst(state: Pick<EngineSwitchState, 'carry' | 'from_host_lost'>): boolean {
  return state.carry === 'summary' && !state.from_host_lost;
}

/**
 * Whether a switch of engine on the same machine goes on without the default summary: the session answered nothing
 * yet, so there is nothing to sum up, or the engine's earlier session here takes only the turns it missed
 * (engine-switch-resume.ts), which keeps more than a summary would.
 */
export async function switchNeedsNoSummary(
  old: SessionRecord, state: Pick<EngineSwitchState, 'move' | 'carry' | 'to'>, to: { engine: SessionEngine; host: string }, model: () => Promise<string | undefined>,
): Promise<boolean> {
  if (state.move) return false;
  const activeCtx = await readActiveContext(old);
  if (!activeCtx.missing && !activeCtx.compacted && !activeCtx.messages.some((m) => m.role === 'assistant')) return true;
  if (!old.taskId) return false;
  const [{ getSessionsForTask }, { planResume }, { getTask }, { folderRunIn }] = await Promise.all([
    import('../session-tracker.js'), import('./engine-switch-resume.js'), import('../task-manager.js'), import('./engine-switch-place.js'),
  ]);
  const [rows, named, task] = await Promise.all([getSessionsForTask(old.taskId), model(), getTask(old.taskId)]);
  const { plan } = await planResume({
    active: old, activeCtx, rows, ...to, cwd: state.to.cwd ?? await folderRunIn(task, old), model: named, windowTokens: await targetWindowTokens(to.engine, named, to.host, rows),
  });
  return !!plan;
}

/** Whether a waiting move takes the conversation the way this ask picks; one that picked nothing takes the waiting one's. */
export function sameCarry(ask: { brief?: boolean; carry?: EngineSwitchState['carry'] }, waiting: Pick<EngineSwitchState, 'brief' | 'carry'>): boolean {
  if (ask.brief) return !!waiting.brief || waiting.carry === 'summary';
  return ask.carry !== 'whole' || waiting.carry === 'whole';
}

const k = (tokens: number): string => `${Math.max(1, Math.round(tokens / 1000))}K`;

/**
 * Why `ctx` does not go whole into a window of `windowTokens`, or null when it does. `unread`: a context
 * an earlier switch left that the session never read; it goes along too.
 */
export async function carryShortfall(
  ctx: ActiveContext, o: { from?: SessionEngine; to: SessionEngine; windowTokens: number; unread?: string },
): Promise<Shortfall | null> {
  if (ctx.source === 'history-cache' && ctx.messages.length === 0 && !o.unread) {
    return { why: 'no_copy', words: 'the machine this conversation ran on cannot be reached and Walnut holds no copy of it, so all of it would be lost' };
  }
  if (ctx.missing) return { why: 'start_unreadable', words: 'this conversation\'s file is too large to read back to its start, so its older part would be lost' };
  const meta = { fromEngine: resolveEngine(o.from), toEngine: o.to, compacted: ctx.compacted };
  const budget = carryBudget(o.to, o.windowTokens);
  const extra = HEADER_TOKENS + (o.unread ? estimateTokens(o.unread) : 0);
  // The very cut the new session's text would get (renderCarriedContext), so the two never disagree.
  if (extra < budget && !(await renderCarriedContext(ctx.messages, meta, budget - extra)).partial) return null;
  const needs = (await renderCarriedContext(ctx.messages, meta, Infinity)).tokens + extra;
  return { why: o.unread ? 'unread' : 'too_long', words: `this conversation is too long to go along whole (about ${k(needs)} tokens; the new session has room for ${k(budget)}), so its older part would be lost` };
}

/**
 * `short` as the task's failed switch says it (`words`) and as the caller's answer (`as`), each with a way on that is
 * true of this case. `late`: found once the work was copied; the session is put back, the copies stay. `summary`:
 * `failed` when none could be written, `next` when one is written on the next try (it grew too long since the ask).
 */
export function lossRefusal(short: Shortfall | null, host: string, make: MakeError, o: { late?: boolean; summary?: 'failed' | 'next' } = {}): { words: Error; as: Error } {
  const where = host === LOCAL_HOST ? thisMachine() : host;
  const why = short?.words ?? 'this conversation is too long to go along whole, so its older part would be lost';
  const way = o.summary === 'next'
    ? 'Move it again: its session then writes a summary of it first'
    : short?.why === 'unread'
      ? 'Part of it came with an earlier move and the session has not read it yet: send it a message first, then move it'
      : short?.why === 'no_copy'
        ? 'Wait until that machine is back, or move it without asking for all of the conversation'
        : short?.why === 'start_unreadable'
        ? 'To move it without that part, choose "Start from a brief" in Transfer: the brief and the transcript file that goes along hold only the newest part, and the session\'s own file stays where it is'
        : 'To move it without that part, choose "Start from a brief" in Transfer: Walnut writes the brief from the newest part, and the whole transcript goes along as a file';
  const words = `${why}${o.summary === 'failed' ? ', and no summary of it could be written (moving it again tries once more)' : ''}. The task stays where it was${o.late ? `, and what was already copied to ${where} is not used` : ''}. ${way}`;
  const agent = short?.why === 'unread' || short?.why === 'no_copy' || o.summary === 'next' ? '' : ' (An agent: task_transfer with mode=brief.)';
  return { words: new Error(words), as: make(`The move to ${where} did not happen: ${words}.${agent}`, 409, CONVERSATION_LOSS_CODE) };
}

/** The last move of `sid` was to continue its transcript itself, could not after all, and was too long as text: found with the work copied. */
export function fellThrough(last: EngineSwitchState | undefined, sid: string): boolean {
  return last?.state === 'failed' && !!last.move && !!last.old_stopped && last.error_code === CONVERSATION_LOSS_CODE && last.from_session_id === sid;
}

/**
 * What of the conversation would not go whole with this move, worked out before anything changes; null when all
 * of it goes. Not asked of a switch in place, nor of a move that continues the transcript itself: when that falls
 * through later, prepare's own check holds, and the next try is planned as text (`as_text`, fellThrough).
 */
export async function moveShortfall(
  old: SessionRecord, state: Pick<EngineSwitchState, 'move' | 'carry_records' | 'from_host_lost' | 'as_text' | 'same_conversation'>, to: { engine: SessionEngine; host: string }, model: () => Promise<string | undefined>,
): Promise<Shortfall | null> {
  if (!state.move) return null;
  if (!state.as_text && carriesRecords(state, old.engine, to.engine) && (await continuesOn(to.host, old, !!state.same_conversation)).ok) return null;
  const { getSessionByClaudeId, getSessionsForTask } = await import('../session-tracker.js');
  const [ctx, named, rows, now] = await Promise.all([
    state.from_host_lost ? readCachedContext(old) : readActiveContext(old), model(), old.taskId ? getSessionsForTask(old.taskId) : [], getSessionByClaudeId(old.claudeSessionId),
  ]);
  const windowTokens = await targetWindowTokens(to.engine, named, to.host, rows);
  const short = await carryShortfall(ctx, { from: old.engine, to: to.engine, windowTokens, ...(now?.switchContext?.text ? { unread: now.switchContext.text } : {}) });
  if (short) log.session.info('task move: the conversation does not go along whole', { sessionId: old.claudeSessionId, to: to.host, windowTokens, why: short.words });
  return short;
}
