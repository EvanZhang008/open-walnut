/**
 * A task that left its decision to a card goes on waiting on that question where it is asked now: on the task the card was moved to
 * (a merge into a card there moves it first), on its own card when the card came to it, or at the task whose ask the card names
 * (`ask_owner`). Its pointer goes there with it. Left on the old place it held nothing, so the task's own ask came back beside the
 * question, he read one decision twice, and his pick there told the task nothing (2027-01-01).
 *
 * Followed only while that question still waits on him, and only to a place the task may point at (decision-owner.ts
 * resolveDecisionOwner: of its area). Else the pointer stays, and the task is told how the card ended (card-end.ts).
 * A merge on one task and a split are read from the cards themselves (card-pointer.ts pointerNow).
 */
import { log } from '../../logging/index.js';
import { stampSaidDecision } from '../ask-decision.js';
import { ownerChain, pointedLettersOf, resolveDecisionOwner } from '../decision-owner.js';
import { decisionsAsked } from '../org/ask-alike.js';
import { takenAsksOf, type AskTaken } from '../org/ask-chain.js';
import { stillTaken, takenAskedBack, takenOff, underCardsId, withoutOwnAsk } from '../org/ask-taken-report.js';
import { holdsDecisionId } from '../org/ask-id-words.js';
import { askNotHisNow } from '../org/thread-report-ask.js';
import { asksOwn } from '../org/card-decision.js';
import { askDigest, cardPointed, pointsAtCard, type DecisionPointer } from '../org/card-pointer.js';
import { holderThreadsOf } from '../org/thread-held-decision.js';
import type { OrgThread } from '../org/threads-model.js';
import { exactWords } from '../same-ask.js';
import { tasksByIdOf } from '../tasks-by-id.js';
import type { Task } from '../types.js';
import { threadsReader, type ThreadsOf } from './card-end.js';
import { readPointedLetters } from './letter-pointer.js';
import { changeReportAsk, movePointer } from './report-set.js';
import { followedPlace } from './standing-follow.js';

/** A question `task` left to a card: its report's pointer, or the one it had when that card came to the task itself (`own`, org/ask-chain.ts AskTaken.left). */
interface Left { ref: DecisionPointer; own?: AskTaken }

/** The one `task` waits on with no word of his told, or undefined. */
function leftToCard(task: Task): Left | undefined {
  const r = task.status_report;
  if (!r || task.phase === 'COMPLETE' || task.status === 'done') return undefined;
  const ref = r.state === 'needs' ? r.decision_owner : undefined;
  if (ref) return ref.thread && !ref.told_at && !ref.apart ? { ref } : undefined;
  // One question at a time: while its report asks another one, this one waits for its turn there (org/ask-taken.ts).
  const own = asksOwn(r) ? undefined : takenAsksOf(r).find((e) => e.left);
  return own && { ref: { ...own.left!, taskId: task.id, thread: own.thread }, own };
}

/** Where the card of `ref` is, when that is another place than the pointer names: the card there, or the ask of a task that it names. */
async function placeNow(ref: DecisionPointer, threadsOf: ThreadsOf): Promise<{ card: OrgThread; at: DecisionPointer } | undefined> {
  const { mark, threads } = await followedPlace({ ask: '', with: '', at: '', node: ref.taskId, threadId: ref.thread! }, threadsOf);
  const card = threads?.find((t) => t.id === mark.threadId), to = card?.askOwner;
  if (!card || card.closed) return undefined;
  if (to) return { card, at: { taskId: to.task, ...(to.decision ? { decisionId: to.decision } : {}), askKey: exactWords(to.ask), at: to.at } };
  return mark.node === ref.taskId ? undefined : { card, at: { ...ref, taskId: mark.node!, thread: card.id } };
}

/** The question came to a card of the task itself: that card asks it, and the report keeps its own words to ask again if the card stops with no answer of his (org/ask-taken.ts). */
async function onItsOwnCard(task: Task, ref: DecisionPointer, at: DecisionPointer, card: OrgThread): Promise<boolean> {
  const asks = cardPointed(task, [card], at);
  const as = asks && !asks.answered ? decisionsAsked(card).find((d) => !asks.decision || holdsDecisionId(d, asks.decision.id)) : undefined;
  // Its fold is under this very card's question; one a task above answered in his place is not his to answer there.
  if (!as || askNotHisNow({ ...task, user_status: undefined }, task.status_report)) return false;
  return changeReportAsk(task.id, (r) => {
    if (JSON.stringify(r.decision_owner) !== JSON.stringify(ref)) return null;
    const { same_as: _named, decision_owner: _left, ...own } = r, asked = underCardsId(own, as);
    return takenOff(stampSaidDecision(withoutOwnAsk(asked), asked), asked, card.id, new Date().toISOString(), ref);
  });
}

/** `task`'s pointer goes where its card's question waits now. True when it was written. */
async function pointerFollows(task: Task, { ref, own }: Left, all: readonly Task[], threadsOf: ThreadsOf): Promise<boolean> {
  const there = await placeNow(ref, threadsOf);
  if (!there) return false;
  let to = there.at;
  if (to.taskId === task.id) {
    // A card that names the task's own ask (ask_owner) is no place to wait on: that ask is his to answer already.
    if (own || !to.thread || !await onItsOwnCard(task, ref, to, there.card)) return false;
  } else {
    const chain = ownerChain(to.taskId, tasksByIdOf(all));
    const [held, letters] = await Promise.all([holderThreadsOf(chain, undefined, new Set(chain.map((t) => t.id))), readPointedLetters(pointedLettersOf(chain))]);
    const asks = resolveDecisionOwner(task, to.taskId, all, to, (id) => held.get(id), undefined, letters);
    if (!asks || asks.answered) return false;
    // Of another team from now on: no word of its question is kept (card-pointer.ts pointerTo).
    if (asks.elsewhere && !to.askKey.startsWith('#')) to = { ...to, askKey: askDigest(to.askKey) };
    if (!await (own ? changeReportAsk(task.id, (r) => (asksOwn(r) || !stillTaken(r, own) ? null : { ...takenAskedBack(r, own, [], new Date().toISOString()), same_as: to.taskId, decision_owner: to })) : movePointer(task.id, ref, to))) return false;
  }
  log.task.info('decision pointer: followed its question', { taskId: task.id, from: ref.taskId, threadId: ref.thread, to: to.taskId, ...(to.thread ? { card: to.thread } : {}) });
  return true;
}

/** The card `threadId` left `node`, or asks him nothing itself any more: each task that waits on it there goes where the question is, before anyone hears of the change. Never throws. */
export async function pointersFollow(node: string, threadId: string): Promise<void> {
  try {
    const [{ taskStoreSnapshot }, { readThreads }] = await Promise.all([import('../task-manager.js'), import('../org/threads-store.js')]);
    const all = await taskStoreSnapshot(), waiting = all.flatMap((task) => { const left = leftToCard(task); return left?.ref.taskId === node ? [{ task, left }] : []; });
    if (!waiting.length) return;
    const threadsOf = threadsReader(readThreads), rows = (await threadsOf(node)) ?? [];
    for (const { task, left } of waiting) if (pointsAtCard(left.ref, node, threadId, rows)) await pointerFollows(task, left, all, threadsOf);
  } catch (err) {
    log.task.warn('decision pointer: not followed', { taskId: node, threadId, error: err instanceof Error ? err.message : String(err) });
  }
}
