/**
 * What a merge leaves open, written on the thread that stays: merging an unfinished thread must not
 * hide from the user that its matter is still open.
 *
 * A merge moves the user's messages and the answers, and a decision only while its thread still waits on it.
 * Whatever else is open (a decision the user wrote on but did not make, a question with no answer, a reply
 * owed to someone, work going on) is known only to the session that merges, and the merged title
 * leaves the user's list. So the session says it with the call (thread_update `left_open`, required),
 * and Walnut writes it as one message of that session on the kept thread, in the place of the one the merge
 * wrote (merge-message.ts; refused, that one stays): what is left first, then where it came from, with the old thread's id. No code reads what the session wrote but for "none".
 *
 * Where it goes on the kept card (leftWrite):
 *  - a card that waits on his decision: one more message under it, as any reply with no state there
 *    (thread-covered.ts takeSummary); the decision's words, question and buttons stay as they are;
 *  - any other card: news while the work goes on, the card in working (a card that others have stays
 *    with them). Not answered: Walnut closes an answered card once he read it (thread-settle.ts),
 *    and what is left would be gone again (but a card with a result he has not read, and no unread
 *    reply to keep it in his sight, stays answered: working would take that result away);
 *  - "none": the merge's own message, handled from the start (merge-message.ts), as every merge with nothing left to say has.
 */
import { log } from '../../logging/index.js';
import { mergedFromLine, withoutMergeSaid, type MergeOf } from './merge-message.js';
import { mergeWrote } from './merge-wrote.js';
import { shownOnlyAnswered } from './thread-view.js';
import { mergedAway, withMergeNote } from './thread-merged-record.js';
import { keptInstead } from './thread-merge-way.js';
import { validReplies } from './thread-requests.js';
import { mergeThreads, movedAway, ThreadError, threadIdNow, type MergeOptions, type OrgThread, type ThreadPatch, type ThreadsFile, type ThreadWriter } from './threads-model.js';
import { writtenByTurn, type TurnDoor } from './turn-wrote.js';
import type { SaidLine } from './reply-said.js';
import type { ThreadTextSource } from './thread-message-types.js';
import { cardSays } from './thread-said.js';

/** `left_open` says nothing is left: "none" and no more, so words beside it are never dropped. Pure. */
export const nothingLeft = (left: string): boolean => /^\W*none\W*$/i.test(left);
/** What the caller sent as `left_open`, or undefined for nothing said (the "..." of the call Walnut names, sent as it is). Pure. */
export const leftSaid = (v: string | undefined): string | undefined => (v && /[\p{L}\p{N}]/u.test(v) ? v.trim() : undefined);

/**
 * A merge of `t` must say what it leaves open: the node wrote on it, or it holds no message of his.
 * One the node never answered moves whole, his words unanswered on the kept thread as he wrote them. Pure.
 */
export function needsLeft(t: OrgThread): boolean {
  const replied = (h: unknown) => validReplies((h as { replies?: unknown } | undefined)?.replies).some((r) => !mergeWrote(r));
  return !!cardSays(t)?.text.trim() || !t.messages.length || replied(t.opener) || t.messages.some(replied);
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
      return null;
    }
  }
  return leftOpenMissing(from, into);
}

/** A merge as it is made: the thread that goes, the one it goes under, and `stays` when they are the other way round than asked. */
export interface MergeSides { from: MergeOf; into: string; /** What the thread asked to go holds, so it stays. */ stays?: string; refusal?: ThreadError; /** The id of the task's question the one that goes holds the place of (OrgThread.reportAsk). */ place?: string }

/**
 * Before a merge by `by`: which of the two goes (thread-merge-way.ts keptInstead), its title, and the refusal of one that says
 * nothing of what it leaves open. Each is read where it lives (a card on a task below too).
 */
export async function beforeMerge(x: { writer: string; id: string; into: string; by: ThreadWriter; left?: string | undefined; opts: MergeOptions }): Promise<MergeSides> {
  const { readThreads } = await import('./threads-store.js');
  const own = await readThreads(x.writer);
  // Not a live thread of the writer's (none, moved, or only the record a merge left): the one that id names where it lives, as mergeElsewhere merges it.
  const placeOf = async (id: string): Promise<{ file: ThreadsFile; id: string; t?: OrgThread }> => {
    const live = (f: ThreadsFile, n: string) => f.threads.find((t) => t.id === n && !movedAway(t) && !mergedAway(t));
    if (live(own, id)) return { file: own, id, t: live(own, id)! };
    const there = (await (await import('./thread-elsewhere.js')).holdersOf(x.writer, [id])).get(id);
    const file = there ? await readThreads(there.node) : own, at = there?.thread.id ?? id, t = file.threads.find((c) => c.id === at);
    return { file, id: at, ...(t ? { t } : {}) };
  };
  const asked = await placeOf(x.id), other = await placeOf(threadIdNow(asked.file, x.into));
  const stays = asked.t && other.t && !asked.t.closed && !other.t.closed && asked.id !== other.id ? keptInstead(asked.t, other.t, !!x.opts.sameDecision) : undefined;
  const [goes, into] = stays ? [other, asked.id] : [asked, x.into];
  const from = { id: goes.id, ...(goes.t?.title ? { title: goes.t.title } : {}) };
  // His own merge asks nothing of him.
  const refusal = x.left || x.by === 'human' ? null : leftUnsaidRefusal(goes.file, goes.id, threadIdNow(goes.file, into), x.by, x.opts);
  return { from, into, ...(stays ? { stays } : {}), ...(refusal ? { refusal } : {}), ...(goes.t?.reportAsk ? { place: goes.t.reportAsk.id } : {}) };
}

