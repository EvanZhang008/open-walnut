/**
 * A report that names, by its id, a question the report itself asked before and he has not answered: that one is what it asks from now on, in
 * its newest words, on the card it always had. Run before the report is read against the stored one, so the stored report asks that question
 * already and every rule of the same question put again holds as it is (open-ask-kept.ts, ask-decision.ts, ask-repeat.ts).
 *  - The question the report asked until now waits beside it (ask-beside-ask.ts), unless its very words are the ones now said to be that
 *    question's: then the task says the two are one. One id stays, the older; the other names it too (`ask_also`), so a press from a page that
 *    still draws the other answers the one there is. Its card goes into the older one's, as any two said to ask one decision do.
 *  - What he did on either meanwhile stands: an answer or a snooze he gave the one is the other's, also once the report asks the answered one no
 *    more (answeredByIts).
 * Never by likeness: an id, or the very same words, those a waiting question was asked in before it was reworded too (byEarlierWords). A question a card of the session's own asks is that card's (thread-report-ask.ts askOnNeedsThread).
 */
import type { Task } from '../types.js';
import type { StatusReport } from '../user-status.js';
import type { OrgThread, ThreadPatch, ThreadsFile } from './threads-model.js';
import { decisionSettled, hisOwnAct, type ThreadReply } from './thread-requests.js';
import { log } from '../../logging/index.js';
import { ASK_OVER, besideAsks, readDeclared, stampSaidDecision } from '../ask-decision.js';
import { askedInWords } from '../same-ask.js';
import { askFieldsOf } from '../turn-said.js';
import { snoozeOfItem, writeSnooze } from '../action-needed.js';
import { askFactsOf, closeOf, openQuestion } from '../open-ask-kept.js';
import { endHeld, heldAsks, oneHeld } from '../sessions/hold-items.js';
import { cardForBeside } from './ask-beside-ask.js';
import { decisionsAsked, endsAlone } from './ask-alike.js';
import { standsOnItsQuestion } from './ask-threads.js';
import { holdsDecisionId, sameDecisionId } from './ask-id-words.js';
import { takenAsksOf, takenOff, withoutOwnAsk, withoutTaken, withTakenAskBack } from './ask-taken-report.js';
import { stayer } from './thread-merge-way.js';
import { askPlaceOf, reportAskOf, type TaskAsk } from './thread-report-ask.js';
import { withReplies } from './thread-picked.js';
import { repliesOn } from './thread-return.js';
import { hisSnoozeRuns, threadIdNow } from './threads-model.js';

/** `shared`: the card `on` asks another question too, so this one stays on it (askedThere). */
interface Named { id: string; asked: StatusReport; on?: OrgThread; shared?: true }
/** The question of `task` that `said` names by its id, which waits beside the one its report asks: `loose` on no card, or `on` the card Walnut keeps it on. Null: none, or one that is not the report's to ask. */
function named(task: Task, said: StatusReport, threads: readonly OrgThread[]): Named | null {
  const r = task.status_report, { id } = readDeclared(said.ask_id, undefined);
  if (!r || !id || task.phase === 'COMPLETE' || task.status === 'done' || said.state !== 'needs' || !said.ask?.trim() || said.same_as || said.same_as_request) return null;
  if (r.state === 'needs' && sameDecisionId(r.ask_id, id)) return null;
  const taken = takenAsksOf(r).find((e) => sameDecisionId(e.ask.ask_id, id)), asked = besideAsks(r).find((q) => sameDecisionId(q.ask_id, id)) ?? heldAsks(r, task.result_report).find((q) => sameDecisionId(q.ask_id, id));
  if (!asked?.ask_id) return null;
  if (!taken?.thread) return { id: asked.ask_id, asked };
  const now = threadIdNow({ threads } as ThreadsFile, taken.thread), on = threads.find((t) => t.id === now && decisionsAsked(t).some((as) => holdsDecisionId(as, id)));
  if (!taken.beside || !on) return null;
  return { id: asked.ask_id, asked, on, ...(on.state === 'needs' && holdsDecisionId(on, id) && decisionsAsked(on).length === 1 ? {} : { shared: true as const }) };
}

