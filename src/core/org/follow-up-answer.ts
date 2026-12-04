/**
 * The one judgment every arrival of a person's Follow up at the leader makes: do his words answer
 * the decision their thread holds (a decision letter, a Board choice)? 2026-12-04: a Follow up that
 * came through the companion, or that the companion or a host delivered while no leader could take
 * it, reached the session and was filed under its thread, but the letter stayed open in his inbox
 * and the Board choice unanswered: he answered and was still asked. Only the leader's own route
 * asked this; now each arrival calls this function (tests/core/org/thread-follow-up-paths-guard.test.ts):
 *
 *   the leader's send route and console (web/routes/session-send-v1.ts, session-chat.ts)
 *       the answer is how his words reach the session: through the letter, or the Board;
 *   the companion's relay (providers/daemon-connection.ts enqueueRelayedMessage)
 *       his words are queued as a message of their own; settled once the row is stored;
 *   a send delivered without the leader, filed when it drains (org/delivered-send-filing.ts)
 *       his words are in the session already; settled after the fact.
 *
 * In both settling modes (`inSession`) the decision is answered with his words and nothing is
 * delivered again, and the caller files no follow-up for them (the decision's thread settles with
 * his answer, as on the leader's route).
 *
 * The judgment, in order: only a person's send (the caller's fact: routeIsPerson, socketIsPerson, the
 * relay frame's or the journal's `person: true`); his answer from a card that names no thread finds
 * the letter it answers (card-answer-thread.ts); then the letter (letter-follow-up.ts), then the
 * Board choice (boards/choice-follow-up.ts), each with its own rules. Never throws.
 */
import type { LetterFollowUp, InSession } from './letter-follow-up.js';
import type { ChoiceFollowUp } from '../boards/choice-follow-up.js';

export type { InSession };

export type FollowUpAnswer = ({ kind: 'letter' } & LetterFollowUp) | ({ kind: 'choice' } & ChoiceFollowUp);

export interface FollowUpArrival {
  taskId: string;
  /** The thread his Follow up named, shape-checked (thread-follow-up-intent.ts followUpThreadOf). */
  threadId?: string;
  text: string;
  /** Pictures saved with the send. */
  images?: string[];
  /** The send's own id (the web's user uuid, the phone's qm- id): a repeat of it answers once. */
  clientId?: string;
  /** The person typed it (never an agent's send or a browser under automation). */
  person: boolean;
  /** Only find a send already on record by its id (a lost receipt). */
  confirmOnly?: boolean;
  /** His words reach the session as a message of their own: settle the decision with them, deliver nothing. */
  inSession?: InSession;
}

/** The decision his words answered, or null: they go on as a follow-up. */
export async function answerFollowUp(input: FollowUpArrival): Promise<FollowUpAnswer | null> {
  if (!input.person) return null;
  try {
    // The companion composes the voice block into a voice send: not his words (hint-send.ts upstreamBlocks).
    let text = input.text;
    if (input.inSession) {
      const [{ splitHinted }, { voiceReplyBlock }] = await Promise.all([import('../hints/hint-format.js'), import('../sessions/voice-reply.js')]);
      text = splitHinted(text, [voiceReplyBlock()])?.text ?? text;
    }
    const card = input.threadId ? null : await (await import('./card-answer-thread.js')).cardAnswerLetter(input.taskId, text);
    const threadId = input.threadId ?? card?.threadId;
    if (!threadId) return null;
    const shared = {
      taskId: input.taskId, threadId,
      ...(input.images?.length ? { images: input.images } : {}),
      ...(input.confirmOnly ? { confirmOnly: true } : {}),
      ...(input.inSession ? { inSession: input.inSession } : {}),
    };
    const { answerLetterOnThread } = await import('./letter-follow-up.js');
    const letter = await answerLetterOnThread({ ...shared, text: card?.words ?? text, ...(input.clientId ? { clientId: input.clientId } : {}) });
    if (letter) return { kind: 'letter', ...letter };
    // A Board choice is answered only from its own thread's box, never by a card answer.
    if (!input.threadId) return null;
    const { answerChoiceOnThread } = await import('../boards/choice-follow-up.js');
    const choice = await answerChoiceOnThread({ ...shared, text });
    return choice ? { kind: 'choice', ...choice } : null;
  } catch {
    return null;
  }
}
