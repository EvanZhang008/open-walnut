/**
 * A decision whose card leaves needs without his answer is asked again (2026-12-15, review of the
 * change where a needs card of the task's own session takes the task's question: thread-report-ask.ts
 * keepAskOnThread). Once a card takes it, the task's report asks nothing of its own. The card then
 * stops asking while the session is idle (an agent sets it pending or working, closes it, snoozes
 * it; Walnut moves it with its work): the session never sees it go, so its next status answer, the
 * only thing that asked it again, may never come, and the decision is asked by nothing. Of the two
 * evils, asked nowhere and asked twice, asked nowhere is the one a decision of his must never be.
 *
 * The rule: while a decision the task asked has no answer of his, it is asked in exactly one place
 * he sees. Every door that takes the question off the report (askNowOnThread: a card line, a node's
 * thread_create or thread_update, the status answer's own check after it is stored; askOnNeedsThread:
 * a status answer whose ask a card already carries) keeps the ask as it was on that same report
 * (`ask_taken`, ask-taken-report.ts takenOff). At every status derive that reads the task's Threads
 * (keepAskOnThread), a report holding one asks it again, word for word and under its decision id,
 * unless (takenAskHeld):
 *   - the report asks its own ask, or the task ended;
 *   - an open card of the task still carries the decision in needs (carriesTaken: by its id, or the
 *     same words exactly where a side has none; a card he snoozed carries it, one an agent snoozed does not), the card a
 *     merge kept included, or the card now points to another task's ask (askOwner);
 *   - the card was replaced by the task's own new card (`supersedes`, thread-supersede.ts: its question
 *     is marked with that card, thread-ended.ts askedNowOn) and that card asks him, or he closed it:
 *     the task said the new card asks what the old one did, so the old words never stand beside it;
 *   - the card went with its work to another node and waits on him there for it;
 *   - he closed the card himself or on his word (closedOnHisWord), or the task's own session did and said why (closedWithReason), or ended that question alone there (overOnCard);
 *   - he wrote since the report asked, in words that name no other decision (sessions/person-inputs.ts; his own message on a card of the task, or his input to its
 *     session: the fact by which the task's status reads the ask as answered, user-status.ts askStands;
 *     with other decisions asked beside it, only his word about this one, below).
 * Exactly the same carry rule decides the take, so a decision asked again is never taken back by the
 * card that let it go (no write loop), and a second derive writes nothing. The place goes back on his
 * request card by the usual place rule at the derive after.
 *
 * A newer report that replaces it carries `ask_taken` over while it asks nothing itself, keeping
 * when the ask was asked (ask-taken-report.ts withTakenCarried; 2026-12-15 review: the session's next
 * status answer said what it worked on, the field went, and a card that then left needs left the
 * decision asked nowhere), his own report too, and one made before a derive asked it again meanwhile.
 * One that asks that same decision itself drops it; one that asks another keeps it waiting.
 *
 * Several at once (2026-12-16 review: a report asking B dropped A, a take of B overwrote it, and his
 * answer to B counted for A): the report keeps each (ask-taken-report.ts takenAsksOf), judged one by
 * one. While the report says itself what it asks, all wait ('asks'); else the oldest nothing holds
 * off is asked again, one at a time. With more than one asked, his word counts per decision: on its
 * own cards (hisWordOn), and his input to the session only before the task asked another one
 * (inputAnswers). One his word or his close settled leaves the report at that derive, also while the report asks.
 * Guards: tests/core/org/ask-taken-exits-guard.test.ts (every way a card leaves needs, from the
 * source), tests/core/org/ask-taken-writers-guard.test.ts (every writer of a task's report);
 * e2e: tests/e2e/task-ask-card-leaves-needs.test.ts.
 */
import type { Task } from '../types.js';
import type { OrgThread } from './threads-model.js';
import { wasAnsweredThere } from './answered-there.js';
import { answerBeforeAskNow } from './answer-before-ask-switch.js';
import { endedUnanswered, wroteSinceNeeds } from './thread-return.js';
import { log } from '../../logging/index.js';
import { hisOwnMessage } from './thread-answer-facts.js';
import { reportQuestionIds, speaksTo, spokeTimes } from '../sessions/person-inputs.js';
import { rethrowFrozenWrite } from './frozen-read.js';
import { askedNowOn } from './thread-ended.js';
import { askTakenBack, closedOnHisWord, overOnCard } from './thread-report-ask.js';
import { saysWhatItAsks, takenAsksOf, takenWords, type AskTaken } from './ask-taken-report.js';
import { asideNotByHim, asksHim, asksOwn, decisionOn } from './card-decision.js';
import { isDecisionId } from '../ask-decision.js';
import { pressedQuestion } from './pressed-question.js';
import { holdsDecisionId, shownAskId, sameDecisionId } from './ask-id-words.js';
import { askedExactly } from './ask-alike.js';

