/**
 * What a step run by hand is held to (thread-one-shape-steps.ts `old_texts`, `copies_joined`): what he sees of a card is the same after
 * it, and stays so when an agent next writes on the node.
 *
 * The second is not the first (2026-12-28): every ordinary write files, on each card of its node, the answers no message says yet
 * (thread-requests-replies.ts fileReplies), and what it files unread opens a card an agent had closed (news-opens-card.ts). A step that
 * filed one of two such answers left the next write another thing to do with the second, and a closed card opened by the rename of
 * another one. So the write is run here on the card with the step's change and without it, by the store's own functions. Pure.
 */
import type { Raw } from './thread-one-shape.js';
import type { ReadBy } from './thread-one-shape-once.js';
import { withNewsEndingSnooze } from './news-ends-snooze.js';
import { withNewsOpening } from './news-opens-card.js';
import { isOpenerCopy } from './thread-message-fields.js';
import { withCloseHandled } from './thread-close-handled.js';
import { withQuietRead } from './thread-done-marks.js';
import { FIRST_MARKS, withRequests } from './thread-requests-write.js';
import { messageStatus, status5Of, statusItemsOf, type Status5, type Status5Thread } from './thread-status5.js';
import type { OrgThread, ThreadsFile } from './threads-model.js';

/** What he sees of a card: the word of each message and of the card, how many he has not read, which questions of his wait (of a closed one as if it were open), and its close. */
export interface Sees { words: Record<string, string>; thread: string; unread: number; waits: readonly string[]; closed: string }
/** A closed card as it would be open. */
export const opened = <T extends object>(t: T): T => { const { closed: _closed, ...open } = t as T & { closed?: unknown }; return open as T; };

/** The first post and its copy among its replies, by one name: a write may give the copy the post's own id (thread-message-fields.ts copyNamed), and it is the same message to him. */
const POST = 'post';
function byOneName(t: OrgThread): (id: string) => string {
  const post = t.opener as { id?: string; replies?: readonly { id?: string; from?: string }[] } | undefined, copy = post?.replies?.find(isOpenerCopy);
  return (id) => (id === post?.id || id === copy?.id ? POST : id);
}

/** `s`: what the status rule says of `t`, where it is known. */
export function seesOf(t: OrgThread, now: number, s: Status5 = status5Of(t as unknown as Status5Thread, now)): Sees {
  const its = t as unknown as Status5Thread, open = t.closed ? status5Of(opened(its), now) : s, name = byOneName(t);
  return {
    words: Object.fromEntries(Object.entries({ ...s.messages, ...s.ended }).map(([id, w]) => [name(id), w])), thread: s.thread, waits: (open.unanswered ?? []).map(name), closed: t.closed?.at ?? '',
    unread: statusItemsOf(its).filter((x) => x.item.author === 'node' && messageStatus(x.item, now) === 'read').length,
  };
}
export const sees = (kept: Raw, read: ReadBy, now: number): Sees => seesOf(read(kept)!, now);

/** `was` in all he sees, each message there was with its word; `fewer`: how many times one text was counted twice before. */
export const seenAlike = (was: Sees, is: Sees, fewer = 0): boolean =>
  is.unread === was.unread - fewer && is.thread === was.thread && is.closed === was.closed && is.waits.join() === was.waits.join() && Object.entries(was.words).every(([id, w]) => is.words[id] === w);

/** The name of the decision only the card shows, among the words of its messages. */
export const ASKED = 'decision';
/**
 * How many unread fewer he sees where the decision only the card showed has a message now, `id`: none, or one, the card's summary, which is that
 * decision's own words and was counted beside it. Null: something else he sees is otherwise.
 */
export function fewerWithAsk(was: Sees, is: Sees, id: string): 0 | 1 | null {
  const { [ASKED]: _asked, ...words } = was.words, fewer = was.unread - is.unread;
  return is.words[id] === 'decide' && (fewer === 0 || fewer === 1) && seenAlike({ ...was, words }, is, fewer) ? fewer : null;
}

/** `wrote`, a write of the node on `before` at `at`, as the store's write step leaves it (threads-store.ts). */
export function asStored(before: ThreadsFile, wrote: ThreadsFile, at: string): ThreadsFile {
  const filed = withRequests(before, wrote, { node: before.taskId, marks: FIRST_MARKS, at }).file;
  return withNewsEndingSnooze(before, withQuietRead(before, withCloseHandled(before, withNewsOpening(before, filed, at), at), at), at);
}
/** `t` after an ordinary write on another card of its node. */
export function afterNextWrite(t: OrgThread, now: number): OrgThread {
  const at = new Date(now).toISOString(), node = String(t.by ?? '').replace(/^task:/, '');
  const other = { id: 'th-ffffffffffff', title: 'a', state: 'working', by: `task:${node}`, createdAt: at, updatedAt: at, messages: [] } as unknown as OrgThread;
  const before: ThreadsFile = { version: 1, taskId: node, threads: [t, other] }, wrote: ThreadsFile = { ...before, threads: [t, { ...other, title: 'b' }] };
  return asStored(before, wrote, at).threads.find((x) => x.id === t.id)!;
}

const unreadOf = (words: Sees['words'], but: Sees['words']): number => Object.entries(words).filter(([id, w]) => w === 'read' && !(id in but)).length;
/**
 * After the next ordinary write `made` is still what he sees now, or what that write makes of `t` without the step's change. By the message, for
 * the same write has work of its own on an old card: it files a decision only the card keeps, and the answers this step has filed already,
 * unread. So: the close stays in any case; no message there is says another word; the write files no more unread ones than without the
 * step; and what else is unread, a summary no message says, is as now or as without the step. `after`: `made` after that write, where it is known.
 */
export function outlastsNextWrite(t: OrgThread, made: OrgThread, now: number, after: OrgThread = afterNextWrite(made, now)): boolean {
  const is = seesOf(made, now), next = seesOf(after, now);
  if (next.closed !== is.closed) return false;
  if (seenAlike(is, next)) return true;
  const was = seesOf(t, now), without = seesOf(afterNextWrite(t, now), now), either = (a: string, b: string, c: string): boolean => a === b || a === c;
  const files = unreadOf(next.words, is.words), itFiles = unreadOf(without.words, was.words), beside = (x: Sees): number => x.unread - unreadOf(x.words, {});
  // A message of `t` that says nothing after the write, as one of his nobody answered yet (status5Of `unanswered`), says the same without the
  // step. The decision that stands has a name of its own once the write has made it a message.
  return Object.entries(is.words).every(([id, w]) => next.words[id] === w || (id in without.words || id in was.words ? next.words[id] === without.words[id] : id === ASKED && !(id in next.words)))
    && files <= itFiles && either(next.thread, is.thread, without.thread) && either(next.waits.join(), is.waits.join(), without.waits.join())
    && (beside(next) === beside(is) || beside(next) === beside(without));
}
