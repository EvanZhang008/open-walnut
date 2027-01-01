/**
 * A send of his that names a thread and reached the server late (held-press.ts): whether his words or his
 * pick would answer a question he never saw. One that already answered (its receipt was lost) stands.
 */
import { answerFollowUp } from './follow-up-answer.js';
import { acksAnswered } from './ack-of-answered.js';
import { answersAnother } from './held-press.js';
import { isDecisionAck } from './decision-ack.js';
import { idOverPlace, offersNoSuchPick, placeOf } from './pressed-question.js';
import { holdsChoice } from './choice-thread-model.js';
import { keepsItem } from './kept-served.js';
import { holdsLetter } from './letter-thread-model.js';
import { askHereOf, withHeldAsk } from './thread-report-ask.js';
import { readThreads, threadHolder } from './threads-store.js';
import { QUESTION_ANSWERED, QUESTION_REWORDED, questionSaid, type BoxRef, type PressRef } from './box-ref.js';
import { askFormFrom } from '../user-status.js';
import type { OrgThread } from './threads-model.js';
import type { Task } from '../types.js';

export async function lateSendAnswersAnother(send: { taskId: string; threadId: string; text: string; person: boolean; clientId: string; at: string; press?: PressRef | undefined; box?: BoxRef | undefined }): Promise<boolean> {
  const { taskId, threadId, text, person, clientId } = send;
  const thread = (await readThreads(taskId)).threads.find((t) => t.id === threadId);
  // Typed in a box, his words are about that box; a place that gives way to the id beside it is none (pressed-question.ts idOverPlace).
  if (!thread || (send.box && !idOverPlace(thread, send.press, placeOf(send.box))) || !answersAnother(thread, send.at, text, send.press)) return false;
  return !(await answerFollowUp({ taskId, text, person, threadId, clientId, confirmOnly: true }));
}

const wordsOf = (ask: string | undefined, options: ReadonlyArray<{ label: string }> | undefined): string => questionSaid(ask, (options ?? []).map((o) => o.label));

/**
 * The question `id` of the card `t` (as he reads it) in the words that ask it now: a card's own; for its task's question, the
 * ones the card shows and its report's, both as the status words them (askFormFrom, a long one cut) and as the report does, for
 * the card changes from the one to the other as a turn starts or ends. Never the place a card keeps for such a question: it has
 * the words of the day it was put there. None: nothing says it now, so nothing tells it was reworded. Pure.
 */
function askedNow(task: Task | undefined, t: OrgThread & { heldAsk?: { id: string } }, id: string): string[] {
  const drawn = t.state === 'needs' && (t.askId === id || t.heldAsk?.id === id) ? [wordsOf(t.ask, t.options)] : [];
  if (drawn.length && !t.heldAsk) return drawn;
  const r = task?.status_report, place = t.reportAsk?.id;
  if (!(place === id || drawn.length) || r?.state !== 'needs' || !r.ask || askHereOf(task)?.id !== place) return drawn;
  const form = askFormFrom(r.ask, r.ask_kind, r.ask_options, r.ask_more);
  return [...drawn, wordsOf(form.summary, form.options), wordsOf(r.ask, r.ask_options)];
}

/**
 * His Acknowledge is of a question the thread asks in other words now than his card drew (box-ref.ts PressRef.saw): the doors
 * that can answer him refuse it, and one that cannot files none of it (thread-capture.ts ackedNothing). `key`: the send's own
 * id; one filed already stands, for its receipt was lost on the way.
 */
export async function acksUnreadThere(send: AnswerSend): Promise<boolean> {
  return send.press?.saw !== undefined && await ackRefused(send) === QUESTION_REWORDED;
}

/**
 * Why his Acknowledge is not sent, for sendRefused: he has answered that question (ack-of-answered.ts), or
 * it is asked in other words now. Nothing of it is filed and the task is told nothing. Undefined: it goes.
 */
