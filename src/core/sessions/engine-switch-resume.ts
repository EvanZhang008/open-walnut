/**
 * Switching back to an engine the task used before, reusing its prompt cache when the
 * old session's history still matches; otherwise a new session is created.
 *
 * The task's latest earlier session on the target engine is resumed, given only the
 * turns it missed, when its history is still an exact prefix of the task's
 * conversation. That holds when all of these hold, each read from a record, never
 * guessed:
 *   - it ran on the same host, in the same directory, and no other model was picked;
 *   - its engine can load an old session (Claude Code always; an ACP engine only when its
 *     adapter said `loadSession` for that session: Gemini's cannot);
 *   - the context it holds now has the fingerprint recorded when the task left it
 *     (`leftContext`), so nothing in it changed (no compaction, edit or rewind);
 *   - every session after it took over from the one before with the whole context
 *     (a start that left no turn out, or a resume), and none was compacted since;
 *   - its context plus the missed turns fit its window.
 * Otherwise the switch starts a new session with the full current context, as
 * before; the reason is logged either way.
 */
import { createHash } from 'node:crypto';
import type { SessionHistoryMessage } from '../session-history.js';
import type { EngineSwitchState, SessionEngine, SessionRecord, SwitchResume } from '../types.js';
import { log } from '../../logging/index.js';
import type { EngineSwitchResult } from './engine-switch.js';
import { landHeldRows, noteCameBack, stashSwitchContext, type HeldRow } from './engine-switch-io.js';
import { engineCaps, isAcpEngine, resolveEngine } from '../agents/engine-registry.js';
import { normalizeHost } from '../transfer/planner.js';
import { isSupersededSession } from './engine-switch-marker.js';
import { takeoverPlace } from './engine-switch-place.js';
import { carryPersonStop } from './person-stop.js';
import { neverGotMessage } from './turn-evidence.js';
import { transcriptPointer } from './transcript-pointer.js';
import {
  carryBudget, ENGINE_SWITCH_HINT, readActiveContext, renderOwnTurns, turnCount, turnsIn, type ActiveContext,
} from './engine-switch-context.js';
import { estimateTokens } from './token-estimate.js';

const tick = () => new Promise<void>((r) => setImmediate(r));

/** The person's and the model's words and tool calls of a context, hashed (system rows and tool results left out). */
export async function contextFingerprint(messages: readonly SessionHistoryMessage[]): Promise<{ fingerprint: string; messages: number }> {
  const h = createHash('sha256');
  let n = 0;
  for (const [i, m] of messages.entries()) {
    if (i % 500 === 499) await tick();
    if (m.role !== 'user' && m.role !== 'assistant') continue;
    n++;
    h.update(`${m.role}\0${m.text ?? ''}\0`);
    for (const hint of m.hints ?? []) h.update(`${hint.kind}\0${hint.text}\0`);
    for (const t of m.tools ?? []) h.update(`${t.name}\0${JSON.stringify(t.input ?? {})}\0`);
    h.update('\n');
  }
  return { fingerprint: h.digest('hex').slice(0, 40), messages: n };
}

export interface ResumePlan {
  prev: SessionRecord;
  /** The hint body: the turns it missed, every later session's own turns in order. */
  text: string;
  missedTurns: number;
  tokens: number;
}

const MAX_LINKS = 64;

function hasSwitchHint(m: SessionHistoryMessage): boolean {
  return m.role === 'user' && !!m.hints?.some((h) => h.kind === ENGINE_SWITCH_HINT);
}

/**
 * The rows a resumed session got since it was taken up again, told by what it held when it was left before that
 * (`leftContext`), or null when that is not known: no record, its history changed, or it was left again since.
 */
