/**
 * Which of his messages on a node's threads a session's running turn does not answer, for the live
 * card (experiment threads_card_stream). The words a turn is writing answer a message of his the turn
 * took, never one still waiting behind it: with a second question of his queued on the same thread
 * while the turn answers the first, the web put the words in the second's box until the turn ended
 * (2026-12-06, found by the builder of the per-message fence). The web cannot tell which one the
 * turn took; the server can, by the queue reading every reader of a turn uses (reply-queued.ts
 * queuedLines), read here only where it is certain (surelyWaiting).
 *
 *   GET /api/v1/tasks/:id/threads   each thread with such a message carries
 *                                   `queued: { <session id>: [message id, ...] }` (queuedOnThreads)
 *   org-threads:queued              the node's whole list, emitted only when it changed (startTurnQueued),
 *                                   or after a read served a list the pages were not told (queuedServed),
 *                                   which the page lays over its threads; heard by the live card alone
 *   the web                         card-stream-model.ts answeredByLive skips those messages
 *
 * A message is listed when it certainly waits in the session's queue, or when he took its row out
 * of the queue (deleted, cancelled: no turn answers it). Unsure is not listed (review 1206 livebox
 * r1, F2): a row a restart put back in line while its line may already be in the CLI could be the
 * one the turn answers, and a wrong "waiting" moves the words to a box of their own, where the older
 * rule (the newest of his messages with no answer) was right for a single question.
 *
 * Old clients ignore the field and the event. A server without them (an older release, a read past
 * QUEUED_READ_MS, a queue that could not be read) lists nothing, and the web keeps its older rule.
 */
import type { OrgThread, ThreadMessage } from './threads-model.js';
import { discardedByPerson } from '../sessions/person-row-guard.js';
import { marksOnly } from '../../lib/threads-change.js';

/** A threads read waits at most this long for the queues; past it the field is left out. */
export const QUEUED_READ_MS = 500;
/** At most this many of a node's sessions are read. */
export const QUEUED_SESSIONS_MAX = 4;
/** Rows he took out of a session's queue, kept per session (memory only: after a restart, the older rule). */
const WITHDRAWN_MAX = 200;

/** A node's list: per thread, by session, the ids of his messages its running turn does not answer. */
export type NodeQueued = Map<string, Record<string, string[]>>;

/** Does `t` hold a message of his no answer took yet (the only ones a queue can hold back)? */
const hasOpenAsk = (t: Pick<OrgThread, 'messages' | 'closed'>): boolean => !t.closed && t.messages.some((m) => !m.answer && m.via !== 'letter');

const withdrawn = new Map<string, Set<string>>();
/** His rows of `sid` taken out of the queue unsent (session-chat.ts session:delete-queued, a cancel). */
function noteWithdrawn(sid: string, rowIds: readonly string[]): void {
  if (!rowIds.length) return;
  const ids = withdrawn.get(sid) ?? new Set<string>();
  for (const id of rowIds) { ids.delete(id); ids.add(id); }
  while (ids.size > WITHDRAWN_MAX) ids.delete(ids.values().next().value!);
  withdrawn.set(sid, ids);
}
/** Is `m` a message whose row he took out of `sid`'s queue? */
const isWithdrawn = (sid: string, m: ThreadMessage): boolean => {
  const ids = withdrawn.get(sid);
  return !!ids && ((!!m.key && ids.has(m.key)) || (!!m.delivery?.queued && ids.has(m.delivery.queued)));
};

/** The sessions whose queues a node's list reads: its task's own first, then those whose turn ends were read (turn-cards-read.ts), newest first. */
export function queuedSessionsOf(task: { id: string; session_id?: string | null }, cardsRead: Record<string, number> | undefined): Array<string | undefined> {
  return [task.session_id ?? undefined, ...Object.keys(cardsRead ?? {}).reverse()];
}

/**
 * Per thread, by session, the ids of his messages the session's running turn does not answer
 * (above), for the sessions `sids` (the first QUEUED_SESSIONS_MAX). Undefined when there are none,
 * or when the read failed or took longer than `ms`. Never throws.
 */
