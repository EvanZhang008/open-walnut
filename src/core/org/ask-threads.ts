/**
 * A task's question is a thread (experiment ask_threads): whatever a task asks the user shows on a
 * thread of that task, so each question has one place. The ask stays the task's own (its status reads
 * `source: 'session'` with its `ask` item, its re-check, its fold, answers_ask, no buzz): what is new
 * is only WHERE it shows. When no open thread takes the task's ask by the place rule
 * (thread-report-ask.ts askThreadFor), Walnut opens one for it (threads-store.ts openAskThreadIn):
 * the question its title, the ask's detail its first post, stored `pending` (it shows nothing by
 * itself, and never enters needs, so it buzzes nothing), and marked `askThread` with the decision
 * it was opened for. The held projection (withHeldAsk) shows it as the ask's one card while the
 * task asks it.
 *
 * One decision, one thread: the same decision asked again (a reworded ask keeps its id) goes back on
 * the thread opened for it; another decision never goes on it, and gets its own.
 *
 * A task that does not keep Threads (Threads off, or never on) holds only these threads (a "holder
 * only"): its routes serve and its placement reads only threads with the mark, so its older threads
 * stay hidden as before. Nothing else of the user's is filed for it.
 *
 * An ask thread whose place came off (the question ended, open-ask-kept.ts, or is asked elsewhere) and that holds
 * nothing else open closes by itself (closeEndedAskThreads), in the same write, and says why (`closed.why`).
 *
 * Off, nothing here runs: the threads Walnut opened that nobody wrote on are out of sight of every
 * reader (askThreadsView) and unknown to every write by id (askThreadsWriteView: their id answers as
 * one that does not exist), and the reports still hold the asks, so an older release reads them.
 * Such a thread keeps the place (`reportAsk`) it held when the experiment went off: harmless while
 * off (no reader or writer sees it), and on again the same thread holds the same decision. An older
 * release, which reads the file whole, reads that place as any other and shows the ask there, as it
 * did while the experiment was on.
 *
 * On, the status of a task is the one it reads off, but for the thread its ask item names
 * (user-status-sync.ts withAskThreads): its ask keeps its own id, a standing report ask included
 * (standingAskId places it under its report's decision).
 */
import type { OrgThread, ThreadsFile } from './threads-model.js';
import { sameDecisionId } from './ask-id-words.js';
import { repliesOn } from './thread-return.js';
import { experimentCache } from '../experimental-cache.js';
import { reportDecision } from '../ask-decision.js';
import { askedInWords } from '../same-ask.js';
import type { StatusReport, UserStatus } from '../user-status.js';
import { statusReportAt } from '../report-written.js';
import { ASK_OVER, askedOnCard, looseAsks, type AskOver } from '../ask-decision.js';
import type { ThreadWriter } from './thread-message-types.js';
import { openOwed, type TaskResultReport } from '../peers/structured-reply.js';
import { log } from '../../logging/index.js';
import { askThreadsNow, holdsAskThreads, keepsThreads, setAskThreads, type ThreadKeeper } from './keeps-threads.js';
import { stillAsks } from './ask-alike.js';
import type { ActionSnooze } from '../action-needed.js';
import { openNotWaiting, snoozedNow, watchedNow } from './thread-view.js';
import { decisionNamedIn, deliveryOpen, mayAnswer, waitsForAnswer } from './thread-answer-facts.js';
import { typedInBox } from './reads-nothing.js';
import { namesAnother } from './same-question.js';
import { isAskThread } from './ask-thread-mark.js';
import { optionWithin } from './thread-repick.js';
import { cardSays } from './thread-said.js';
import { holdsForHim, type Status5Thread } from './thread-status5.js';
export { isAskThread };

const flag = experimentCache('ask_threads');

/** The switch as the status sync and the prompt inputs read it from the config (keeps-threads.ts). */
export function setAskThreadsSwitch(on: boolean): void {
  flag.set(on);
  setAskThreads(on);
}

/** The switch read from the config now: a route right after Settings changed it agrees. */
export async function askThreadsOn(): Promise<boolean> {
  const on = await flag.on();
  setAskThreads(on);
  return on;
}

