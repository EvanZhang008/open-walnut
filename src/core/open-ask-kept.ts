/**
 * An open question to the user outlives a report that asks nothing (2026-12-24: a task's report asked him to decide; four
 * minutes later it wrote where the work stood, asking nothing, and Walnut closed the card of the question with no reason,
 * so it was gone and nobody told him why). THE rule for when the question a task's report asks is over, for both writers of
 * a report (sessions/report-set.ts, sessions/status-question.ts):
 *  1. he answered: a pick or words on its card or in its box, a message of his in the task's chat since it was asked, an answer
 *     given for him, or his own close of its card (thread-report-ask.ts closedOnHisWord, as for a question a card took).
 *     A message in the chat that names no question ends it here alone (ASK_OVER.chat): where a refused close left it to him, it
 *     is asked there from then on (sessions/hold-items.ts heldAfterReport);
 *  2. the agent says it is over and why (`close_why`, org/thread-node-close.ts closeWhyOf: the one field for that), and which one it means where several wait (closeOf);
 *  3. he set the task's line himself.
 * Else it stays. A report that asks nothing keeps it as it was asked, every field of it (what he put aside stays so: its id does not move), beside the new report's own words, so the task
 * reads Needs you by the report as before (user-status.ts openAskOf) and its card keeps its place. A report that asks another question leaves it on
 * a card of its own, and both wait on him (org/ask-beside-ask.ts): Walnut never guesses that one replaces the other.
 *
 * What the new report said of the work itself (done, waiting on its lead, working) stays beside the question, for its lead
 * and whoever asks where the work stands (turn-said.ts).
 *
 * How it ended goes on the memory of the decision (`last_ask.over`), and from there on its card (org/ask-threads.ts).
 * A question kept on another place (`decision_owner`) is that place's to end, but for one a card of the task's own holds now
 * (thread-report-ask.ts askHereOf: that place went out of his sight): it is kept as any other, with the place it was left to,
 * so it is left to it again once he sees it (2026-12-27: the next report dropped it, and no card asked him anywhere).
 */
import type { Task } from './types.js';
import type { StatusReport } from './user-status.js';
import { answerContextOf, ASK_OVER, askedOnCard, besideAsks, handedTo, memoryOf, readDeclared, sentTwice, stampSaidDecision, type AskOver } from './ask-decision.js';
import { answerFor, answersOf, askedInWords, foldOfReport, type AskAnswer } from './same-ask.js';
import { besideQuestion } from './turn-said.js';
import { sameDecisionId } from './org/ask-id-words.js';
import { askTakenOf } from './org/ask-taken-report.js';
import { closeWhyOf } from './org/thread-node-close.js';
import { asksBeside, heldAsks, heldItems } from './sessions/hold-items.js';
import { openOwed } from './peers/structured-reply.js';

/** What he did about the open question since it was asked. */
export interface AskFacts { /** A card of the task's own holds it now. */ onOwnCard?: boolean; /** His page shows it as the question of the task it names (same-ask.ts SameAskFold). */ onOther?: boolean; /** On its card, or in words that name it. */ onCard?: boolean; inChat?: boolean; /** He closed its card. */ closed?: boolean; /** Who answered it for him. */ forHim?: string; /** This report put that very question, and it is asked elsewhere from now on: on `card` of the task's own, or by the `node` it was handed to (their titles). */ takenBy?: { card?: string; node?: string } }

/** The report asks him a question that can be lost: never a line he wrote himself. Pure. */
export function openQuestion(r: StatusReport | null | undefined): r is StatusReport & { ask: string } {
  return r?.state === 'needs' && !!r.ask?.trim() && !r.kindless_ask && r.by !== 'human';
}

/** The report leaves its question to another place, which holds it unless a card of the task's own does. Pure. */
export const leftElsewhere = (r: StatusReport): boolean => !!r.decision_owner && !r.decision_owner.apart;

/** The report asks him something of its own. Pure. */
const asks = (r: StatusReport): boolean => r.state === 'needs' && !!r.ask?.trim();

