/**
 * A task's own ask lives on its thread (2026-11-20, the user, on a task that keeps Threads: its one
 * thread read "Done" in the Threads pane while the chat above held the task's ask card waiting for
 * his answer, "the same thing shows twice, one says Done and the other waits for him"). For a task
 * the status question asks about its threads and that is no Org node (status-threads.ts placesAskOnThread), what the task asks
 * him IS that thread's needs state: one card, one decision.
 *
 * The place is stored, the state is read. When a report asks him something (a real FOR_USER_ASK,
 * with its decision id), Walnut puts that decision on one open thread (`reportAsk` on it): the one
 * the status answer names (FOR_USER_ASK_THREAD), else the thread his newest message was filed to,
 * else the only open thread, else none (the ask stays a plain ask, as before). On every read
 * (threads-store.ts withTaskAsks) that thread reads `needs`, with `askId` = the decision id, its
 * summary leading with the question, and `heldAsk` beside it, while the task's own Action needed
 * item still asks that decision; the moment it asks no more (his answer, a newer report, a snooze,
 * another decision) the thread reads its stored state again, which its FOR_USER_THREAD lines kept
 * current meanwhile. Nothing is stored as needs, so no phone buzz of its own (the task's ask has
 * its own), no overdue clock of its own (thread-view.ts threadOverdue), and its `needs` count
 * leaves it out (thread-view.ts threadCounts): the task's status already counts it once.
 *
 * Data an older build wrote: a task whose current report asks and whose threads hold no place for
 * that decision gets one at its next status derive (keepAskOnThread, user-status-sync.ts), once. A
 * report that asks nothing any more takes the places off (here at its answer, or at that derive).
 *
 * One decision is shown once, whichever way the session put it up (2026-11-25, the user's strongest
 * complaint in the Threads work: one decision as two cards). With threads_reply_tag on
 * (reply-card-switch.ts) a session puts a decision on a thread itself, with a card line
 * (reply-card.ts), and that thread stores needs. Its status answer then named the same decision as
 * the task's ask, and the place rule, which never puts an ask on a thread that already waits on
 * him, put it on another open thread: one decision on two cards and on the task's own item.
 * The rule: a decision an open thread of the task stores in needs is that thread's (needsThreadOf).
 * The task's ask that is the same decision is no ask of its own, in either order: a status answer
 * that names it is stored asking nothing (askOnNeedsThread), a report that asked it before the
 * line stops asking when the line is written (askNowOnThread), or at the next status derive when
 * another door put the thread in needs (a node's thread_create or thread_update: keepAskOnThread),
 * and no place is kept for it
 * (placeAsk). The task still reads Needs you, through the thread (user-status.ts taskThreadNeeds).
 *
 * Which decision a thread carries is stored on it, as the report's decision id (OrgThread.askId,
 * review 2026-11-25): a card line's write names the task's own decision when the line asks it, else
 * a new one (cardDecisionId, markThreadDecision), and askNowOnThread names it on a thread it finds
 * by the words, under the report's id. A report and a thread of the task are one decision by that
 * id, or by the one task's words rule (ask-decision.ts sameOwnDecision: the same content words, or
 * the same question offering the same choices), never by shared words alone. A teammate's fold
 * reads the id (thread-held-decision.ts).
 */
import type { ViewClock } from './view-clock.js';
import type { AskOption, StatusReport, UserStatus } from '../user-status.js';
import type { Task } from '../types.js';
import { openNotWaiting, snoozedNow, type ThreadHeldAsk } from './thread-view.js';
import type { OrgThread, ThreadReportAsk, ThreadsFile } from './threads-model.js';
import { ASK_MEMORY_MS, isDecisionId, memoryOf, mintAskId, readDeclared, sameOwnDecision, sameTaskDecision, stampSaidDecision, type DecisionWords } from '../ask-decision.js';
import { ownItemOf } from '../action-needed.js';
import { placesAskOnThread } from '../sessions/status-threads.js';
import { askNotPlaced, askScopeOf, askThreadsServed, closeEndedAskThreads, repliedSinceAsk, reportOwnDecision, standingAskId, type AskNotPlacedWhy, type AskScope } from './ask-threads.js';

export { repliedSinceAsk };
import { askThreadsNow } from './keeps-threads.js';
import { askSinceOf } from '../sessions/user-spoke.js';
import { OWN_ASK_FIELDS } from '../sessions/own-ask-write.js';
import { log } from '../../logging/index.js';
import { oneCardNow } from './one-card.js';
import { replyTagNow, replyTagOn } from './reply-card-switch.js';
import { threadAskText } from './thread-task-ask.js';
import { hisOwnMessage } from './thread-answer-facts.js';
import { rethrowFrozenWrite } from './frozen-read.js';
import { askHeldThroughBox, askedSince } from './held-through-box.js';
import type { ThreadDecision } from './thread-held-decision.js';
import { askIdByWords, askIdHow, withAskId, type AskIdHow } from './ask-id-words.js';

/** The question kept on the place, for the record. */
const ASK_KEPT_MAX = 400;
/** The longest detail of a task's ask a thread carries under the question (the card reads it whole on the task). */
const ASK_MORE_MAX = 1200;

