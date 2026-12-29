/**
 * A send of his that names a thread and reached the server late (held-press.ts): whether his words or his
 * pick would answer a question he never saw. One that already answered (its receipt was lost) stands.
 */
import { answerFollowUp } from './follow-up-answer.js';
import { answersAnother } from './held-press.js';
import { holdsChoice } from './choice-thread-model.js';
import { keepsItem } from './kept-served.js';
import { holdsLetter } from './letter-thread-model.js';
import { readThreads, threadHolder } from './threads-store.js';
import type { PressRef } from './box-ref.js';

export async function lateSendAnswersAnother(send: { taskId: string; threadId: string; text: string; person: boolean; clientId: string; at: string; press?: PressRef }): Promise<boolean> {
  const { taskId, threadId, text, person, clientId } = send;
  const thread = (await readThreads(taskId)).threads.find((t) => t.id === threadId);
  if (!thread || !answersAnother(thread, send.at, text, send.press)) return false;
  return !(await answerFollowUp({ taskId, text, person, threadId, clientId, confirmOnly: true }));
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