/** Whether `report` no longer asks the question `prev` asks: only then are the facts read. In its very words under another id, the task says it is that earlier decision: he is asked once. Pure. */
export const leavesQuestion = (report: StatusReport, prev: StatusReport | null | undefined): prev is StatusReport & { ask: string } =>
  openQuestion(prev) && !(asks(report) && (asksItAgain(report, prev) || (askedInWords(report.ask, prev.ask) && !readDeclared(report.ask_id, undefined).isNew)));

/** What a report's `close_why` ends (closeOf). */
export interface CloseOf {
  /** The question the report before asked. */
  last?: true;
  /** One that waits beside it, on no card of the task (org/ask-beside-ask.ts) or asked by a refused close (sessions/hold-items.ts). */
  beside?: { id: string; ask: string };
  /** It ends nothing: one line for its writer that says why, and how to end the one it means. */
  line?: string;
  /** With `line`: the report is stored all the same. `over`: the question it names was over already. */
  stored?: true;
  over?: true;
  /** With `line`: the card that asks it. */
  card?: string;
  /** With `line`: the id it names, of no question the report asks or keeps; the task's other records may know it (closeFor). */
  unknown?: string;
}

type Answered = Pick<Task, 'ask_answered' | 'asks_answered' | 'due_date'> & Partial<Pick<Task, 'result_report'>>;
const onCardLine = (id: string, card: string, how = 'Close that card with close_why'): string => `close_why ended nothing: ${id} waits on the user on card ${card}. ${how}.`;

/**
 * Which question the `close_why` of `report` ends: the one its writer names (`close_ask`), else the only one that waits on no other card. With several and
 * none named it ends none: a guess would take the newer one from him. Nor does it end, unnamed, one that a refused close asks alone: he may
 * have answered another one meanwhile, which is the one it speaks of. One on a card of its own ends by closing that card; one answered for
 * him (`task`) waits no more. Pure.
 */
export function closeOf(report: StatusReport, prev: StatusReport | null | undefined, task?: Answered): CloseOf {
  if (!closeWhyOf(report.close_why)) return {};
  const again = asks(report) && asksItAgain(report, prev);
  // On a card of its own, or on none: beside the report's own, or kept by a refused close.
  const onCards = besideAsks(prev).filter((b) => !!b.thread), none = asksBeside(prev, task?.result_report).filter((b) => !!b.ask_id);
  const now = asks(report) && !again ? [...onCards, ...none].find((b) => asksItAgain(report, b)) : undefined;
  const own = openQuestion(prev) && !answerFor(answersOf(task), prev.ask, Date.now(), answerContextOf(prev, task?.due_date)) ? [prev] : [];
  const waits: StatusReport[] = [...(again ? [] : own), ...none.filter((b) => b !== now)], named = report.close_ask;
  const asksNow = again ? prev! : now, asked = (r: StatusReport): CloseOf => ({ stored: true, line: `close_why was not used: this report asks that same question (${r.ask_id ?? 'in its very words'}) again, so it still waits on the user. Over? Send a working or waiting report with close_why, led by its id where he is asked several.` });
  const said = waits.map((r) => `${r.ask_id ?? 'the last one'} "${r.ask!.replace(/\s+/g, ' ').slice(0, 80)}"`).join('; ');
  const ends = (r: StatusReport): CloseOf => (r === prev ? { last: true } : { beside: { id: r.ask_id!, ask: r.ask! } });
  if (named) {
    const hit = waits.find((r) => sameDecisionId(r.ask_id, named));
    if (hit) return ends(hit);
    const card = onCards.find((b) => sameDecisionId(b.ask_id, named))?.thread;
    if (card) return { stored: true, line: onCardLine(named, card), card };
    if (asksNow && sameDecisionId(asksNow.ask_id, named)) return asked(asksNow);
    return { unknown: named, line: `close_why names ${named}, which is no question of this task that waits on the user. Send it again without close_why.${said ? ` Waiting: ${said}.` : ''}` };
  }
  if (again) return asked(prev!);
  if (waits.length > 1) return { line: `close_why must say which question is over, and nothing ended: ${said}. Start it with that id ("ask-...: why").` };
  const [last] = waits;
  if (last && last !== prev && heldAsks(prev, task?.result_report).some((h) => h.ask_id === last.ask_id)) return { stored: true, line: `close_why ended nothing: it names no question, and ${said} still waits on the user. Over? Send a working or waiting report with ask_id ${last.ask_id} and close_why.` };
  return last ? ends(last) : {};
}