/** A task that holds ask threads but keeps no Threads of its own: it is served only its ask threads. */
export function holdsAskThreadsOnly(task: ThreadKeeper | null | undefined, on = askThreadsNow()): boolean {
  return holdsAskThreads(task, on) && !keepsThreads(task);
}

/** The card of the decision `id`: it holds its place, or was opened for it. Pure. */
export const isCardOfAsk = (t: Pick<OrgThread, 'askThread' | 'reportAsk'>, id: string | undefined): boolean => !!id && (t.reportAsk?.id ?? t.askThread?.id) === id;

/** The threads a task is served (its routes, its card): a holder only, its ask threads alone; any other task, all. */
export function askThreadsServed<T extends Pick<OrgThread, 'askThread'>>(task: ThreadKeeper | null | undefined, threads: readonly T[], on = askThreadsNow()): T[] {
  return holdsAskThreadsOnly(task, on) ? threads.filter(isAskThread) : [...threads];
}

/**
 * How a task's ask is placed with the experiment on: `markedOnly` for a holder only (its ask threads
 * alone are read), `reportAt` the time of the report the placement follows (his words before it were
 * read by the session). Undefined: the experiment off, or a task that holds no ask threads, so the
 * place rule runs as before (thread-report-ask.ts placeOnThreads).
 */
export interface AskScope { markedOnly: boolean; reportAt?: string; /** The decision the report asked last, and how it ended (open-ask-kept.ts). */ over?: { id: string; /** The card of the task that asks it now. */ card?: string } & AskOver; /** The questions a refused close keeps asking (sessions/hold-items.ts): each stays on the card that holds it. */ kept?: readonly string[]; /** Those as the status asks them now: one whose card lost its place, he took his answer back, gets it again. */ again?: readonly KeptAsk[]; /** Those of them that are over, and how. */ ended?: ReadonlyArray<{ id: string } & AskOver> }

/** What a card shows of a question a refused close keeps (thread-report-ask.ts TaskAsk, which this file cannot import: a cycle). */
export type KeptAsk = import('./thread-report-ask.js').TaskAsk;

export function askScopeOf(task: (ThreadKeeper & { result_report?: TaskResultReport }) | null | undefined, report?: StatusReport | null, on = askThreadsNow()): AskScope | undefined {
  if (!on || !holdsAskThreads(task, on)) return undefined;
  // One a card of its own took off the report is asked there, one it keeps on none beside its own over the chat (ask-taken-report.ts, which this file cannot import: a cycle).
  const { ask: at, thread: card } = (report as { ask_taken?: { thread?: string; ask?: { ask_id?: string } } } | null | undefined)?.ask_taken ?? {}, taken = at?.ask_id;
  // With Threads on, one on no card yet is about to get one (ask-beside-ask.ts cardForBeside reads the store after this): the card that asks it keeps it until then.
  const loose = keepsThreads(task) ? looseAsks(report).map((q) => q.ask_id!) : [], stands = !!taken && loose.includes(taken);
  const { id, over } = report?.last_ask?.over ? report.last_ask : { id: taken, over: taken && !stands ? { why: card ? ASK_OVER.elsewhere : ASK_OVER.beside, at: report!.at, ...(card ? { card } : {}) } : undefined };
  // The write of a report may follow this read, so the question the report says is over is none of them, whatever the hold says yet:
  // but for one that is over by a line of his in the chat, which may be about anything, so the hold asks it on (heldAfterReport).
  const hold = task?.result_report?.owed, kept = [...loose, ...Object.values(openOwed(task?.result_report)?.ids ?? {})].filter((x, i, all) => all.indexOf(x) === i && x !== report?.ask_id && !(over && x === id && over.why !== ASK_OVER.chat));
  const ends = (hold?.ended ?? []).flatMap((e) => (e.id && e.note ? [{ id: e.id, why: e.note, at: e.at, ...(e.by ? { by: e.by } : {}) }] : []));
  // Settled as a whole (a lead's word), each question it still held ended with that.
  const whole = hold?.settled, ended = [...ends, ...(whole?.note ? Object.values(hold!.ids ?? {}).filter((x) => !ends.some((e) => e.id === x)).map((x) => ({ id: x, why: whole.note!, at: whole.at, ...(whole.by ? { by: whole.by } : {}) })) : [])];
  return { markedOnly: !keepsThreads(task), ...(report?.at ? { reportAt: report.at } : {}), ...(id && over ? { over: { id, ...over } } : {}), ...(kept.length ? { kept } : {}), ...(ended.length ? { ended } : {}) };
}

