/**
 * The engine switch's reads and writes (engine-switch.ts): the task's transcript
 * written on the target host, and the old session's waiting queue rows taken off and
 * put back.
 */
import type { SessionRecord, Task } from '../types.js';
import type { SessionHistoryMessage } from '../session-history.js';
import { thisMachine } from '../own-machine.js';
import { engineCaps } from '../agents/engine-registry.js';
import { LOCAL_HOST, normalizeHost } from '../transfer/planner.js';
import { HINT_AUTHOR, HINT_TAG } from '../hints/hint-format.js';
import { ENGINE_SWITCH_HINT, type ActiveContext } from './engine-switch-context.js';
import { fileSizeText } from './transcript-pointer.js';
import type { HandoffBrief } from '../transfer/brief.js';
import type { RowCaller } from './person-row-guard.js';
import { closeTaken, leaveParked, leftParked, stampTaken } from '../queue-held-spans.js';
import { keepStoreWork } from '../../lib/kept-work.js';

/** A path on the old session's host, as the new session reads it (another host's path says where it lives). */
export function hostPath(p: string, fromHost: string, toHost: string): string {
  return fromHost === toHost ? p : `${p} (on ${fromHost === LOCAL_HOST ? thisMachine() : fromHost})`;
}

/** The handoff brief a switch with `brief` starts its new session from (transfer/brief.ts; never fails: it falls back to the transcript's newest part). */
export async function briefOf(task: Task, old: SessionRecord, messages: readonly SessionHistoryMessage[], oldHost: string): Promise<HandoffBrief> {
  const { writeHandoffBrief } = await import('../transfer/brief.js');
  return writeHandoffBrief(messages, {
    title: task.title, sourceEngine: engineCaps(old.engine).displayName,
    sourceHost: oldHost === LOCAL_HOST ? thisMachine() : oldHost, taskId: task.id, sessionId: old.claudeSessionId,
  });
}

/** The task's conversation written as a file, and what of it the file does not hold. */
export interface TaskTranscript { path: string; gaps: string[] }

/**
 * The task's conversation, every session oldest first, as one markdown file on `host`. A session
 * that could not be read, or not back to its start, is named in `gaps` and in the file itself:
 * the new session is told of the file (transcript-pointer.ts), and must not take it for the whole.
 */
export async function writeTaskTranscript(
  task: Task, rows: SessionRecord[], host: string, switchId: string,
  /** A host that cannot be reached: its sessions are read from Walnut's own copy (host-lost.ts). */
  opts?: { cachedFrom?: string },
): Promise<TaskTranscript | undefined> {
  const { transcriptMarkdown } = await import('../transfer/transcript.js');
  const transfer = await import('../transfer/transfer.js');
  const { transfersDir } = await import('../transfer/workspace.js');
  const ordered = [...rows].sort((a, b) => (a.startedAt ?? '').localeCompare(b.startedAt ?? ''));
  // Read side by side: the user waits on the switch, and each read is its own host round trip.
  const cachedOnly = (r: SessionRecord) => opts?.cachedFrom !== undefined && normalizeHost(r.host) === normalizeHost(opts.cachedFrom);
  const until = Date.now() + TRANSCRIPT_DEADLINE_MS;
  const read = await Promise.all(ordered.map((r) => sessionTranscript(r, host, cachedOnly(r), until)));
  const parts: string[] = [];
  const gaps: string[] = [];
  for (const [i, r] of ordered.entries()) {
    const { text, turns, gap } = read[i];
    const engine = engineCaps(r.engine).displayName;
    if (gap) gaps.push(ordered.length > 1 ? `of session ${i + 1} of ${ordered.length} (${engine}), ${gap}` : gap);
    if (text.length === 0) continue;
    parts.push(transcriptMarkdown(text, turns, {
      title: `${task.title} (session ${i + 1} of ${ordered.length})`, engine,
      host: transfer.hostLabel(normalizeHost(r.host)), ...(r.cwd ? { cwd: r.cwd } : {}), ...(gap ? { gap } : {}),
    }));
  }
  if (parts.length === 0) return undefined;
  const path = `${transfersDir(host)}/${switchId}/transcript.md`;
  await transfer.writeTargetFile(host, path, parts.join('\n\n---\n\n'));
  return { path, gaps };
}