/** `since`: when this decision began to be asked (askBegan); absent when unknown. */
export interface TaskAsk { id: string; ask: string; /** What stands under the question on the task's own card (its ask's detail). */ more?: string; options?: AskOption[]; since?: string }

type AskingTask = Pick<Task, 'id' | 'phase' | 'status' | 'user_status' | 'org_role' | 'threads_on'> & Partial<Pick<Task, 'status_report'>>;

/**
 * The ask the task shows him now, as its Action needed item (action-needed.ts): its id (the
 * decision id) and words; null when it asks nothing of its own, or the ask sleeps (snoozed), went
 * to another task asking the same (sameAsk) or was answered for him. Pure.
 */
export function taskAskNow(t: Pick<Task, 'phase' | 'status' | 'user_status'> | null | undefined): TaskAsk | null {
  if (!t || t.phase === 'COMPLETE' || t.status === 'done') return null;
  const s: UserStatus | undefined = t.user_status ?? undefined;
  if (!s || s.sameAsk || s.answeredFor || s.snoozed) return null;
  const item = (s.actions ?? []).find((i) => i.kind === 'ask') ?? (s.state === 'needs' && s.source === 'session' ? ownItemOf(s) : null);
  if (!item || item.snoozedUntil) return null;
  // Its choices are the thread's (ask-options.ts: one shape wherever a choice is shown).
  const options = item.options ?? item.form?.options;
  return { id: item.id, ask: item.summary, ...(item.detail?.trim() ? { more: item.detail.trim().slice(0, ASK_MORE_MAX) } : {}), ...(options?.length ? { options } : {}) };
}

/** The decision a stored report asks him: its id and words; null for none, or one another task holds. Pure. */
export function reportAskOf(r: StatusReport | null | undefined): TaskAsk | null {
  const d = reportOwnDecision(r);
  if (!d || !r) return null;
  const since = askBegan(r);
  return { ...d, ...(since ? { since } : {}) };
}

/**
 * The id the task's shown ask is placed under: its item's own id when that is its report's decision,
 * the report's decision for a standing ask (standingAskId, experiment on), else none. Pure.
 */
function placedAskId(task: AskingTask, now: TaskAsk | null, reported: TaskAsk | null): string | undefined {
  if (!now || !reported) return undefined;
  if (now.id === reported.id) return reported.id;
  return askThreadsNow() && standingAskId(task.user_status, task.status_report) === reported.id ? reported.id : undefined;
}

/**
 * When the decision a report asks began, for its place: the report's own time when the decision is
 * new in it (its ask_since is its own turn's stamp, user-spoke.ts askSinceStamp, which a report
 * written mid-turn gets from the turn before), else the start it keeps from the reports before. Pure.
 */
function askBegan(r: StatusReport): string | undefined {
  const own = askSinceOf({ at: r.at, turn_ended_at: r.turn_ended_at });
  if (!r.ask_since || (own && Date.parse(r.ask_since) >= Date.parse(own))) return r.at;
  return r.ask_since;
}

/** A thread of the task that waits on him for a decision of its own (never a pointer to another task's ask). */
export const asksHim = (t: OrgThread): boolean => !t.closed && !t.movedTo && t.state === 'needs' && !t.askOwner;

/** The task's own session wrote what thread `t` asks (its summary's writer, else its last writer). Pure. */
export const putUpByTask = (t: Pick<OrgThread, 'reply_by' | 'by'>, taskId: string): boolean => (t.reply_by ?? t.by) === `task:${taskId}`;

/** The decision a thread waits on him for, as the task's own ask is compared with it. */
const threadWords = (t: OrgThread): DecisionWords => ({ id: t.askId, ask: threadAskText(t), ...(t.options?.length ? { options: t.options.map((o) => o.label) } : {}) });

/** A thread and the task's own ask are one decision (ask-decision.ts sameTaskDecision, the one rule). */
const sameAsThread = (t: OrgThread, ask: DecisionWords): boolean => sameTaskDecision(threadWords(t), ask);

/** A report's ask as the threads compare it: its decision id, its words, its choices. */
const reportWords = (r: StatusReport, id: string | undefined): DecisionWords => ({ id, ask: r.ask, ...(r.ask_options?.length ? { options: r.ask_options.map((o) => o.label) } : {}) });

/**
 * Put aside by someone other than him (an agent's or Walnut's snooze): out of his sight until it
 * ends, so it carries no decision meanwhile. His own snooze keeps it: he put that decision aside. Pure.
 */
export const asideNotByHim = (t: OrgThread, now: number = Date.now()): boolean => !!t.snoozed && t.snoozed.by !== 'human' && snoozedNow(t, now);

/**
 * The open thread that already carries this decision in needs, or null (threads_reply_tag on
 * only): the one that stores its id, or the one asking it in the one task's words rule
 * (sameAsThread). Never one an agent put aside (asideNotByHim): a decision on a card out of his
 * sight is asked nowhere (2026-12-15 review).
 */