/** `t` holds a question a refused close keeps asking: no placement of another moves it or closes its card. Pure. */
export const holdsKept = (t: Pick<OrgThread, 'reportAsk'>, scope: Pick<AskScope, 'kept'>): boolean => !!t.reportAsk && !!scope.kept?.includes(t.reportAsk.id);

/** The words the ask thread `t` stands on are what its own question was explained with (`last`: that ask message), no word its session wrote beside it. Pure. */
export const standsOnItsQuestion = (t: OrgThread): boolean => !!t.last && repliesOn(t).some((r) => r.id === t.last && r.from === 'ask' && sameDecisionId(r.askId, t.askThread?.id));

/**
 * Still only what Walnut made of it (openAskThreadIn): the quiet state it was opened with (or the
 * working his own answer moved it to, threads-model.ts fileMessage), and no session wrote a summary,
 * a state or a title on it since (any write of its own moves its clock). Anything a session wrote makes it an ordinary thread of the task
 * (a result he has not read, its own subject), closed only by the ordinary rules (2026-12-01 review:
 * a session's answered line with its result and a report that no longer asked came in one write, and
 * the result was closed away unseen). Pure.
 */
export function askThreadAsOpened(t: OrgThread): boolean {
  if (!t.askThread || ((cardSays(t) || t.replyAt) && !standsOnItsQuestion(t)) || t.lineState || t.lineReplyAt) return false;
  // Pending and untouched since Walnut opened it (or opened it again), or moved only by his own answer.
  return (t.state === 'pending' && t.updatedAt <= t.askThread.at) || (t.state === 'working' && t.by === 'human');
}

/**
 * Whether an ask thread whose place came off holds nothing else open: still as Walnut opened it, not
 * in needs, not watched, no reply of his on its way, no word of his the session has not read (an
 * answer on it, or a report written after it), and no message he has not acted on: the task's answer in its chat is filed under his words
 * and is no write of a session on the card, and a closed card reads Done over it. Pure.
 */
export function endedAskThread(t: OrgThread, reportAt: string | undefined, now: number): boolean {
  if (!askThreadAsOpened(t) || t.closed || t.movedTo || t.reportAsk || watchedNow(t)) return false;
  return !t.messages.some((m) => deliveryOpen(m) || (waitsForAnswer(t, m) && (!reportAt || m.at > reportAt))) && !holdsForHim(t as unknown as Status5Thread, now);
}

/**
 * Walnut closed the card it had opened for a question, as he had answered it there (closeEndedAskThreads). By the reason alone: every close is
 * marked as told once a message of his reached the task, and a held question's close is stored as his, as his answer ended it. Any other close
 * is someone's own, and stands when he takes that answer back. Pure.
 */
export const closedByWalnut = (t: OrgThread): boolean => !!t.askThread && t.closed?.how === 'dropped' && t.closed.why === ASK_OVER.card && !t.movedTo && !t.mergedInto;

/**
 * The file with every ended ask thread closed, saying why (`closed.why`): how its report's question ended (`over`), by the
 * task that said so, else `left`, what the caller knows of where the question went. The same file when none ended. Pure.
 */
export function closeEndedAskThreads(file: ThreadsFile, { reportAt, over, ended }: Pick<AskScope, 'reportAt' | 'over' | 'ended'>, left: string, at: string): ThreadsFile {
  const closedAs = (t: OrgThread) => {
    const its = over?.id === t.askThread!.id ? over : ended?.find((e) => e.id === t.askThread!.id) as AskScope['over'];
    // The card that asks it now, by its title.
    const holder = its?.card && its.card !== t.id && its.why === ASK_OVER.elsewhere ? file.threads.find((x) => x.id === its.card) : undefined;
    return { ...t, updatedAt: at, by: (its?.by ?? 'agent') as ThreadWriter, closed: { how: 'dropped' as const, at, by: (its?.by ?? 'agent') as ThreadWriter, why: holder ? askedOnCard(holder.title) : its?.why ?? left, told: true } };
  };
  const now = Date.parse(at);
  if (!file.threads.some((t) => endedAskThread(t, reportAt, now))) return file;
  return {
    ...file,
    threads: file.threads.map((t) => (endedAskThread(t, reportAt, now) ? closedAs(t) : t)),
  };
}