export { takenWords };

/** Why the ask a card took is not asked again now (takenAskHeld). */
export type TakenHeld = 'none' | 'ended' | 'asks' | 'carried' | 'replaced' | 'moved' | 'his_close' | 'its_close' | 'his_word';

type TakenTask = Pick<Task, 'id' | 'phase' | 'status'> & Partial<Pick<Task, 'status_report' | 'result_report'>>;

/** The card of the same file that asks now what `card` asked (`supersedes`, thread-ended.ts askedNowOn), or undefined. Pure. */
export function replacedBy(card: OrgThread | undefined, threads: readonly OrgThread[]): OrgThread | undefined {
  const id = card && askedNowOn(card);
  return id ? threads.find((t) => t.id === id && t.id !== card.id) : undefined;
}

/** One of `threads`, whichever, asks him the taken question, and as what (card-decision.ts decisionOn: its own, or one it keeps beside it): by its decision id where both have one, the same words under another id being another decision; else in exactly its words with its choices. */
function carrierOf(threads: readonly OrgThread[], taken: AskTaken): ReturnType<typeof decisionOn> {
  const words = takenWords(taken);
  for (let rest = threads; ;) {
    const on = decisionOn(rest, words);
    if (!on || !holdsOther(on.as, taken.ask.ask_id) || stoodFor(on, taken.ask.ask_id)) return on;
    rest = rest.filter((t) => t !== on.card);
  }
}
/**
 * The card asked the taken question itself, and asks it again in the same words under the id it has now: one question with it (pressed-question.ts
 * standsFor). Taken for another, it went up once more beside the card, and his pick there left that one waiting.
 */
const stoodFor = (on: { card: OrgThread; as: OrgThread }, id: string | undefined): boolean => isDecisionId(id) && sameDecisionId(pressedQuestion(on.card, '', { ask: id })?.id, shownAskId(on.as));
const carriesTaken = (threads: readonly OrgThread[], taken: AskTaken): boolean => !!carrierOf(threads, taken);
/** The card holds a decision for certain, and it is not `id`. */
const holdsOther = (t: OrgThread, id: string | undefined): boolean => isDecisionId(id) && isDecisionId(shownAskId(t)) && !holdsDecisionId(t, id);

/**
 * The task's own session closed the card with a reason (`close_why`): its word that the question is over, as Walnut asks it to end one that
 * waits beside another (sessions/report-set.ts askKeptLine). Not a close of Walnut's or of another task, nor one with no reason: he would only see it gone.
 */
const closedWithReason = (t: OrgThread, taskId: string): boolean => t.closed?.by === `task:${taskId}` && !!t.closed.why?.trim();

/** The card points the decision at another task's ask, which asks it (thread-task-ask.ts). */
const pointsAway = (t: OrgThread | undefined): boolean => !!t && !t.closed && !t.movedTo && !!t.askOwner;

/**
 * Whether an ask a card took off the task's report stays off now, and why; null: it is asked again.
 * `taken`: one of the report's taken asks (ask-taken-report.ts takenAsksOf), else the newest.
 * `moved` names a card that went to another node: the caller looks there (movedCarries). His input
 * to the task's session is the caller's to read (heSpokeSince). Pure.
 */
export function takenAskHeld(task: TakenTask, threads: readonly OrgThread[], taken?: AskTaken): TakenHeld | null {
  const r = task.status_report;
  const all = takenAsksOf(r);
  taken ??= all[all.length - 1];
  if (!r || !taken) return 'none';
  if (task.phase === 'COMPLETE' || task.status === 'done') return 'ended';
  // His word since the ask was asked, whichever newer report carries it now (withTakenCarried).
  const since = Date.parse(taken.asked_at ?? r.at);
  // One ask at a time: while the report says itself what it asks (its own, or a pointer), every taken one waits. One he settled
  // meanwhile leaves it all the same: kept, five of them filled the report while a question of its own went unanswered (2026-12-30).
  const asks = asksOwn(r) || saysWhatItAsks(r);
  const card = threads.find((t) => t.id === taken.thread);
  const carrier = carrierOf(threads, taken);
  // He answered it there and the task has not written so yet: settled too. His answer to another question of that card settles none kept beside it.
  if (asks && carrier && carrier.as === carrier.card && endedUnanswered(carrier.card, true)) return 'his_word';
  if (carrier || pointsAway(card)) return asks ? 'asks' : 'carried';
  // Replaced by the task's own new card: that card asks him in its place (2026-12-15 review: the old
  // words came back beside the card the task said replaced them), or he closed it on his word.
  const by = replacedBy(card, threads);
  if (by && ((asksHim(by) && !asideNotByHim(by)) || closedOnHisWord(by))) return asks ? 'asks' : 'replaced';
  if (card && closedOnHisWord(card) && !card.movedTo) return 'his_close';
  // One put aside for a newer card of the task is asked there, not over: that card's own case above.
  if (card && !by && closedWithReason(card, task.id) && !card.movedTo) return 'its_close';
  if (taken.thread && overOnCard(threads, taken.ask.ask_id)) return 'its_close';
  // His reply on that card ended the decision (threads_answer_before_ask): nothing puts it back by itself, only the task asking anew.
  if (card && answerBeforeAskNow() && !asksHim(card) && wroteSinceNeeds(card)) return 'his_word';
  // His answer on another card, of this task or of one above or below it, ended it on the card that took it.
  if (threads.some((t) => wasAnsweredThere(t, taken.ask.ask_id, since))) return 'his_word';
  // The only decision its report asked since: any word of his on a card of the task, but for his answer to another card's question.
  const alone = !asks && all.length === 1 && !taken.next_at, mine = alone ? cardsOf(taken, threads, card) : undefined;
  if (mine ? threads.some((t) => t.messages.some((m) => hisOwnMessage(m) && Date.parse(m.at) >= since && (mine.has(t.id) || speaksTo(t, m, reportQuestionIds(taken.ask)))))
    : hisWordOn(taken, all, threads, card, since, asks ? r.ask_id : undefined)) return 'his_word';
  if (asks) return 'asks';
  return card?.movedTo ? 'moved' : null;
}

