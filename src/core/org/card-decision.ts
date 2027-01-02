/**
 * Which decision a card of the task carries, and whether the task's own ask is that decision
 * (with Threads on). Split from thread-report-ask.ts, which places the
 * task's ask on a thread and writes the joins; the rules it and the card line's write
 * (reply-card-decision.ts applyNeedsCard) read are here.
 *
 * One decision is shown once, whichever way the session put it up, never as two cards. A session
 * puts a decision on a thread itself with a card line (reply-card.ts), and that thread stores needs.
 * Its status answer can then name the same decision as the task's ask, and the place rule, which
 * never puts an ask on a thread that already waits on the user, would put it on another open thread:
 * one decision on two cards and on the task's own item. The rule: a decision an open thread of the task stores in needs is that thread's
 * (needsThreadOf). The task's ask that is the same decision is no ask of its own, in either order
 * (thread-report-ask.ts askOnNeedsThread, askNowOnThread, placeAsk). The task still reads Needs you,
 * through the thread (user-status.ts taskThreadNeeds).
 *
 * Which decision a thread carries is stored on it, as the report's decision id (OrgThread.askId):
 * a card line's write names the task's own decision when the line names it, or asks it
 * word for word and no other card had it (hadByAnother), else a new one (cardDecision). A report and a thread of the task are one decision only by an id the thread
 * holds for certain (ask-id-words.ts holdsDecisionId, the rule a merge keys by), or the same question
 * with the same choices word for word (ask-alike.ts sameDecisionExactly): an id an older build gave because
 * the words look like the report's is marked and agrees with nothing, and words alone never make two
 * decisions one ("Which day should the apple trees be pruned?" asked by the task and
 * "Which day should the hedge be trimmed?" by a card line, both Monday or Tuesday, are two, and
 * Needs you counts two). A session that asks again a decision a card holds names the card's id (the
 * status question lists it, askedOnThreads), and the two are one. A miss shows a decision twice; a guess would hide one. A teammate's fold reads the certain
 * id (thread-held-decision.ts, through threadDecisionsOf). Pure.
 */
import { threadsOnNow } from './keeps-threads.js';
import type { StatusReport } from '../user-status.js';
import type { Task } from '../types.js';
import type { OrgThread, ThreadsFile } from './threads-model.js';
import { isDecisionId, memoryOf, mintAskId, stillRemembered, type AskMemory, type DecisionWords } from '../ask-decision.js';
import { asksHim, askedExactly, decisionsAsked, declaresTaskDecision, inNeeds, lineExactly, offersMore, sameDecisionExactly, stillAsks, threadWords, type DecisionLine } from './ask-alike.js';
import { placesAskOnThread } from '../sessions/status-threads.js';
import { askThreadsServed } from './ask-threads.js';
import { askMarkId } from './ask-thread-mark.js';
import { snoozedNow } from './thread-view.js';
import { threadAskText } from './thread-task-ask.js';
import { decisionNamedIn, hisOwnMessage } from './thread-answer-facts.js';
import { validReplies } from './thread-requests.js';
import { asksOn, endedUnanswered } from './thread-return.js';
import type { ThreadDecision } from './thread-held-decision.js';
import { askIdHow, holdsDecisionId, replyAsksDecision, shownAskId, type AskIdHow } from './ask-id-words.js';

export { asksHim, inNeeds } from './ask-alike.js';

/** A report's ask as the threads compare it: its decision id, its words, its choices. */
export const reportWords = (r: StatusReport, id: string | undefined): DecisionWords => ({ id, ask: r.ask, ...(r.ask_options?.length ? { options: r.ask_options.map((o) => o.label) } : {}), ...(r.ask_distinct ? { distinct: true } : {}), ...(r.ask_apart?.length ? { apart: r.ask_apart } : {}), ...(r.ask_heard ? { heard: true } : {}) });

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
 * alike, and never one the session said it is not (`apart`). Never one an agent put aside (asideNotByHim): a decision on a card out of his sight is
 * asked nowhere. Pure.
 */
export const needsThreadOf = (threads: readonly OrgThread[], ask: DecisionWords | null | undefined): OrgThread | null => decisionOn(threads, ask)?.card ?? null;

