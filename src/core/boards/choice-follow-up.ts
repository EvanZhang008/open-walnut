/**
 * His words sent into a thread that holds a live Board choice answer that choice (experiment
 * brief_off; the same class as a decision letter's thread, org/letter-follow-up.ts). Whatever box
 * he typed in (a thread card's, an older client's Follow up, the phone's), a send that names such
 * a thread goes through the Board's own choice answer (board-choice-answer.ts), as the user: the
 * Board records it, its task hears it once as the choice's answer, never also as a chat message,
 * and the thread settles with it (choice-threads.ts).
 *
 * The same guards as the letter's words (human-inbox/answer-approval.ts wordsAnswer, his own words
 * on the card, so read as verified): a bare yes ("K", "ok") picks the option the choice recommends
 * and no other (none recommended: it stays a follow-up), short words pick the one option they
 * name, other words of at least USER_WORDS_MIN characters answer as his note with no option. Only
 * a person answers (a browser under automation keeps a follow-up), only on the leader (the Board
 * is there), and a send with pictures stays a follow-up, which carries them. A resend of the same
 * words is the same answer (the Board keeps one per choice; an unchanged one is not delivered
 * again).
 *
 * An option his words picked goes with those words (`said`): the task reads what he typed and which option
 * it was read as, and a press only when they are exactly the option's label (board-delivery.ts).
 *
 * With threads_answer_before_ask on, any reply of his ends the choice, as on a thread's card
 * (org/thread-return.ts): words that pick no option (a question, one letter, a bare yes to nothing
 * recommended) and pictures are his answer in his own words, and the Board's task answers them first.
 *
 * Words the companion relayed (`relayed`): the Board's prompt goes as the relay's own row
 * (sessions/relayed-row.ts), as on the leader's route. Words the session already has (`inSession`, as for a letter:
 * org/letter-follow-up.ts): the choice is answered with them and nothing is delivered, never over an
 * answer the Board already has (`whileOpen`); after the fact (`sentAt`) only while the choice is live
 * and nothing made them stale as its answer (thread-late.ts answersAfterTheFact), and a redrain finds
 * its own answer as the same one. Called only through
 * org/follow-up-answer.ts.
 */
import { log } from '../../logging/index.js';
import { answerBeforeAskNow } from '../org/answer-before-ask-switch.js';
import { isDecisionAck } from '../org/decision-ack.js';
import { keepsItem } from '../org/kept-served.js';
import { isBareYes, wordsAnswer } from '../human-inbox/answer-approval.js';
import type { ThreadChoice } from '../org/choice-thread-model.js';
import type { InSession } from '../org/letter-follow-up.js';
import type { BoxRef } from '../org/box-ref.js';

export interface ChoiceFollowUp { board: string; choiceId: string; threadId: string; option?: string }

/** His answer when he sent a picture and no word: an answer with no text is none (board-items.ts setBoardChoice). */
export const PICTURE_ALONE = '(picture)';

/** What his words answer on this choice: an option, his note, or null (they stay a follow-up; never with `replyEnds`). Pure. */
export function choiceWordsPick(text: string, choice: Pick<ThreadChoice, 'options' | 'recommended'>, replyEnds = false): { option: string } | { text: string } | null {
  const words = text.trim();
  if (!words) return null;
  // His Acknowledge ends the choice and picks nothing, whatever its options are called.
  if (isDecisionAck(words)) return { text: words };
  const picks = choice.options.filter((o) => wordsAnswer(words, { label: o.label || o.value, recommended: o.value === choice.recommended }, true).picks
    || (!isBareYes(words) && words.toLowerCase() === o.value.toLowerCase()));
  if (picks.length === 1) return { option: picks[0]!.value };
  if (replyEnds) return { text: words };
  if (picks.length > 1 || isBareYes(words)) return null;
  return wordsAnswer(words, undefined, true).ok ? { text: words } : null;
}

/**
 * Answer the live choice `threadId` holds on `taskId`'s Threads with his words; null when the
 * send stays a follow-up. Never throws.
 */
export async function answerChoiceOnThread(input: {
  taskId: string;
  threadId: string;
  text: string;
  images?: string[];
  confirmOnly?: boolean;
  inSession?: InSession;
  /** The box of the thread's card he typed them in. */
  box?: BoxRef;
  relayed?: import('../sessions/relayed-row.js').RelayedAs;
}): Promise<ChoiceFollowUp | null> {
  const replyEnds = answerBeforeAskNow();
  const images = replyEnds && input.images?.length ? input.images : undefined;
  if (input.confirmOnly || (input.images?.length && !images) || (!input.text.trim() && !images)) return null;
  try {
    const { briefOffOn } = await import('../org/brief-off.js');
    if (!(await briefOffOn())) return null;
    const { ambientStandIn } = await import('../sessions/stand-in-client.js');
    if (ambientStandIn()) return null;
    const { isFollower } = await import('../server-role.js');
    if (isFollower()) return null;
    const { threadHolder } = await import('../org/threads-store.js');
    const { holdsChoice } = await import('../org/choice-thread-model.js');
    const t = (await threadHolder(input.taskId, input.threadId))?.thread;
    const s = input.inSession;
    const late = s?.sentAt !== undefined ? new Date(s.sentAt).toISOString() : undefined;
    // After the fact, a choice that ended may be this send's own answer (a redrain): the Board says.
    const repeat = !!late && !!t?.choice?.done && !t.choice.off;
    if (!t?.choice) return null;
    // Live, the thread still waits on him; after the fact, the choice is live and nothing made his
    // words stale as its answer (thread-late.ts answersAfterTheFact: the node's own writes do not).
    const { answersAfterTheFact } = await import('../org/thread-late.js');
    const waits = holdsChoice(t) || keepsItem(t, 'choice');
    if (!repeat && !(late ? answersAfterTheFact(t, 'choice', late, s?.messageId) : waits)) return null;
    const pick = choiceWordsPick(input.text, t.choice, replyEnds) ?? (images ? { text: PICTURE_ALONE } : null);
    if (!pick) return null;
    if (repeat) {
      // Read only: his own answer, the same one, on the Board; anything else ended it, and his words are a follow-up.
      const { getBoard } = await import('./board-store.js');
      const had = (await getBoard(t.choice.board))?.choices?.[t.choice.id];
      const same = !!had && ('option' in pick ? !had.by && had.option === pick.option : !had.text_by && (had.text ?? '') === pick.text);
      if (!same) return null;
    } else {
      if (s?.file && replyEnds && !('option' in pick)) await s.file(waits);
      const { answerBoardChoice } = await import('./board-choice-answer.js');
      await answerBoardChoice(t.choice.board, t.choice.id, { ...pick, ...(images ? { images } : {}) }, { kind: 'human' },
        s ? { inSession: true } : { ...('option' in pick ? { said: input.text } : {}), ...(input.relayed ? { relayed: input.relayed } : {}), ...(input.box ? { box: input.box } : {}) });
    }
    const option = 'option' in pick ? pick.option : undefined;
    log.task.info('choice threads: his words answered the choice their thread holds', {
      taskId: input.taskId, threadId: t.id, board: t.choice.board, choice: t.choice.id, picked: !!option,
    });
    return { board: t.choice.board, choiceId: t.choice.id, threadId: t.id, ...(option ? { option } : {}) };
  } catch (err) {
    // Answered or gone a moment ago: the send goes on as a follow-up.
    log.task.info('choice threads: a send on a choice thread stays a follow-up', { taskId: input.taskId, threadId: input.threadId, error: err instanceof Error ? err.message : String(err) });
    return null;
  }
}