/**
 * closeOf for both writers, by every record of the task: an id its report keeps no more may be of a question that waits on a card or in the hold of a refused close, or of one
 * that is over already (answered, or closed). Neither keeps the report out: only an id nobody knows does.
 */
export async function closeFor(task: Answered & Pick<Task, 'id' | 'session_id' | 'session_ids' | 'asks_withdrawn' | 'result_report'>, report: StatusReport, prev: StatusReport | null | undefined): Promise<CloseOf> {
  const close = closeOf(report, prev, task), id = close.unknown;
  if (!id && !close.card) return close;
  const [{ readThreads }, { hadByAnother }, { asksHim, endOnCard }] = await Promise.all([import('./org/threads-store.js'), import('./org/card-decision.js'), import('./org/ask-alike.js')]);
  const threads = (await readThreads(task.id).catch(() => null))?.threads ?? [];
  if (!id) { const on = threads.find((t) => t.id === close.card); return on ? { ...close, line: onCardLine(report.close_ask!, on.id, endOnCard(on, report.close_ask!)) } : close; }
  const cards = threads.filter((t) => sameDecisionId(t.reportAsk?.id, id) || hadByAnother([t], id)), waits = cards.find((t) => asksHim(t));
  if (waits) return { stored: true, line: onCardLine(id, waits.id, endOnCard(waits, id)) };
  // A thing a refused close keeps that the report never asked: its end is the hold's all the same.
  const [left] = heldItems(openOwed(task.result_report), { id });
  if (left) return { beside: { id, ask: left } };
  return cards.length > 0 || await overHere(task, id, prev) ? { stored: true, over: true, line: `close_why was not used: ${id} was over already.` } : close;
}

type Asker = Answered & Pick<Task, 'id' | 'session_id' | 'session_ids' | 'asks_withdrawn' | 'result_report'>;
/** `id` is of a question of the task that is over, by a record of it off its cards: an answer, a withdrawal, the end a close left it with, words of his that name it. */
const overHere = async (task: Asker, id: string, prev: StatusReport | null | undefined): Promise<boolean> =>
  [prev?.last_ask?.id, ...answersOf(task).map((a) => a.askId), ...(task.asks_withdrawn ?? []).map((w) => w.askId), ...(task.result_report?.owed?.ended ?? []).map((e) => e.id)].some((x) => sameDecisionId(x, id))
  || !!(await (await import('./sessions/person-inputs.js')).personInputAtOf(task, [id], true));

/** The line for the writer of `said` when the id it names for its question was not used: `report`, as stored, asks under another id, or nothing. Undefined: the question goes by that id, here or on the card or the task that asks it. */
export async function idUnused(task: Asker, said: StatusReport, report: StatusReport, prev: StatusReport | null | undefined): Promise<string | undefined> {
  const { id } = readDeclared(said.ask_id, undefined), asksIt = asks(report);
  // With `same_as` the id says which question goes to that card.
  if (said.state !== 'needs' || !id || said.same_as || said.same_as_request || (asksIt && sameDecisionId(report.ask_id, id)) || report.decision_owner || report.handed_ask) return undefined;
  const [{ readThreads }, { hadByAnother }, { asksHim }, { askMarkId }] = await Promise.all([import('./org/threads-store.js'), import('./org/card-decision.js'), import('./org/ask-alike.js'), import('./org/ask-thread-mark.js')]);
  const threads = (await readThreads(task.id).catch(() => null))?.threads ?? [];
  // A card asks it for the task.
  if (hadByAnother(threads.filter(asksHim), id)) return undefined;
  const over = threads.some((t) => sameDecisionId(askMarkId(t), id)) || hadByAnother(threads, id) || await overHere(task, id, prev);
  return `ask_id ${id} was not used: ${over ? 'that question is over' : 'no question of this task has that id'}.${asksIt && report.ask_id ? ` The user is asked ${report.ask_id}.` : ''}`;
}

/**
 * `report` as it is stored after `prev`: with the open question kept on it (`kept`), to be kept beside the one it asks (`beside`), or with how it ended (`over`). `by`: the task
 * that writes it, for a question it ends with `close_why` (never stored on the report). Pure.
 */