export function needsThreadOf(threads: readonly OrgThread[], ask: DecisionWords | null | undefined): OrgThread | null {
  if (!replyTagNow() || !ask?.ask?.trim()) return null;
  const now = Date.now();
  return threads.find((t) => asksHim(t) && !asideNotByHim(t, now) && sameAsThread(t, ask)) ?? null;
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

/** cardDecisionId with how it was given (ask-id-words.ts): the task's id by likeness of words, the card's own as it was given, or minted. */
export function cardDecision(
  before: OrgThread | undefined, card: { ask?: string; options?: readonly string[] }, report: StatusReport | null | undefined, nowMs = Date.now(),
): { id: string; how: AskIdHow } {
  const line: DecisionWords = { ask: card.ask, ...(card.options?.length ? { options: card.options } : {}) };
  const own = asksOwn(report) ? memoryOf(report) : null;
  const last = !own && report?.last_ask && nowMs - Date.parse(report.last_ask.at) <= ASK_MEMORY_MS ? report.last_ask : null;
  const mem = own ?? last;
  if (mem && isDecisionId(mem.id) && sameOwnDecision(line, { ask: mem.ask, ...(mem.options?.length ? { options: mem.options } : {}) })) return { id: mem.id, how: 'words' };
  if (before && asksHim(before) && isDecisionId(before.askId) && sameOwnDecision(line, threadWords(before))) return { id: before.askId, how: askIdHow(before) };
  return { id: mintAskId(), how: 'certain' };
}

/**
 * Store on an open needs thread the decision id it carries (threads_reply_tag on only), with how it
 * was given (`how`, ask-id-words.ts): an id it already holds for certain stays certain. Quiet but
 * for one change event, so a status pass reads it. Never throws; true when it wrote.
 */
export async function markThreadDecision(taskId: string, threadId: string, id: string, how: AskIdHow): Promise<boolean> {
  if (!replyTagNow() || !isDecisionId(id)) return false;
  try {
    const { writeThreadsFor } = await import('./threads-store.js');
    return await writeThreadsFor(taskId, (cur) => {
      const t = cur.threads.find((x) => x.id === threadId);
      if (!t || !asksHim(t) || (t.askId === id && (how === 'words' || !askIdByWords(t)))) return { file: cur, out: false };
      return { file: { ...cur, threads: cur.threads.map((x) => (x.id === threadId ? withAskId(x, id, how) : x)) }, out: true, changed: { kind: 'updated', threadId } };
    });
  } catch {
    return false;
  }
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
    const id = isDecisionId(t.askId) ? t.askId : undefined;
    const ask = threadAskText(t)?.trim() ?? '';
    if (open ? !ask : !id) continue;
    let heAt: string | undefined;
    // His own words only: never an agent's reply on his behalf, nor one that never went.
    for (const m of t.messages) {
      if (!hisOwnMessage(m)) continue;
      if (!heAt || m.at > heAt) heAt = m.at;
    }
    out.push({ thread: t.id, ask, ...(id ? { id } : {}), open, ...(heAt ? { heAt } : {}) });
  }
  return out;
}

/**
 * The decisions the task's own threads carry in needs now, their words and their decision ids, for
 * the status question (sessions/status-thread-asked.ts decisionsUpPart): none with the experiment
 * off, or for Main and the leads, whose asks never place. Pure.
 */
export function askedOnThreads(task: Pick<Task, 'org_role' | 'threads_on'> | null | undefined, threads: readonly OrgThread[]): Array<{ ask: string; id?: string }> {
  return threadDecisionsOf(task, threads).filter((d) => d.open).map((d) => ({ ask: d.ask, ...(d.id ? { id: d.id } : {}) }));
}

/**
 * The thread an ask goes on, or null: the one named (if it can take it), else the open thread his
 * newest message was filed to, else the only open thread. `since` (when the decision began to be
 * asked): only what he wrote up to then counts, because an ask older than his message is not about
 * it (2026-11-26, a live trial: a session's standing "send me the next one", asked before he wrote,
 * was put on each thread he then opened, and every answered card read Needs you). So his newest
 * message is the newest one not after it, and the only open thread takes it unless every message
 * of his there came after it. A thread named takes it whatever the times. `decision`: the ask being
 * placed; a thread Walnut opened for another decision never takes it, nor counts as the only open
 * one (askThreadOfAnother). Pure.
 */
export function askThreadFor(threads: readonly OrgThread[], named?: string, since?: string, decision?: DecisionWords): string | null {
  const began = since ? Date.parse(since) : NaN;
  const before = (at: string) => !Number.isFinite(began) || Date.parse(at) <= began;
  const open = threads.filter((t) => openNotWaiting(t) && !(decision && askThreadOfAnother(t, decision)));
  if (named && open.some((t) => t.id === named)) return named;
  let newest: { id: string; at: string } | null = null;
  for (const t of threads) {
    if (t.movedTo) continue;
    for (const m of t.messages) if (before(m.at) && (!newest || m.at > newest.at)) newest = { id: t.id, at: m.at };
  }
  if (newest && open.some((t) => t.id === newest!.id)) return newest.id;
  return open.length === 1 && (!open[0].messages.length || open[0].messages.some((m) => before(m.at))) ? open[0].id : null;
}