/**
 * With other decisions asked beside it, his word on this one (2026-12-16 review: his answer to B on
 * B's card counted for A): a message of his since it was asked that answers its id anywhere, or that
 * stands on one of its own cards (cardsOf) answering no other taken decision, nor the one the report asks now (`asksNow`). Pure.
 */
function hisWordOn(taken: AskTaken, all: readonly AskTaken[], threads: readonly OrgThread[], card: OrgThread | undefined, since: number, asksNow?: string): boolean {
  const id = isDecisionId(taken.ask.ask_id) ? taken.ask.ask_id.toLowerCase() : null;
  const others = new Set([...all.map((e) => e.ask.ask_id), asksNow].filter(isDecisionId).map((x) => x.toLowerCase()).filter((x) => x !== id));
  const mine = cardsOf(taken, threads, card);
  return threads.some((t) => t.messages.some((m) => {
    if (!hisOwnMessage(m) || !(Date.parse(m.at) >= since)) return false;
    const answers = m.answers?.ask_id?.toLowerCase();
    if (answers && answers === id) return true;
    return mine.has(t.id) && !(answers && others.has(answers));
  }));
}

/**
 * The cards of a taken decision: the one that took it, the one it was merged into, the one that
 * replaced it, any that holds its id (holdsDecisionId), and the one card that asked it since then in
 * exactly its words with its choices (askedExactly) under no other decision's id: the card carriesTaken says asks it while it does.
 * Of two such cards nothing says which one asks it, and one that asked before the take stood beside the
 * card that took it, as another decision: his word there settles nothing here, nor on words only alike. Pure.
 */
function cardsOf(taken: AskTaken, threads: readonly OrgThread[], card: OrgThread | undefined): Set<string> {
  const out = new Set<string>([taken.thread]);
  if (card?.mergedInto && !card.mergedInto.task) out.add(card.mergedInto.id);
  const by = replacedBy(card, threads);
  if (by) out.add(by.id);
  for (const t of threads) if (holdsDecisionId(t, taken.ask.ask_id)) out.add(t.id);
  const again = threads.filter((t) => !out.has(t.id) && (t.needsAt ?? '') > taken.at && askedExactly(t, takenWords(taken)) && !holdsOther(t, taken.ask.ask_id));
  if (again.length === 1) out.add(again[0]!.id);
  return out;
}

/** The card that went to another node with its work waits on him there for the decision. */
async function movedCarries(card: OrgThread, taken: AskTaken): Promise<boolean> {
  const to = card.movedTo;
  if (!to?.task) return false;
  const { readThreads } = await import('./threads-store.js');
  const there = (await readThreads(to.task)).threads.filter((t) => t.id === (to.merged ?? card.id) && !t.movedTo);
  return carriesTaken(there, taken) || there.some(pointsAway);
}

/**
 * His input to the task's session answers a taken decision when it came at or after it was asked and
 * before the task asked another one (`next_at`): what he typed after that answers the newer one.
 * (user-status.ts askStands reads the same fact.) Pure.
 */
export function inputAnswers(taken: Pick<AskTaken, 'asked_at' | 'next_at'>, inputAt: string | undefined | null, reportAt: string): boolean {
  if (!inputAt) return false;
  const at = Date.parse(inputAt);
  const until = taken.next_at ? Date.parse(taken.next_at) : NaN;
  return at >= Date.parse(taken.asked_at ?? reportAt) && !(at >= until);
}