/** How long the reads of one transcript file may take together: the user waits on the switch. */
const TRANSCRIPT_DEADLINE_MS = 60_000;
/** The most characters one session's part of the file may hold. */
const TRANSCRIPT_MAX_CHARS = 32 * 1024 * 1024;
/** A session too large to read whole is read this much at a time, the newest first. */
const TRANSCRIPT_WINDOW_BYTES = 4 * 1024 * 1024;
/** Windows of one session read at once. */
const TRANSCRIPT_WINDOWS_AT_ONCE = 3;

interface SessionTranscript { text: string[]; turns: number; gap?: string }

/** One session's conversation as transcript text, oldest part first, and what of it is not there. Never throws. */
async function sessionTranscript(r: SessionRecord, host: string, cached: boolean, until: number): Promise<SessionTranscript> {
  const { renderTranscriptRows, turnCount } = await import('../transfer/transcript.js');
  const of = async (messages: readonly SessionHistoryMessage[], gap?: string): Promise<SessionTranscript> => (
    { text: messages.length ? [await renderTranscriptRows(messages)] : [], turns: turnCount(messages), ...(gap ? { gap } : {}) });
  try {
    if (cached) {
      const { readHistoryCache } = await import('../history-disk-cache.js');
      const messages = (await readHistoryCache(r.claudeSessionId))?.messages ?? [];
      return await of(messages, messages.length ? 'its newest turns may be missing, for it is Walnut\'s own copy of a session on a host that could not be reached' : 'nothing could be read, for its host could not be reached');
    }
    const { readProviderSessionHistory } = await import('./session-lifecycle.js');
    const { messages, windowed, sourceAvailable } = await readProviderSessionHistory(r.claudeSessionId, r, r.host, true);
    // No file, and no failure either: said only of a session that ran a turn (one never spoken to has none by nature).
    if (messages.length === 0 && sourceAvailable === false) {
      const { turnEvidenceAt } = await import('./turn-evidence.js');
      return await of([], r.firstTurnAt || turnEvidenceAt(r) ? 'nothing is there, for its own record is gone' : undefined);
    }
    if (!windowed) return await of(messages);
    // Over the reader's ceiling that read is the file's end alone: the rest a window at a time.
    const whole = engineCaps(r.engine).historySource === 'acp-journal' ? null : await windowedTranscript(r, host, until).catch(() => null);
    return whole ?? await of(messages, `only its newest part is there, for it is too large to read whole; the whole of it is ${await ownFile(r, host)}`);
  } catch {
    return { text: [], turns: 0, gap: `nothing could be read; it is ${await ownFile(r, host)}` };
  }
}

/** Where the session's own record is, as the new session on `host` reads it. */
async function ownFile(r: SessionRecord, host: string): Promise<string> {
  const from = normalizeHost(r.host);
  if (engineCaps(r.engine).historySource === 'acp-journal') return `in Walnut's own journal of session ${r.claudeSessionId}`;
  const { isSafeForProjectEncoding, remoteJsonlPath } = await import('../session-file-reader.js');
  const at = r.cwd && isSafeForProjectEncoding(r.cwd) ? remoteJsonlPath(r.claudeSessionId, r.cwd, from) : `${r.claudeSessionId}.jsonl in Claude Code's own project folders`;
  return `at ${hostPath(at, from, host)}`;
}

/**
 * A Claude Code session of any size as transcript text: its file read window by window from the
 * end (the reads older pages of the chat use, each parsed on the session's own host), only the
 * text of each kept. Null when its file cannot be read this way.
 */
