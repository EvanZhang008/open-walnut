/**
 * A decision whose words are alike another open one's (2026-12-15, the owner). Words never make two
 * decisions one (ask-id-words.ts holdsDecisionId), so a session that asks a decision already up in
 * other words, without naming it, shows him the decision twice. The server brakes it, not a prompt,
 * once, in both orders:
 *  - a card line alike the task's own open ask: the Stop check sends the turn back (reply-card-stop.ts,
 *    kind `alike`), naming the ask's id; the answer is the line again with decision="<that id>", which
 *    makes the card's id the task's for certain (card-decision.ts cardDecision). decision="same"
 *    alone keeps its meaning from thread-return.ts (this card's own decision again) and joins nothing;
 *  - a status answer's ask (FOR_USER_ASK with no FOR_USER_ASK_ID, nor `new`) alike an open card's
 *    decision: the answer is stored as said, so both show, and once it is stored (never for an
 *    answer kept out) the session is told once on its next message or the next status question's
 *    row of that card, whichever comes first (tellAlikeAfterAnswer, run by sessions/status-question.ts
 *    after the store): the card asks him, so FOR_USER_ASK leaves it out.
 *  - a card the task's own session puts in needs by an op (thread_create, thread_update) alike its
 *    report's open ask: told once the same way (tellAlikeCard: the same key and the same words, so
 *    whichever of the two paths runs first tells it and the other says nothing) and, with `asks_once_across_org` on,
 *    refused at the door (ownAlikeCardRefusal: a 2026-12-16 walk with real sessions, told once, saw
 *    neither write the line that joins them, and he read the decision in two places) until the card
 *    says the ask word for word (one place, thread-report-ask.ts ownCardAsks) or the write says how
 *    its decision differs (same_ask_reason); a card already in needs reworded into it, and a report
 *    set by an op whose ask is alike a card's decision (ownAlikeReportRefusal), are refused the same way.
 * Never braked: other choices, a line asking its card's own decision again (asksItsOwnAgain, the
 * test cardDecision keeps that card's id by), a line saying decision="new" or naming an id, and the
 * same question with the same choices word for word (after case and spaces), which IS the same
 * decision (sameDecisionExactly). A card that holds an id of its own but now asks other words is
 * braked like any other (review round 2, N1). Pure but the two tellers.
 *
 * Both once-only counts live in memory, never on disk: the status answers told here (`told`, once per
 * task and card while that card stays in needs: however the session rewords its ask, one reminder;
 * a stored answer that finds the card out of needs drops its key, so the card's next stint in needs
 * may be told again) and the Stop check's send-backs (reply-card-stop.ts `nudged`, once per task,
 * card and ask id). A restart forgets them, so a session may hear one reminder again after it:
 * bounded, at most once per process per pair, and the reminder only asks, it never hides a card.
 */
import type { OrgThread } from './threads-model.js';
import { isDecisionId, readDeclared, sameOwnDecision, type AskMemory, type DecisionWords } from '../ask-decision.js';
import { SAME_ASK_REASON_MIN } from '../same-ask.js';
import type { StatusReport } from '../user-status.js';
import { threadAskText } from './thread-task-ask.js';
import { holdsDecisionId } from './ask-id-words.js';
import { log } from '../../logging/index.js';

/** What of a decision line this rule reads. */
export interface DecisionLine { thread?: string; ask?: string; options?: readonly string[]; decision?: string; decisionId?: string }

const norm = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim().toLowerCase();

/** The same question with the same choices, word for word once case and spaces are set aside: one decision for certain. Pure. */
export function sameDecisionExactly(a: DecisionWords, b: DecisionWords): boolean {
  if (!norm(a.ask) || norm(a.ask) !== norm(b.ask)) return false;
  const oa = (a.options ?? []).map(norm);
  const ob = (b.options ?? []).map(norm);
  return oa.length === ob.length && oa.every((o, i) => o === ob[i]);
}

const memWords = (mem: Pick<AskMemory, 'ask' | 'options'>): DecisionWords => ({ ask: mem.ask, ...(mem.options?.length ? { options: mem.options } : {}) });
const lineWords = (c: DecisionLine): DecisionWords => ({ ask: c.ask, ...(c.options?.length ? { options: [...c.options] } : {}) });

/** A thread of the task that waits on him for a decision of its own (never a pointer to another task's ask). */
export const asksHim = (t: OrgThread): boolean => !t.closed && !t.movedTo && t.state === 'needs' && !t.askOwner;

