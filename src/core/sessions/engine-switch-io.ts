/**
 * The engine switch's reads and writes (engine-switch.ts): the task's whole transcript
 * written on the target host, and the old session's waiting queue rows taken off and
 * put back.
 */
import type { SessionRecord, Task } from '../types.js';
import type { SessionHistoryMessage } from '../session-history.js';
import { thisMachine } from '../own-machine.js';
import { engineCaps } from '../agents/engine-registry.js';
import { LOCAL_HOST, normalizeHost } from '../transfer/planner.js';
import { HINT_AUTHOR, HINT_TAG } from '../hints/hint-format.js';
import { ENGINE_SWITCH_HINT } from './engine-switch-context.js';
import { closeTaken, leftParked, stampTaken } from '../queue-held-spans.js';
import { keepStoreWork } from '../../lib/kept-work.js';

/** A path on the old session's host, as the new session reads it (another host's path says where it lives). */
export function hostPath(p: string, fromHost: string, toHost: string): string {
  return fromHost === toHost ? p : `${p} (on ${fromHost === LOCAL_HOST ? thisMachine() : fromHost})`;
}

/** The handoff brief a switch with `brief` starts its new session from (transfer/brief.ts; never fails: it falls back to the transcript's newest part). */
export async function briefOf(task: Task, old: SessionRecord, messages: readonly SessionHistoryMessage[], oldHost: string): Promise<string> {
  const { writeHandoffBrief } = await import('../transfer/brief.js');
  const brief = await writeHandoffBrief(messages, {
    title: task.title, sourceEngine: engineCaps(old.engine).displayName,
    sourceHost: oldHost === LOCAL_HOST ? thisMachine() : oldHost, taskId: task.id, sessionId: old.claudeSessionId,
  });
  return brief.text;
}

/** The task's whole conversation, every session oldest first, as one markdown file on `host`. */
export async function writeTaskTranscript(
  task: Task, rows: SessionRecord[], host: string, switchId: string,
  /** A host that cannot be reached: its sessions are read from Walnut's own copy (host-lost.ts). */
  opts?: { cachedFrom?: string },
): Promise<string | undefined> {
  const { readProviderSessionHistory } = await import('./session-lifecycle.js');
  const { renderTranscriptMarkdownChunked } = await import('../transfer/transcript.js');
  const transfer = await import('../transfer/transfer.js');
  const { transfersDir } = await import('../transfer/workspace.js');
  const ordered = [...rows].sort((a, b) => (a.startedAt ?? '').localeCompare(b.startedAt ?? ''));
  // Read side by side: the user waits on the switch, and each read is its own host round trip.
  const { readHistoryCache } = await import('../history-disk-cache.js');
  const cachedOnly = (r: SessionRecord) => opts?.cachedFrom !== undefined && normalizeHost(r.host) === normalizeHost(opts.cachedFrom);
  const histories = await Promise.all(ordered.map((r) => (cachedOnly(r)
    ? readHistoryCache(r.claudeSessionId).then((c) => ({ messages: c?.messages ?? [] }))
    : readProviderSessionHistory(r.claudeSessionId, r, r.host, true)).catch(() => ({ messages: [] }))));
  const parts: string[] = [];
  for (const [i, r] of ordered.entries()) {
    const { messages } = histories[i];
    if (messages.length === 0) continue;
    parts.push(await renderTranscriptMarkdownChunked(messages, {
      title: `${task.title} (session ${i + 1} of ${ordered.length})`, engine: engineCaps(r.engine).displayName,
      host: transfer.hostLabel(normalizeHost(r.host)), ...(r.cwd ? { cwd: r.cwd } : {}),
    }));
  }
  if (parts.length === 0) return undefined;
  const path = `${transfersDir(host)}/${switchId}/transcript.md`;
  await transfer.writeTargetFile(host, path, parts.join('\n\n---\n\n'));
  return path;
}

export type HeldRow = import('../session-queue-store.js').QueuedMessage;

import { MOVE_HELD_REASON } from '../relay-fates.js';
export { MOVE_HELD_REASON };

/** A row held for a move, deliverable again. */
export function releaseMoveHeld(r: HeldRow): HeldRow {
  if (r.status !== 'parked' || r.parkedReason !== MOVE_HELD_REASON) return r;
  return { ...leftParked(r), status: 'pending' };
}