/**
 * The file with `ask` placed on its thread: once per decision (a thread that already holds it keeps
 * it, unless the task now names another), and one decision per task (an older one's place goes).
 * `ask` null: the report asks nothing now, so every place goes (asked again later, it is placed
 * again by the rule); so does an ask a thread in needs already carries (needsThreadOf). The same
 * file when nothing changes. The place moves no clock: nothing he reads changed yet. Pure.
 */
export function placeAsk(file: ThreadsFile, ask: TaskAsk | null, at: string, named?: string): ThreadsFile {
  // A decision a thread already carries in needs is that thread's: no place beside it (needsThreadOf).
  if (ask && needsThreadOf(file.threads, taskAskWords(ask))) ask = null;
  const words = ask ? taskAskWords(ask) : null;
  // A thread Walnut opened for another decision never takes this one, the experiment on or off.
  const other = (t: OrgThread) => !!words && askThreadOfAnother(t, words);
  const held = ask ? file.threads.find((t) => t.reportAsk?.id === ask.id && !other(t)) : undefined;
  const namedOk = !!ask && !!named && file.threads.some((t) => t.id === named && openNotWaiting(t) && !other(t));
  const target = !ask ? null : namedOk ? named! : held ? held.id : askThreadFor(file.threads, undefined, ask.since, words!);
  const stale = file.threads.some((t) => t.reportAsk && (t.reportAsk.id !== ask?.id || other(t)));
  if (!stale && (!target || held?.id === target)) return file;
  if (!ask) return { ...file, threads: file.threads.map(withoutPlace) };
  return {
    ...file,
    threads: file.threads.map((t) => {
      if (t.id === target) return held?.id === target ? t : { ...t, reportAsk: askPlaceOf(ask, at) };
      // A thread that holds it and cannot be moved from (no other one takes it) keeps it.
      if (!target && t.reportAsk?.id === ask.id && !other(t)) return t;
      return withoutPlace(t);
    }),
  };
}

/**
 * placeAsk with the experiment ask_threads (ask-threads.ts): `scope` undefined is placeAsk itself.
 * With it, the place rule reads the threads the task may hold an ask on (a holder only, its ask
 * threads alone; never an ask thread opened for another decision), and when none takes the ask its
 * own ask thread takes it again (opened again if it closed) or `open` opens one for it. Another
 * decision's ask thread loses its place, and an ask thread with nothing left open closes. The same
 * file when nothing changes. Pure but for `open`'s new id.
 */
export function placeOnThreads(
  file: ThreadsFile, ask: TaskAsk | null, at: string, named: string | undefined, scope: AskScope | undefined,
  open: (file: ThreadsFile, ask: TaskAsk) => ThreadsFile,
): ThreadsFile {
  // Off, the write already reads the threads as readers see them then (ask-threads.ts
  // askThreadsWriteView): the threads Walnut opened that nobody wrote on are not in `file`.
  if (!scope) return placeAsk(file, ask, at, named);
  // A place on a thread that is no longer open: one closed on his word keeps it (closedOnHisWord:
  // his close stands, the ask is not put on another thread); any other close, or a move, frees it,
  // so the standing ask gets a thread again (2026-12-01, a copy of real data: an agent's close held one).
  const base = ask ? onePlace(freeClosedPlace(file, ask.id), ask.id) : file;
  const takes = (t: OrgThread) => (!scope.markedOnly || !!t.askThread) && (!t.askThread || t.askThread.id === ask?.id);
  const pool: ThreadsFile = { ...base, threads: base.threads.filter(takes) };
  const asked = ask && !needsThreadOf(pool.threads, taskAskWords(ask)) ? ask : null;
  // Its own ask thread first, so the same decision (and the experiment turned on again) finds the same thread.
  const start = asked && !pool.threads.some((t) => t.reportAsk?.id === asked.id) ? ownAskThreadAgain(pool, asked, at) ?? pool : pool;
  let placed = placeAsk(start, ask, at, named);
  if (asked && !placed.threads.some((t) => t.reportAsk?.id === asked.id)) placed = open(placed, asked);
  const inPool = new Set(pool.threads.map((t) => t.id));
  const byId = new Map(placed.threads.map((t) => [t.id, t] as const));
  let changed = placed !== pool || base !== file;
  const threads: OrgThread[] = [];
  for (const t of base.threads) {
    if (inPool.has(t.id)) { const n = byId.get(t.id); if (n) threads.push(n); continue; }
    // Another decision's ask thread keeps no place for this one.
    if (t.askThread && t.reportAsk && t.reportAsk.id !== ask?.id) { threads.push(withoutPlace(t)); changed = true; } else threads.push(t);
  }
  for (const t of placed.threads) if (!inPool.has(t.id)) threads.push(t);
  const merged = changed ? { ...file, threads } : file;
  return closeEndedAskThreads(merged, scope.reportAt, at);
}