/** The decision a thread waits on him for, as a line or the task's own ask is compared with it. */
export const threadWords = (t: OrgThread): DecisionWords => ({ ask: threadAskText(t), ...(t.options?.length ? { options: t.options.map((o) => o.label) } : {}) });

/**
 * `t` as it asks him: the decision his question set aside (thread-held-ask.ts) read as back on it, with its own
 * choices and none left on the card. Only for a comparison of what is asked: nothing stores it. Pure.
 */
export const asItAsks = (t: OrgThread): OrgThread => (t.askAfterAnswer ? { ...t, state: 'needs', options: undefined, ...t.askAfterAnswer.patch } as OrgThread : t);

/** The line asks again the decision its card `t` waits on him for (card-decision.ts cardDecision keeps that card's id by it). Pure. */
export function asksItsOwnAgain(t: OrgThread, c: DecisionLine): boolean {
  return asksHim(t) && sameOwnDecision(lineWords(c), threadWords(t));
}

/** The line asks `mem` in words alike it, with the same choices when both have them (ask-decision.ts sameOwnDecision). */
export function lineAlike(mem: Pick<AskMemory, 'ask' | 'options'>, c: DecisionLine): boolean {
  return sameOwnDecision(lineWords(c), memWords(mem));
}

/** The line is `mem` word for word (sameDecisionExactly). */
export function lineExactly(mem: Pick<AskMemory, 'ask' | 'options'>, c: DecisionLine): boolean {
  return sameDecisionExactly(lineWords(c), memWords(mem));
}

/**
 * The line names the task's decision `mem` by its id (decision="ask-..."): the one door by which a
 * line alike it becomes it. decision="same" alone never does (thread-return.ts: this card's own
 * decision again).
 */
export function declaresTaskDecision(c: DecisionLine, mem: Pick<AskMemory, 'id'>): boolean {
  return isDecisionId(c.decisionId) && isDecisionId(mem.id) && c.decisionId.toLowerCase() === mem.id.toLowerCase();
}

/** The task's open decision a line looks like, as the Stop check names it: its id, its words, and the other card that holds its place. */
export interface AlikeAsk { id: string; ask: string; on?: string }

/**
 * The task's own open ask (`open`) the decision line `c` looks like with no certain id joining them,
 * or null: none open, other words or choices, the same words exactly, the line says decision="new" or
 * names an id, or it asks its card's own decision again (asksItsOwnAgain). Whatever id the card holds
 * otherwise, it is asked: a line naming the task's id wins in cardDecision either way.
 */
export function alikeOpenAsk(threads: readonly OrgThread[], c: DecisionLine, open: AskMemory | null): AlikeAsk | null {
  if (!open || !isDecisionId(open.id) || c.decision === 'new' || c.decisionId || !lineAlike(open, c) || lineExactly(open, c)) return null;
  const t = threads.find((x) => x.id === c.thread);
  // The same test as cardDecision's `again`: a card with no decision id of its own (stamped only with the pop-up switch on) is asked.
  if (t && isDecisionId(t.askId) && asksItsOwnAgain(t, c)) return null;
  const on = threads.find((x) => x.id !== c.thread && x.reportAsk?.id === open.id && !x.closed && !x.movedTo)?.id;
  return { id: open.id, ask: open.ask, ...(on ? { on } : {}) };
}

/**
 * The Stop check's `alike` send-backs that went out (reply-card-stop.ts), by task, card and the task's
 * decision: each is the one tell of that pair, so no reminder follows it, whether the derive after the
 * card's write runs before or after the turn's take-back (2026-12-19). In memory, as the Stop's own count.
 */
const stopAsked = new Set<string>();
export const alikeStopKey = (thread: string, askId: string): string => `alike:${thread}:${askId}`;
export function noteAlikeSentBack(taskId: string, key: string): void {
  stopAsked.add(`${taskId}:${key}`);
  while (stopAsked.size > TOLD_MAX) stopAsked.delete(stopAsked.keys().next().value as string);
}

/** Status answers told: once per task and card while it stays in needs (in memory: see the header). */
const told = new Map<string, number>();
const TOLD_MAX = 2000;
const toldKey = (taskId: string, thread: string) => `${taskId}:${thread}`;

/** Drop the task's keys whose card no longer waits on him (asksHim): its next stint in needs may be told again. */
function forgetLeftCards(taskId: string, threads: readonly OrgThread[]): void {
  const waiting = new Set(threads.filter(asksHim).map((t) => toldKey(taskId, t.id)));
  for (const k of [...told.keys()]) if (k.startsWith(`${taskId}:`) && !waiting.has(k)) told.delete(k);
}