export async function sinceLeft(ctx: ActiveContext, rec: SessionRecord): Promise<SessionHistoryMessage[] | null> {
  const left = rec.leftContext;
  if (!left || !rec.resumedBySwitch || !(Date.parse(left.at) <= Date.parse(rec.resumedBySwitch.at))) return null;
  let n = 0;
  let end = 0;
  for (; end < ctx.messages.length && n < left.messages; end++) if (ctx.messages[end].role === 'user' || ctx.messages[end].role === 'assistant') n++;
  if (n < left.messages || (await contextFingerprint(ctx.messages.slice(0, end))).fingerprint !== left.fingerprint) return null;
  return ctx.messages.slice(end);
}

/**
 * A session's own part of the task's conversation since it took over: all of it for a
 * session a switch started; from its latest resume message on for one a switch
 * resumed. Null when that part is not intact (compacted since, or the resume message
 * is gone from its context).
 */
function ownPart(ctx: ActiveContext, resumed: boolean): SessionHistoryMessage[] | null {
  if (!resumed) return ctx.compacted || ctx.missing ? null : ctx.messages;
  let at = -1;
  for (let i = ctx.messages.length - 1; i >= 0; i--) if (hasSwitchHint(ctx.messages[i])) { at = i; break; }
  if (at < 0) return null;
  const own = ctx.messages.slice(at);
  return own.some((m) => m.role === 'system' && m.systemVariant === 'compact') ? null : own;
}

/**
 * How many turns `old` had of its own since it took the task over (since its start, for the task's first
 * session), for the line that stands for that stretch in the chat. `waits`: it still holds the context it took
 * over, so no message reached it. Undefined when it cannot be told: compacted since, read only in part, a
 * transcript that continues another session's, or none found in a session that got messages: 0 takes the
 * stretch off the chat, and what was said there would stand nowhere. A session taken up again and left before a
 * message reached it holds no resume message of that time: its last one is an earlier stretch's. A stretch where only Walnut's own notes
 * began a turn (the words still to answer at the switch) counts those: it holds an answer.
 */
export async function ownTurns(old: SessionRecord, ctx: ActiveContext, waits: boolean): Promise<number | undefined> {
  if (waits) return 0;
  if (ctx.source === 'history-cache') return undefined;
  if (!old.resumedBySwitch && old.engineSwitch?.carriedAs === 'transcript') return undefined;
  const own = await sinceLeft(ctx, old) ?? ownPart(ctx, !!old.resumedBySwitch);
  if (!own) return undefined;
  if (old.resumedBySwitch && own.length === 0) return 0;
  return turnCount(own) || turnsIn(own) || (neverGotMessage(old) ? 0 : undefined);
}

/** The most resumes kept beside the latest one. */
const EARLIER_RESUMES_MAX = 100;

/** The resume record of a session taken up again now, the ones before it kept in order. */
function nextResume(before: SessionRecord['resumedBySwitch'], now: SwitchResume): NonNullable<SessionRecord['resumedBySwitch']> {
  const { marks: _marks, earlier = [], ...last } = before ?? { at: '' };
  const all = last.at ? [...earlier, last as SwitchResume] : earlier;
  return { ...now, marks: true, ...(all.length ? { earlier: all.slice(-EARLIER_RESUMES_MAX) } : {}) };
}

async function contextTokens(messages: readonly SessionHistoryMessage[]): Promise<number> {
  let n = 0;
  for (const [i, m] of messages.entries()) {
    if (i % 500 === 499) await tick();
    n += estimateTokens(m.text ?? '');
    for (const h of m.hints ?? []) n += estimateTokens(h.text);
    for (const t of m.tools ?? []) n += estimateTokens(JSON.stringify(t.input ?? {})) + estimateTokens(t.result ?? '');
  }
  return n;
}

/**
 * A session an engine switch started that an older Walnut took off its task: its first turn failed,
 * so it read as holding no conversation, and the next switch started a bare session in its place
 * (2026-11-24, fixed in sessionHasNoConversation). Its row keeps the task in `legacyTaskId`; the
 * chain of switches goes on through it to the bare start that replaced it.
 */
function detachedBySwitch(rec: SessionRecord, taskId: string | undefined): boolean {
  return !!taskId && !rec.taskId && rec.legacyTaskId === taskId && !!rec.engineSwitch;
}