/**
 * `said` names no question, and asks in the very words of one that waits beside the report's, or in those one that waits was asked in before it was
 * reworded, as the cards of the task record it: that one is what it asks, by its id. Else `said` as it is. Pure.
 */
function byEarlierWords(task: Task, said: StatusReport, threads: readonly OrgThread[]): StatusReport {
  const r = task.status_report, { id, isNew } = readDeclared(said.ask_id, undefined);
  if (!r || id || isNew || !said.ask?.trim() || said.same_as || said.same_as_request) return said;
  const own = openQuestion(r) ? [r] : [], beside = [...besideAsks(r), ...heldAsks(r, task.result_report)];
  if (own.some((q) => askedInWords(q.ask, said.ask))) return said;
  const its = beside.find((q) => q.ask_id && askedInWords(q.ask, said.ask)) ?? [...own, ...beside].find((q) => q.ask_id && threads.some((t) => !t.movedTo && repliesOn(t).some((x) => x.kind === 'ask' && sameDecisionId(x.askId, q.ask_id) && askedInWords(x.ask, said.ask))));
  return its ? { ...said, ask_id: its.ask_id } : said;
}

/** The card of that question asks another one too: it is put there again in its newest words, by its id, as the task's own write of the card does (undecided.ts), and the other waits on beside it. */
async function askedThere(taskId: string, one: Named, said: StatusReport): Promise<void> {
  const words: Pick<ThreadPatch, 'reply'> = said.ask_more?.trim() ? { reply: said.ask_more } : {};
  await (await import('./threads-store.js')).patchThread(taskId, one.on!.id, {
    state: 'needs', decision: one.id as `ask-${string}`, ask: said.ask!, ...words, ...(said.ask_own ? { user_kind: said.ask_own.kind, user_kind_why: said.ask_own.why } : {}),
    ...(said.ask_options?.length ? { options: said.ask_options.map((o) => ({ label: o.label, ...(o.detail ? { detail: o.detail } : {}), ...(o.recommended ? { recommended: true } : {}) })) } : {}),
  }, `task:${taskId}`, undefined, { author: true, openOnly: true });
  log.task.info('task ask: the report names a question that shares its card with another, put there in its newest words', { taskId, decision: one.id, threadId: one.on!.id });
}

/** The stored report asking `one` as its question, and what else of the task goes by the id of the question `own` it asked: with `same`, that is this one; else it waits beside. Pure. */
function reportNow(cur: Task, one: { id: string; asked: StatusReport; on?: OrgThread; twin?: OrgThread }, own: StatusReport | undefined, same: boolean, said: StatusReport, by: string): Partial<Task> {
  const r = cur.status_report!, at = new Date().toISOString(), now = Date.parse(at);
  if (!same) {
    const { own_write_at: _own, ...rest } = withoutOwnAsk(r), back = takenAsksOf(rest).find((e) => sameDecisionId(e.ask.ask_id, one.id));
    if (!back) return {};
    const asks = { ...withTakenAskBack(rest as StatusReport, back, at), ask_since: said.at };
    return { status_report: own ? takenOff(asks, withoutTaken(r, one.id), '', at) : asks, ...snoozed(cur, one, undefined, now) };
  }
  const was = own!.ask_id!, also = [...new Set([was, ...(own!.ask_also ?? []), ...(one.asked.ask_also ?? [])])].slice(0, 6);
  const its = <A extends { askId?: string }>(a: A): A => (sameDecisionId(a.askId, was) ? { ...a, askId: one.id } : a);
  return {
    // Its words, choices and times are those of the asking he has before him: only which question it is changes.
    status_report: { ...stampSaidDecision({ ...withoutTaken(r, one.id), ask_id: one.id, ask_new: undefined }, { ...one.asked, state: 'needs' }), ask_also: also },
    ...(cur.asks_answered?.length ? { asks_answered: cur.asks_answered.map(its) } : {}), ...(cur.ask_answered ? { ask_answered: its(cur.ask_answered) } : {}),
    ...snoozed(cur, one, was, now), ...oneHeld(cur.result_report, was, one.id, { at, by }),
  };
}

