/**
 * What a merge leaves open, written on the thread that stays (2026-12-24, the user: a thread that was
 * not finished was merged, and nothing told him any more that its matter was open).
 *
 * A merge moves his messages and the answers, and a decision only while its thread still waits on it.
 * Whatever else was open (a decision he wrote on but did not make, a question with no answer, a reply
 * owed to someone, work going on) was known only to the session that merged, and the title he would
 * look for left his list. So the session says it with the call (thread_update `left_open`, required),
 * and Walnut writes it as one message of that session on the kept thread: what is left first, then
 * where it came from, with the old thread's id. No code reads what the session wrote but for "none".
 *
 * Where it goes on the kept card (leftWrite):
 *  - a card that waits on his decision: under that decision's own words, its question and buttons as
 *    they are. A reply of its own would stand in the decision's place, and mark its words read;
 *  - any other card: news while the work goes on, the card in working (a card that others have stays
 *    with them). Not answered: Walnut closes an answered card once he read it (thread-settle.ts),
 *    and what is left would be gone again (but a card with a result he has not read, and no unread
 *    reply to keep it in his sight, stays answered: working would take that result away);
 *  - "none": no message. The old title still finds the thread (OrgThread.wasBy, search/thread-docs.ts).
 */
import { log } from '../../logging/index.js';
import { descriptionOf, flat, noteSeen, splitEarlier } from './thread-reply-view.js';
import { summaryParts } from './thread-merge-carry.js';
import { shownOnlyAnswered, summaryUnread } from './thread-view.js';
import { threadsRequestsNow } from './thread-requests-switch.js';
import { mergedAway, withMergeNote } from './thread-merged-record.js';
import { standingAsk, validReplies } from './thread-requests.js';
import { mergeThreads, movedAway, THREAD_ANSWER_MAX, ThreadError, threadIdNow, type MergeOptions, type NoteMade, type OrgThread, type ThreadPatch, type ThreadsFile, type ThreadWriter } from './threads-model.js';
import { joinLaterNow } from './thread-one-matter.js';
import { refusedJoinOf } from './thread-join-later.js';
import { writtenByTurn, type TurnDoor } from './turn-wrote.js';
import type { SaidLine } from './reply-said.js';
import type { ThreadTextSource } from './thread-message-types.js';

/** `left_open` says nothing is left: "none" and no more, so words beside it are never dropped. Pure. */
export const nothingLeft = (left: string): boolean => /^\W*none\W*$/i.test(left);
/** What the caller sent as `left_open`, or undefined for nothing said (the "..." of the call Walnut names, sent as it is). Pure. */
export const leftSaid = (v: string | undefined): string | undefined => (v && /[\p{L}\p{N}]/u.test(v) ? v.trim() : undefined);

/**
 * A merge of `t` must say what it leaves open: the node wrote on it, or it holds no message of his.
 * One the node never answered moves whole, his words unanswered on the kept thread as he wrote them. Pure.
 */
export function needsLeft(t: OrgThread): boolean {
  const replied = (h: unknown) => validReplies((h as { replies?: unknown } | undefined)?.replies).length > 0;
  return !!t.reply?.trim() || !t.messages.length || replied(t.opener) || t.messages.some(replied);
}

/**
 * Why the merge of `id` into `into` is not made without `left_open`, or null when it may go. A merge
 * the model refuses for another reason is let through to that refusal: one refusal that names the
 * right call, never two in a row. Pure.
 */
export function leftUnsaidRefusal(file: ThreadsFile, id: string, into: string, by: ThreadWriter, opts: MergeOptions): ThreadError | null {
  const from = file.threads.find((t) => t.id === id);
  if (!from || from.closed || id === into || !needsLeft(from)) return null;
  if (file.threads.some((t) => t.id === into)) {
    try { mergeThreads(file, id, into, by, new Date().toISOString(), { ...opts, trial: true }); } catch (err) {
      if (!(err instanceof ThreadError)) throw err;
      // A join Walnut keeps and makes after his decision (thread-join-later.ts) needs it too: it is written when that join is made.
      if (!(refusedJoinOf(err) && joinLaterNow())) return null;
    }
  }
  return leftOpenMissing(from, into);
}

/**
 * Before a merge by `by`: the title of the thread that moves, and the refusal of one that says
 * nothing of what it leaves open. The thread is read where it lives (a card on a task below too).
 */
export async function beforeMerge(x: { writer: string; id: string; into: string; by: ThreadWriter; left?: string | undefined; opts: MergeOptions }): Promise<{ from: LeftFrom; refusal?: ThreadError }> {
  const { readThreads } = await import('./threads-store.js');
  let file = await readThreads(x.writer);
  let id = x.id;
  // Not a live thread of the writer's (none, moved, or only the record a merge left): the one that id names where it lives, as mergeElsewhere merges it.
  if (!file.threads.some((t) => t.id === id && !movedAway(t) && !mergedAway(t))) {
    const there = (await (await import('./thread-elsewhere.js')).holdersOf(x.writer, [id])).get(id);
    if (there) { file = await readThreads(there.node); id = there.thread.id; }
  }
  const title = file.threads.find((t) => t.id === id)?.title;
  // His own merge asks nothing of him.
  const refusal = x.left || x.by === 'human' ? null : leftUnsaidRefusal(file, id, threadIdNow(file, x.into), x.by, x.opts);
  return { from: { id, ...(title ? { title } : {}) }, ...(refusal ? { refusal } : {}) };
}

/** What a session that merges without saying what is left is told. Pure. */
export function leftOpenMissing(from: Pick<OrgThread, 'id' | 'title'>, intoId: string): ThreadError {
  return new ThreadError('bad_input', 400, `Not merged: say what is still open in ${from.id} ${JSON.stringify(from.title)}. After the merge its title leaves his list, so what you do not name is lost to him. `
    + `Send thread_update {"id":"${from.id}","merge_into":"${intoId}","left_open":"..."}: a line for each decision, question or owed reply still open and its context, or "none" when nothing is.`);
}