/** needsThreadOf, and the card as it asks that very decision (`as`; the card itself for its own in needs). Pure. */
export function decisionOn(threads: readonly OrgThread[], ask: DecisionWords | null | undefined): { card: OrgThread; as: OrgThread } | null {
  if (!threadsOnNow() || !ask?.ask?.trim()) return null;
  const now = Date.now(), apart = (t: OrgThread): boolean => !!ask.apart?.some((id) => holdsDecisionId(t, id));
  const asked = threads.filter((t) => asksHim(t) && !asideNotByHim(t, now)).flatMap((card) => decisionsAsked(card).map((as) => ({ card, as }))).filter(({ as }) => !apart(as));
  // One left open and asked again with a choice it does not offer is not that one: he would never see the new choice.
  const own = asked.find(({ card, as }) => holdsDecisionId(as, ask.id) && (as === card || !offersMore(ask, threadWords(as)))) ?? asked.find(({ as }) => sameDecisionExactly(threadWords(as), ask));
  if (own) return own;
  const card = threads
    // His reply there ended this decision and has no answer yet: the task's own question never puts it back first, by its id or in the very same words with the same choices (askedExactly). A question that only reads like it is another one, and he sees it.
    // Asked knowing what he wrote to it (`heard`), it is never held back: the card that waits to answer him asks nothing, so it would be asked nowhere.
    .find((t) => !ask.heard && !apart(t) && endedUnanswered(t, true) && (holdsDecisionId(t, ask.id) || (!ask.distinct && askedExactly(t, ask))));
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
 * then never gives that id to `than` because its words are equal (with a report's "Go ahead?" asked on the shed's card
 * and on the hedge's, one id on both would let a Yes to the shed end the hedge). Asked by every place that gives an id by
 * equal words: cardDecision, thread-report-ask.ts (askNowOnThread, askOnNeedsThread), ask-on-reply.ts. A card that only shows the
 * report's question, unanswered, has none: the question goes from it to the card that asks it. Pure.
 */
export const hadByAnother = (threads: readonly OrgThread[], id: string, than?: string): boolean => threads.some((t) => t.id !== than && hadDecision(t, id));

/**
 * The decision id a card line's needs write gives its thread (reply-card-decision.ts applyNeedsCard) and
 * how it was given (ask-id-words.ts): the task's id for certain when the line names
 * it (decision="ask-...", ask-alike.ts declaresTaskDecision), or asks it word for word (sameDecisionExactly)
 * and no other card of the task had it (hadByAnother; `others`: the task's cards but this one), so one question of
 * its report and one card are one decision, never two cards; the id the write itself gave the card (`now`, read after it:
 * threads-store.ts, which keeps the one it had where the line says it is that question); or minted. `before`: the card as it stood before the write. Words only alike give nothing. Pure but for the new id.
 */
export function cardDecision(
  now: OrgThread | undefined, card: DecisionLine, report: StatusReport | null | undefined, others: readonly OrgThread[], nowMs = Date.now(), before?: OrgThread,
): { id: string; how: AskIdHow } {
  const own = openTaskAsk(report);
  const last = !own && report?.last_ask && stillRemembered(report.last_ask, nowMs) ? report.last_ask : null;
  const mem = own ?? last;
  if (own && declaresTaskDecision(card, own)) return { id: own.id, how: 'certain' };
  // Said before to be another than the report asks in these words (ask-apart.ts apartFromCard), the card's own stays so in every later line.
  // So does one beside which the report's waits in a message of its own, and one that waited before this write beside the report's, whether
  // he answered that or not: with that one's id on the card, the two were one, and his pick on either was the other's.
  const beside = (t: OrgThread, id: string): boolean => decisionsAsked(t).some((as) => as !== t && holdsDecisionId(as, id))
    || (!!before && stillAsks(before, t.askId ?? '') && asksOn(t).some((r) => replyAsksDecision(r, id)));
  const apart = !!now && (!!report?.ask_apart?.some((id) => holdsDecisionId(now, id)) || (!!mem && beside(now, mem.id)));
  if (mem && isDecisionId(mem.id) && !apart && lineExactly(mem, card) && !hadByAnother(others, mem.id)) return { id: mem.id, how: 'certain' };
  if (now && isDecisionId(now.askId)) return { id: now.askId, how: askIdHow(now) };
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
      return (open ? ask : id) ? [{ ask, ...(id ? { id } : {}), ...(open && as.needsAt ? { since: as.needsAt } : {}) }] : [];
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
export function askedOnThreads(task: Pick<Task, 'org_role' | 'threads_on'> | null | undefined, threads: readonly OrgThread[]): Array<{ ask: string; id?: string; thread: string; since?: string }> {
  // By the newest message that asks it: the time its card is in needs since is that of the first question there.
  const askedAt = new Map<string, string>();
  for (const t of threads) for (const h of [t.opener, ...t.messages]) for (const r of validReplies(h?.replies)) {
    if (r.kind === 'ask' && r.askId && r.at > (askedAt.get(r.askId) ?? '')) askedAt.set(r.askId, r.at);
  }
  return threadDecisionsOf(task, threads).filter((d) => d.open).map((d) => { const since = (d.id && askedAt.get(d.id)) || d.since; return { ask: d.ask, thread: d.thread, ...(d.id ? { id: d.id } : {}), ...(since ? { since } : {}) }; });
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
 * door wrote it (a card line's write then names its own: cardDecision). If a thread_update put one
 * up with none, the status question would list it with no id to name, and a status answer asking
 * the same decision in other words would open a second card. Only a card entering needs: one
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
