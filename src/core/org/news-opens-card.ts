/**
 * An answer never lands where he does not see it. A card an agent or Walnut closed, however long ago (thread-closed-by.ts
 * opensForNews), opens again when a write files a message on it that is his to read or decide. This is the one place that
 * opens it, for every writer: a thread_update, a card line, the answer the chat gave late, a hand-off's result. It runs in the store's
 * one write step (threads-store.ts mutateThreads) on what that write filed, so no writer decides it alone (2026-12-26: a
 * late answer and a hand-off's result were stored unread on closed cards, which stayed closed and were drawn nowhere).
 *
 * His to read or decide is the status rule's word on that very message (thread-status5.ts messageStatus): one that only
 * tells how the work goes, one that is acknowledged already and one put aside open nothing. New is what the write filed, as
 * for his Snooze (news-ends-snooze.ts filedForHim): never words that stood there before, nor what he marks unread himself; and
 * never what the chat had told him before he acknowledged the card, however late it is filed.
 * A write that closes the card keeps its own close, its words handled with it (thread-close-handled.ts). A card he closed himself stays closed; a
 * session that writes there is refused and told (threads-model.ts updateThread, reply-card.ts).
 *
 * The card keeps when it was opened and the close it had (OrgThread.openedAgain), so a page can say why it is back.
 * Test and guard: tests/core/org/news-opens-card.test.ts.
 */
import { filedForHim, repliesById } from './news-ends-snooze.js';
import { opensForNews, reopened } from './thread-closed-by.js';
import { messageStatus, needsHim5, statusItemsOf, type Status5Thread } from './thread-status5.js';
import type { OrgThread, ThreadsFile } from './threads-model.js';
import { withoutHeld } from './undecided-write.js';

/** Opened here for a message alone, the question the card was closed on is not asked again: only a write that names its kind hands him one (threads-model.ts patchHandsToUser). Pure. */
const withoutOldAsk = (t: OrgThread): OrgThread => (t.state === 'needs' ? { ...t, state: 'answered' } : t);

/** `t`, closed, open again for what it is to hold: a message for him, or his own chat line that the turn's line answers there. It keeps the close it had. Pure. */
export function openedFor(t: OrgThread, at: string): OrgThread {
  const { unread: _u, told: _t, quoted: _q, ...was } = t.closed!;
  return { ...withoutOldAsk(reopened(withoutHeld(t, at), at)), openedAgain: { at, was } };
}

/** `after` with every card open that this write brought him something to read or decide on. `before`: the threads as they were. The same file when none. Pure. */
export function withNewsOpening(before: ThreadsFile, after: ThreadsFile, at: string): ThreadsFile {
  const was = new Map(before.threads.map((t) => [t.id, t] as const)), now = Date.parse(at);
  // The close that stood before the write, still there or taken off by the write's own door: never one this write makes.
  const shut = after.threads.filter((t) => { const old = was.get(t.id); return !!old && old !== t && opensForNews(old) && (!t.closed || t.closed.at === old.closed!.at) && !t.movedTo && !t.mergedInto; });
  if (!shut.length) return after;
  const had = repliesById(before.threads);
  const opened = new Map(shut.flatMap((t) => {
    const old = was.get(t.id)!, open: OrgThread = t.closed ? openedFor(t, at) : t, filed = new Set(filedForHim(open, old, had, old.closed!.at).filter((r) => r.at > (old.ackedAt ?? '')));
    const his = filed.size > 0 && statusItemsOf(open as unknown as Status5Thread, { boxes: false }).some((x) => !!x.reply && filed.has(x.reply.r) && needsHim5(messageStatus(x.item, now)));
    if (!his) return [];
    const { unread: _u, told: _t, quoted: _q, ...close } = old.closed!;
    return [[t, { ...open, openedAgain: { at, was: close } }] as const];
  }));
  return opened.size ? { ...after, threads: after.threads.map((t) => opened.get(t) ?? t) } : after;
}