export async function queuedOnThreads(threads: readonly OrgThread[], sids: readonly (string | undefined)[], ms = QUEUED_READ_MS): Promise<NodeQueued | undefined> {
  const asks = threads.filter(hasOpenAsk);
  const ids = [...new Set(sids.filter((s): s is string => !!s))].slice(0, QUEUED_SESSIONS_MAX);
  if (!asks.length || !ids.length) return undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<undefined>((resolve) => { timer = setTimeout(() => resolve(undefined), ms); timer.unref?.(); });
  const read = (async () => {
    const { queuedLines, surelyQueued, surelyWaiting } = await import('./reply-queued.js');
    const out: NodeQueued = new Map();
    for (const sid of ids) {
      const sure = surelyQueued(await queuedLines(sid));
      if (!sure.size && !withdrawn.get(sid)?.size) continue;
      for (const t of asks) {
        const waiting = t.messages.filter((m) => !m.answer && m.via !== 'letter' && (surelyWaiting(t, sure, m) || isWithdrawn(sid, m))).map((m) => m.id);
        if (waiting.length) out.set(t.id, { ...out.get(t.id), [sid]: waiting });
      }
    }
    return out.size ? out : undefined;
  })().catch(() => undefined);
  try {
    return await Promise.race([read, late]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** A node's list as one comparable value: threads and sessions in a fixed order. */
const keyOf = (q: NodeQueued | undefined): string => JSON.stringify([...(q ?? new Map())].sort(([a], [b]) => a.localeCompare(b)).map(([t, by]) => [t, Object.keys(by).sort().map((s) => [s, by[s]])]));

const SUBSCRIBER = 'org-turn-queued';
/** Nodes whose last told list is kept; past it the oldest is forgotten (it is told again on its next change). */
const TOLD_MAX = 500;

// The list last told, per node (a node never told starts as none); the nodes a queue fact named; one recheck chain per node.
const told = new Map<string, string>();
const watched = new Set<string>();
/**
 * Nodes a read served a list other than the one told, on the threads it read: the next recheck that
 * starts tells its list even when it equals the one told, as the page that read holds the served one. Without it, a list that
 * moved back before that recheck ran (a host's CLI took the line the read still named waiting) left the
 * reader on the served list with nothing to correct it, and the live words skipped the message being
 * answered (2026-12-18, reply-card-live-box: told [q2] from the leader's queue, a read served [q1, q2]
 * once the host judged the session, the host's line start moved it back to [q2] before the recheck).
 * Cleared by that recheck as it starts; at most TOLD_MAX.
 */
const diverged = new Set<string>();
let schedule: ((taskId: string) => void) | undefined;

/**
 * A threads read served `queued` for `taskId` (org-threads-v1.ts). A list the pages were not told
 * (it moved with no queue fact: a row handed to the host that judges the session, a host judged
 * since) is told after an ordered recheck, so a page that read it and a page that did not agree, and
 * the next change is measured from it. `threadIds`: the threads the read served (a read of the closed
 * ones, or of the first few, says nothing of the rest). Only while the notifier runs.
 */
export function queuedServed(taskId: string, queued: NodeQueued | undefined, threadIds: readonly string[]): void {
  const was = told.get(taskId) ?? keyOf(undefined);
  if (!schedule || keyOf(queued) === was) return;
  const read = new Set(threadIds);
  const on = (q: NodeQueued | undefined): string => keyOf(new Map([...(q ?? new Map())].filter(([t]) => read.has(t))));
  if (on(queued) !== on(listOf(was))) {
    if (diverged.size >= TOLD_MAX && !diverged.has(taskId)) diverged.delete(diverged.values().next().value!);
    diverged.add(taskId);
  }
  schedule(taskId);
}

/** A list as keyOf wrote it, back as a node's list. */
const listOf = (key: string): NodeQueued => new Map((JSON.parse(key) as Array<[string, Array<[string, string[]]>]>).map(([t, by]) => [t, Object.fromEntries(by)]));

/**
 * On the leader: a row of a session's queue joined it, was taken by its CLI (`session:user-line`, a
 * host's too), delivered, cancelled or left it, or a node's threads changed (his message filed, an
 * answer written). The node's list is read again and, only when it differs from the last one told,
 * emitted as org-threads:queued with the whole list (review 1206 livebox r1, M1: a notice riding on
 * org-threads:changed was heard by every reader of a thread change, the phone's feed and the board,
 * and fired for an agent's row that changes nothing). Only while threads_card_stream is in force.
 */
export function startTurnQueued(): { stop: () => void } {
  let stopped = false;
  let off: (() => void) | undefined;
  const chains = new Map<string, Promise<void>>();
  void (async () => {
    const [{ bus, EventNames }, { cardStreamNow }] = await Promise.all([import('../event-bus.js'), import('./card-stream-switch.js')]);
    if (stopped) return;
    const facts = [EventNames.SESSION_MESSAGE_QUEUED, EventNames.SESSION_USER_LINE, EventNames.SESSION_MESSAGES_DELIVERED, EventNames.SESSION_QUEUE_LEFT, EventNames.SESSION_QUEUED_CANCELLED];
    const recheck = async (taskId: string): Promise<void> => {
      // Taken before any read: a read served after this recheck began is told by the next one.
      const served = diverged.delete(taskId);
      const [{ getTask }, { readThreads }, { turnCardsRead }] = await Promise.all([import('../task-manager.js'), import('./threads-store.js'), import('./turn-cards-read.js')]);
      const task = await getTask(taskId);
      const now = keyOf(await queuedOnThreads((await readThreads(taskId)).threads, queuedSessionsOf(task, turnCardsRead(taskId))));
      if (stopped || (!served && now === (told.get(taskId) ?? keyOf(undefined)))) return;
      told.delete(taskId);
      told.set(taskId, now);
      while (told.size > TOLD_MAX) told.delete(told.keys().next().value!);
      const queued = Object.fromEntries(listOf(now));
      bus.emit(EventNames.ORG_THREADS_QUEUED, { taskId, queued }, ['web-ui'], { source: 'org-turn-queued' });
    };
    // One recheck of a node at a time, in order, so a later list is never told before an earlier one.
    const soon = (taskId: string): void => {
      if (watched.size >= TOLD_MAX && !watched.has(taskId)) watched.delete(watched.values().next().value!);
      watched.add(taskId);
      const next = (chains.get(taskId) ?? Promise.resolve()).then(() => recheck(taskId)).catch(() => {});
      chains.set(taskId, next);
      void next.then(() => { if (chains.get(taskId) === next) chains.delete(taskId); });
    };
    schedule = soon;
    bus.subscribe(SUBSCRIBER, (event) => {
      if (!cardStreamNow()) return;
      if (event.name === EventNames.ORG_THREADS_CHANGED) {
        // A node's thread change matters only to a node a queue fact named (his message filed under a row already queued, an answer).
        const taskId = (event.data as { taskId?: string } | undefined)?.taskId;
        // A turn's marks only (lib/threads-change.ts) file and answer nothing.
        if (taskId && watched.has(taskId) && !marksOnly(event.data)) soon(taskId);
        return;
      }
      const d = (event.data ?? {}) as { sessionId?: string; taskId?: string; messageIds?: string[]; exits?: Record<string, { step?: string; why?: string } | undefined> };
      if (!d.sessionId) return;
      // He took the row back (a Stop's hand-back, his own Delete), as thread-reply.ts reads it; a row that
      // left any other way (its words carried into another line, a notice retired) may be what the turn answers.
      if (event.name === EventNames.SESSION_QUEUED_CANCELLED) noteWithdrawn(d.sessionId, d.messageIds ?? []);
      if (event.name === EventNames.SESSION_QUEUE_LEFT) noteWithdrawn(d.sessionId, (d.messageIds ?? []).filter((id) => d.exits?.[id]?.step === 'removed' && discardedByPerson(d.exits[id]?.why)));
      void (async () => {
        const taskId = d.taskId ?? (await import('../session-db.js')).sessionTaskAndEngineInStore(d.sessionId!)?.taskId;
        if (taskId) soon(taskId);
      })().catch(() => {});
    }, { global: true, interest: [...facts, EventNames.ORG_THREADS_CHANGED] });
    off = () => bus.unsubscribe(SUBSCRIBER);
  })();
  return {
    stop: () => {
      stopped = true;
      off?.();
      schedule = undefined;
      told.clear();
      watched.clear();
      diverged.clear();
    },
  };
}

/** Tests only: forget the rows he took out of every queue. */
export function forgetWithdrawnForTesting(): void { withdrawn.clear(); }