/** The words of the decision `t` waits on him for, as he reads them now, or '' when it waits on none. Pure. */
function decisionWords(t: OrgThread): string {
  if (t.state !== 'needs') return '';
  for (const h of [...t.messages].reverse()) {
    const ask = standingAsk(validReplies((h as { replies?: unknown }).replies), t);
    if (ask) return ask.text.trim();
  }
  const first = standingAsk(validReplies((t.opener as { replies?: unknown } | undefined)?.replies), t);
  return (first?.text ?? splitEarlier(descriptionOf(t) ?? '').head ?? '').trim();
}

export interface LeftFrom { id: string; title?: string }

/**
 * The write that puts `left` on the kept thread `t` as it stands after the merge, or null when nothing is left.
 * It takes nothing off the card: a result only the summary holds stays under what is left, in the same
 * box, and the note under it stays as it is (`note`), read or not. With `kept` (threads_requests) each
 * reply is kept by itself, so a summary he has read, or one an answer on the card says, may go; without it
 * the summary is all that holds the results. A card with a result he has not read stays in his sight. Pure.
 */
export function leftWrite(t: OrgThread, from: LeftFrom, left: string, kept = true): { patch: ThreadPatch; note: NoteMade; said?: SaidLine[] } | null {
  const words = left.trim();
  if (!words || nothingLeft(words)) return null;
  const where = `From ${from.title ? `${JSON.stringify(from.title)} (${from.id})` : from.id}`;
  const parts = summaryParts(t, kept);
  const own = kept && !summaryUnread(t) ? '' : parts.own;
  const noteNow: NoteMade = { text: parts.note, ...(noteSeen(t) || !summaryUnread(t) ? { seen: true } : {}) };
  // One box holds what a summary may (THREAD_ANSWER_MAX); a result that does not fit under what is left goes whole into the note, unread.
  const boxed = (top: string): { reply: string; note: NoteMade } => {
    const reply = own && !flat(top).includes(flat(own)) ? `${top}\n\n---\n\n${own}` : top;
    return reply.length <= THREAD_ANSWER_MAX ? { reply, note: noteNow } : { reply: top, note: { text: [own, parts.note].filter(Boolean).join('\n\n') } };
  };
  if (t.state === 'needs') {
    const asks = decisionWords(t);
    const text = [asks, `**Also open here:** ${words}`, where].filter(Boolean).join('\n\n');
    // The decision fills the box by itself: what is left goes under it, whole and unread, never cut off its end.
    if (text.length > THREAD_ANSWER_MAX) return { patch: { reply: asks }, note: { text: [words, where, own, parts.note].filter((x) => x && !flat(asks).includes(flat(x))).join('\n\n') } };
    const { reply, note } = boxed(text);
    return { patch: { reply }, note };
  }
  const unread = t.state === 'answered' && shownOnlyAnswered(t);
  const { reply, note } = boxed(`${words}\n\n${where}`);
  // Filed under his newest message that came with the merge: it is about that matter, never the answer to another question on the card.
  const req = t.messages.filter((m) => m.mergedFrom === from.id).map((m) => m.req).filter((n): n is number => typeof n === 'number').pop();
  return {
    patch: { ...(unread ? { state: 'answered' } : t.state === 'pending' ? { state: 'pending' } : { state: 'working' }), reply },
    note,
    said: [{ thread: t.id, kind: 'update', left: true, ...(req ? { reqs: [req] } : {}) }],
  };
}

/**
 * Write it on the kept thread, right after the merge, as part of it: that merge's Undo takes it off again
 * (thread-merged-record.ts withMergeNote). Returns the thread as it stands then, and when
 * the write was refused why: the merge is made, so the caller tells the session to write it itself.
 * `turn`: the session's turn that said it, linked to the kept thread as any reply of it is (turn-wrote.ts);
 * none when Walnut makes a join that waited (threads-store.ts sayLeft): that turn is long over.
 */
export async function noteLeft(x: { node: string; into: string; from: LeftFrom; left: string; by: ThreadWriter; source?: ThreadTextSource; turn?: TurnDoor | null }): Promise<{ thread?: OrgThread; unsaid?: string }> {
  try {
    const store = await import('./threads-store.js');
    const kept = (await store.readThreads(x.node)).threads.find((t) => t.id === x.into);
    const write = kept && leftWrite(kept, x.from, x.left, threadsRequestsNow());
    if (!write) return {};
    const at = new Date().toISOString();
    const thread = await writtenByTurn(x.turn, () => store.patchThread(x.node, x.into, write.patch, x.by, x.source, { noteMade: write.note, last: (read, made) => withMergeNote(read, made, x.from.id, x.into, at), ...(write.said ? { said: write.said } : {}) }));
    // The task that holds the kept thread has that work to do now: it hears what is left (thread-holder-told.ts).
    if (x.by.startsWith('task:') && x.by !== `task:${x.node}`) await (await import('./thread-holder-told.js')).tellHolder(x.node, x.by.slice('task:'.length), kept, thread);
    return { thread };
  } catch (err) {
    // The merge is made whatever this write does: a throw here would read as a merge that failed, and its retry would lose the words.
    const why = err instanceof Error ? err.message : String(err);
    log.task.warn('what a merge leaves open was not written', { taskId: x.node, from: x.from.id, into: x.into, error: why });
    return { unsaid: `${x.from.id} is merged into ${x.into}, but what is left open is not on it (${why}). Write it there yourself, or he does not see it: ${x.left.trim()}` };
  }
}
