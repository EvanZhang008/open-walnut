/**
 * The thread a person's send names (a thread's Follow up), on every way the send can take.
 *
 * The thread is a field of the send itself (2026-12-04): the request body's `threadId`, the console's
 * `session:send`, the companion's bank row, the `session.message` frame through the host's daemon,
 * and the companion's journal record of a send it delivered without the leader
 * (sessions/sent-without-leader.ts). `followUpThreadOf` is the one check of its shape on all of them.
 *
 * The announce below is the older way (2026-11-10): the phone tells the leader first, through a
 * thread write the companion forwards (`PUT /tasks/:id/threads/:thread/follow-ups/:messageId`), and
 * the relayed message with that id is filed under the thread. It stays for a daemon in the middle
 * that predates the frame's field (it copies the relay's named fields only): kept in memory for an
 * hour, so a send the companion held while the leader was away, or one after a leader restart, is
 * filed by the frame's thread or, with an older daemon, by Walnut's pick.
 */

/** A thread id a send names (threads-model.ts `th-` ids), else undefined: anything else is ignored, never refused. */
export function followUpThreadOf(raw: unknown): string | undefined {
  return typeof raw === 'string' && /^th-[a-f0-9]{6,32}$/.test(raw) ? raw : undefined;
}

const KEEP_MS = 60 * 60_000;
/** A bound, so a client that never sends what it announced cannot grow this without end. */
const MAX_INTENTS = 2000;

/** `owner`: the task whose card he typed in, when the announce named one (thread-id-place.ts namedPlace). */
interface Intent { taskId: string; threadId: string; at: number; owner?: string }

const intents = new Map<string, Intent>();

function sweep(now: number): void {
  for (const [id, it] of intents) {
    if (now - it.at <= KEEP_MS && intents.size <= MAX_INTENTS) break;
    intents.delete(id);
  }
}

/**
 * The message `messageId` the person is about to send into `taskId`'s chat belongs to `threadId`;
 * `owner`, the task below whose record his card drew (checked by the announce's route).
 */
export function noteFollowUpIntent(taskId: string, threadId: string, messageId: string, now = Date.now(), owner?: string): void {
  intents.delete(messageId);
  intents.set(messageId, { taskId, threadId, at: now, ...(owner ? { owner } : {}) });
  sweep(now);
}

/**
 * The thread a relayed message was announced for, when it was for this node. Not taken: a retry of
 * the same id is filed under the same thread (the capture's own key dedupes it).
 */
export function followUpIntentFor(taskId: string | undefined, messageId: string, now = Date.now()): string | undefined {
  if (!taskId) return undefined;
  const it = intents.get(messageId);
  if (!it || now - it.at > KEEP_MS || it.taskId !== taskId) return undefined;
  return it.threadId;
}

/**
 * The task whose record his card of `threadId` drew, as the announce of `messageId` named it: the
 * capture files his words on that record and never reads the id again (thread-capture.ts). Undefined
 * when none was named, or the announce is gone (a restart): the capture reads the id as before.
 */
export function followUpOwnerFor(taskId: string, messageId: string, threadId: string, now = Date.now()): string | undefined {
  const it = intents.get(messageId);
  if (!it || now - it.at > KEEP_MS || it.taskId !== taskId || it.threadId !== threadId) return undefined;
  return it.owner;
}

/** Tests only. */
export function _resetFollowUpIntents(): void {
  intents.clear();
}