/** What he put aside stays aside: the snooze of the question itself, of its card, or of the one that is it (`was`), the longest. */
function snoozed(cur: Task, one: { id: string; on?: OrgThread; twin?: OrgThread }, was: string | undefined, now: number): Partial<Task> {
  const cards = [one.on, was ? one.twin : undefined].filter((t) => t && hisSnoozeRuns(t, new Date(now).toISOString())).map((t) => t!.snoozed!.until);
  const until = [one.id, was].map((id) => id && snoozeOfItem(cur.action_snoozes, id, now)).concat(cards).filter((x): x is string => !!x).sort().pop();
  return until ? { action_snoozes: writeSnooze((cur.action_snoozes ?? []).filter((s) => s.id !== was), one.id, until, now, 'human') } : {};
}

/** `t`, whose question `was` its task says is the question `id`: everything on it goes by that id, his answer too, and its place is known by the old one as well. Pure. */
function underId(t: OrgThread, was: string, id: string): OrgThread {
  const its = (x: string | undefined): boolean => sameDecisionId(x, was);
  const replies = <H extends { replies?: ThreadReply[] }>(h: H): H => (!h.replies?.some((r) => its(r.askId) || its(r.explains) || its(r.stoodUnder)) ? h
    : { ...h, replies: h.replies.map((r) => ({ ...r, ...(its(r.askId) ? { askId: id } : {}), ...(its(r.explains) ? { explains: id } : {}), ...(its(r.stoodUnder) ? { stoodUnder: id } : {}) })) });
  const messages = t.messages.map((m) => replies({ ...m, ...(its(m.answers?.ask_id) ? { answers: { ...m.answers!, ask_id: id } } : {}), ...(its(m.onQuestion?.askId) ? { onQuestion: { ...m.onQuestion, askId: id } } : {}),
    ...(its(m.took?.askId) ? { took: { ...m.took, askId: id } } : {}), ...(its(m.repick?.askId) ? { repick: { ...m.repick!, askId: id } } : {}) }));
  return { ...t, messages, ...(t.opener ? { opener: replies(t.opener) } : {}), ...(its(t.askId) ? { askId: id } : {}), ...(its(t.askThread?.id) ? { askThread: { ...t.askThread!, id } } : {}),
    ...(its(t.reportAsk?.id) ? { reportAsk: { ...t.reportAsk!, id, also: [...(t.reportAsk!.also ?? []), was] } } : {}) };
}

/** What he did about the question `id` where `t` asks it, when that ended it there. Pure. */
const hisActOn = (t: OrgThread, id: string): ThreadReply['acted'] => repliesOn(t).find((r) => r.kind === 'ask' && sameDecisionId(r.askId, id) && decisionSettled(r) && hisOwnAct(r.acted?.how))?.acted;

/** What a card holds of the message it stands on. */
const ITS_WORDS: ReadonlySet<string> = new Set<keyof OrgThread>(['reply', 'replyAt', 'reply_sid', 'lineReplyAt', 'last']);

/**
 * The card `t`, which Walnut put in needs for the question `ask` (ask-beside-ask.ts), as one its report asks there again: with nothing of his or its
 * session's on it, the quiet card it was opened as. `twin`: the card of the same question asked in other words: what he answered there is his answer here. Pure.
 */
function placedBack(t: OrgThread, ask: TaskAsk, twin: OrgThread | undefined, at: string): OrgThread {
  const { askId: _i, askIdByWords: _w, options: _o, ask: _a, needsAt: _n, userKind: _k, ...left } = t, acted = twin && hisActOn(twin, ask.id), opened = !acted && sameDecisionId(t.askThread?.id, ask.id);
  // What it was explained with then is no message of its session's: its card says what the report explains it with now.
  const rest = standsOnItsQuestion(t) ? Object.fromEntries(Object.entries(left).filter(([field]) => !ITS_WORDS.has(field))) as typeof left : left;
  const aside = [t, twin].filter((x) => x && hisSnoozeRuns(x, at)).map((x) => x!.snoozed!).sort((x, y) => (x.until < y.until ? 1 : -1))[0];
  const next: OrgThread = { ...rest, state: opened ? 'pending' : 'working', updatedAt: at, ...(opened ? { askThread: { ...t.askThread!, at } } : {}), ...(aside ? { snoozed: aside } : {}), reportAsk: { ...askPlaceOf(ask, at), ...(acted ? twin.reportAsk : {}) } };
  return acted ? withReplies(next, (r) => (r.kind === 'ask' && sameDecisionId(r.askId, ask.id) && !decisionSettled(r) ? { ...r, acted } : r)) : next;
}

