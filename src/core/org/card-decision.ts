/**
 * Which decision a card of the task carries, and whether the task's own ask is that decision
 * (with Threads on). Split from thread-report-ask.ts, which places the
 * task's ask on a thread and writes the joins; the rules it and the card line's write
 * (reply-card-decision.ts applyNeedsCard) read are here.
 *
 * One decision is shown once, whichever way the session put it up (2026-11-25, the user's strongest
 * complaint in the Threads work: one decision as two cards). A session puts a decision on a thread
 * itself with a card line (reply-card.ts), and that thread stores needs. Its status answer then named
 * the same decision as the task's ask, and the place rule, which never puts an ask on a thread that
 * already waits on him, put it on another open thread: one decision on two cards and on the task's
 * own item. The rule: a decision an open thread of the task stores in needs is that thread's
 * (needsThreadOf). The task's ask that is the same decision is no ask of its own, in either order
 * (thread-report-ask.ts askOnNeedsThread, askNowOnThread, placeAsk). The task still reads Needs you,
 * through the thread (user-status.ts taskThreadNeeds).
 *
 * Which decision a thread carries is stored on it, as the report's decision id (OrgThread.askId,
 * review 2026-11-25): a card line's write names the task's own decision when the line names it, or asks it
 * word for word and no other card had it (hadByAnother), else a new one (cardDecision). A report and a thread of the task are one decision only by an id the thread
 * holds for certain (ask-id-words.ts holdsDecisionId, the rule a merge keys by), or the same question
 * with the same choices word for word (ask-alike.ts sameDecisionExactly): an id an older build gave because
 * the words look like the report's is marked and agrees with nothing, and words alone never make two
 * decisions one (2026-12-15: "Which day should the apple trees be pruned?" asked by the task and
 * "Which day should the hedge be trimmed?" by a card line, both Monday or Tuesday, read as one and
 * Needs you counted one). A session that asks again a decision a card holds names the card's id (the
 * status question lists it, askedOnThreads), and the two are one. A miss shows a decision twice; a guess hid one. A teammate's fold reads the certain
 * id (thread-held-decision.ts, through threadDecisionsOf). Pure.
 */
import { keptById } from './undecided.js';
import { threadsOnNow } from './keeps-threads.js';
import type { StatusReport } from '../user-status.js';
import type { Task } from '../types.js';
import type { OrgThread, ThreadsFile } from './threads-model.js';
import { ASK_MEMORY_MS, isDecisionId, memoryOf, mintAskId, type AskMemory, type DecisionWords } from '../ask-decision.js';
import { asksHim, askedExactly, asksItsOwnAgain, decisionsAsked, declaresTaskDecision, inNeeds, lineExactly, offersMore, sameDecisionExactly, threadWords, type DecisionLine } from './ask-alike.js';
import { placesAskOnThread } from '../sessions/status-threads.js';
import { askThreadsServed } from './ask-threads.js';
import { askMarkId } from './ask-thread-mark.js';
import { snoozedNow } from './thread-view.js';
import { threadAskText } from './thread-task-ask.js';
import { decisionNamedIn, hisOwnMessage } from './thread-answer-facts.js';
import { validReplies } from './thread-requests.js';
import { endedUnanswered } from './thread-return.js';
import type { ThreadDecision } from './thread-held-decision.js';
import { askIdHow, holdsDecisionId, replyAsksDecision, shownAskId, type AskIdHow } from './ask-id-words.js';

export { asksHim, inNeeds } from './ask-alike.js';

/** A report's ask as the threads compare it: its decision id, its words, its choices. */
export const reportWords = (r: StatusReport, id: string | undefined): DecisionWords => ({ id, ask: r.ask, ...(r.ask_options?.length ? { options: r.ask_options.map((o) => o.label) } : {}), ...(r.ask_distinct ? { distinct: true } : {}) });

/** The task's own session wrote what thread `t` asks (its summary's writer, else its last writer). Pure. */
export const putUpByTask = (t: Pick<OrgThread, 'reply_by' | 'by'>, taskId: string): boolean => (t.reply_by ?? t.by) === `task:${taskId}`;

/**
 * Put aside by someone other than him (an agent's or Walnut's snooze): out of his sight until it
 * ends, so it carries no decision meanwhile. His own snooze keeps it: he put that decision aside. Pure.
 */
export const asideNotByHim = (t: OrgThread, now: number = Date.now()): boolean => !!t.snoozed && t.snoozed.by !== 'human' && snoozedNow(t, now);