/**
 * A close that rests on his reaction or his own words, whoever wrote it: his own close or
 * Acknowledge (`by: 'human'`), his Acknowledge the node then filed as Closed and every close of a
 * reaction of his (`reacted`, thread-ack.ts nodePlaced, threads-model.ts ackReaction,
 * held-thread-model.ts), the settled rule's close after he read it in the chat (`settled: 'chat'`,
 * thread-settle.ts), and a session's close quoting his words or covered by his Acknowledge
 * (`onHisWord`, threads-model.ts updateThread). A card he closed so never comes back for the same ask: its place
 * stays on it. Only a close Walnut or a session made with no word of his (an ended task, a
 * superseded or merged card, a day passed, an ask thread with nothing left) hands the ask on.
 * Table: tests/core/org/ask-threads.test.ts. Pure.
 */
export function closedOnHisWord(t: Pick<OrgThread, 'closed'>): boolean {
  const c = t.closed;
  return !!c && (c.by === 'human' || !!c.reacted || c.settled === 'chat' || !!c.onHisWord);
}

/** The thread holding a place that is no longer open, but not by a close on his word (placeOnThreads). */
const placeFreed = (t: OrgThread, id: string): boolean => t.reportAsk?.id === id && (!!t.movedTo || (!!t.closed && !closedOnHisWord(t)));

/**
 * One holder per decision (2026-12-01 review: with the experiment off the place moved to a thread
 * of the task's own, the thread Walnut had opened stayed out of sight still holding it, and turned
 * on again both read as the ask's card): a thread Walnut did not open for it before the one it
 * opened, the first among equals; the others lose the place, and an ask thread left with nothing
 * closes (closeEndedAskThreads). The same file when at most one holds it. Pure.
 */
function onePlace(file: ThreadsFile, id: string): ThreadsFile {
  const holders = file.threads.filter((t) => t.reportAsk?.id === id);
  if (holders.length < 2) return file;
  const keep = holders.find((t) => !t.askThread) ?? holders[0];
  return { ...file, threads: file.threads.map((t) => (t.reportAsk?.id === id && t !== keep ? withoutPlace(t) : t)) };
}

function freeClosedPlace(file: ThreadsFile, id: string): ThreadsFile {
  if (!file.threads.some((t) => placeFreed(t, id))) return file;
  return { ...file, threads: file.threads.map((t) => (placeFreed(t, id) ? withoutPlace(t) : t)) };
}

/**
 * The thread opened for this decision, its place given back: opened again if Walnut or a session
 * closed it with no word of his; one closed on his word keeps its close and holds the place there
 * (closedOnHisWord). Null when it has none. Pure.
 */
function ownAskThreadAgain(file: ThreadsFile, ask: TaskAsk, at: string): ThreadsFile | null {
  const own = file.threads.find((t) => t.askThread?.id === ask.id && !t.movedTo);
  if (!own) return null;
  const place = { reportAsk: askPlaceOf(ask, at) };
  const { closed: _closed, ...rest } = own;
  // Opened again, it is Walnut's quiet thread again from now (ask-threads.ts askThreadAsOpened).
  const back: OrgThread = own.closed && !closedOnHisWord(own) ? { ...rest, state: 'pending' as const, updatedAt: at, askThread: { ...own.askThread!, at }, ...place } : { ...own, ...place };
  return { ...file, threads: file.threads.map((t) => (t === own ? back : t)) };
}

/** The question kept on an ask thread's place, as placeAsk keeps it. */
export function askPlaceWords(ask: TaskAsk): string {
  return ask.ask.replace(/\s+/g, ' ').trim().slice(0, ASK_KEPT_MAX);
}

/** The place of `ask` on a thread: its decision id, when it was put there, and its words then (for the record). Every place is written here. Pure. */
export function askPlaceOf(ask: TaskAsk, at: string): ThreadReportAsk {
  const words = askPlaceWords(ask);
  return { id: ask.id, at, ...(words ? { ask: words } : {}) };
}

/**
 * A thread Walnut opened for a decision other than `ask` (ask-threads.ts): the mark names another id,
 * and its question is not the same decision by the one task's words rule (sameOwnDecision). It
 * takes only its own decision. Pure.
 */
export function askThreadOfAnother(t: Pick<OrgThread, 'askThread' | 'reportAsk' | 'title'>, ask: DecisionWords): boolean {
  if (!t.askThread) return false;
  if (ask.id && t.askThread.id.toLowerCase() === ask.id.toLowerCase()) return false;
  return !sameOwnDecision({ id: t.askThread.id, ask: t.reportAsk?.ask || t.title }, { ask: ask.ask });
}

/** The task's shown ask as the threads compare it. */
const taskAskWords = (a: TaskAsk): DecisionWords => ({ id: a.id, ask: a.ask, ...(a.options?.length ? { options: a.options.map((o) => o.label) } : {}) });

function withoutPlace(t: OrgThread): OrgThread {
  if (!t.reportAsk) return t;
  const { reportAsk: _gone, ...rest } = t;
  return rest as OrgThread;
}

/**
 * The threads as he reads them: the one holding the task's ask now reads needs, with that ask's id,
 * its words as the thread's `ask`, its summary leading with the question, and `heldAsk`; every other
 * thread as stored (2026-11-25, a live walk: a thread's own `ask` of an older decision stayed beside
 * the held ask's new choices and id, so its card asked the old question over the new buttons). One he
 * answered since the task asked reads as stored (his message made it working) until the task asks
 * again. A question he typed in one of its boxes is no answer: while a turn answers it (the status
 * shows no ask then), the card keeps the decision its task's report still asks (held-through-box.ts).
 * With threads_one_card off (one-card.ts) every thread reads as stored: the places are kept, unread.
 */