/** The card that asks the question `id` for the report, or, once his act took it off both, the one whose message still asks it. */
const cardOf = (threads: readonly OrgThread[], id: string | undefined, but?: OrgThread): OrgThread | undefined => {
  const all = threads.filter((t) => t !== but && !t.movedTo);
  return all.find((t) => !t.closed && sameDecisionId(t.reportAsk?.id, id)) ?? all.find((t) => asksIn(t, id) && !!hisActOn(t, id!));
};
/** A message of `t` asks the question `id`. */
const asksIn = (t: OrgThread, id: string | undefined): boolean => repliesOn(t).some((r) => r.kind === 'ask' && sameDecisionId(r.askId, id));

/** The cards follow the report: that of `was`, the same question, goes by its id from now on, and into the question's own card, which asks it for the report again. */
async function cardsNow(taskId: string, ask: TaskAsk, kept: string | undefined, was: string | undefined): Promise<void> {
  const store = await import('./threads-store.js'), at = new Date().toISOString();
  const own = (t: OrgThread): boolean => t.id === kept && !t.closed && !t.movedTo;
  const change = (next: (t: OrgThread) => OrgThread) => (cur: ThreadsFile): ThreadsFile => { const threads = cur.threads.map(next); return threads.every((t, i) => t === cur.threads[i]) ? cur : { ...cur, threads }; };
  // By itself first: a merge reads what each card asked as it stood before.
  const named = change((t) => (was && !t.movedTo && ([t.reportAsk?.id, t.askThread?.id].some((id) => sameDecisionId(id, was)) || asksIn(t, was)) ? underId(t, was, ask.id) : t));
  if (was) await store.writeThreadsFor(taskId, (cur) => ({ file: named(cur), out: null, changed: undefined }));
  const { threads } = await store.readThreads(taskId), b = threads.find(own), a = was ? cardOf(threads, ask.id, b) : undefined;
  const back = (cur: ThreadsFile, when = at): ThreadsFile => change((t) => (own(t) ? placedBack(t, ask, a, when) : t))(cur);
  if (a && !a.closed && b) {
    const keeps = stayer(a, back({ version: 1, taskId, threads: [b] }).threads[0]!)?.id ?? b.id;
    try {
      await store.mergeThread(taskId, keeps === b.id ? a.id : b.id, keeps, `task:${taskId}`, { sameDecision: true, first: back });
      return;
    } catch (err) {
      log.task.info('task ask: two cards of one question were not joined, one of them asks it', { taskId, decision: ask.id, error: err instanceof Error ? err.message : String(err) });
    }
  }
  const on = (b ?? a)?.id;
  await store.writeThreadsFor(taskId, (cur) => ({ file: back(cur), out: null, ...(on ? { changed: { kind: 'updated' as const, threadId: on } } : {}) }));
}

/**
 * The report asks in the very words of a question he answered on a card of the task: that one is `one`, by its task's word, so his answer ends it
 * where it waits, and what the report asks beside it stays. Found on his card (ask-repeat.ts), as the report forgets an answered question once it asks
 * another. True when he had: the door that takes the report tells its task what he said.
 */
async function answeredByIts(task: Task, r: StatusReport, one: Named, said: StatusReport): Promise<boolean> {
  const his = (await (await import('../ask-repeat.js')).answeredAlready(task.id, { words: said.ask }))?.answer, was = his?.decision;
  if (!his || !was || sameDecisionId(was, one.id)) return false;
  const { updateTaskRaw } = await import('../task-manager.js'), at = new Date().toISOString(), why = his.closed ? ASK_OVER.closed : ASK_OVER.card;
  await updateTaskRaw(task.id, (cur) => (cur.phase === 'COMPLETE' || !cur.status_report ? null
    : { status_report: withoutTaken(cur.status_report, one.id, { why, at, asked: askFieldsOf(one.asked) }), ...endHeld(cur.result_report, { id: one.id, ask: one.asked.ask }, { at, by: 'human', note: why }) }), { source: 'status-report' });
  log.task.info('task ask: the report names an older question in the words of one he answered, which ends both', { taskId: task.id, decision: one.id, was, threadId: his.threadId });
  const ask = reportAskOf({ ...one.asked, at: r.at, state: 'needs' });
  if (ask) await cardsNow(task.id, ask, one.shared ? undefined : one.on?.id, was);
  // The other question of its card waits on there.
  const alone = one.shared && endsAlone(one.on!, one.id);
  if (alone) await (await import('./threads-store.js')).patchThread(task.id, one.on!.id, alone, `task:${task.id}`, undefined, { openOnly: true });
  return true;
}

