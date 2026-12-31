/**
 * His Snooze of a card ends at its time, or when news for him arrives there. This is the one place that says news arrived,
 * for every door: a thread_update, a card line, a decision, a status report. It runs in the store's one write step
 * (threads-store.ts mutateThreads) on what that write filed, so no door decides it alone: a result a card line
 * files under his message moves no state, and the card would stay grey as Snoozed with no Acknowledge until its time.
 *
 * News is a message of the node this write filed that he has to act on: a reply new on the task's threads that is not only
 * told him (wip, snoozed), or the task's own question put on the card. Not news: a reply tidied in place, which keeps its id
 * (thread-requests-replies.ts), one brought from another thread, one that stood on the card before his Snooze, what he marks unread himself, and
 * how a letter or Board choice ended when another task answered it for him: he reads that at the time he set; nor a summary (`none`,
 * the thread it is on: thread-covered.ts), which says again what stood there.
 * A state alone is none: done with no new words leaves his Snooze, since only its time, something new to read or
 * choose, or the user himself ends it. The snooze then goes as a move to needs takes it off (threads-model.ts updateThread): nothing is due at its
 * old time, so what he acknowledged since stays acknowledged and no session is woken.
 *
 * A snooze the node set is its own wait and stays: the card shows what he has to read over it (thread-view.ts snoozedNow).
 */
import { stillAsks } from './ask-alike.js';
import { snoozedNow } from './thread-view.js';
import { descriptionOf } from './thread-reply-view.js';
import { saysNote } from './thread-requests-replies.js';
import { isTold, type ThreadReply } from './thread-requests.js';
import type { OrgThread, ThreadsFile } from './threads-model.js';
import { answerTo } from './thread-said.js';

const repliesOf = (t: OrgThread): ThreadReply[] => [t.opener, ...t.messages].flatMap((h) => (h as { replies?: ThreadReply[] } | undefined)?.replies ?? []);

/**
 * `r` holds words `was`, the card before this write, showed already: an older card's summary or answer that had no reply of
 * its own, filed as one only now with the time it had (thread-requests-replies.ts fileOlder). By the time alone a result
 * filed late, its turn's end heard after a restart, would be taken for one.
 */
function stoodBefore(r: ThreadReply, was: OrgThread, since: string): boolean {
  if (r.at > since && r.at > was.updatedAt) return false;
  return [descriptionOf(was), ...was.messages.map((m) => answerTo(m)?.text)].some((held) => !!held && saysNote(held, r.text));
}

/** Every reply `threads` hold, by its id: what a write found there. */
export const repliesById = (threads: readonly OrgThread[]): ReadonlyMap<string, ThreadReply> => new Map(threads.flatMap(repliesOf).flatMap((r) => (r.id ? [[r.id, r] as const] : [])));

/** What a write filed on `t` (`was` before it) for him since `since`: replies by none of the ids in `had`, but one that was only told him and is his to read now. Pure. */
export const filedForHim = (t: OrgThread, was: OrgThread, had: ReadonlyMap<string, ThreadReply>, since: string): ThreadReply[] => repliesOf(t).filter((r) => {
  if (r.acted || isTold(r)) return false;
  const same = r.id ? had.get(r.id) : undefined;
  return same ? isTold(same) : r.filedAt > since && !stoodBefore(r, was, since);
});

/** This write ended the letter or Board choice `t` held (held-thread-model.ts settleHeldThread; one he ended closed with it, one nobody needs lost its snooze there). */
const itemEnded = (was: OrgThread, t: OrgThread): boolean => (!!t.letter?.done && !was.letter?.done) || (!!t.choice?.done && !was.choice?.done);

/** `after` with his snooze off every card the write brought news for him to. `before`: the threads as they were. The same file when none. Pure. */
export function withNewsEndingSnooze(before: ThreadsFile, after: ThreadsFile, at: string, none?: string): ThreadsFile {
  const now = Date.parse(at), was = new Map(before.threads.map((t) => [t.id, t] as const));
  const his = after.threads.filter((t) => {
    const s = t.snoozed, prior = was.get(t.id), b = s && prior?.snoozed;
    // Still the snooze that stood before the write: one set by it (his press, a merge) starts over.
    return !!b && t.id !== none && (!s.by || s.by === 'human') && !s.ended && s.at === b.at && s.until === b.until && !t.closed && Date.parse(s.until) > now && !itemEnded(prior!, t);
  });
  if (!his.length) return after;
  const had = repliesById(before.threads);
  // The task's question standing on another card in his sight moves its place, and is not put aside with this one. One a message of this
  // very card asked already was put aside with it: its place alone, filed later, is nothing new to read.
  const asidePlaces = new Set(before.threads.filter((t) => t.reportAsk && snoozedNow(t, now)).map((t) => t.reportAsk!.id));
  const news = new Set(his.filter((t) => filedForHim(t, was.get(t.id)!, had, t.snoozed!.at).length > 0 || (!!t.reportAsk && !asidePlaces.has(t.reportAsk.id) && !stillAsks(was.get(t.id)!, t.reportAsk.id))));
  if (!news.size) return after;
  return { ...after, threads: after.threads.map((t) => { if (!news.has(t)) return t; const { snoozed: _s, ...rest } = t; return rest as OrgThread; }) };
}