async function windowedTranscript(r: SessionRecord, host: string, until: number): Promise<SessionTranscript | null> {
  const { readSessionHistoryRange } = await import('../session-history.js');
  const { renderTranscriptRows, turnCount } = await import('../transfer/transcript.js');
  const range = (start: number, end: number) => readSessionHistoryRange(r.claudeSessionId, r.cwd, r.host ?? undefined, start, end);
  // Past every end: nothing is read, and the answer says how large the file is.
  const size = (await range(Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER))?.fileSize;
  if (!size) return null;
  const newestFirst: string[] = [];
  const { olderNotHeld } = await import('../history-same-send.js');
  /** What says which rows are written already: a row can be read in two windows (history-same-send.ts). */
  const held: Array<Pick<SessionHistoryMessage, 'msgId' | 'timestamp' | 'role' | 'text'>> = [];
  let start = size;
  let turns = 0;
  let chars = 0;
  while (start > 0 && Date.now() < until && chars < TRANSCRIPT_MAX_CHARS) {
    const windows: Array<[number, number]> = [];
    for (let end = start; end > 0 && windows.length < TRANSCRIPT_WINDOWS_AT_ONCE; end -= TRANSCRIPT_WINDOW_BYTES) windows.push([Math.max(0, end - TRANSCRIPT_WINDOW_BYTES), end]);
    const read = await Promise.all(windows.map(([from, to]) => range(from, to).catch(() => null)));
    for (const [i, part] of read.entries()) {
      // One that fails ends the text there: a hole in the middle would read as a whole conversation.
      if (!part) { until = 0; break; }
      const rows = olderNotHeld(part.messages, held);
      for (const m of rows) if (m.msgId) held.push({ msgId: m.msgId, timestamp: m.timestamp, role: m.role, text: m.msgId.startsWith('queue-') ? m.text : '' });
      const text = await renderTranscriptRows(rows);
      turns += turnCount(rows);
      chars += text.length;
      newestFirst.push(text);
      start = windows[i][0];
    }
  }
  if (newestFirst.length === 0) return null;
  return {
    text: newestFirst.reverse(), turns,
    ...(start > 0 ? { gap: `the oldest ${fileSizeText(start)} of ${fileSizeText(size)} were left out; the whole of it is ${await ownFile(r, host)}` } : {}),
  };
}

export type HeldRow = import('../session-queue-store.js').QueuedMessage;

import { CANCELLED_UNRUN_REASON, CHANGE_WAITS_REASON, EDIT_HELD_REASON, heldForNextSession, MOVE_HELD_REASON } from '../relay-fates.js';
import { asEdited, isEditHold } from './edit-hold.js';
import { heldByPersonStop } from './person-stop.js';
import { log } from '../../logging/index.js';
import { overtakenByStop } from './switch-stop.js';
export { MOVE_HELD_REASON };

/** A row held for a move, deliverable again. */
export function releaseMoveHeld(r: HeldRow): HeldRow {
  if (r.status !== 'parked' || !heldForNextSession(r.parkedReason)) return r;
  return { ...leftParked(r), status: 'pending' };
}

/**
 * A held row in its task's next session: deliverable there. One that waited for a change made while this Mac was away goes in
 * as it was, for that change ends with the session it named (offline-merge/apply-session-act.ts movedAway says so to the person).
 * One whose editor is open stays set aside there until the edit ends (edit-hold.ts).
 */
export function deliverableThere(r: HeldRow): HeldRow {
  if (r.status === 'parked' && r.parkedReason === CHANGE_WAITS_REASON) return asEdited({ ...leftParked(r), status: 'pending' });
  return asEdited(releaseMoveHeld(r));
}

/** The stop a row put in line on `sessionId` now is fenced by (null: none); undefined while one is pending: the row keeps its own. */
export async function fenceNow(sessionId: string): Promise<string | null | undefined> {
  const { getSessionByClaudeId } = await import('../session-tracker.js');
  const stop = (await getSessionByClaudeId(sessionId).catch(() => null))?.stopRequest;
  return stop?.state === 'pending' ? undefined : (stop?.id ?? null);
}

function withFence<T extends { stopFence?: string }>(row: T, fence: string | null | undefined): T {
  if (fence === undefined) return row;
  const { stopFence: _own, ...rest } = row;
  return { ...rest, ...(fence ? { stopFence: fence } : {}) } as T;
}