/**
 * The open thread that already carries this decision waiting on him, in needs or left open by a plain
 * reply (ask-alike.ts decisionsAsked), or null (always null with Threads off): the one holding its id for certain (holdsDecisionId), or asking the same question with the
 * same choices word for word (ask-alike.ts sameDecisionExactly), never one whose words merely look
 * alike. Never one an agent put aside (asideNotByHim): a decision on a card out of his sight is
 * asked nowhere (2026-12-15 review). Pure.
 */
export const needsThreadOf = (threads: readonly OrgThread[], ask: DecisionWords | null | undefined): OrgThread | null => decisionOn(threads, ask)?.card ?? null;

/** needsThreadOf, and the card as it asks that very decision (`as`; the card itself for its own in needs). Pure. */
export function decisionOn(threads: readonly OrgThread[], ask: DecisionWords | null | undefined): { card: OrgThread; as: OrgThread } | null {
  if (!threadsOnNow() || !ask?.ask?.trim()) return null;
  const now = Date.now(), asked = threads.filter((t) => asksHim(t) && !asideNotByHim(t, now)).flatMap((card) => decisionsAsked(card).map((as) => ({ card, as })));
  // One left open and asked again with a choice it does not offer is not that one: he would never see the new choice.
  const own = asked.find(({ card, as }) => holdsDecisionId(as, ask.id) && (as === card || !offersMore(ask, threadWords(as)))) ?? asked.find(({ as }) => sameDecisionExactly(threadWords(as), ask));
  if (own) return own;
  const card = threads
    // His reply there ended this decision and has no answer yet: the task's own question never puts it back first, by its id or in the very same words with the same choices (askedExactly). A question that only reads like it is another one, and he sees it.
    .find((t) => endedUnanswered(t, true) && (holdsDecisionId(t, ask.id) || (!ask.distinct && askedExactly(t, ask))));
  return card ? { card, as: card } : null;
}

/**
 * `t` asks him the decision `id`, or did once: it holds that id, asked under it in a message, or has words of his that answered it.
 * A card that shows the report's question for it (its place, or the card Walnut opened for it) keeps that question as a message too:
 * this alone is the report asking, not the card.
 */
function hadDecision(t: OrgThread, id: string): boolean {
  const its = (other: string | undefined): boolean => other?.toLowerCase() === id.toLowerCase();
  if ([t, ...decisionsAsked(t)].some((as) => holdsDecisionId(as, id))) return true;
  if (t.messages.some((m) => its(decisionNamedIn(m)) || (!!m.took && holdsDecisionId(m.took, id)))) return true;
  return !its(t.reportAsk?.id) && !its(askMarkId(t)) && [t.opener, ...t.messages].some((h) => validReplies(h?.replies).some((r) => replyAsksDecision(r, id)));
}

/**
 * A card of `threads` other than `than` has the decision `id`, or had it once: waiting, answered, closed or moved away. Walnut
 * then never gives that id to `than` because its words are equal (2026-12-27: a report's "Go ahead?" was asked on the shed's card
 * and on the hedge's, both got its id, and his Yes to the shed ended the hedge). Asked by every place that gives an id by
 * equal words: cardDecision, thread-report-ask.ts (askNowOnThread, askOnNeedsThread), ask-on-reply.ts. A card that only shows the
 * report's question, unanswered, has none: the question goes from it to the card that asks it. Pure.
 */
export const hadByAnother = (threads: readonly OrgThread[], id: string, than?: string): boolean => threads.some((t) => t.id !== than && hadDecision(t, id));

/**
 * The decision id a card line's needs write gives its thread (reply-card-decision.ts applyNeedsCard) and
 * how it was given (ask-id-words.ts): the task's id for certain when the line names
 * it (decision="ask-...", ask-alike.ts declaresTaskDecision), or asks it word for word (sameDecisionExactly)
 * and no other card of the task had it (hadByAnother; `others`: the task's cards but this one), so one question of
 * its report and one card are one decision, never two cards; the card's own id, as it was given, when it asks its own
 * decision again; or minted. Words only alike give nothing: that line is a decision of its own. decision="same" alone is
 * thread-return.ts's (this card's own decision again) and gives nothing here. Pure but for the new id.
 */
export function cardDecision(
  before: OrgThread | undefined, card: DecisionLine, report: StatusReport | null | undefined, others: readonly OrgThread[], nowMs = Date.now(),
): { id: string; how: AskIdHow } {
  const own = openTaskAsk(report);
  const last = !own && report?.last_ask && nowMs - Date.parse(report.last_ask.at) <= ASK_MEMORY_MS ? report.last_ask : null;
  const mem = own ?? last;
  if (own && declaresTaskDecision(card, own)) return { id: own.id, how: 'certain' };
  if (mem && isDecisionId(mem.id) && lineExactly(mem, card) && !hadByAnother(others, mem.id)) return { id: mem.id, how: 'certain' };
  // A question left open beside the card's own, named by its id.
  if (before && keptById(before, card.decisionId)) return { id: card.decisionId!, how: 'certain' };
  if (before && isDecisionId(before.askId) && asksItsOwnAgain(before, card)) return { id: before.askId, how: askIdHow(before) };
  return { id: mintAskId(), how: 'certain' };
}

