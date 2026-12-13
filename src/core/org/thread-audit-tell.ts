/**
 * How the thread check tells a node what a pass found (thread-audit.ts). Two ways, one note:
 *   - a message into its session (a notification under the source `thread-audit`, as the re-check
 *     sends): it starts a turn of an idle session, and the queue delivers it at the end of a turn
 *     that runs. An unasked decision, and a card waiting on him that refers to what it does not show, always go this way. A repeat goes this way unless the check
 *     already sent the node a note in the last WAKE_GAP_MS (`NodeAudit.wokeAt`): one such message
 *     a node per WAKE_GAP_MS for repeats, so the node sorts its cards out without waiting for the
 *     user to write (2026-11-29, the user, paraphrased: the parent is invoked to process what gathered);
 *   - a line on its next message (status-riding.ts, key `thread-audit`): stale and thin findings, a
 *     repeat within the gap, and anything for a session the user stopped himself.
 * A riding note is never lost: it rides with a token of its own (`ride.token`), which the slot records
 * as told only when a message carries it (status-riding.ts keeps that record on disk with the told
 * decisions); a later pass that finds the slot empty and the token not told (a restart before the
 * slot was saved, the slot's cap, the 3-day drop) tells those findings again (rideStatus). The org's
 * off switch stops the whole pass first.
 */
import { log } from '../../logging/index.js';
import type { SessionRecord, Task } from '../types.js';
import { buildWalnutMessage } from '../peers/walnut-message-tag.js';
import { THREADS_WRITE_END } from '../../lib/turn-end-marker.js';
import { auditNote, type AuditFinding } from './thread-audit-rules.js';
import type { NodeAudit } from './thread-audit-store.js';
import { THREAD_AUDIT_SOURCE } from './thread-audit-call.js';
import type { Standing } from './thread-audit-stands.js';

/** The riding slot of the check's note on a session. */
export const RIDE_KEY = 'thread-audit';
/** The least time between two messages of the check that carry only repeats (WALNUT_THREAD_AUDIT_WAKE_GAP_MS in tests). */
export const WAKE_GAP_MS = 30 * 60_000;
export const wakeGapMs = (): number => {
  const raw = process.env.WALNUT_THREAD_AUDIT_WAKE_GAP_MS;
  const n = raw ? Number(raw) : NaN;
  return Number.isFinite(n) && n >= 0 ? n : WAKE_GAP_MS;
};

/** `send`: into its session (a turn now, or at the end of the one running); `ride`: on its next message. */
export type TellMode = 'send' | 'ride';
export type Delivery = 'woke' | 'rode' | 'none' | 'failed';

/** The waking note as it goes in: a notification (wake-policy.ts NOTICE_WAKES 'threads-audit'), not a trigger. */
export function auditMessage(note: string, n: number): string {
  return buildWalnutMessage({ kind: 'notification', attrs: { from: 'Walnut: thread check', outcome: 'threads-audit', note: `${n} thing(s) to fix on your threads, no reply needed` }, body: `${note}\n${THREADS_WRITE_END}` });
}

/**
 * Whether a note goes into the session: always with an unasked decision or a card waiting on him that
 * refers to what it does not show (he must see it asked, and answerable, never late); with repeats only, when the check sent no note within the gap; never with only stale or thin. Pure.
 */
export function mayWake(findings: readonly AuditFinding[], wokeAt: string | undefined, now: number, gap = wakeGapMs()): boolean {
  // He must see it asked, and be able to answer what he sees: never late.
  if (findings.some((f) => f.kind === 'unasked' || f.kind === 'offcard')) return true;
  return findings.some((f) => f.kind === 'repeat') && !(wokeAt && now - Date.parse(wokeAt) < gap);
}

async function sessionOf(taskId: string): Promise<SessionRecord | null> {
  const [{ getSessionsForTask }, { pickDeliverySession }] = await Promise.all([import('../session-tracker.js'), import('../routines/session-target.js')]);
  return pickDeliverySession(await getSessionsForTask(taskId).catch(() => [] as SessionRecord[]));
}

/** The session a note to the node goes into now (its queue rows keep their ids when it is replaced). Never throws. */
export async function currentSessionOf(taskId: string): Promise<string | undefined> {
  return (await sessionOf(taskId).catch(() => null))?.claudeSessionId;
}