/** What the session is told of a merge made the other way round than it asked: which stays and why, and that `left_open` was about the one that stays. Pure. */
export const otherWayWords = (s: MergeSides, left: string | undefined): string =>
  `${s.into} holds ${s.stays}, so it stays and ${s.from.id} went under it.${left && !nothingLeft(left) ? ` left_open was not written: ${s.into} keeps what it holds.` : ''} What ${s.from.id} leaves open and its messages do not say, write on ${s.into}.`;

/** What a session that merges without saying what is left is told. Pure. */
export function leftOpenMissing(from: Pick<OrgThread, 'id' | 'title'>, intoId: string): ThreadError {
  return new ThreadError('bad_input', 400, `Not merged: say what is still open in ${from.id} ${JSON.stringify(from.title)}. After the merge its title leaves his list, so what you do not name is lost to him. `
    + `Send thread_update {"id":"${from.id}","merge_into":"${intoId}","left_open":"..."}: a line for each decision, question or owed reply still open and its context, or "none" when nothing is.`);
}

/**
 * The write that puts `left` on the kept thread `t` as it stands after the merge, or null when nothing is left.
 * It takes nothing off the card and copies nothing: the result it stands over is a message of its own there
 * (thread-requests-replies.ts replacedWords). A card with a result he has not read stays in his sight. Pure.
 */
export function leftWrite(t: OrgThread, from: MergeOf, left: string): { patch: ThreadPatch; said?: SaidLine[] } | null {
  const words = left.trim();
  if (!words || nothingLeft(words)) return null;
  const where = mergedFromLine(from);
  // The session's note of what is open, never an answer: whatever of his waits goes on waiting, whichever card stays (`owed`).
  const said = (req?: number): SaidLine[] => [{ thread: t.id, kind: 'update', left: true, owed: true, ...(req ? { reqs: [req] } : {}) }];
  // No state: one more message, never the decision's own words written again.
  if (t.state === 'needs') return { patch: { reply: `${words}\n\n${where}` }, said: said() };
  const unread = t.state === 'answered' && shownOnlyAnswered(t);
  // Filed under his newest message that came with the merge: it is about that matter, never the answer to another question on the card.
  const req = t.messages.filter((m) => m.mergedFrom === from.id).map((m) => m.req).filter((n): n is number => typeof n === 'number').pop();
  return {
    patch: { ...(unread ? { state: 'answered' } : t.state === 'pending' ? { state: 'pending' } : { state: 'working' }), reply: `${words}\n\n${where}` },
    said: said(req),
  };
}

/**
 * Write it on the kept thread, right after the merge and instead of the message the merge wrote itself, as part of it: that merge's Undo takes it off again
 * (thread-merged-record.ts withMergeNote). Returns the thread as it stands then, and when
 * the write was refused why: the merge is made, so the caller tells the session to write it itself.
 * `turn`: the session's turn that said it, linked to the kept thread as any reply of it is (turn-wrote.ts);
 * none when Walnut makes a join that waited (threads-store.ts sayLeft): that turn is long over.
 */
export async function noteLeft(x: { node: string; into: string; from: MergeOf; left: string; by: ThreadWriter; source?: ThreadTextSource; turn?: TurnDoor | null }): Promise<{ thread?: OrgThread; unsaid?: string }> {
  try {
    const store = await import('./threads-store.js');
    const kept = (await store.readThreads(x.node)).threads.find((t) => t.id === x.into);
    const write = kept && leftWrite(kept, x.from, x.left);
    if (!write) return {};
    const at = new Date().toISOString();
    const withoutOwn = (f: ThreadsFile): ThreadsFile => ({ ...f, threads: f.threads.map((t) => (t.id === x.into ? withoutMergeSaid(t, x.from.id) : t)) });
    const thread = await writtenByTurn(x.turn, () => store.patchThread(x.node, x.into, write.patch, x.by, x.source, { last: (read, made) => withMergeNote(withoutOwn(read), withoutOwn(made), x.from.id, x.into, at), ...(write.said ? { said: write.said } : {}) }));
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