/** Release the rows held for a move on `sessionId`, in place, and with `cut` those the switch's stop of the turn cut. How many were released. */
export async function releaseMoveHeldRows(sessionId: string, opts: { cut?: boolean } = {}): Promise<number> {
  const { mutateStore } = await import('../session-queue-store.js');
  // Under the session's stop now (putQueuedRows): one held before the move asked for its stop would read as
  // from before it, and be set aside.
  const fence = await fenceNow(sessionId);
  const rec = opts.cut ? await recordOf(sessionId) : null;
  const released = await mutateStore((s) => {
    const rows = s.queues[sessionId];
    const ids: string[] = [];
    if (rows) s.queues[sessionId] = rows.map((r) => {
      const out = opts.cut && setAsideBySwitch(r, CANCELLED_UNRUN_REASON, rec) ? { ...leftParked(r), status: 'pending' as const } : releaseMoveHeld(r);
      if (out === r) return r;
      ids.push(r.id);
      return withFence(out, fence);
    });
    return ids;
  }, false, true);
  (await import('../session-queue-transit.js')).noteHeldFiresLanded(released, sessionId);
  return released.length;
}

/**
 * A switch that ended without a new session: what was held for it is the old session's again, and goes now. So does a row
 * that waited in line all along: the session handed out nothing while the switch ran (session-message-queue.ts), and no
 * other event would take it up.
 */
export async function releaseToOldSession(taskId: string, sessionId: string, opts?: { cut?: boolean }): Promise<void> {
  const released = await releaseMoveHeldRows(sessionId, opts);
  const { getStore } = await import('../session-queue-store.js');
  if (!released && !(await getStore()).queues[sessionId]?.some((r) => r.status === 'pending')) return;
  const { bus, EventNames } = await import('../event-bus.js');
  bus.emit(EventNames.SESSION_SEND, { sessionId, taskId, message: '' }, ['session-runner'], { source: 'engine-switch' });
}

/**
 * A cancel from a page with the message box open: the person's messages held for the session that will not come leave the
 * queue and go back to that box, oldest first. An agent's stay, and go to the old session (releaseToOldSession), as does one
 * that left the queue meanwhile.
 */
export async function takeBackHeldRows(sessionId: string, caller: RowCaller): Promise<HeldRow[]> {
  const { getQueue } = await import('../session-message-queue.js');
  const { discardQueued } = await import('./host-queue-rows.js');
  const out: HeldRow[] = [];
  for (const r of await getQueue(sessionId)) {
    if (r.sentBy !== 'person' || r.status !== 'parked' || !heldForNextSession(r.parkedReason)) continue;
    if (await discardQueued(sessionId, r.id, caller).catch(() => false)) out.push(r);
  }
  return out;
}

/**
 * Whether `r`, set aside for `reason`, is one the switch itself set aside: no stop came ahead of it but a switch's own
 * (switch-stop.ts), nor a person's Stop of the turn (person-stop.ts), pressed before the switch or while it works.
 */
function setAsideBySwitch(r: HeldRow, reason: string, rec: SessionRecord | null): boolean {
  const his = heldByPersonStop(rec);
  return r.status === 'parked' && r.parkedReason === reason && !overtakenByStop(rec?.stopRequest, r.stopFence ?? null)
    && !(his && r.enqueuedAt <= his.at);
}

/**
 * A row the turn's end cut before it ran goes with the others, in its place: left to the resend clock (delivery-retry.ts)
 * it came minutes later, behind what was sent after it.
 */
function releaseCut(r: HeldRow, rec: SessionRecord | null, now: number): void {
  if (!setAsideBySwitch(r, CANCELLED_UNRUN_REASON, rec)) return;
  leaveParked(r, now);
  r.status = 'pending';
}

const recordOf = async (sessionId: string): Promise<SessionRecord | null> =>
  (await import('../session-tracker.js')).getSessionByClaudeId(sessionId).then((r) => r ?? null, () => null);

/** The rows that waited on `sessionId` (`ids`) as a switch stopped its process, whose stop set them aside: in line again. */
export async function putBackStopped(sessionId: string, ids: ReadonlySet<string>): Promise<void> {
  if (!ids.size) return;
  const rec = await recordOf(sessionId);
  const { STOP_PARKED_REASON } = await import('../relay-fates.js');
  const { mutateStore } = await import('../session-queue-store.js');
  await mutateStore((s) => {
    for (const r of s.queues[sessionId] ?? []) {
      if (!ids.has(r.id) || !setAsideBySwitch(r, STOP_PARKED_REASON, rec)) continue;
      leaveParked(r);
      r.status = 'pending';
    }
  }, false, true);
}