/** `scope`, its question `id` asked on another card now (`card`). Pure. */
export const askedElsewhere = (scope: AskScope | undefined, id: string | undefined, at: string, card?: string): AskScope | undefined =>
  scope && id ? { ...scope, over: { id, why: ASK_OVER.elsewhere, at, ...(card ? { card } : {}) } } : scope;

/** The questions a card may ask by a message of its own with no place for them: the one the report asks, and each a refused close holds. He took his answer back there. */
const askedByMessage = (task: PlacedTask | null | undefined): string[] => [...(task?.status_report?.ask?.trim() && task.status_report.ask_id ? [task.status_report.ask_id] : []), ...Object.values(openOwed(task?.result_report)?.ids ?? {})];

/** What askPlacesOf reads of the task: who it is, and when its report (its ask) was written. */
type PlacedTask = ThreadKeeper & { status_report?: { at?: string; ask?: string; ask_id?: string } | null; user_status?: { at?: string } | null; result_report?: TaskResultReport };

/**
 * The thread holding each of the task's asks now, by decision id, as its served threads read it and
 * as the held read shows it (thread-report-ask.ts withHeldAsk): open, not waiting on him already, not
 * put aside, and not answered by him there since the ask (his answer is the session's to read, and
 * the row shows the ask as before until his turn moves it). The status names it on the ask's item
 * (user-status-sync.ts), so a row draws that thread's card. One of them may stand there by a message
 * of its own, with no place for it (askedByMessage). Pure.
 */
export function askPlacesOf(task: PlacedTask | null | undefined, threads: readonly OrgThread[], nowMs = Date.now()): Map<string, string> {
  const out = new Map<string, string>();
  for (const t of askThreadsServed(task, threads)) {
    if (!t.reportAsk || !openNotWaiting(t) || snoozedNow(t, nowMs) || out.has(t.reportAsk.id)) continue;
    if (repliedSinceAsk(t, askTimeOf(task, t))) continue;
    out.set(t.reportAsk.id, t.id);
  }
  for (const id of askedByMessage(task)) {
    const on = out.has(id) ? undefined : threads.find((t) => !t.closed && !t.movedTo && !t.mergedInto && !snoozedNow(t, nowMs) && stillAsks(t, id));
    if (on) out.set(id, on.id);
  }
  return out;
}

/**
 * Each of the task's asks whose card is put aside until a time, as a snooze of its item (action-needed.ts applyActions). Such a card reads as stored,
 * with no question on it, so the item sleeps with it: left asking, the task reads Needs you for a question no card shows. An ask another card
 * shows is none, nor one answered there since. Pure.
 */
export function askAsideOf(task: PlacedTask | null | undefined, threads: readonly OrgThread[], nowMs = Date.now()): ActionSnooze[] {
  return [...askCardsAside(task, threads, nowMs)].map(([id, t]) => ({ id, until: t.snoozed!.until, at: t.snoozed!.at }));
}
/** The card put aside that holds each of those asks, by the ask's decision id. Pure. */
export function askCardsAside(task: PlacedTask | null | undefined, threads: readonly OrgThread[], nowMs = Date.now()): Map<string, OrgThread> {
  const shown = askPlacesOf(task, threads, nowMs), out = new Map<string, OrgThread>();
  const add = (id: string, t: OrgThread): void => { if (!shown.has(id) && !out.has(id)) out.set(id, t); };
  for (const t of askThreadsServed(task, threads)) {
    if (t.reportAsk && openNotWaiting(t) && snoozedNow(t, nowMs) && !repliedSinceAsk(t, askTimeOf(task, t))) add(t.reportAsk.id, t);
  }
  for (const id of askedByMessage(task)) {
    const on = threads.find((t) => !t.closed && !t.movedTo && !t.mergedInto && snoozedNow(t, nowMs) && stillAsks(t, id));
    if (on) add(id, on);
  }
  return out;
}
const askTimeOf = (task: PlacedTask | null | undefined, t: OrgThread): string | undefined => task?.status_report?.at ?? statusReportAt(task?.user_status) ?? t.reportAsk?.at;