/**
 * The one key both paths ride the reminder under (the status answer's, tellAlikeAfterAnswer, and the
 * recompute's, tellAlikeCard): the same situation, a card alike the report's ask, is one reminder
 * whichever path sees it first (2026-12-19: two keys and two texts told the order the paths raced in).
 */
export const alikeRide = (thread: string): string => `alike-answer:${thread}`;

/**
 * Tell the session once that its report's ask looks like the decision the card `card` asks. The
 * words name the ways to make them one: given the task's decision id (a card its own session put
 * up), the card's line naming it first, as it works at once; then leaving the ask out (the card asks him). It rides the session's next message and the next
 * status question's row of that card, whichever comes first (reply-card-told.ts tellRefusals, the
 * same path). The key is claimed before anything is awaited, so two paths at once tell once, and
 * kept only on a tell that went out. None for a pair the Stop check asked already: its `alike`
 * send-back for this card and `decision` (the report's own id) told it (noteAlikeSentBack).
 * Never throws; true when told.
 */
async function tellAlikeAsk(taskId: string, sessionId: string, card: OrgThread, askId: string | undefined, decision: string | undefined, now = Date.now()): Promise<boolean> {
  const key = toldKey(taskId, card.id);
  if (told.has(key) || (decision && stopAsked.has(`${taskId}:${alikeStopKey(card.id, decision)}`))) return false;
  told.set(key, now);
  let keep = false;
  try {
    const [{ rideLine }, { alikeAnswerText, noteRefusedRow }] = await Promise.all([import('../sessions/status-riding.js'), import('../sessions/status-thread-asked.js')]);
    const ride = alikeRide(card.id);
    const text = alikeAnswerText(card.id, threadAskText(card) ?? '', isDecisionId(askId) ? askId : undefined);
    if (!rideLine(sessionId, ride, `- ${text}`, now)) return false;
    noteRefusedRow(taskId, card.id, sessionId, { ride, text }, now);
    while (told.size > TOLD_MAX) told.delete(told.keys().next().value as string);
    keep = true;
    return true;
  } catch {
    return false;
  } finally {
    if (!keep && told.get(key) === now) told.delete(key);
  }
}

/**
 * After a status answer was stored (sessions/status-question.ts, after askNowOnThread joined nothing;
 * never for an answer kept out): its ask looks like an open card's decision with nothing certain
 * joining them, so the session is told once (tellAlikeAsk). `saidId` is the raw answer's
 * FOR_USER_ASK_ID: an answer that said `new` or named an id is never told, as before the store
 * (thread-report-ask.ts askOnNeedsThread). Never throws; true when told.
 */
export async function tellAlikeAfterAnswer(taskId: string, sessionId: string, saidId?: string): Promise<boolean> {
  try {
    const [{ replyTagOn }, { getTask }, store, cards] = await Promise.all([
      import('./reply-card-switch.js'), import('../task-manager.js'), import('./threads-store.js'), import('./card-decision.js'),
    ]);
    if (!(await replyTagOn())) return false;
    const r = (await getTask(taskId).catch(() => null))?.status_report;
    const declared = readDeclared(saidId, undefined);
    const asks = cards.asksOwn(r) && !r.ask_said && !declared.isNew && !declared.id;
    if (!asks && ![...told.keys()].some((k) => k.startsWith(`${taskId}:`))) return false;
    const threads = (await store.readThreads(taskId)).threads;
    forgetLeftCards(taskId, threads);
    if (!asks || !cards.asksOwn(r)) return false;
    const alike = cards.alikeNeedsThread(threads, cards.reportWords(r, r.ask_id));
    // The join (its card line naming the report's id) only for a card the task's own session put up:
    // a lead's card leaves the report asking (docs/reference/user-status.md), so it hears only "leave it out".
    if (!alike || !(await tellAlikeAsk(taskId, sessionId, alike, cards.putUpByTask(alike, taskId) ? r.ask_id : undefined, r.ask_id))) return false;
    log.session.info('status answer: its ask looks like the decision a card asks, with no id joining them: told once, both show', { taskId, threadId: alike.id });
    return true;
  } catch {
    return false;
  }
}

/**
 * The other order (thread-report-ask.ts keepAskOnThread): a card the task's own session put in needs
 * asks in other words the decision `askId` its report asks, nothing certain joining them. The session
 * is told once per card by the same reminder (tellAlikeAsk), which names the call that makes the two
 * one: its card line with decision="<askId>" (declareTaskDecision). Never throws; true when told.
 */