/**
 * Take the old session's waiting rows out of its queue (a row already in a CLI stays) into the
 * switch's transit (session-queue-transit.ts), in one strict write: from here until putQueuedRows
 * they wait in the queue file under `switchId`, never only in this run's memory, so a crash or a
 * failed write in between loses none (a restart places them: engine-switch-watch.ts). Throws, with
 * the rows still in the old queue, when the write fails.
 */
export async function takeQueuedRows(sessionId: string, switchId: string, to?: string): Promise<HeldRow[]> {
  const { takeIntoTransit } = await import('../session-queue-transit.js');
  // Out of any queue from now until putQueuedRows: that wait is the move's (queue-held-spans.ts).
  const now = Date.now();
  const rec = await recordOf(sessionId);
  const taken = await takeIntoTransit(switchId, 'switch', sessionId, (r) => r.status !== 'processing' && !r.lineInDoubt, (r) => {
    releaseCut(r, rec, now);
    stampTaken(r, now);
  }, to);
  await noteWentOn(sessionId, taken.flatMap(lineIdsOf));
  return taken;
}

/** The most ids a session keeps of messages that went on. */
const WENT_ON_MAX = 200;
/** Every id a transcript row of `r` can carry; none for a row that was in no line yet. */
export const lineIdsOf = (r: HeldRow): string[] => (r.lineUuid || r.cancelledLine ? [r.id, r.lineUuid, r.cancelledLine, r.userUuid].filter((id): id is string => !!id) : []);

/** The session keeps which of its messages went on (SessionRecord.wentOn). Only what its chat shows hangs on it: a write that fails stops no switch. */
export async function noteWentOn(sessionId: string, ids: readonly string[]): Promise<void> {
  if (!ids.length) return;
  const all = [...new Set([...((await recordOf(sessionId))?.wentOn ?? []), ...ids])].slice(-WENT_ON_MAX);
  await (await import('../session-tracker.js')).updateSessionRecord(sessionId, { wentOn: all }).catch((err: unknown) => {
    log.session.warn('engine switch: which messages went on could not be kept; the chat shows them twice', { sessionId, error: err instanceof Error ? err.message : String(err) });
  });
}

/** Rows back on `sessionId`'s queue (a switch back, a switch that failed or was cut): it answers them itself now, so its chat names none of them as gone on. */
export async function noteCameBack(sessionId: string, rows: readonly HeldRow[]): Promise<void> {
  const was = rows.length ? (await recordOf(sessionId))?.wentOn : undefined;
  if (!was?.length) return;
  const { lineUuidFor } = await import('../../providers/batch-uuid.js');
  const back = new Set(rows.flatMap((r) => [r.id, r.lineUuid, r.cancelledLine, r.userUuid, lineUuidFor([r])]));
  await forgetWentOn(sessionId, back);
}

/** The session's chat shows the messages `ids` name again (SessionRecord.wentOn). A write that fails is logged. */
export async function forgetWentOn(sessionId: string, ids: { has(id: string | undefined): boolean }): Promise<void> {
  const was = (await recordOf(sessionId))?.wentOn;
  const left = was?.filter((id) => !ids.has(id));
  if (!was || left!.length === was.length) return;
  await (await import('../session-tracker.js')).updateSessionRecord(sessionId, { wentOn: left!.length ? left : undefined }).catch((err: unknown) => {
    log.session.warn('engine switch: a message that came back stays out of the chat until it is answered', { sessionId, error: err instanceof Error ? err.message : String(err) });
  });
}

/**
 * Put the switch's held rows (`rows`, the caller's versions of what its transit holds) on
 * `sessionId`'s queue and end the transit, in one strict write; how many went in. Idempotent: a restart that resumes
 * a switch may put the same rows again. `release`: a row held for a move is deliverable again.
 * Throws, with the rows still in the transit, when the write fails (landHeldRows hands that to the sweep).
 */