async function detachedLink(sessionId: string, taskId: string | undefined): Promise<SessionRecord | undefined> {
  const { getSessionByClaudeId } = await import('../session-tracker.js');
  const rec = await getSessionByClaudeId(sessionId).catch(() => undefined);
  return rec && detachedBySwitch(rec, taskId) ? rec : undefined;
}

/** The task's session started first after `lost`: the bare start that replaced it. */
function bareStartAfter(lost: SessionRecord, rows: readonly SessionRecord[]): SessionRecord | undefined {
  const since = lost.startedAt ?? '';
  return rows
    .filter((r) => r.claudeSessionId !== lost.claudeSessionId && (r.startedAt ?? '') > since)
    .sort((a, b) => (a.startedAt ?? '').localeCompare(b.startedAt ?? ''))[0];
}

/** One stretch of the task on a session, from its takeover until that session's next one (`until`, none: no end). */
interface Stretch { rec: SessionRecord; from: number; until: number }

/**
 * The stretches after the task last left `prev`, in order, from the takeovers every session keeps. The links between
 * sessions (`supersededBy`) name only the last one each was left for: a session taken up again in between stands once
 * there, and what ran on the engine it came back from stood nowhere. Null when they do not lead from `prev` to
 * `active` one after the other (a start no switch made, more takeovers than are kept).
 */
export function stretchesAfter(prev: SessionRecord, active: SessionRecord, rows: readonly SessionRecord[]): Stretch[] | null {
  const all = rows.flatMap((rec) => [rec.engineSwitch, ...(rec.resumedBySwitch?.earlier ?? []), rec.resumedBySwitch]
    .flatMap((t) => (t && Number.isFinite(Date.parse(t.at)) ? [{ rec, left: t.fromSessionId, at: Date.parse(t.at) }] : [])))
    .sort((a, b) => a.at - b.at);
  const first = all.map((t) => t.left).lastIndexOf(prev.claudeSessionId);
  if (first < 0) return null;
  const seq = all.slice(first);
  if (seq.some((t, i) => i > 0 && t.left !== seq[i - 1].rec.claudeSessionId) || seq[seq.length - 1].rec.claudeSessionId !== active.claudeSessionId) return null;
  return seq.map((t, i) => ({
    rec: t.rec, from: t.at, until: seq.slice(i + 1).find((n) => n.rec.claudeSessionId === t.rec.claudeSessionId)?.at ?? Infinity,
  }));
}

/** A takeover is written within this of the first row after it: two clocks, and a record written beside the send. */
const TAKEOVER_SLACK_MS = 1000;

/** The rows `ctx` got in `stretch`, by their times. Null when they are not all there, or a row's time is not known. */
function stretchRows(ctx: ActiveContext, stretch: Stretch): SessionHistoryMessage[] | null {
  if (ctx.missing) return null;
  const own: SessionHistoryMessage[] = [];
  let at = NaN;
  let compacted = ctx.compacted;
  for (const m of ctx.messages) {
    const said = Date.parse(m.timestamp ?? '');
    if (Number.isFinite(said)) at = said;
    if (m.role === 'system' && m.systemVariant === 'compact') compacted = true;
    if (Number.isNaN(at)) { if (m.role === 'system') continue; return null; }
    if (at < stretch.from - TAKEOVER_SLACK_MS) { compacted = false; continue; }
    if (at >= stretch.until - TAKEOVER_SLACK_MS) break;
    own.push(m);
  }
  // Compacted since the takeover: the stretch, or its start, is in a summary now.
  return compacted ? null : own;
}

