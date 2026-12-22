/**
 * Which decision a card of the task carries, and whether the task's own ask is that decision
 * (threads_reply_tag on, reply-card-switch.ts). Split from thread-report-ask.ts, which places the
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
 * review 2026-11-25): a card line's write names the task's own decision when the line asks it, else a
 * new one (cardDecision). A report and a thread of the task are one decision only by an id the thread
 * holds for certain (ask-id-words.ts holdsDecisionId, the rule a merge keys by), or the same question
 * with the same choices word for word (ask-alike.ts sameDecisionExactly): an id the line got because
 * its words look like the report's is marked and agrees with nothing, and words alone never make two
 * decisions one (2026-12-15: "Which day should the apple trees be pruned?" asked by the task and
 * "Which day should the hedge be trimmed?" by a card line, both Monday or Tuesday, read as one and
 * Needs you counted one). A session that asks again a decision a card holds names the card's id (the
 * status question lists it, askedOnThreads), and the two are one; one that does not is told once
 * (ask-alike.ts). A miss shows a decision twice; a guess hid one. A teammate's fold reads the certain
 * id (thread-held-decision.ts, through threadDecisionsOf). Pure.
 */
import type { StatusReport } from '../user-status.js';
import type { Task } from '../types.js';
import type { OrgThread } from './threads-model.js';
import { ASK_MEMORY_MS, isDecisionId, memoryOf, mintAskId, oneDecision, sameOwnDecision, type AskMemory, type DecisionWords } from '../ask-decision.js';
import { asksHim, asksItsOwnAgain, declaresTaskDecision, lineAlike, lineExactly, sameDecisionExactly, threadWords, type DecisionLine } from './ask-alike.js';
import { placesAskOnThread } from '../sessions/status-threads.js';
import { askThreadsServed } from './ask-threads.js';
import { replyTagNow } from './reply-card-switch.js';
import { snoozedNow } from './thread-view.js';
import { threadAskText } from './thread-task-ask.js';
import { hisOwnMessage } from './thread-answer-facts.js';
import type { ThreadDecision } from './thread-held-decision.js';
import { askIdByWords, askIdHow, holdsDecisionId, shownAskId, wordsOnlyAskId, type AskIdHow } from './ask-id-words.js';

export { asksHim } from './ask-alike.js';

/** A report's ask as the threads compare it: its decision id, its words, its choices. */
export const reportWords = (r: StatusReport, id: string | undefined): DecisionWords => ({ id, ask: r.ask, ...(r.ask_options?.length ? { options: r.ask_options.map((o) => o.label) } : {}) });

/** The task's own session wrote what thread `t` asks (its summary's writer, else its last writer). Pure. */
export const putUpByTask = (t: Pick<OrgThread, 'reply_by' | 'by'>, taskId: string): boolean => (t.reply_by ?? t.by) === `task:${taskId}`;

/**
 * Put aside by someone other than him (an agent's or Walnut's snooze): out of his sight until it
 * ends, so it carries no decision meanwhile. His own snooze keeps it: he put that decision aside. Pure.
 */
export const asideNotByHim = (t: OrgThread, now: number = Date.now()): boolean => !!t.snoozed && t.snoozed.by !== 'human' && snoozedNow(t, now);

/** The decision set aside on `t` for his question, as an ask is compared with it. */
const heldWords = (t: OrgThread): DecisionWords => threadWords({ ...t, state: 'needs', options: undefined, ...t.askAfterAnswer!.patch } as OrgThread);

/**
 * The open thread that already carries this decision in needs, or null (threads_reply_tag on
 * only): the one holding its id for certain (holdsDecisionId), or asking the same question with the
 * same choices word for word (ask-alike.ts sameDecisionExactly), never one whose words merely look
 * alike. Never one an agent put aside (asideNotByHim): a decision on a card out of his sight is
 * asked nowhere (2026-12-15 review). Pure.
 */
export function needsThreadOf(threads: readonly OrgThread[], ask: DecisionWords | null | undefined): OrgThread | null {
  if (!replyTagNow() || !ask?.ask?.trim()) return null;
  const now = Date.now();
  return threads.find((t) => asksHim(t) && !asideNotByHim(t, now) && holdsDecisionId(t, ask.id))
    ?? threads.find((t) => asksHim(t) && !asideNotByHim(t, now) && sameDecisionExactly(threadWords(t), ask))
    // Set aside for his question (thread-held-ask.ts): that card's still, by its id or the same content words, so the
    // task's own ask never brings it back to him while he has not said he wants to decide.
    ?? threads.find((t) => !!t.askAfterAnswer && !t.closed && !t.movedTo && (holdsDecisionId(t, ask.id) || sameDecisionExactly(heldWords(t), ask) || oneDecision({ ask: heldWords(t).ask }, { ask: ask.ask }))) ?? null;
}

/**
 * The open needs card whose decision the ask looks like with nothing certain joining them (ask-alike.ts),
 * or null; never one an agent put aside, which carries no decision (needsThreadOf). Pure.
 */
export function alikeNeedsThread(threads: readonly OrgThread[], ask: DecisionWords): OrgThread | null {
  if (!replyTagNow() || !ask.ask?.trim() || needsThreadOf(threads, ask)) return null;
  const now = Date.now();
  return threads.find((t) => asksHim(t) && !asideNotByHim(t, now) && !!threadAskText(t)?.trim() && sameOwnDecision(threadWords(t), ask))
    ?? threads.find((t) => !!t.askAfterAnswer && !t.closed && !t.movedTo && sameOwnDecision(heldWords(t), ask)) ?? null;
}

/**
 * The decision id a card line's needs write gives its thread (reply-card-decision.ts applyNeedsCard): the
 * task's own decision when the line asks it (its report's ask, or one it stopped asking within
 * ASK_MEMORY_MS), else the one the thread already waits on him for when the line asks that again,
 * else a new one. Pure but for the new id.
 */