/** `said`: as it reads against the report changed so, a reason it gives for the question asked until now by that one's id. `answered`: he answered that one, now the same, in the chat, where no card holds what he said (a card's answer: same-ask-tree.ts refuseSameAsk). */
export interface NamedAgain { said: StatusReport; answered?: true }

/**
 * Makes the stored report of `taskId` ask the question `said` names by its id, when that is one it asked before and waits on him still (the rule
 * above). Null: nothing changed. Never throws.
 */
export async function askNamedAgain(taskId: string, given: StatusReport, retry = true): Promise<NamedAgain | null> {
  if (given.state !== 'needs' || !given.ask?.trim()) return null;
  try {
    const [{ getTask, updateTaskRaw }, store] = await Promise.all([import('../task-manager.js'), import('./threads-store.js')]);
    const task = await getTask(taskId), r = task.status_report, { threads } = await store.readThreads(taskId);
    const said = byEarlierWords(task, given, threads), one = named(task, said, threads), close = closeOf(said, r, task), asIs = said === given ? null : { said };
    // A reason that ends none of several is refused by its door, which changes nothing.
    if (!r || !one || (close.line && !close.stored)) return asIs;
    const own = openQuestion(r) && !!r.ask_id && !r.same_as && !r.decision_owner ? r : undefined, same = !!own && askedInWords(said.ask, own.ask);
    if (!same && await answeredByIts(task, r, one, said)) return { said };
    // Said to be the one the report asks now too, that one goes by its id first, so its own card gives way to the one they share.
    if (one.shared) { await askedThere(taskId, one, said); if (!same) return { said }; }
    const kept = one.shared ? undefined : one.on;
    const twin = same ? cardOf(threads, own.ask_id) : undefined;
    // The hold alone asks it: the report takes it from there by its id (sessions/hold-items.ts idBesideHeld).
    if (!same && !takenAsksOf(r).some((e) => sameDecisionId(e.ask.ask_id, one.id))) return asIs;
    const did = own ? await askFactsOf(task, own as StatusReport & { ask: string }) : {}, over = did.onCard || did.inChat || did.closed || !!did.forHim;
    // One that is over waits nowhere (open-ask-kept.ts askFactsOf).
    const beside = same || !over ? own : undefined;
    const { changed, task: now } = await updateTaskRaw(taskId, (cur) => {
      if (cur.phase === 'COMPLETE' || cur.status_report?.at !== r.at || cur.status_report.ask_id !== r.ask_id) return null;
      return reportNow(cur, { ...one, on: kept, twin }, beside, same, said, `task:${taskId}`);
    }, { source: 'status-report' });
    // The report moved since it was read (his answer just took its question off it): judged once more as it stands now.
    if (!changed) return retry ? await askNamedAgain(taskId, given, false) : asIs;
    log.task.info('task ask: the report names a question it asked before, which it asks again', { taskId, decision: one.id, ...(same ? { was: own!.ask_id } : {}) });
    const ask = reportAskOf(now!.status_report);
    if (ask) await cardsNow(taskId, ask, kept?.id, same ? own!.ask_id : undefined);
    // Over by this very report's word, it needs no card of its own to wait on.
    if (beside && !same && !close.last) await cardForBeside(now!, beside);
    return { said: beside && !same && close.last ? { ...said, close_ask: beside.ask_id } : said, ...(same && (did.onCard ? !twin : did.inChat) ? { answered: true } : {}) };
  } catch (err) {
    log.task.warn('task ask: a question the report asked before was not brought back by its id', { taskId, error: err instanceof Error ? err.message : String(err) });
    return null;
  }
}