export async function planResume(args: {
  active: SessionRecord;
  activeCtx: ActiveContext;
  rows: readonly SessionRecord[];
  engine: SessionEngine;
  host: string;
  cwd: string | undefined;
  model?: string;
  windowTokens: number;
  transcriptPath?: string;
  transcriptGaps?: string[];
}): Promise<{ plan?: ResumePlan; reason: string }> {
  const { active, activeCtx, rows, engine, host } = args;
  const byId = new Map(rows.map((r) => [r.claudeSessionId, r]));
  const prev = rows
    .filter((r) => r.claudeSessionId !== active.claudeSessionId && isSupersededSession(r) && resolveEngine(r.engine) === engine)
    .sort((a, b) => (b.leftContext?.at ?? b.lastActiveAt ?? '').localeCompare(a.leftContext?.at ?? a.lastActiveAt ?? ''))[0];
  if (!prev) return { reason: 'the task never ran on this engine' };
  if (normalizeHost(prev.host) !== host) return { reason: 'its earlier session ran on another host' };
  const prevModel = prev.cliModel || prev.model || prev.acpModel;
  if (args.model && args.model !== 'default' && prevModel && args.model !== prevModel) return { reason: 'another model was picked' };
  if (!prev.leftContext) return { reason: 'no record of the context it was left with' };
  if (isAcpEngine(prev.engine) && prev.acpCapabilities?.loadSession !== true) return { reason: 'its engine cannot load an earlier session' };
  // A thread whose last turn failed may fail every turn (2026-11-05: a Pi thread held a GPT model's
  // encrypted reasoning the provider no longer took, "invalid encrypted view", so each switch back
  // to Pi failed its first message): a new session carries the context instead.
  if (prev.process_status === 'error') return { reason: 'its earlier session ended in an error' };

  // The sessions after it, each taking over from the one before, up to the active one.
  const links: Array<{ rec: SessionRecord; resumed: boolean }> = [];
  let at = prev;
  for (let i = 0; i < MAX_LINKS && at.claudeSessionId !== active.claudeSessionId; i++) {
    const lost = detachedBySwitch(at, active.taskId);
    const next = at.supersededBy
      ? byId.get(at.supersededBy) ?? await detachedLink(at.supersededBy, active.taskId)
      : lost ? bareStartAfter(at, rows) : undefined;
    if (!next) return { reason: 'the chain of sessions after it is incomplete' };
    const started = next.engineSwitch?.fromSessionId === at.claudeSessionId || (lost && !next.engineSwitch && !next.resumedBySwitch);
    const resumed = next.resumedBySwitch?.fromSessionId === at.claudeSessionId;
    if (!started && !resumed) return { reason: 'a later session did not take over from it' };
    if (!resumed && ((next.engineSwitch?.trimmedTurns ?? 0) > 0 || next.engineSwitch?.partial)) return { reason: 'a later switch left older turns out' };
    links.push({ rec: next, resumed });
    at = next;
  }
  if (at.claudeSessionId !== active.claudeSessionId) return { reason: 'the chain of sessions after it is too long' };
  // A bare start that replaced a lost link ran wherever the start put it, not where the task's
  // work was: the earlier session goes on in its own directory.
  const bare = links.some((l, i) => i > 0 && detachedBySwitch(links[i - 1].rec, active.taskId) && !l.rec.engineSwitch);
  if (!bare && (prev.cwd ?? '') !== (args.cwd ?? '')) return { reason: 'its earlier session ran in another directory' };

  const prevCtx = await readActiveContext(prev);
  if ((await contextFingerprint(prevCtx.messages)).fingerprint !== prev.leftContext.fingerprint) {
    return { reason: 'its history changed since the task left it' };
  }

  const parts: string[] = [];
  let missedTurns = 0;
  // A session taken up again since, from another one than this chain shows: each stretch is read where it ran.
  const again = links.some((l) => !l.resumed && !!l.rec.resumedBySwitch);
  const stretches = again ? stretchesAfter(prev, active, rows) : links.map((l) => ({ ...l, from: 0, until: Infinity }));
  if (!stretches) return { reason: 'the sessions after it do not follow one another' };
  const read = new Map<string, ActiveContext>([[active.claudeSessionId, activeCtx]]);
  for (const link of stretches) {
    const id = link.rec.claudeSessionId;
    const ctx = read.get(id) ?? await readActiveContext(link.rec);
    read.set(id, ctx);
    const own = 'resumed' in link ? ownPart(ctx, !!link.resumed) : stretchRows(ctx, link);
    if (!own) return { reason: `the own turns of a later session on ${engineCaps(link.rec.engine).displayName} cannot be read whole (compacted since it took over)` };
    const r = await renderOwnTurns(own);
    if (r.text.trim()) parts.push(`## On ${engineCaps(link.rec.engine).displayName}\n\n${r.text}`);
    missedTurns += r.turns;
  }
  const engines = [...new Set(links.map((l) => engineCaps(l.rec.engine).displayName))].join(', ');
  const header = [
    `You are back on this task after it ran on ${engines}. Below are the ${missedTurns} turn${missedTurns === 1 ? '' : 's'} you missed, in order (the newest last); `
      + 'everything before them you already have. Continue from where it stands; do not redo work already done. The user\'s new message, when there is one, follows.',
    ...(args.transcriptPath ? [transcriptPointer(args.transcriptPath, args.transcriptGaps)] : []),
    'Paths, branches and results in it are from this same task; check live state before relying on it.',
  ].join(' ');
  const text = `${header}\n\n${parts.join('\n\n') || '[The other engine held no turns.]'}`;
  const tokens = estimateTokens(text);
  const room = carryBudget(args.engine, args.windowTokens);
  if ((await contextTokens(prevCtx.messages)) + tokens > room) return { reason: 'its context and the missed turns would not fit its window' };
  return { plan: { prev, text, missedTurns, tokens }, reason: 'its history is still a prefix of the task\'s conversation' };
}