/** He wrote to the task's session in the window that answers `taken` (inputAnswers), in words that name no other decision (sessions/person-inputs.ts). */
async function heSpokeSince(taskId: string, taken: AskTaken, reportAt: string, threads: readonly OrgThread[]): Promise<boolean> {
  const { getSessionsForTask } = await import('../session-tracker.js');
  return spokeTimes(await getSessionsForTask(taskId), threads, reportQuestionIds(taken.ask)).some((at) => inputAnswers(taken, at, reportAt));
}

/** His word on `taken` names it (on one of its cards, by its id, in its box): what a refused close left him ends by no other (sessions/hold-items.ts). */
async function heNamedIt(taskId: string, taken: AskTaken, all: readonly AskTaken[], threads: readonly OrgThread[], reportAt: string): Promise<boolean> {
  const card = threads.find((t) => t.id === taken.thread), since = Date.parse(taken.asked_at ?? reportAt);
  if ((card && wroteSinceNeeds(card)) || threads.some((t) => wasAnsweredThere(t, taken.ask.ask_id, since)) || hisWordOn(taken, all, threads, card, since)) return true;
  const { getSessionsForTask } = await import('../session-tracker.js');
  // Named by its id, it is this one's whatever was asked since.
  return spokeTimes(await getSessionsForTask(taskId), threads, reportQuestionIds(taken.ask), true).some((at) => inputAnswers({ asked_at: taken.asked_at }, at, reportAt));
}

/** He ended `taken`, which waits on no card beside the report's own: in words that name it, or, where no close left it to him, by any line in the chat since it was asked, whatever was asked after it. */
async function heEndedLoose(task: TakenTask, taken: AskTaken, all: readonly AskTaken[], threads: readonly OrgThread[], reportAt: string): Promise<boolean> {
  if (await heNamedIt(task.id, taken, all, threads, reportAt)) return true;
  const [{ leftQuestion }, { getSessionsForTask }] = await Promise.all([import('../sessions/hold-box.js'), import('../session-tracker.js')]);
  if (leftQuestion(task, { ...taken.ask, state: 'needs' })) return false;
  return spokeTimes(await getSessionsForTask(task.id), threads, reportQuestionIds(taken.ask)).some((at) => inputAnswers({ asked_at: taken.asked_at }, at, reportAt));
}

/**
 * The asks cards took off the task's report, judged one by one, oldest first (takenAskHeld): the
 * oldest nothing holds off is asked again, one at a time (the report then asks it, so the others wait
 * on it: 'asks'), and the ones his word or his close settled leave the chain in the same write,
 * through thread-report-ask.ts askTakenBack (the one writer of the report on this side). Never
 * throws; true when the report changed.
 */
export async function askAgainIfCardLeft(task: TakenTask, threads?: readonly OrgThread[]): Promise<boolean> {
  const was = task.status_report;
  const all = takenAsksOf(was);
  if (!was || !all.length) return false;
  try {
    const list = threads ?? (await (await import('./threads-store.js')).readThreads(task.id)).threads;
    let back: AskTaken | null = null;
    const settled: AskTaken[] = [], unnamed: AskTaken[] = [];
    for (const taken of all) {
      let held = takenAskHeld(task, list, taken);
      if (held === 'none' || held === 'ended') return false;
      // On no card (ask-beside-ask.ts), it ends as the report's own question does: a line of his in the chat speaks to every one the report asks.
      if (held === 'asks') { if (!taken.thread && await heEndedLoose(task, taken, all, list, was.at)) settled.push(taken); continue; }
      if (held === 'moved') held = (await movedCarries(list.find((t) => t.id === taken.thread)!, taken)) ? 'carried' : null;
      if (held === null && (await heSpokeSince(task.id, taken, was.at, list) || await heNamedIt(task.id, taken, all, list, was.at))) held = 'his_word';
      if (held === 'his_word' || held === 'his_close' || held === 'its_close') settled.push(taken);
      else if (held === null) back ??= taken;
      // A line of his that names nothing takes it off the report, not off what a close left him: that asks it from now on.
      if (held === 'his_word' && !(await heNamedIt(task.id, taken, all, list, was.at))) unnamed.push(taken);
    }
    if (!back && !settled.length) return false;
    const changed = await askTakenBack(task.id, was, back, settled, unnamed);
    if (changed && back) log.task.info('task ask: the card that took its question stopped asking without his answer, asked again on the task', { taskId: task.id, threadId: back.thread, decision: back.ask.ask_id, stillTaken: all.length - settled.length - 1 });
    if (changed && settled.length) log.task.info('task ask: taken questions his word or his close answered leave the report', { taskId: task.id, threads: settled.map((t) => t.thread) });
    return changed;
  } catch (err) {
    rethrowFrozenWrite(err);
    return false;
  }
}