export function withOpenQuestion(report: StatusReport, prev: StatusReport | null | undefined, facts: AskFacts, by: string, at: string): { report: StatusReport; kept?: true; beside?: true; over?: AskOver } {
  const { close_why, close_ask: _which, ...said } = report;
  if (!leavesQuestion(said, prev) || ((leftElsewhere(prev) || facts.onOther) && !facts.onOwnCard)) return { report: said };
  const why = closeWhyOf(close_why);
  const end = (over: Omit<AskOver, 'at'>) => ({ report: said, over: { ...over, at } });
  if (facts.onCard) return end({ why: ASK_OVER.card });
  if (facts.forHim) return end({ why: `Answered for you by ${facts.forHim}.` });
  if (why) return end({ why, by });
  if (facts.takenBy) { const { card, node } = facts.takenBy; return card || node ? end({ why: card ? askedOnCard(card) : handedTo(node!) }) : { report: said }; }
  if (facts.closed) return end({ why: ASK_OVER.closed });
  if (facts.inChat) return end({ why: ASK_OVER.chat });
  if (report.by === 'human') return end({ why: ASK_OVER.set });
  return asks(said) ? { report: said, beside: true } : { report: besideQuestion(said, prev), kept: true };
}

/**
 * withOpenQuestion for both writers, once what the report asks went where it said: `given` is the report as it was said, `report`
 * what is left of it when a card of the task's own took its question (thread-report-ask.ts askOnNeedsThread) or it was handed to a
 * node above (handed-asks.ts). Run before that, the report still asks, reads as a new question in place of the open one, and
 * then asks nothing: the open one was gone, unanswered (2026-12-29, at a turn's end).
 */
export async function keepOpenQuestion(task: Parameters<typeof askFactsOf>[0], given: StatusReport, report: StatusReport, prev: StatusReport | null | undefined, by: string): Promise<ReturnType<typeof withOpenQuestion>> {
  if (!leavesQuestion(report, prev)) return withOpenQuestion(report, prev, {}, by, report.at);
  const facts = await askFactsOf(task, prev), takenBy = asksThatAgain(given, report, prev) ? await takerOf(task.id, report) : undefined;
  return withOpenQuestion(report, prev, { ...facts, ...(takenBy ? { takenBy } : {}) }, by, report.at);
}

/** `given` puts the question `was` asks, or asked last: by the id it said, or with none said, word for word; said to be "new", only where it is that very write again (sentTwice). Never by likeness. Pure. */
export function asksItAgain(given: StatusReport, was: StatusReport | null | undefined): boolean {
  const before = openQuestion(was) ? { id: was.ask_id, ask: was.ask, kind: was.ask_kind, options: was.ask_options?.map((o) => o.label) } : was?.last_ask, said = readDeclared(given.ask_id, undefined);
  if (!before || !given.ask?.trim()) return false;
  return said.id ? sameDecisionId(said.id, before.id) : askedInWords(given.ask, before.ask) && (!said.isNew || sentTwice(was!, given));
}

/**
 * `given` with the mark that the task asks it knowing his words (StatusReport.ask_heard), where it puts the question `prev` asks: while a report asks a
 * question, his words to it are no answer any more (ask-repeat.ts), so the doors say nothing of them the next time it is said. Pure.
 */
export const heardCarried = (given: StatusReport, prev: StatusReport | null | undefined): StatusReport =>
  prev?.ask_heard && !given.ask_heard && openQuestion(prev) && asksItAgain(given, prev) ? { ...given, ask_heard: true } : given;

/** `given` put the question `prev` asks (asksItAgain), or its card took it under that id. Pure. */
const asksThatAgain = (given: StatusReport, report: StatusReport, prev: StatusReport & { ask: string }): boolean =>
  asksItAgain(given, prev) || (!!given.ask?.trim() && sameDecisionId(askTakenOf(report)?.ask.ask_id, prev.ask_id));

/** Who asks now what the report put: the card of the task's own that took it, else the node it was handed to. */
async function takerOf(taskId: string, report: StatusReport): Promise<{ card?: string; node?: string }> {
  if (report.handed_ask) {
    const node = (await (await import('./task-manager.js')).getTask(report.handed_ask.taskId).catch(() => null))?.title;
    return node ? { node } : {};
  }
  const thread = askTakenOf(report)?.thread;
  const card = thread && (await (await import('./org/threads-store.js')).readThreads(taskId).catch(() => null))?.threads.find((t) => t.id === thread)?.title;
  return card ? { card } : {};
}