/** The decision the task's report asks him of its own now, as its memory (ask-decision.ts memoryOf); null for none. Pure. */
export function openTaskAsk(report: StatusReport | null | undefined): AskMemory | null {
  return asksOwn(report) ? memoryOf(report) : null;
}

/**
 * The decisions the task's threads carry (thread-held-decision.ts): each one an open thread of its own
 * waits on him for (decisionsAsked), and each other thread that stores a decision id (his answer there is read by it). Pure.
 */
export function threadDecisionsOf(task: Pick<Task, 'org_role' | 'threads_on'> | null | undefined, threads: readonly OrgThread[]): ThreadDecision[] {
  if (!placesAskOnThread(task)) return [];
  const out: ThreadDecision[] = [];
  // A task that keeps no Threads of its own reads only the threads Walnut opened for its questions (ask-threads.ts).
  for (const t of askThreadsServed(task, threads)) {
    if (t.movedTo) continue;
    const open = asksHim(t);
    // Only an id it holds on screen: one given by likeness of words names no decision (ask-id-words.ts
    // shownAskId; a mark of the older form still holds, as the folds of that time relied on it).
    const said = (open ? decisionsAsked(t) : [t]).flatMap((as) => {
      const own = shownAskId(as), id = isDecisionId(own) ? own : undefined, ask = threadAskText(as)?.trim() ?? '';
      return (open ? ask : id) ? [{ ask, ...(id ? { id } : {}) }] : [];
    });
    if (!said.length) continue;
    let heAt: string | undefined;
    // His own words only: never an agent's reply on his behalf, nor one that never went.
    for (const m of t.messages) {
      if (!hisOwnMessage(m)) continue;
      if (!heAt || m.at > heAt) heAt = m.at;
    }
    for (const d of said) out.push({ thread: t.id, ...d, open, ...(heAt ? { heAt } : {}) });
  }
  return out;
}

/**
 * The decisions the task's own threads carry in needs now, their words and their decision ids, for
 * the status question (sessions/status-thread-asked.ts decisionsUpPart): none with the experiment
 * off, or for Main and the leads, whose asks never place. Pure.
 */
export function askedOnThreads(task: Pick<Task, 'org_role' | 'threads_on'> | null | undefined, threads: readonly OrgThread[]): Array<{ ask: string; id?: string; thread: string }> {
  return threadDecisionsOf(task, threads).filter((d) => d.open).map((d) => ({ ask: d.ask, thread: d.thread, ...(d.id ? { id: d.id } : {}) }));
}

/** The decisions his reply ended on the task's threads with no answer to it yet, for the same status question (status-thread-asked.ts endedPart). Pure. */
export function endedOnThreads(task: Pick<Task, 'org_role' | 'threads_on'> | null | undefined, threads: readonly OrgThread[]): string[] {
  if (!placesAskOnThread(task)) return [];
  return askThreadsServed(task, threads).filter((t) => endedUnanswered(t)).map((t) => threadAskText(t)?.trim() || t.title);
}

/** Whether a report asks him a decision of the task's own (never one it folded under another task's). */
export const asksOwn = (r: StatusReport | null | undefined): r is StatusReport => !!r && r.state === 'needs' && !!r.ask?.trim() && !r.same_as && !r.decision_owner;

/**
 * A card the task's own session puts before him carries a decision id from that write on, whichever
 * door wrote it (a card line's write then names its own: cardDecision). 2026-12-24: a thread_update
 * put one up with none, so the status question listed it with no id to name, and the status answer
 * asking the same decision in other words opened a second card. Only a card entering needs: one
 * already up keeps what it has. Pure but for the new id.
 */
export function giveOwnCardsDecisions(before: ThreadsFile, after: ThreadsFile, mint: () => string = mintAskId): ThreadsFile {
  const up = new Set(before.threads.filter((t) => !t.closed && t.state === 'needs').map((t) => t.id));
  let changed = false;
  const threads = after.threads.map((t) => {
    if (up.has(t.id) || !inNeeds(t) || isDecisionId(t.askId) || !putUpByTask(t, after.taskId)) return t;
    changed = true;
    return { ...t, askId: mint() };
  });
  return changed ? { ...after, threads } : after;
}