/**
 * The user wrote on the thread after the task asked (a reply on its card, a Follow up, a clicked
 * choice): that is an answer the task has yet to read, so the card must leave Needs you. An agent's
 * reply on the user's behalf and one that never went (dropped) are not the user's answer, nor words
 * typed in one box of the card (reads-nothing.ts typedInBox): a question about that box, the decision
 * still open, nor chat words kept beside the question (asked-answer.ts). One the task asks knowing his words there (ThreadReportAsk.heard) is answered
 * by words to that question, or one of its choices, alone: the status goes on asking it past any other line, so the card does too. The one judge of it, for both kinds of card. Pure.
 */
export function repliedSinceAsk(t: Pick<OrgThread, 'messages'> & Partial<Pick<OrgThread, 'reportAsk'>>, askedAt: string | undefined): boolean {
  if (!askedAt) return false;
  // A reply to another question, by the send's own word, is no answer to this one (pressed-question.ts).
  const only = t.reportAsk?.heard ? t.reportAsk : undefined;
  // The question a card keeps with any line on it (ThreadMessage.onQuestion) is the one it asked then, and no word of the line: only one the send named counts.
  const namedBy = (m: OrgThread['messages'][number]) => decisionNamedIn(m) ?? (m.onQuestion?.named ? m.onQuestion.askId : m.boxAsk);
  const toIt = (m: OrgThread['messages'][number]): boolean => !only || sameDecisionId(namedBy(m), only.id) || optionWithin(m.text, only.options ?? []) !== undefined;
  return t.messages.some((m) => m.at > askedAt && mayAnswer(m) && toIt(m) && !(t.reportAsk && namesAnother(m, t.reportAsk.id)) && !typedInBox(m) && m.delivery?.state !== 'dropped' && (!m.delivery?.by || m.delivery.by === 'human'));
}

/**
 * A thread Walnut opened for a question that nobody wrote on: no word of his, no word of a session,
 * not watched or put aside, untouched since Walnut opened it (or closed by Walnut itself). While the
 * experiment is off it is out of every reader's sight (askThreadsView), as before the flag existed;
 * one anyone wrote on is an ordinary thread of the task and stays. Pure.
 */
export function walnutsOwnAskThread(t: OrgThread): boolean {
  if (!t.askThread || t.messages.length || cardSays(t) || t.replyAt || t.lineState || t.lineReplyAt || t.state !== 'pending' || t.watched || t.snoozed) return false;
  // Closed with its question (closeEndedAskThreads), by Walnut or by the task that said why.
  if (t.closed) return t.closed.by !== 'human' && t.closed.how === 'dropped';
  return t.updatedAt <= t.askThread.at;
}

/** One view per file read, so readers keep sharing one value (threads-store.ts readThreads). */
const offViews = new WeakMap<ThreadsFile, ThreadsFile>();

/**
 * The node's threads as every reader sees them (threads-store.ts readThreads, the one read every
 * route, op, status count, status question, hint, check and push goes through): with the experiment
 * off, Walnut's own ask threads nobody wrote on (walnutsOwnAskThread) are left out, so the view is
 * the one before the flag existed. The stored file keeps them (writers read their own copy), so
 * turning it on again finds the same threads, and an older release reads the file as it is. The same
 * file when nothing is left out. Pure.
 */
export function askThreadsView(file: ThreadsFile, on = askThreadsNow()): ThreadsFile {
  if (on || !file.threads.some(walnutsOwnAskThread)) return file;
  let view = offViews.get(file);
  if (!view) {
    view = { ...file, threads: file.threads.filter((t) => !walnutsOwnAskThread(t)) };
    offViews.set(file, view);
  }
  return view;
}