export async function putQueuedRows(sessionId: string, rows: HeldRow[], switchId: string, opts?: { release?: boolean }): Promise<number> {
  const { landTransit } = await import('../session-queue-transit.js');
  // A row's stop fence names a stop of the session it waited in: it takes the fence of the
  // session it goes to now, so a delivery does not park it as one a stop came ahead of (a
  // restored session's stop that was withdrawn, a new session with no stop yet). Under a
  // pending stop the row keeps its own and waits for that stop like the rest.
  const fence = await fenceNow(sessionId);
  const now = Date.now();
  const landed: HeldRow[] = [];
  const put = await landTransit(switchId, sessionId, {
    rows,
    prepare: (row) => {
      landed.push(row);
      const r = opts?.release ? (row.sessionId === sessionId ? releaseMoveHeld(row) : deliverableThere(row)) : row;
      const { lineUuid: _l, lineTries: _t, lineTracked: _k, ...rest } = closeTaken(r, now);
      return { ...withFence(rest, fence), sessionId };
    },
  });
  await noteCameBack(sessionId, landed).catch((err: unknown) => log.session.warn('engine switch: the rows are back; the chat may leave one out until it is answered', { sessionId, error: err instanceof Error ? err.message : String(err) }));
  return put;
}

/**
 * putQueuedRows that never throws: a put that fails leaves the rows in the switch's transit, on
 * disk, and the sweep places them (session-queue-transit.ts settleStrandedTransits), retrying
 * until they land. True when they went in now. The session they are in is told to read them: a session
 * its host runs reads nothing by itself at its turn's end (host-judged-send.ts), and rows put on its
 * queue with no send waited for the five-minute sweep.
 */
export async function landHeldRows(sessionId: string, rows: HeldRow[], switchId: string, opts?: { release?: boolean }): Promise<boolean> {
  try {
    const { withCarriedFiles } = await import('./carried-files.js');
    const put = await putQueuedRows(sessionId, await withCarriedFiles(rows, switchId, sessionId), switchId, opts);
    if (put) await showEditHolds(sessionId);
    if (put) void keepStoreWork(deliverLanded(sessionId)).catch(() => { /* the stuck-row sweep asks (delivery-retry.ts) */ });
    return true;
  } catch (err) {
    const { abandonTransit } = await import('../session-queue-transit.js');
    abandonTransit(switchId, err);
    return false;
  }
}

/** A row held for its editor starts no delivery, whose events a chat follows: the chat is told to read the queue. */
async function showEditHolds(sessionId: string): Promise<void> {
  const { getStore } = await import('../session-queue-store.js');
  const held = ((await getStore()).queues[sessionId] ?? []).filter(isEditHold);
  if (!held.length) return;
  const { bus, EventNames } = await import('../event-bus.js');
  bus.emit(EventNames.SESSION_DELIVERY_HELD, { sessionId, messageIds: held.map((r) => r.id), reason: `${EDIT_HELD_REASON}.` }, ['main-ai'], { source: 'engine-switch' });
}

/** Ask `sessionId` to read the rows put on its queue, once the switch that put them is over. */
export async function deliverLanded(sessionId: string): Promise<void> {
  const { getSessionByClaudeId } = await import('../session-tracker.js');
  const { inFlight } = await import('./switch-flight.js');
  const taskId = (await getSessionByClaudeId(sessionId).catch(() => null))?.taskId;
  // Once the switch that put them is over: until then a send for the new session waits for it.
  await (taskId ? inFlight.get(taskId)?.work : undefined)?.catch(() => { /* its rows went back, with their own send */ });
  // A switch that failed after all left them no longer here, and this session is history.
  if ((await getSessionByClaudeId(sessionId).catch(() => null))?.archived) return;
  const { getStore } = await import('../session-queue-store.js');
  if (!((await getStore()).queues[sessionId] ?? []).some((r) => r.status === 'pending')) return;
  const { bus, EventNames } = await import('../event-bus.js');
  bus.emit(EventNames.SESSION_SEND, { sessionId, ...(taskId ? { taskId } : {}), message: '' }, ['session-runner'], { source: 'engine-switch' });
}