export function withHeldAsk<T extends OrgThread>(task: AskingTask | null | undefined, threads: readonly T[], clock?: ViewClock): Array<T & { heldAsk?: ThreadHeldAsk }> {
  // His snooze reads the time: through the view's clock when it has one (view-clock.ts).
  const snoozed = (t: T) => (clock ? clock.snoozed(t) : snoozedNow(t));
  // threads_one_card, or ask_threads (ask-threads.ts): either one reads the held ask.
  const on = (oneCardNow() || askThreadsNow()) && placesAskOnThread(task);
  const ask = on ? taskAskNow(task) : null;
  if (!ask) {
    // No ask on the status while a turn answers his question from one of a card's boxes: that card
    // keeps the decision its task's report still asks (held-through-box.ts; 2026-12-08 review, C2).
    const reported = on && threads.some((t) => !!t.reportAsk) ? reportAskOf(task?.status_report) : null;
    if (!reported) return [...threads];
    return threads.map((t) => {
      if (!openNotWaiting(t) || snoozed(t) || !t.reportAsk || repliedSinceAsk(t, askedSince(task, t, reported))) return t;
      const kept = askHeldThroughBox(task, t, reported);
      return kept ? heldOn(t, kept) : t;
    });
  }
  // A standing ask is placed under its report's decision (standingAskId); its card keeps the item's id.
  const placedId = placedAskId(task!, ask, reportAskOf(task?.status_report)) ?? ask.id;
  return threads.map((t) => {
    // Put aside by him (its Snoozed section), it reads as stored: the task's own ask still shows where it lives.
    if (!openNotWaiting(t) || t.reportAsk?.id !== placedId || snoozed(t)) return t;
    if (repliedSinceAsk(t, task?.user_status?.at ?? t.reportAsk?.at)) return t;
    return heldOn(t, ask);
  });
}

/** `t` reading as it holds `ask`: needs, the ask's id and words, its summary leading with the question, and `heldAsk`. Pure. */
function heldOn<T extends OrgThread>(t: T, ask: TaskAsk): T & { heldAsk: ThreadHeldAsk } {
  const reply = t.reply?.trim() ? t.reply : undefined;
  // What the task's own card says under the question (the ask's detail) comes with it: the card that
  // takes the ask's place reads question, detail, then the thread's summary (2026-11-29: one showed its question and nothing else).
  const more = ask.more?.trim() ? ask.more : undefined;
  const heldAsk: ThreadHeldAsk = { id: ask.id, ask: ask.ask, ...(more ? { more } : {}), ...(reply ? { reply } : {}), was: t.state };
  return { ...t, state: 'needs' as const, askId: ask.id, ask: ask.ask, reply: [ask.ask, more, reply].filter(Boolean).join('\n\n'), heldAsk, ...(ask.options ? { options: ask.options } : {}) };
}

/**
 * Today's data brought in line (at boot, and when its status is next derived): a task whose shown
 * ask is its current report's, and whose threads hold no place for it, gets the place by the same
 * rule, once per decision; a task whose report asks nothing any more loses its places. Idempotent.
 * Never throws; true when it wrote.
 */
export async function keepAskOnThread(task: AskingTask, threads?: readonly OrgThread[]): Promise<boolean> {
  if (!placesAskOnThread(task)) return false;
  // The ask a card took off the report, asked again once that card stopped asking without his
  // answer (ask-taken.ts askAgainIfCardLeft). True: the report changed; its place follows at the next derive.
  if (askTakenOf(task.status_report) && await (await import('./ask-taken.js')).askAgainIfCardLeft(task, threads)) return true;
  const now = taskAskNow(task);
  const reported = reportAskOf(task.status_report);
  // A status a step behind its report never places an older decision; none at all clears the places.
  const placedId = placedAskId(task, now, reported);
  const ask = !reported ? null : placedId ? { ...now!, id: placedId, ...(reported.since ? { since: reported.since } : {}) } : undefined;
  // ask_threads: an asking task whose ask no rule places says why, once (ask-threads.ts askNotPlaced).
  if (!now) askNotPlaced(task.id, null);
  else if (!reported) askNotPlaced(task.id, unplacedWhy(task));
  if (ask === undefined) { if (now) askNotPlaced(task.id, 'status_behind'); return false; }
  try {
    const store = await import('./threads-store.js');
    const list = threads ?? (await store.readThreads(task.id)).threads;
    // One a thread in needs already carries keeps no place (needsThreadOf): it clears like none.
    const carried = ask ? needsThreadOf(list, taskAskWords(ask)) : null;
    // And the report stops asking it, whatever door the task's own session used to put that thread in
    // needs (2026-12-15, a replay: its thread_create into needs took the place off his request card, but
    // only a card line ran askNowOnThread, so the task's ask stood on in the box at the top of the chat
    // beside the card: one decision in two places). Only a card the task's own session put up: the
    // report asks nothing afterwards, so a card that leaves needs without his answer leaves the decision
    // nowhere unless the session's next status answer asks it again, which only its own turn gives. A
    // card another session put up (a lead's) leaves the report asking (review 2026-12-15). True: the
    // report changed, its places went with it.
    if (carried && putUpByTask(carried, task.id) && await askNowOnThread(task.id, (t) => putUpByTask(t, task.id))) return true;
    const placed = ask && !carried ? ask : null;
    // ask_threads (ask-threads.ts): the same rule, run on the file as read, says whether anything moves.
    const scope = askScopeOf(task, task.status_report?.at);
    if (scope) {
      const file: ThreadsFile = { version: 1, taskId: task.id, threads: [...list] };
      const next = store.askThreadsPlaced(task.id, file, placed, new Date().toISOString(), undefined, scope);
      const wrote = next === file ? false : await store.placeTaskAsk(task.id, placed, scope);
      if (placed) askNotPlaced(task.id, placeMissing(next.threads, placed.id));
      return wrote;
    }
    if (placed ? list.some((t) => t.reportAsk?.id === placed.id && !askThreadOfAnother(t, taskAskWords(placed))) || !askThreadFor(list, undefined, placed.since, taskAskWords(placed)) : !list.some((t) => t.reportAsk)) return false;
    return await store.placeTaskAsk(task.id, placed);
  } catch (err) {
    rethrowFrozenWrite(err);
    return false;
  }
}