/** How this note goes: into the session when it may (mayWake) and the session is not one the user stopped himself. Never throws. */
export async function tellMode(task: Task, findings: readonly AuditFinding[], state: Pick<NodeAudit, 'wokeAt'>, now: number): Promise<TellMode> {
  if (!mayWake(findings, state.wokeAt, now)) return 'ride';
  try {
    const target = await sessionOf(task.id);
    const { personStopped } = await import('./thread-recheck.js');
    return target && !personStopped(target) ? 'send' : 'ride';
  } catch {
    return 'ride';
  }
}

/**
 * Tells the node: a note into its session (`sid` and `qm`: the session and the queue row it waits in),
 * or a line on its next message (`sid` and `token`: the session it rides and its own token). Only
 * findings that stand now (thread-audit-stands.ts standing) are told.
 */
export async function tell(task: Task, findings: Standing, mode: TellMode): Promise<{ delivery: Delivery; sid?: string; token?: string; qm?: string }> {
  const { threadsKeptNow } = await import('./threads-kept.js');
  const note = auditNote(findings, threadsKeptNow(), mode === 'ride');
  try {
    if (mode === 'send') {
      const { getTask } = await import('../task-manager.js');
      // Read again: a task finished since the pass began is never reopened by a check.
      if ((await getTask(task.id).catch(() => null))?.phase === 'COMPLETE') return { delivery: 'none' };
      // Into the node's session under the check's own source, as the re-check sends (thread-recheck.ts).
      // `afterTurn`: a turn that runs keeps the note in the queue until it ends (queue-after-turn.ts);
      // without it the note is written into the live CLI and read at the next tool boundary, inside the
      // reply the node is giving him. An idle session starts its turn at once. A wait it interrupts comes
      // back at the turn end (task-wait-resume.ts WORDS_ONLY_SOURCES), and the org's off switch blocks it.
      const target = await sessionOf(task.id);
      if (!target) return { delivery: 'none' };
      const { sendMessageToSession } = await import('../session-message-queue.js');
      const row = await sendMessageToSession(target.claudeSessionId, auditMessage(note, findings.length), { source: THREAD_AUDIT_SOURCE, taskId: task.id, afterTurn: true });
      return { delivery: 'woke', sid: target.claudeSessionId, ...(row?.id ? { qm: row.id } : {}) };
    }
    const { leadSession } = await import('./org-store.js');
    const s = await leadSession(task.id);
    if (!s) return { delivery: 'none' };
    const { rideLine } = await import('../sessions/status-riding.js');
    // The token rides as the line's decision: status-riding.ts records it told when a message carries the line.
    const now = Date.now();
    const token = `${RIDE_KEY}:${task.id}:${now}`;
    return rideLine(s.claudeSessionId, RIDE_KEY, note, now, undefined, token) ? { delivery: 'rode', sid: s.claudeSessionId, token } : { delivery: 'none' };
  } catch (err) {
    log.task.warn('thread audit: the note was not delivered', { taskId: task.id, error: err instanceof Error ? err.message : String(err) });
    return { delivery: 'failed' };
  }
}

/**
 * The node's last riding note: `pending`, the findings still in its slot (a new riding note replaces
 * the slot, so it carries them again); `lost`, the findings of a note gone from the slot that no
 * message carried (its token never told): told again. A note a message carried is neither. A ride
 * recorded before the token was kept reads as carried, as before. Never throws.
 */
export async function rideStatus(ride: NodeAudit['ride']): Promise<{ pending: Set<string>; lost: Set<string> }> {
  const none = { pending: new Set<string>(), lost: new Set<string>() };
  if (!ride?.keys.length) return none;
  try {
    const { decisionToldTo, ridingLine } = await import('../sessions/status-riding.js');
    if (ridingLine(ride.sid, RIDE_KEY) !== undefined) return { pending: new Set(ride.keys), lost: new Set() };
    if (!ride.token || decisionToldTo(ride.sid, RIDE_KEY) === ride.token) return none;
    return { pending: new Set(), lost: new Set(ride.keys) };
  } catch {
    return none;
  }
}