/**
 * A write's copy of the stored file as the experiment sees it, and the way back to the stored file
 * (threads-store.ts mutateThreads, the one write every write by id goes through): off, the threads
 * askThreadsView leaves out are taken out before the write, so an update, a close, a merge, a split,
 * a move, a message naming one, a card line or a place finds no such id, exactly as for an id that
 * does not exist; `back` puts them again where they were, untouched. `hidden`: those threads, for a rule
 * about what is stored (a closed parent one of them hangs under stays: thread-layers.ts parentsKept). On, or
 * nothing hidden: the file itself, and `back` returns what was written. Pure.
 */
export function askThreadsWriteView(stored: ThreadsFile, on = askThreadsNow()): { view: ThreadsFile; hidden: readonly OrgThread[]; back: (written: ThreadsFile) => ThreadsFile } {
  const view = askThreadsView(stored, on);
  if (view === stored) return { view, hidden: [], back: (written) => written };
  return {
    view,
    hidden: stored.threads.filter(walnutsOwnAskThread),
    back: (written) => {
      if (written === view) return stored;
      const ids = new Set(written.threads.map((t) => t.id));
      const threads = [...written.threads];
      // Each hidden thread at its old place among the threads, unless the write made one of its id.
      stored.threads.forEach((t, i) => { if (walnutsOwnAskThread(t) && !ids.has(t.id)) threads.splice(Math.min(i, threads.length), 0, t); });
      return { ...written, threads };
    },
  };
}

/** The decision a stored report asks him, its id and words, also one it left to another place (same_as, decision_owner); null for none. Pure. */
export function reportQuestion(r: StatusReport | null | undefined): { id: string; ask: string } | null {
  const d = reportDecision(r);
  return d && r?.ask?.trim() && !r.kindless_ask ? { id: d.id, ask: r.ask.trim() } : null;
}

/** reportQuestion, but null for one its report leaves to another place (thread-report-ask.ts askHereOf: his here again once that place asks him no more). One found to ask something else (`apart`) is none. Pure. */
export function reportOwnDecision(r: StatusReport | null | undefined): { id: string; ask: string } | null {
  return (r?.decision_owner ? !r.decision_owner.apart : !!r?.same_as) ? null : reportQuestion(r);
}

/**
 * The decision a status's standing ask is placed under (experiment ask_threads): a report from before
 * the phase's last move still asks (user-status.ts askStands), and the status shows its words, but
 * only a current report gives the status its decision, so its ask item's id is its words' hash
 * (action-needed.ts ownItemOf). The status stays exactly as it reads off (2026-12-01 review: a new
 * item id brought back an ask he had snoozed, action_snoozes match by item id): the place goes under
 * the report's decision id, and the item finds its thread by this id (user-status-sync.ts
 * withAskThreads, thread-report-ask.ts placedAskId). Undefined for a status that has its decision, or asks other words. Pure.
 */
export function standingAskId(s: UserStatus | null | undefined, report: StatusReport | null | undefined): string | undefined {
  if (!s || s.state !== 'needs' || s.source !== 'session' || s.decision || s.heldAsk || !s.ask || report?.state !== 'needs') return undefined;
  const reported = reportQuestion(report);
  return reported && askedInWords(reported.ask, s.ask) ? reported.id : undefined;
}

/** Why an asking task's ask is not on a thread with the experiment on (askNotPlaced). */
export type AskNotPlacedWhy = 'close_hold' | 'no_report_ask' | 'another_task' | 'status_behind' | 'closed_by_him' | 'write_failed';

/** The last reason told per task, so a status that does not change says it once. */
const notPlacedTold = new Map<string, AskNotPlacedWhy>();

/** One info line per task and reason (never the ask's words) when the experiment is on and an asking task's ask is on no thread. */
export function askNotPlaced(taskId: string, why: AskNotPlacedWhy | null): void {
  if (!why) { notPlacedTold.delete(taskId); return; }
  if (!askThreadsNow() || notPlacedTold.get(taskId) === why) return;
  notPlacedTold.set(taskId, why);
  if (notPlacedTold.size > 2000) notPlacedTold.delete(notPlacedTold.keys().next().value!);
  log.task.info('ask threads: an ask is not on a thread', { taskId, why });
}