/** Every field that makes a report's ask: the ones a session may write itself, and what stamping adds (ask-decision.ts, user-spoke.ts). */
const ASK_FIELDS = [...OWN_ASK_FIELDS, 'ask_rev', 'ask_said', 'ask_since', 'ask_legacy_key'] as const satisfies ReadonlyArray<keyof StatusReport>;

/** The report asking nothing of its own: its state and its other words stay. Pure. */
export function withoutOwnAsk(report: StatusReport): StatusReport {
  const next: StatusReport = { ...report };
  for (const f of ASK_FIELDS) delete next[f];
  return next;
}

/**
 * The task's own ask a needs card took off its report (askNowOnThread, askOnNeedsThread), kept on
 * that report (`ask_taken`) so it is asked again, word for word, if the card stops asking without
 * his answer (ask-taken.ts). A newer report carries none: it says itself what it asks. An older
 * version keeps the field unread (a report is stored as written) and never asks it again.
 */
export interface AskTaken {
  /** The card that took it. */
  thread: string;
  /** When it took it. */
  at: string;
  /** The report's own ask as it was: its ask fields (ASK_FIELDS), stamped. */
  ask: Partial<StatusReport>;
}
type TakenReport = StatusReport & { ask_taken?: AskTaken };

/** The ask a card took off this report, or null. Pure. */
export function askTakenOf(r: StatusReport | null | undefined): AskTaken | null {
  const t = (r as TakenReport | null | undefined)?.ask_taken;
  return t && typeof t.thread === 'string' && typeof t.at === 'string' && typeof t.ask?.ask === 'string' && !!t.ask.ask.trim() ? t : null;
}

/** `next` (the report asking nothing of its own) remembering the ask of `was` that card `thread` took. Pure. */
export function takenOff(next: StatusReport, was: StatusReport, thread: string, at: string): StatusReport {
  const ask: Partial<StatusReport> = {};
  for (const f of ASK_FIELDS) if (was[f] !== undefined) (ask as Record<string, unknown>)[f] = was[f];
  return { ...next, ask_taken: { thread, at, ask } } as TakenReport;
}

/** The report asking again the ask a card took off it, as it was (its memory of it goes: it asks it). Pure. */
export function withTakenAskBack(r: StatusReport): StatusReport {
  const taken = askTakenOf(r);
  if (!taken) return r;
  const { ask_taken: _taken, last_ask: _last, ...rest } = r as TakenReport;
  return { ...rest, ...taken.ask, state: 'needs' };
}

/**
 * The ask a card took off the report, asked again as it was (ask-taken.ts askAgainIfCardLeft decides
 * when: the card stopped asking and no word of his came), in one write that checks the report is
 * still the one the card took it from, asking nothing of its own. Throws only what the write throws;
 * true when the report changed.
 */
export async function askTakenBack(taskId: string, was: StatusReport): Promise<boolean> {
  const taken = askTakenOf(was);
  if (!taken) return false;
  const { updateTaskRaw } = await import('../task-manager.js');
  const { changed } = await updateTaskRaw(taskId, (cur) => {
    const now = cur.status_report;
    // Another report, or this one asking or changed meanwhile: that one stands as it is.
    if (cur.phase === 'COMPLETE' || cur.status === 'done' || !now || now.at !== was.at || askTakenOf(now)?.at !== taken.at || asksOwnAsk(now)) return null;
    return { status_report: withTakenAskBack(now) };
  }, { emitEvent: true, source: 'status-report' });
  return changed;
}
const asksOwnAsk = (r: StatusReport): boolean => asksOwn(r);

/** Whether a report asks him a decision of the task's own (never one it folded under another task's). */
export const asksOwn = (r: StatusReport | null | undefined): r is StatusReport => !!r && r.state === 'needs' && !!r.ask?.trim() && !r.same_as && !r.decision_owner;

