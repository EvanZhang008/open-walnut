/**
 * Which of his messages on a node's threads still wait in a session's queue, for the live card
 * (experiment threads_card_stream). The words a turn is writing answer a message of his the turn
 * took, never one still waiting behind it: with a second question of his queued on the same thread
 * while the turn answers the first, the web put the words in the second's box until the turn ended
 * (2026-12-06, found by the builder of the per-message fence). The web cannot tell which one the
 * turn took; the server can, by the one rule every reader of a turn uses (reply-queued.ts
 * queuedLines and queuedUnread: by row id first, then by his words, unsure counted as waiting).
 *
 *   GET /api/v1/tasks/:id/threads   each thread with a message still waiting carries
 *                                   `queued: { <session id>: [message id, ...] }` (queuedOnThreads)
 *   the web                         card-stream-model.ts answeredByLive skips those messages
 *   a row queued, taken or gone     org-threads:changed, kind `queue` (startTurnQueued), so a page
 *                                   reads the list again while the turn runs
 *
 * Old clients ignore the field. A server without it (an older release, a read past QUEUED_READ_MS,
 * a queue that could not be read) lists nothing, and the web keeps its older rule: the newest of his
 * messages with no answer.
 */
import type { OrgThread } from './threads-model.js';

/** A threads read waits at most this long for the queues; past it the field is left out. */
export const QUEUED_READ_MS = 500;
/** At most this many of a node's sessions are read. */
export const QUEUED_SESSIONS_MAX = 4;

/** Does `t` hold a message of his no answer took yet (the only ones a queue can hold back)? */
const hasOpenAsk = (t: Pick<OrgThread, 'messages' | 'closed'>): boolean => !t.closed && t.messages.some((m) => !m.answer && m.via !== 'letter');

/**
 * Per thread, by session, the ids of its messages still waiting in that session's queue, for the
 * sessions `sids` (the first QUEUED_SESSIONS_MAX). Undefined when nothing waits, or when the read
 * failed or took longer than `ms`. Never throws.
 */
export async function queuedOnThreads(threads: readonly OrgThread[], sids: readonly (string | undefined)[], ms = QUEUED_READ_MS): Promise<Map<string, Record<string, string[]>> | undefined> {
  const asks = threads.filter(hasOpenAsk);
  const ids = [...new Set(sids.filter((s): s is string => !!s))].slice(0, QUEUED_SESSIONS_MAX);
  if (!asks.length || !ids.length) return undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<undefined>((resolve) => { timer = setTimeout(() => resolve(undefined), ms); timer.unref?.(); });
  const read = (async () => {
    const { queuedLines, queuedUnread } = await import('./reply-queued.js');
    const out = new Map<string, Record<string, string[]>>();
    for (const sid of ids) {
      const lines = await queuedLines(sid);
      if (!lines.size) continue;
      for (const t of asks) {
        const waiting = t.messages.filter((m) => m.via !== 'letter' && queuedUnread(t, lines, m)).map((m) => m.id);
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

const SUBSCRIBER = 'org-turn-queued';

/**
 * On the leader: a row joined a session's queue, was taken by its CLI (`session:user-line`, a
 * host's too), delivered, cancelled or left the queue. When the session's node has a thread with a message
 * of his still unanswered, its pages read the threads again (org-threads:changed, kind `queue`), so
 * `queued` follows the turn. Only while threads_card_stream is in force.
 */
export function startTurnQueued(): { stop: () => void } {
  let stopped = false;
  let off: (() => void) | undefined;
  void (async () => {
    const [{ bus, EventNames }, { cardStreamNow }] = await Promise.all([import('../event-bus.js'), import('./card-stream-switch.js')]);
    if (stopped) return;
    const names = [EventNames.SESSION_MESSAGE_QUEUED, EventNames.SESSION_USER_LINE, EventNames.SESSION_MESSAGES_DELIVERED, EventNames.SESSION_QUEUE_LEFT, EventNames.SESSION_QUEUED_CANCELLED];
    bus.subscribe(SUBSCRIBER, (event) => {
      if (!cardStreamNow()) return;
      const d = (event.data ?? {}) as { sessionId?: string; taskId?: string };
      if (!d.sessionId) return;
      void (async () => {
        const taskId = d.taskId ?? (await import('../session-db.js')).sessionTaskAndEngineInStore(d.sessionId!)?.taskId;
        if (!taskId) return;
        const file = await (await import('./threads-store.js')).readThreads(taskId);
        if (!file.threads.some(hasOpenAsk)) return;
        bus.emit(EventNames.ORG_THREADS_CHANGED, { taskId, kind: 'queue' }, ['web-ui'], { source: 'org-threads' });
      })().catch(() => {});
    }, { global: true, interest: names });
    off = () => bus.unsubscribe(SUBSCRIBER);
  })();
  return { stop: () => { stopped = true; off?.(); } };
}
