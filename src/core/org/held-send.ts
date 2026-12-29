/**
 * A send of his that names a thread and reached the server late (held-press.ts): whether his words or his
 * pick would answer a question he never saw. One that already answered (its receipt was lost) stands.
 */
import { answerFollowUp } from './follow-up-answer.js';
import { answersAnother } from './held-press.js';
import { readThreads } from './threads-store.js';
import type { PressRef } from './box-ref.js';

export async function lateSendAnswersAnother(send: { taskId: string; threadId: string; text: string; person: boolean; clientId: string; at: string; press?: PressRef }): Promise<boolean> {
  const { taskId, threadId, text, person, clientId } = send;
  const thread = (await readThreads(taskId)).threads.find((t) => t.id === threadId);
  if (!thread || !answersAnother(thread, send.at, text, send.press)) return false;
  return !(await answerFollowUp({ taskId, text, person, threadId, clientId, confirmOnly: true }));
}
