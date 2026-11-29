/**
 * How the thread check tells a node what a pass found (thread-audit.ts). Two ways, one note:
 *   - a line on its next message (status-riding.ts, key `thread-audit`): what is not urgent, and a
 *     repeat or an unasked decision while its session is in a turn or was woken for this recently;
 *   - a message that starts a turn (a notification under the source `thread-audit`, as the re-check
 *     sends): a repeat or an unasked decision, when its session is idle and was not woken by the
 *     check in the last WAKE_GAP_MS, so the node sorts its cards out without waiting for the user
 *     to write (2026-11-29, the user, paraphrased: the parent is invoked to process what gathered).
 * At most one such wake per node per WAKE_GAP_MS (`NodeAudit.wokeAt`); none for a session the user
 * stopped himself, none with no session; the org's off switch stops the whole pass first.
 */
import { log } from '../../logging/index.js';
import type { SessionRecord, Task } from '../types.js';
import { buildWalnutMessage } from '../peers/walnut-message-tag.js';
import { auditNote, wakesNode, type AuditFinding } from './thread-audit-rules.js';
import type { NodeAudit } from './thread-audit-store.js';
import { THREAD_AUDIT_SOURCE } from './thread-audit-call.js';

/** The riding slot of the check's note on a session. */
export const RIDE_KEY = 'thread-audit';
/** The least time between two wakes of one node by the check (WALNUT_THREAD_AUDIT_WAKE_GAP_MS in tests). */
export const WAKE_GAP_MS = 30 * 60_000;
export const wakeGapMs = (): number => {
  const raw = process.env.WALNUT_THREAD_AUDIT_WAKE_GAP_MS;
  const n = raw ? Number(raw) : NaN;
  return Number.isFinite(n) && n >= 0 ? n : WAKE_GAP_MS;
};

export type TellMode = 'wake' | 'ride';
export type Delivery = 'woke' | 'rode' | 'none' | 'failed';

/** The waking note as it goes in: a notification (wake-policy.ts NOTICE_WAKES 'threads-audit'), not a trigger. */
export function auditMessage(note: string, n: number): string {
  return buildWalnutMessage({ kind: 'notification', attrs: { from: 'Walnut: thread check', outcome: 'threads-audit', note: `${n} thing(s) to fix on your threads, no reply needed` }, body: note });
}

/** Whether a note may wake: it holds a repeat or an unasked decision, and the node was not woken within the gap. Pure. */
export function mayWake(findings: readonly AuditFinding[], wokeAt: string | undefined, now: number, gap = wakeGapMs()): boolean {
  return wakesNode(findings) && !(wokeAt && now - Date.parse(wokeAt) < gap);
}

async function sessionOf(taskId: string): Promise<SessionRecord | null> {
  const [{ getSessionsForTask }, { pickDeliverySession }] = await Promise.all([import('../session-tracker.js'), import('../routines/session-target.js')]);
  return pickDeliverySession(await getSessionsForTask(taskId).catch(() => [] as SessionRecord[]));
}

/** How this note goes: it wakes the node only when it may, its session is idle (not in a turn) and not one the user stopped. Never throws. */
export async function tellMode(task: Task, findings: readonly AuditFinding[], state: Pick<NodeAudit, 'wokeAt'>, now: number): Promise<TellMode> {
  if (!mayWake(findings, state.wokeAt, now)) return 'ride';
  try {
    const target = await sessionOf(task.id);
    const { personStopped } = await import('./thread-recheck.js');
    return target && target.process_status !== 'running' && !personStopped(target) ? 'wake' : 'ride';
  } catch {
    return 'ride';
  }
}

/** Tells the node: a note that starts a turn, or a line on its next message (`sid`: the session it rides). */
export async function tell(task: Task, findings: readonly AuditFinding[], mode: TellMode): Promise<{ delivery: Delivery; sid?: string }> {
  const { threadsKeptNow } = await import('./threads-kept.js');
  const note = auditNote(findings, threadsKeptNow(), mode === 'ride');
  try {
    if (mode === 'wake') {
      const { getTask } = await import('../task-manager.js');
      // Read again: a task finished since the pass began is never reopened by a check.
      if ((await getTask(task.id).catch(() => null))?.phase === 'COMPLETE') return { delivery: 'none' };
      // Into the node's session under the check's own source, as the re-check sends (thread-recheck.ts):
      // a wait it interrupts comes back at the turn end (task-wait-resume.ts WORDS_ONLY_SOURCES), and
      // the org's off switch blocks it.
      const target = await sessionOf(task.id);
      if (!target) return { delivery: 'none' };
      const { sendMessageToSession } = await import('../session-message-queue.js');
      await sendMessageToSession(target.claudeSessionId, auditMessage(note, findings.length), { source: THREAD_AUDIT_SOURCE, taskId: task.id });
      return { delivery: 'woke' };
    }
    const { leadSession } = await import('./org-store.js');
    const s = await leadSession(task.id);
    if (!s) return { delivery: 'none' };
    const { rideLine } = await import('../sessions/status-riding.js');
    return rideLine(s.claudeSessionId, RIDE_KEY, note) ? { delivery: 'rode', sid: s.claudeSessionId } : { delivery: 'none' };
  } catch (err) {
    log.task.warn('thread audit: the note was not delivered', { taskId: task.id, error: err instanceof Error ? err.message : String(err) });
    return { delivery: 'failed' };
  }
}