export async function tellAlikeCard(taskId: string, sessionId: string, card: OrgThread, askId: string): Promise<boolean> {
  if (!(await tellAlikeAsk(taskId, sessionId, card, askId, askId))) return false;
  log.session.info('own card: alike the task\'s open ask, with no id joining them: told once, both show', { taskId, threadId: card.id });
  return true;
}

/**
 * The thread door's part (threads-store.ts refuseSameAskThread, for the task's own session putting a
 * card in needs): the refusal when `card` (as the write would leave it) asks, in other words with nothing certain joining them, the
 * decision the task's report asks now (sameOwnDecision, never the same words exactly: those are one
 * place already), else null. `on`: the card being changed; one that holds that decision already (its
 * own id, or the task's ask Walnut placed on it) is the ask's own place. Never throws.
 */
export async function ownAlikeCardRefusal(taskId: string, card: OrgThread, on?: OrgThread): Promise<string | null> {
  try {
    const words = threadWords(card);
    if (!words.ask?.trim()) return null;
    const [{ asksOnceOn }, { replyTagOn }, { getTask }, cards] = await Promise.all([
      import('../ask-repeat.js'), import('./reply-card-switch.js'), import('../task-manager.js'), import('./card-decision.js'),
    ]);
    if (!(await asksOnceOn()) || !(await replyTagOn())) return null;
    const r = (await getTask(taskId).catch(() => null))?.status_report;
    if (!cards.asksOwn(r) || !isDecisionId(r.ask_id) || (on && (holdsDecisionId(on, r.ask_id) || on.reportAsk?.id === r.ask_id))) return null;
    const open = cards.reportWords(r, r.ask_id);
    if (!sameOwnDecision(words, open) || sameDecisionExactly(words, open)) return null;
    log.task.info('own card: alike the task\'s open ask, with no id joining them: refused at the door', { taskId, decision: r.ask_id });
    const w = (r.ask ?? '').replace(/\s+/g, ' ').trim().slice(0, 200);
    return `Not handed to the user: your own Needs you asks this decision already, in other words with the same choices ("${w}"), so he would read it in two places. `
      + 'If the card is that decision, give it that question and those choices word for word, the choices in the same order: the two become one place. '
      + `If it is another decision, send it again with same_ask_reason: one line (at least ${SAME_ASK_REASON_MIN} characters) saying how it differs.`;
  } catch {
    return null;
  }
}

/**
 * The other order at an op door (sessions/report-set.ts, the task's own session setting its report):
 * the refusal when the report's ask is, in other words with the same choices and no id joining them,
 * the decision a card of the task already asks him (card-decision.ts alikeNeedsThread), else null.
 * Never for an ask that names a decision (`said`: an id, or `new`), nor the decision the task already
 * shows, written again (`standing`: the caller compares the decision ids); a card that holds the
 * report's own decision id is that ask's place. The turn-end status answer cannot be refused: it is told once (tellAlikeAfterAnswer).
 * Never throws.
 */
export async function ownAlikeReportRefusal(taskId: string, report: StatusReport, said?: unknown, standing = false): Promise<string | null> {
  try {
    const [{ asksOnceOn }, { replyTagOn }, store, cards] = await Promise.all([
      import('../ask-repeat.js'), import('./reply-card-switch.js'), import('./threads-store.js'), import('./card-decision.js'),
    ]);
    if (!cards.asksOwn(report) || !(await asksOnceOn()) || !(await replyTagOn())) return null;
    const declared = readDeclared(typeof said === 'string' ? said : undefined, undefined);
    if (standing || declared.isNew || declared.id) return null;
    const alike = cards.alikeNeedsThread((await store.readThreads(taskId)).threads, cards.reportWords(report, report.ask_id));
    if (!alike) return null;
    log.task.info('own report: its ask is alike the decision a card of the task asks, with no id joining them: refused at the door', { taskId, threadId: alike.id });
    const w = (threadAskText(alike) ?? '').replace(/\s+/g, ' ').trim().slice(0, 200);
    return `Not set: your card on ${alike.id} asks him this decision already, in other words with the same choices ("${w}"), so he would read it in two places. `
      + 'If it is that decision, leave the ask out of your report: the card asks him. '
      + `If it is another decision, send it again with same_ask_reason: one line (at least ${SAME_ASK_REASON_MIN} characters) saying how it differs.`;
  } catch {
    return null;
  }
}

/** Tests: forget what was told. */
export function __resetAlikeTold(): void {
  told.clear();
  stopAsked.clear();
}