/**
 * Resume the task's earlier session on the target engine with the turns it missed
 * (engine-switch-resume.ts). The old session is already retired; this makes the
 * earlier one the task's session again and sends it the message. Throws before the
 * message is queued to let the caller start a new session instead.
 */
export async function resumeEarlier(
  taskId: string, state: EngineSwitchState, old: SessionRecord, plan: ResumePlan & { message: string; context?: string; fromTurns?: number },
  transcriptPath: string | undefined, held: HeldRow[],
): Promise<EngineSwitchResult> {
  const tracker = await import('../session-tracker.js');
  const tm = await import('../task-manager.js');
  const prev = plan.prev;
  const at = new Date().toISOString();
  // Noted first, so a restart before the message is queued sends it then (engine-switch-watch.ts).
  await tm.updateTaskRaw(taskId, (cur) => (cur.engine_switch?.id === state.id
    ? { engine_switch: { ...cur.engine_switch, resume_session_id: prev.claudeSessionId, resume_message: plan.message } } : null), { source: 'engine-switch', emitEvent: true });
  const mode = state.to.permission_mode ?? old.mode;
  const { carriedRowInto } = await import('./takeover-settings.js');
  const [left, into] = await Promise.all([old, prev].map(async (r) => (await tracker.getSessionByClaudeId(r.claudeSessionId).catch(() => null)) ?? r));
  await tracker.updateSessionRecord(prev.claudeSessionId, {
    archived: false, archive_reason: undefined, supersededBy: undefined,
    ...carriedRowInto(left!, into!, !!(left!.resumedBySwitch ?? left!.engineSwitch)?.marks),
    resumedBySwitch: nextResume(into!.resumedBySwitch, {
      fromSessionId: old.claudeSessionId, ...(old.engine ? { fromEngine: old.engine } : {}), at, carriedTurns: plan.missedTurns,
      ...(plan.fromTurns !== undefined ? { fromTurns: plan.fromTurns } : {}),
    }),
    ...(state.to.effort ? { effort: state.to.effort } : {}),
  });
  // No message: nothing runs now; the missed turns wait for the session's next message.
  if (plan.context) held = await stashSwitchContext(prev.claudeSessionId, plan.context, state.id, held);
  // Before its chat opens, which reads the record once: what comes back to it is its own again.
  await noteCameBack(prev.claudeSessionId, held).catch(() => { /* said again as the rows land */ });
  await tm.linkSession(taskId, prev.claudeSessionId);
  // His words this switch carries are filed with the session that gets them, before it reads them (engine-switch-words.ts).
  if (plan.message && state.file_words) await (await import('./engine-switch-words.js')).fileSwitchWords(taskId, state.display_text ?? state.message, prev.claudeSessionId);
  // A task the person stopped stays stopped here too, unless they asked for the switch: the message below is held (person-stop.ts).
  if (state.by !== 'human') await carryPersonStop(left!, prev.claudeSessionId).catch((err: unknown) => log.session.warn('engine switch: the person\'s stop was not carried over', { taskId, sessionId: prev.claudeSessionId, error: err instanceof Error ? err.message : String(err) }));
  if (plan.message) await sendResumeMessage(taskId, state, prev.claudeSessionId, plan.message, mode);
  // From here the switch is done: the earlier session holds the task's conversation again.
  // Nothing below may throw (the caller would start a second session for the same message).
  const engine = resolveEngine(state.to.engine);
  let movedRequests = 0;
  try {
    await tracker.updateSessionRecord(old.claudeSessionId, { supersededBy: prev.claudeSessionId }).catch(() => {});
    const { retargetRequestsToSession } = await import('../session-requests.js');
    movedRequests = await retargetRequestsToSession(old.claudeSessionId, prev.claudeSessionId).catch(() => 0);
    // A put that fails leaves them in the switch's transit, which the sweep puts here.
    await landHeldRows(prev.claudeSessionId, held, state.id);
    await tm.updateTaskRaw(taskId, (cur) => ({
      // The task is on the engine its user picked now: a fallback start's note is done.
      engine_fallback: null,
      // Its folder, and the isolated workspace it leaves (engine-switch-place.ts).
      // Judged by where the resumed session runs (a bare start in its chain skips planResume's folder check).
      ...takeoverPlace(cur, state, old.host, normalizeHost(prev.host), prev.cwd),
      engine_switch: {
        ...state, state: 'done', resumed: true, message: undefined, display_text: undefined, held_rows: undefined,
        resume_session_id: undefined, resume_message: undefined,
        session_id: prev.claudeSessionId, carried_turns: plan.missedTurns, trimmed_turns: 0, ...(transcriptPath ? { transcript_path: transcriptPath } : {}),
      },
    }), { source: 'engine-switch', emitEvent: true });
  } catch (err) {
    log.session.warn('engine switch: a step after the resume failed (the resumed session carries on)', {
      taskId, sessionId: prev.claudeSessionId, error: err instanceof Error ? err.message : String(err),
    });
  }
  log.session.info('engine switch: done, the earlier session resumed', {
    taskId, switchId: state.id, from: old.claudeSessionId, sessionId: prev.claudeSessionId, engine, missedTurns: plan.missedTurns, tokens: plan.tokens, movedRequests, heldRows: held.length,
  });
  return {
    state: 'done', taskId, switchId: state.id, fromSessionId: old.claudeSessionId, sessionId: prev.claudeSessionId, engine,
    host: normalizeHost(prev.host), carriedTurns: plan.missedTurns, trimmedTurns: 0, resumed: true, ...(transcriptPath ? { transcriptPath } : {}),
  };
}

/** The resumed session's first message. Its id is the switch's, so a resend after a restart collapses onto it. */
export async function sendResumeMessage(taskId: string, state: EngineSwitchState, sessionId: string, message: string, mode?: string): Promise<void> {
  const { sendMessageToSession } = await import('../session-message-queue.js');
  await sendMessageToSession(sessionId, state.display_text ?? state.message ?? '', {
    source: state.by === 'human' ? 'ui' : 'engine-switch', taskId, enqueueMessage: message, hinted: true,
    messageId: `qm-${state.id}`, ...(mode ? { mode } : {}), ...(state.dictation ? { dictation: state.dictation } : {}),
  });
}