/** The stop a row put in line on `sessionId` now is fenced by (null: none); undefined while one is pending: the row keeps its own. */
async function fenceNow(sessionId: string): Promise<string | null | undefined> {
  const { getSessionByClaudeId } = await import('../session-tracker.js');
  const stop = (await getSessionByClaudeId(sessionId).catch(() => null))?.stopRequest;
  return stop?.state === 'pending' ? undefined : (stop?.id ?? null);
}

function withFence<T extends { stopFence?: string }>(row: T, fence: string | null | undefined): T {
  if (fence === undefined) return row;
  const { stopFence: _own, ...rest } = row;
  return { ...rest, ...(fence ? { stopFence: fence } : {}) } as T;
}

/** Release the rows held for a move on `sessionId`, in place. How many were released. */
export async function releaseMoveHeldRows(sessionId: string): Promise<number> {
  const { mutateStore } = await import('../session-queue-store.js');
  // Under the session's stop now (putQueuedRows): one held before the move asked for its stop would read as
  // from before it, and be set aside.
  const fence = await fenceNow(sessionId);
  const released = await mutateStore((s) => {
    const rows = s.queues[sessionId];
    const ids: string[] = [];
    if (rows) s.queues[sessionId] = rows.map((r) => {
      const out = releaseMoveHeld(r);
      if (out === r) return r;
      ids.push(r.id);
      return withFence(out, fence);
    });
    return ids;
  }, false, true);
  (await import('../session-queue-transit.js')).noteHeldFiresLanded(released, sessionId);
  return released.length;
}

/** A move that ended without a new session: what was held for it is the old session's again, and goes now. */
export async function releaseToOldSession(taskId: string, sessionId: string): Promise<void> {
  if (!await releaseMoveHeldRows(sessionId)) return;
  const { bus, EventNames } = await import('../event-bus.js');
  bus.emit(EventNames.SESSION_SEND, { sessionId, taskId, message: '' }, ['session-runner'], { source: 'engine-switch' });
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
  return takeIntoTransit(switchId, 'switch', sessionId, (r) => r.status !== 'processing' && !r.lineInDoubt, (r) => stampTaken(r, now), to);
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
  return landTransit(switchId, sessionId, {
    rows,
    prepare: (row) => {
      const r = opts?.release ? releaseMoveHeld(row) : row;
      const { lineUuid: _l, lineTries: _t, lineTracked: _k, ...rest } = closeTaken(r, now);
      return { ...withFence(rest, fence), sessionId };
    },
  });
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
    if (await putQueuedRows(sessionId, rows, switchId, opts)) void keepStoreWork(deliverLanded(sessionId)).catch(() => { /* the stuck-row sweep asks (delivery-retry.ts) */ });
    return true;
  } catch (err) {
    const { abandonTransit } = await import('../session-queue-transit.js');
    abandonTransit(switchId, err);
    return false;
  }
}

async function deliverLanded(sessionId: string): Promise<void> {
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

/**
 * A switch with no message runs no turn (2026-11-05 review: a "ready" turn cost a model call,
 * left a line in the chat and put the task on the user's list): the context it carried waits for
 * the session's next message. With rows moved from the old session, the first of them carries it
 * (they reach the queue without a send); otherwise the session record holds it for the next send.
 */
export async function stashSwitchContext(sessionId: string, text: string, switchId: string, rows: HeldRow[]): Promise<HeldRow[]> {
  // A slash command row stays as typed (a hint in front would make it a plain prompt).
  const first = rows.findIndex((r) => r.status !== 'parked' && !r.message.trimStart().startsWith('/'));
  if (first >= 0) return rows.map((r, i) => (i === first ? { ...r, message: `${text}\n\n${r.message}` } : r));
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

/** The engine switch's hint blocks a queued message carries (stashSwitchContext put them in front). */
export function switchContextIn(message: string): string | null {
  const re = new RegExp(`<${HINT_TAG}>\\n${HINT_AUTHOR} \\(${ENGINE_SWITCH_HINT}\\): [\\s\\S]*?\\n</${HINT_TAG}>`, 'g');
  const blocks = message.match(re);
  return blocks?.length ? blocks.join('\n') : null;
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