/** A slash command row stays as typed (a hint in front would make it a plain prompt). */
export const canCarry = (r: HeldRow): boolean => !r.message.trimStart().startsWith('/');
/** The row's message with what the switch carries in front. */
export const carrying = (r: HeldRow, context: string): string => `${context}\n\n${r.message}`;

/**
 * A switch with no message runs no turn (2026-11-05 review: a "ready" turn cost a model call,
 * left a line in the chat and put the task on the user's list): the context it carried waits for
 * the session's next message. With rows moved from the old session, the first of them carries it
 * (they reach the queue without a send); otherwise the session record holds it for the next send.
 */
export async function stashSwitchContext(sessionId: string, text: string, switchId: string, rows: HeldRow[]): Promise<HeldRow[]> {
  const first = rows.findIndex((r) => r.status !== 'parked' && canCarry(r));
  if (first >= 0) return rows.map((r, i) => (i === first ? { ...r, message: carrying(r, text) } : r));
  // A row not here yet (a host's session) gets it when it arrives: never a throw that fails a
  // switch whose new session runs (held-session-marks.ts).
  const { writeMarksWhenHere } = await import('./held-session-marks.js');
  await writeMarksWhenHere(sessionId, { switchContext: { text, switchId, at: new Date().toISOString() } });
  return rows;
}

/** The longest the switch waits for the new session's row to reach this server (untilRowHere). */
export const NEW_ROW_WAIT_MS = 15_000;
let newRowWaitMs = NEW_ROW_WAIT_MS;
/** Tests only: a shorter wait (undefined restores it). */
export function _setNewRowWaitForTesting(ms?: number): void { newRowWaitMs = ms ?? NEW_ROW_WAIT_MS; }

/**
 * The new session's row is here, or `ms` passed. A session a host runs and judges answers its start
 * before its row reaches the leader (its born row comes on the host's channel, maybe after the
 * answer: host-judged-runner.ts startOnJudgingHost), and the switch's marks on that row
 * (`engineSwitch`, which a later switch back reads to resume the earlier session: engine-switch-resume.ts
 * planResume) failed then as "Session not found" (2026-11-25: a switch back to Claude on a host
 * started a new session in 2 of 3 runs, "a later session did not take over from it"). True once here.
 * A row that comes later still gets them (held-session-marks.ts); the wait only keeps the common
 * case in order.
 */
export async function untilRowHere(sessionId: string, ms = newRowWaitMs, stepMs = 50): Promise<boolean> {
  const { getSessionByClaudeId } = await import('../session-tracker.js');
  const until = Date.now() + ms;
  for (;;) {
    if (await getSessionByClaudeId(sessionId).catch(() => null)) return true;
    if (Date.now() >= until) return false;
    await new Promise((r) => setTimeout(r, stepMs));
  }
}

const switchBlocks = () => new RegExp(`<${HINT_TAG}>\\n${HINT_AUTHOR} \\(${ENGINE_SWITCH_HINT}\\): [\\s\\S]*?\\n</${HINT_TAG}>`, 'g');

/** The engine switch's hint blocks a queued message carries (stashSwitchContext put them in front). */
export function switchContextIn(message: string): string | null {
  const blocks = message.match(switchBlocks());
  return blocks?.length ? blocks.join('\n') : null;
}

/** `r` without the context it was to carry into the session it waited in, when that is `given`: the next session has it already. */
export function withoutGivenContext(r: HeldRow, given: string | undefined): HeldRow {
  return given && switchContextIn(r.message) === given ? { ...r, message: r.message.replace(switchBlocks(), '').trimStart() } : r;
}

/**
 * The context an earlier switch left for `old` that it never read: on its record until a message took it along, then in
 * front of that message, which may still wait (in its queue, or in this switch's transit). Read by neither place, the
 * whole conversation stood in no session, and the next one was told that there was none. `read`: what `old` has read; a
 * message handed to its engine counts as unread only when it is not there.
 */