async function ackRefused(send: AnswerSend): Promise<string | undefined> {
  const { taskId, threadId, text, press, box, key } = send;
  if (!taskId || !threadId || !isDecisionAck(text)) return undefined;
  const at = await cardOf(taskId, threadId);
  if (!at || (key && at.t.messages.some((m) => m.key === key))) return undefined;
  // A place that names another question than the id beside it is none (pressed-question.ts idOverPlace).
  if (acksAnswered(at.t, { press, box: idOverPlace(at.t, press, placeOf(box)) ? undefined : box })) return QUESTION_ANSWERED;
  const now = press?.saw !== undefined && press.ask !== undefined ? askedNow(at.task, at.t, press.ask) : [];
  return now.length > 0 && !now.includes(press!.saw!) ? QUESTION_REWORDED : undefined;
}

/**
 * Why what he sends is not sent, for every door that can answer him: his Acknowledge (ackRefused), an option the question it
 * names never offered (pressed-question.ts offersNoSuchPick), or an id the card does not know beside the place of a question it
 * holds (idOverPlace). Nothing is written. Undefined: it goes.
 */
export async function sendRefused(send: AnswerSend): Promise<string | undefined> {
  const { taskId, threadId, press, box, key } = send, picks = press?.pick !== undefined;
  if (!picks && !(box && press?.ask !== undefined)) return ackRefused(send);
  const at = taskId && threadId ? await cardOf(taskId, threadId) : undefined;
  if (!at || (key && at.t.messages.some((m) => m.key === key))) return undefined;
  if (idOverPlace(at.t, press, placeOf(box)) === 'unknown' || offersNoSuchPick(at.t, press)) return QUESTION_REWORDED;
  return picks ? undefined : ackRefused(send);
}

interface AnswerSend { taskId: string | undefined; threadId: string | undefined; text: string; press: PressRef | undefined; box?: BoxRef | undefined; key?: string | undefined }
/** The card a send names, as he reads it: the task's own, or the one of a task below. */
async function cardOf(taskId: string, threadId: string): Promise<{ task: Task | undefined; t: OrgThread & { heldAsk?: { id: string } } } | undefined> {
  const { getTask } = await import('../task-manager.js');
  const read = async (id: string) => {
    const task = await getTask(id).catch(() => undefined);
    const t = withHeldAsk(task, (await readThreads(id)).threads).find((x) => x.id === threadId && !x.movedTo);
    return t && { task, t };
  };
  const below = async () => { const at = await (await import('./thread-popup.js')).elsewhereThread(taskId, threadId).catch(() => null); return at ? read(at.node) : undefined; };
  return (await read(taskId)) ?? (await below());
}

/** For how long after its start this server waits for a host's link before it answers for that host: the page's socket is back first. */
const LINK_UP_MS = 120_000;

/**
 * A late send on a thread that waits with a letter or a Board choice, which the session's host may have
 * taken while this server was away: answered here too, the session would read his words twice (the answer
 * goes to it as a message of its own). `there`: its host has the line, and its record settles the question
 * when it arrives (delivered-send-filing.ts). `ask-again`: the link is not up yet, the page asks once more.
 */
export async function lateAnswerAtHost(send: { taskId: string; threadId: string; sessionId: string; host?: string | null; lineUuid: string; messageId: string }): Promise<'there' | 'ask-again' | 'no'> {
  const t = (await threadHolder(send.taskId, send.threadId))?.thread;
  if (!t || !(holdsLetter(t) || keepsItem(t, 'letter') || holdsChoice(t) || keepsItem(t, 'choice'))) return 'no';
  const { lineTakenByHost } = await import('../sessions/resend-already-ran.js');
  const at = await lineTakenByHost({ sessionId: send.sessionId, host: send.host, lineUuid: send.lineUuid, messageIds: [send.messageId] });
  if (at === 'taken') return 'there';
  return at === 'unasked' && process.uptime() * 1000 < LINK_UP_MS ? 'ask-again' : 'no';
}