/**
 * A status answer on its way to the store (sessions/status-question.ts saveStatusAnswer, before its
 * decision is stamped): when its ask is the decision one of the task's threads already carries in
 * needs, it is stored asking nothing, exactly as if the session had left FOR_USER_ASK out. Never throws.
 */
export async function askOnNeedsThread(taskId: string, report: StatusReport): Promise<StatusReport> {
  if (!asksOwn(report) || !(await replyTagOn())) return report;
  try {
    const { readThreads } = await import('./threads-store.js');
    // Before stamping: the decision id is the one the session said, if any.
    const held = needsThreadOf((await readThreads(taskId)).threads, reportWords(report, readDeclared(report.ask_id, undefined).id));
    if (!held) return report;
    log.session.info('status answer: its ask is the decision a thread already carries, kept there only', { taskId, threadId: held.id });
    // Remembered as stamped against the report before it (as the caller stamps it), so it is asked
    // again as it was if that card stops asking without his answer (ask-taken.ts).
    const { getTask } = await import('../task-manager.js');
    const prev = (await getTask(taskId).catch(() => null))?.status_report;
    return takenOff(withoutOwnAsk(report), stampSaidDecision(report, prev), held.id, new Date().toISOString());
  } catch {
    return report;
  }
}

/**
 * The other order: a thread of the task was just put in needs (a card line, reply-card-decision.ts
 * applyNeedsCard), and its stored report already asked that decision. The report stops asking it
 * now, not at its next status answer (one may never come), remembering the decision so the same
 * ask later keeps its id; its place goes with it. Its times stay, so the turn's own status answer
 * still replaces it. Also run right after a status answer is stored (sessions/status-question.ts):
 * a line written while that answer was on its way (askOnNeedsThread read the threads before it)
 * meets it there, whichever lands last. Nothing is settled for him here: the decision still waits
 * on him, on the thread that asks it, so none of his words can go unread (sessions/user-spoke.ts).
 * Never throws; true when the report changed.
 */
export async function askNowOnThread(taskId: string, only?: (t: OrgThread) => boolean): Promise<boolean> {
  if (!(await replyTagOn())) return false;
  try {
    const [{ getTask, updateTaskRaw }, store] = await Promise.all([import('../task-manager.js'), import('./threads-store.js')]);
    const task = await getTask(taskId).catch(() => null);
    if (!task || !placesAskOnThread(task) || !asksOwn(task.status_report)) return false;
    // `only`: the threads that may take it (keepAskOnThread: a card the task's own session put up).
    const threads = (await store.readThreads(taskId)).threads;
    const held = needsThreadOf(only ? threads.filter(only) : threads, reportWords(task.status_report, task.status_report.ask_id));
    if (!held) return false;
    const was = task.status_report;
    const { changed } = await updateTaskRaw(taskId, (cur) => {
      // Another report came meanwhile: that one is judged when it is stored (status-question.ts runs this again then).
      if (cur.phase === 'COMPLETE' || cur.status === 'done' || cur.status_report?.at !== was.at || cur.status_report?.ask !== was.ask) return null;
      // Asking nothing of its own, stamped as every report is (ask-decision.ts): the decision stays as
      // last_ask, and the ask as it was, asked again if that card stops asking without his answer (ask-taken.ts).
      return { status_report: takenOff(stampSaidDecision(withoutOwnAsk(cur.status_report), cur.status_report), cur.status_report, held.id, new Date().toISOString()) };
    }, { emitEvent: true, source: 'status-report' });
    if (!changed) return false;
    log.task.info('reply card lines: the task\'s own ask is the decision the line put up, kept on its thread only', { taskId, threadId: held.id });
    // The thread carries the report's decision from now on, under the report's id: the one a
    // teammate's fold or pointer named (thread-held-decision.ts). Found by its words (a shared id
    // writes nothing here), so the id is given by words: no certain match for a merge (ask-id-words.ts).
    if (isDecisionId(was.ask_id) && held.askId !== was.ask_id) await markThreadDecision(taskId, held.id, was.ask_id, 'words');
    await store.placeTaskAsk(taskId, null, askScopeOf(task, was.at));
    return true;
  } catch {
    return false;
  }
}

/** Why a task that asks has no report ask to place (keepAskOnThread): a close's hold, another task's decision, or none. */
function unplacedWhy(task: AskingTask): AskNotPlacedWhy {
  if (task.user_status?.heldAsk) return 'close_hold';
  const r = task.status_report;
  return r?.state === 'needs' && r.ask?.trim() && (r.same_as || r.decision_owner) ? 'another_task' : 'no_report_ask';
}

/** Null when an open thread holds the decision; else why not (his own close keeps it on a closed one). Pure. */
function placeMissing(threads: readonly OrgThread[], id: string): AskNotPlacedWhy | null {
  const holder = threads.find((t) => t.reportAsk?.id === id);
  if (holder && !holder.closed && !holder.movedTo) return null;
  return holder && closedOnHisWord(holder) ? 'closed_by_him' : 'write_failed';
}