export function cardDecisionId(
  before: OrgThread | undefined, card: { ask?: string; options?: readonly string[] }, report: StatusReport | null | undefined, nowMs = Date.now(),
): string {
  return cardDecision(before, card, report, nowMs).id;
}

/**
 * cardDecisionId with how it was given (ask-id-words.ts): the task's id for certain when the line names
 * it (decision="ask-...", ask-alike.ts declaresTaskDecision: the Stop check asks it once) or asks it word
 * for word (sameDecisionExactly); the card's own id for certain when it asks its own decision again;
 * the task's id by likeness of words (no certain match anywhere: two show); the card's own as it was
 * given; or minted. decision="same" alone is thread-return.ts's (this card's own decision again) and
 * gives nothing here.
 */
export function cardDecision(
  before: OrgThread | undefined, card: DecisionLine, report: StatusReport | null | undefined, nowMs = Date.now(),
): { id: string; how: AskIdHow } {
  const own = openTaskAsk(report);
  const last = !own && report?.last_ask && nowMs - Date.parse(report.last_ask.at) <= ASK_MEMORY_MS ? report.last_ask : null;
  const mem = own ?? last;
  if (own && declaresTaskDecision(card, own)) return { id: own.id, how: 'certain' };
  if (mem && isDecisionId(mem.id) && lineExactly(mem, card)) return { id: mem.id, how: 'certain' };
  // The same test the Stop check's brake skips a line by (ask-alike.ts alikeOpenAsk).
  const again = before && isDecisionId(before.askId) && asksItsOwnAgain(before, card) ? before.askId : undefined;
  // A card asking its own decision again keeps it when it holds it for certain: likeness never takes it away.
  if (again && before && !askIdByWords(before)) return { id: again, how: 'certain' };
  if (mem && isDecisionId(mem.id) && lineAlike(mem, card)) return { id: mem.id, how: 'words' };
  if (again && before) return { id: again, how: askIdHow(before) };
  return { id: mintAskId(), how: 'certain' };
}

/** The decision the task's report asks him of its own now, as its memory (ask-decision.ts memoryOf); null for none. Pure. */
export function openTaskAsk(report: StatusReport | null | undefined): AskMemory | null {
  return asksOwn(report) ? memoryOf(report) : null;
}

/**
 * The decisions the task's threads carry (thread-held-decision.ts): each open needs thread of its
 * own, and each other one that stores a decision id (his answer there is read by it). Pure.
 */
export function threadDecisionsOf(task: Pick<Task, 'org_role' | 'threads_on'> | null | undefined, threads: readonly OrgThread[]): ThreadDecision[] {
  if (!replyTagNow() || !placesAskOnThread(task)) return [];
  const out: ThreadDecision[] = [];
  // A task that keeps no Threads of its own reads only the threads Walnut opened for its questions (ask-threads.ts).
  for (const t of askThreadsServed(task, threads)) {
    if (t.movedTo) continue;
    const open = asksHim(t);
    // Only an id it holds on screen: one given by likeness of words names no decision (ask-id-words.ts
    // shownAskId; a mark of the older form still holds, as the folds of that time relied on it).
    const own = shownAskId(t);
    const id = isDecisionId(own) ? own : undefined;
    const ask = threadAskText(t)?.trim() ?? '';
    if (open ? !ask : !id) continue;
    // The id it holds by words only: the status question still names it, with its door (decisionsUpPart).
    const byWords = open ? wordsOnlyAskId(t) : undefined;
    let heAt: string | undefined;
    // His own words only: never an agent's reply on his behalf, nor one that never went.
    for (const m of t.messages) {
      if (!hisOwnMessage(m)) continue;
      if (!heAt || m.at > heAt) heAt = m.at;
    }
    out.push({ thread: t.id, ask, ...(id ? { id } : {}), ...(byWords ? { byWords } : {}), open, ...(heAt ? { heAt } : {}) });
  }
  return out;
}

/**
 * The decisions the task's own threads carry in needs now, their words and their decision ids, for
 * the status question (sessions/status-thread-asked.ts decisionsUpPart): none with the experiment
 * off, or for Main and the leads, whose asks never place. Pure.
 */
export function askedOnThreads(task: Pick<Task, 'org_role' | 'threads_on'> | null | undefined, threads: readonly OrgThread[]): Array<{ ask: string; id?: string; byWords?: string; thread: string }> {
  return threadDecisionsOf(task, threads).filter((d) => d.open).map((d) => ({ ask: d.ask, thread: d.thread, ...(d.id ? { id: d.id } : {}), ...(d.byWords ? { byWords: d.byWords } : {}) }));
}

/** The decisions set aside on the task's threads for his question (thread-held-ask.ts), for the same status question (asidePart): named so it asks none of them again. Pure. */
export function asideOnThreads(task: Pick<Task, 'org_role' | 'threads_on'> | null | undefined, threads: readonly OrgThread[]): Array<{ ask: string; id?: string; thread: string }> {
  if (!replyTagNow() || !placesAskOnThread(task)) return [];
  return askThreadsServed(task, threads).filter((t) => t.askAfterAnswer && !t.closed && !t.movedTo && t.state !== 'needs').map((t) => {
    const id = shownAskId(t);
    return { ask: heldWords(t).ask?.trim() || t.title, thread: t.id, ...(isDecisionId(id) ? { id } : {}) };
  });
}

/** Whether a report asks him a decision of the task's own (never one it folded under another task's). */
export const asksOwn = (r: StatusReport | null | undefined): r is StatusReport => !!r && r.state === 'needs' && !!r.ask?.trim() && !r.same_as && !r.decision_owner;
