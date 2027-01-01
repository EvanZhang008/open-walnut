/**
 * A person's send that reached its session without passing this leader's send path (the companion
 * delivered it while the leader could not: sessions/sent-without-leader.ts), filed now in the node's
 * Threads as that path would have filed it then (hints/hint-send.ts captureThread): under the thread
 * a Follow up named, else by Walnut's own pick, at the time it was sent; and, as that path does for
 * any task that keeps them, kept as an ask the task owes an answer (hints/hint-send.ts captureUserAsk,
 * sessions/user-asks.ts). The same planning and the same writes (thread-capture.ts
 * prepareThreadCapture, prepareUserAskCapture), keyed by the send's message id, so a record applied
 * twice, or a send this leader also filed, is one message and one ask.
 *
 * Nothing is delivered: the words are already in the session (a filing only: a thread that moved to
 * another node, or belongs to a task below, gets the message filed where it lives, and no session is
 * sent it, on a redrain either). The node was told which card the words came from with the words
 * themselves (card-note.ts), so nothing is told again here.
 *
 * The node may have answered it before this leader files it: the filing says it is after the fact,
 * with the session's last turn end, so a message older than the node's newer writes is filed late
 * (thread-late.ts: in its place, the card's state kept), and its answer is then read from the
 * session (thread-answers.ts). The only filer that says so (tests/core/org/thread-late-callers-guard.test.ts).
 *
 * First, as every arrival of a Follow up does (org/follow-up-answer.ts): his words on a thread that
 * holds a live decision letter or Board choice answer it, with nothing delivered (they are in the
 * session), only while nothing made them stale as its answer (thread-late.ts answersAfterTheFact),
 * and are then no follow-up and no ask, as on the leader's own route (with threads_answer_before_ask on they
 * are his message on that thread, filed before the decision ends with them); the session is told
 * which decision its words settled in a quiet note that rides its next message. Only a person's
 * words come here (the journal's mark, the host's kept words).
 */
import type { Task } from '../types.js';
import { drewToUnasked } from './box-ref.js';

export interface DeliveredSend {
  sessionId: string;
  messageId: string;
  text: string;
  threadId?: string;
  /** With it, the box of its card it was typed in (box-ref.ts): filed with that box, so it reads nothing more. */
  box?: import('./box-ref.js').BoxRef;
  /** What his press answers (box-ref.ts PressRef); with no thread, the thing a close left him whose box it was typed in (sessions/hold-box.ts). */
  press?: import('./box-ref.js').PressRef;
  /** When it was sent, on this leader's clock. */
  at: number;
  /** Pictures it carried that its text does not name (the host route's journal record). */
  pictures?: number;
}

/**
 * 'filed' (or already filed); 'answered' when his words answered the decision their thread holds (or
 * had, on a redrain); 'unknown-session' when this leader does not know the session (yet: its record
 * may come with another journal); 'none' when its task is gone or nothing in it is filed.
 */
export async function fileDeliveredSend(input: DeliveredSend): Promise<'filed' | 'answered' | 'none' | 'unknown-session'> {
  const { getSessionByClaudeId } = await import('../session-tracker.js');
  const record = await getSessionByClaudeId(input.sessionId);
  if (!record) return 'unknown-session';
  if (!record.taskId) return 'none';
  const { listTasksByIds } = await import('../task-manager.js');
  const task = (await listTasksByIds([record.taskId]))[0] as Task | undefined;
  if (!task) return 'none';
  // The companion composed the voice and sent-from blocks into the send: not his words (hint-send.ts upstreamBlocks).
  const [{ splitHinted }, { upstreamPersonBlocks }] = await Promise.all([import('../hints/hint-format.js'), import('../sessions/upstream-blocks.js')]);
  const words = splitHinted(input.text, upstreamPersonBlocks())?.text ?? input.text;
  const { prepareThreadCapture } = await import('./thread-capture.js');
  // Filed after the fact, which only this filer states (thread-late.ts): with when the node's session
  // last ended a turn, as this leader heard it (its clock, as `at` is). Words that end the decision a
  // card still waits on (`decides`) are not: they take it out of needs, as they would have then.
  const nodeTurnEnd = record.turnEnds?.last;
  const capture = (decides = false) => prepareThreadCapture({
    task, message: words, inChat: true, key: input.messageId, sid: input.sessionId, now: input.at, fileOnly: true,
    ...(input.threadId ? { threadId: input.threadId, ...(input.box ? { box: input.box } : {}), ...(input.press ? { press: input.press } : {}) } : {}),
    ...(decides ? {} : { filedLate: nodeTurnEnd ? { nodeTurnEnd } : {} }),
  });
  // A turn of the node ended after it: its answer is in the session now (a read in the background, bounded there).
  const readAnswer = (): void => {
    if (nodeTurnEnd && Date.parse(nodeTurnEnd) > input.at) void import('./thread-answers.js').then((m) => m.resolveThreadAnswers(task.id, { endedAt: nodeTurnEnd }));
  };
  let onCard = false;
  const { answerFollowUp } = await import('./follow-up-answer.js');
  const answer = await answerFollowUp({
    taskId: task.id, text: words, person: true, clientId: input.messageId, ...(input.threadId ? { threadId: input.threadId, ...(input.box ? { box: input.box } : {}), ...drewToUnasked(input.press) } : {}),
    ...(input.pictures ? { pictures: input.pictures } : {}),
    inSession: { sessionId: input.sessionId, messageId: input.messageId, sentAt: input.at, file: async (decides) => { await (await capture(decides))?.commit({ told: false }); onCard = true; } },
  });
  if (answer) {
    // The node has his words but not what they settled: told once, quietly (no turn starts).
    await (await import('./follow-up-answer.js')).tellSettledInSession(input.sessionId, input.messageId, words, answer);
    if (onCard) readAnswer();
    return 'answered';
  }
  // Typed in the box of a thing a close left him: that thing is over, as on the leader's own route.
  if (!input.threadId) await (await import('../sessions/hold-box.js')).saidInHoldBox(task.id, { id: input.messageId, sessionId: input.sessionId, text: words, at: new Date(input.at).toISOString() }, input.press);
  // Words with pictures on a thread whose decision is open stayed a follow-up: the node is told why, once, quietly.
  const left = input.threadId && !input.box ? await (await import('./follow-up-answer.js')).picturesLeftDecision(task.id, input.threadId, words, input.pictures) : null;
  if (left) await (await import('./follow-up-answer.js')).tellPicturesLeftDecision(input.sessionId, input.messageId, left);
  const { prepareUserAskCapture } = await import('../sessions/user-asks.js');
  const filing = await capture();
  const ask = await prepareUserAskCapture({ task, message: words, inChat: true, key: input.messageId, sid: input.sessionId, now: input.at, thread: { id: input.threadId, ask: input.press?.ask, box: input.box?.re } });
  if (!filing && !ask) return 'none';
  await filing?.commit({ told: false });
  await ask?.commit();
  if (filing) readAnswer();
  return 'filed';
}