export async function unreadContextOf(old: SessionRecord, switchId: string, read?: readonly SessionHistoryMessage[]): Promise<string | undefined> {
  const onRecord = (await recordOf(old.claudeSessionId) ?? old).switchContext?.text;
  if (onRecord) return onRecord;
  const { getStore } = await import('../session-queue-store.js');
  const store = await getStore().catch(() => null);
  const rows = [...(store?.transit?.[switchId]?.rows ?? []), ...(store?.queues[old.claudeSessionId] ?? [])];
  const { parseHinted } = await import('../hints/hint-format.js');
  const inRead = (text: string) => {
    const bodies = parseHinted(text).hints.map((h) => h.text.trim());
    return !!read?.some((m) => m.hints?.some((h) => h.kind === ENGINE_SWITCH_HINT && bodies.includes(h.text.trim())));
  };
  for (const r of rows) {
    const text = (read || r.status !== 'processing') ? switchContextIn(r.message) : null;
    if (text && !inRead(text)) return text;
  }
  return undefined;
}

/**
 * A queued message holding the carried context was deleted before the session read it (review
 * round 3): the context goes to the next queued message (`moveTo`, done by the caller in the same
 * store write), else back onto the record for the next send. Never lost, never sent twice.
 */
export async function keepSwitchContext(sessionId: string, text: string): Promise<boolean> {
  const { updateSessionRecordConditionally } = await import('../session-tracker.js');
  const r = await updateSessionRecordConditionally(sessionId, { switchContext: { text, switchId: KEPT_SWITCH_ID, at: new Date().toISOString() } } as Partial<SessionRecord>,
    (current) => !current.switchContext, { preserveLastActiveAt: true }).catch(() => null);
  return !!r;
}

/** Take back a kept context the row it came from still carries (deleteMessage did not remove it). */
export async function dropKeptSwitchContext(sessionId: string): Promise<void> {
  const { updateSessionRecordConditionally } = await import('../session-tracker.js');
  await updateSessionRecordConditionally(sessionId, { switchContext: undefined } as Partial<SessionRecord>,
    (current) => current.switchContext?.switchId === KEPT_SWITCH_ID, { preserveLastActiveAt: true }).catch(() => {});
}
const KEPT_SWITCH_ID = 'kept';

/**
 * The newest earlier session of the task that still holds its conversation, for a switch whose old session holds none:
 * each took over from the one before, so what that one held is what the task has. Null when none does (a task nobody
 * wrote to). One that cannot be read is passed over, with a line in the log.
 */
export async function lastConversationBefore(old: SessionRecord, rows: readonly SessionRecord[]): Promise<{ from: SessionRecord; ctx: ActiveContext; unread?: string } | null> {
  const seen = new Set([old.claudeSessionId]);
  for (let at: SessionRecord | undefined = old; at;) {
    const id: string | undefined = at.resumedBySwitch?.fromSessionId ?? at.engineSwitch?.fromSessionId;
    if (!id || seen.has(id)) return null;
    seen.add(id);
    at = rows.find((r) => r.claudeSessionId === id);
    if (!at) return null;
    try {
      const { holdsConversation, readActiveContext } = await import('./engine-switch-context.js');
      const ctx = await readActiveContext(at);
      if (holdsConversation(ctx.messages) || at.switchContext?.text) return { from: at, ctx, ...(at.switchContext?.text ? { unread: at.switchContext.text } : {}) };
    } catch (err) {
      log.session.warn('engine switch: an earlier session of the task could not be read', { sessionId: id, error: err instanceof Error ? err.message : String(err) });
    }
  }
  return null;
}

/** The carried context the session's next message takes along (session-message-queue.ts), once. */
export async function pendingSwitchContext(sessionId: string): Promise<{ text: string; markTold: () => Promise<void> } | null> {
  try {
    const { getSessionByClaudeId, updateSessionRecordConditionally } = await import('../session-tracker.js');
    const ctx = (await getSessionByClaudeId(sessionId))?.switchContext;
    if (!ctx?.text) return null;
    return {
      text: ctx.text,
      markTold: async () => {
        await updateSessionRecordConditionally(sessionId, { switchContext: undefined } as Partial<SessionRecord>,
          (current) => current.switchContext?.switchId === ctx.switchId, { preserveLastActiveAt: true }).catch(() => {});
      },
    };
  } catch {
    return null;
  }
}