/**
 * `report`, as withOpenQuestion left it (`open`), with the decision it asks: a kept question is the one it was, never one the
 * session names now (its id told as said would be another item of his list); any other is stamped (ask-decision.ts), and
 * remembers how the decision `prev` asked ended. `answered`: the task's answers (stampAskDecision). `held`: the id of the question
 * a refused close keeps, or a card that asks it no more, where it asks that one again (sessions/hold-items.ts idBesideHeld, org/thread-report-ask.ts idOnItsCard). Pure.
 */
export function askStamped(said: StatusReport, prev: StatusReport | null | undefined, { kept, over, answered }: { kept?: true; over?: AskOver; answered?: readonly AskAnswer[] }, held?: string): StatusReport {
  if (kept && said.ask_id) return said;
  const stamped = stampSaidDecision(said, prev, { answered });
  const report: StatusReport = held && stamped.ask_id !== held ? { ...stamped, ask_id: held } : stamped;
  const memory = over ? report.last_ask ?? memoryOf(prev) : null;
  return memory ? { ...report, last_ask: { ...memory, over } } : report;
}

/** What he did about the question the task's report asks (`prev`), read from its card, the chat of each session the task had, and its answers. What cannot be read is no answer. */
export async function askFactsOf(task: Pick<Task, 'id' | 'session_id' | 'session_ids' | 'ask_answered' | 'asks_answered' | 'due_date'> & Partial<Pick<Task, 'user_status'>>, prev: StatusReport & { ask: string }): Promise<AskFacts> {
  const { answerFor, answersOf } = await import('./same-ask.js');
  const { isAskThread, isCardOfAsk, repliedSinceAsk } = await import('./org/ask-threads.js');
  const { cardsShowAsks, closedOnHisWord } = await import('./org/thread-report-ask.js');
  const { listSessionsForTasks } = await import('./session-tracker.js');
  const { decisionSinceOf } = await import('./sessions/user-spoke.js');
  const { reportQuestionIds, spokeTimes } = await import('./sessions/person-inputs.js');
  const since = decisionSinceOf(prev) ?? prev.at;
  const given = answerFor(answersOf(task), prev.ask, Date.now(), answerContextOf(prev, task.due_date));
  const { readThreads } = await import('./org/threads-store.js');
  const file = await readThreads(task.id).catch(() => null), threads = file?.threads ?? [];
  // What he typed on a card reaches the session too, about that card: only the chat's own input counts as said in the chat.
  const sessions = await listSessionsForTasks(new Set([task.id]), new Set([task.session_id, ...(task.session_ids ?? [])].filter((x): x is string => !!x))).catch(() => []);
  const spoke = (named: boolean): boolean => spokeTimes(sessions, threads, reportQuestionIds(prev), named).some((at) => Date.parse(at) > Date.parse(since));
  // With neither switch on, a card keeps the place of a question it does not show him.
  const shown = cardsShowAsks();
  return {
    // Unread, it is kept: asked twice at worst, never nowhere.
    onOwnCard: !file || threads.some((t) => !!t.reportAsk && t.reportAsk.id === prev.ask_id && !t.movedTo),
    onOther: !!prev.same_as && !prev.decision_owner && foldOfReport(task.user_status?.sameAsk, prev.at),
    onCard: threads.some((t) => (shown && t.reportAsk?.id === prev.ask_id && repliedSinceAsk(t, since)) || t.messages.some((m) => !!m.answers && m.answers.ask_id === prev.ask_id && !m.answers.stale && !m.delivery?.withdrawn && m.at > since)) || spoke(true),
    // A press on a card goes through his chat too: it says only what it answers, there (sessions/person-inputs.ts).
    inChat: spoke(false),
    // A card of something else that keeps the question's place shows it at times: its close is read as it is made (sessions/decision-twins.ts endsShown).
    closed: shown && threads.some((t) => isAskThread(t) && isCardOfAsk(t, prev.ask_id) && !t.movedTo && closedOnHisWord(t) && t.closed!.at > since),
    ...(given ? { forHim: given.byTitle || 'another task' } : {}),
  };
}
