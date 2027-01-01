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
 *       judged before anything is queued (`relayed`): the answer is delivered as on the leader's
 *       route, as the relay's own row, and his plain words are not queued;
 *   a send delivered without the leader, filed when it drains (org/delivered-send-filing.ts)
 *       his words are in the session already (`inSession`): the decision is answered with them,
 *       after the fact, nothing is delivered again, and the session is told in a quiet note.
 *
 * Either way the caller files no follow-up for them (the decision's thread settles with his
 * answer, as on the leader's route).
 *
 * The judgment, in order: only a person's send (the caller's fact: routeIsPerson, socketIsPerson, the
 * relay frame's or the journal's `person: true`); his answer from a card that names no thread finds
 * the letter it answers (card-answer-thread.ts); then the letter (letter-follow-up.ts), then the
 * Board choice (boards/choice-follow-up.ts), each with its own rules. Never throws.
 */
import { DECISION_ACK_NEXT, isDecisionAck } from './decision-ack.js';
import path from 'node:path';
import { log } from '../../logging/index.js';
import type { BoxRef } from './box-ref.js';
import type { LetterFollowUp, InSession } from './letter-follow-up.js';
import type { ChoiceFollowUp } from '../boards/choice-follow-up.js';

export type { InSession };

export type FollowUpAnswer = ({ kind: 'letter' } & LetterFollowUp) | ({ kind: 'choice' } & ChoiceFollowUp);

export interface FollowUpArrival {
  taskId: string;
  /** The thread his Follow up named, shape-checked (thread-follow-up-intent.ts followUpThreadOf). */
  threadId?: string;
  text: string;
  /** Pictures saved with the send, on this leader. */
  images?: string[];
  /** Pictures the send carried that its text does not name (the host route's journal record): it stays a follow-up. */
  pictures?: number;
  /** The send's own id (the web's user uuid, the phone's qm- id): a repeat of it answers once. */
  clientId?: string;
  /** The person typed it (never an agent's send or a browser under automation). */
  person: boolean;
  /**
   * The box of the card he typed them in (threads_box_input, box-ref.ts): the answer to a decision that waits in that
   * box's Request (request-replied.ts), never to one of another Request, nor to one asked since he sent.
   */
  box?: BoxRef;
  /** How far that card went as he began them, with no box (PressRef.drewTo): a decision put to him since is not what they answer. */
  drewTo?: string;
  /** Only find a send already on record by its id (a lost receipt). */
  confirmOnly?: boolean;
  /** His words are in the session already: settle the decision with them, deliver nothing. */
  inSession?: InSession;
  /** The companion relayed his words: the answer is delivered as that relay's row (sessions/relayed-row.ts). */
  relayed?: import('../sessions/relayed-row.js').RelayedAs;
}

/**
 * His words are for the letter or Board choice its thread waits with: typed in `box`, where it waits in that box's Request; in no box, where
 * it was put to him before he began them (request-replied.ts askedSince).
 */
async function answersWhatWaits(input: FollowUpArrival, box: BoxRef | undefined): Promise<boolean> {
  const t = (await (await import('./threads-store.js')).threadHolder(input.taskId, input.threadId!))?.thread;
  if (!box) return !t || !(await import('./request-replied.js')).askedSince(t as never, { at: new Date(input.inSession?.sentAt ?? Date.now()).toISOString(), drewTo: input.drewTo });
  if (!t || !(t.letter || t.choice)) return false;
  const [{ handledBy }, { ofItem }] = await Promise.all([import('./request-replied.js'), import('./undecided.js')]);
  const at = new Date(input.inSession?.sentAt ?? Date.now()).toISOString();
  const said = { at, text: input.text, via: 'follow-up' as const, re: box.re, ...(box.drewTo ? { drewTo: box.drewTo } : {}), ...(input.images?.length ? { images: input.images } : {}), ...(box.replies ? { reReplies: [...box.replies] } : {}), ...(box.reply ? { replyTo: { thread: t.id, id: box.reply }, pressedReply: true as const } : {}) };
  return handledBy(t as never, said).ends.some((w) => ofItem(w.r, t));
}

/** The decision his words answered, or null: they go on as a follow-up. */
export async function answerFollowUp(input: FollowUpArrival): Promise<FollowUpAnswer | null> {
  if (!input.person) return null;
  try {
    // Not on what waits: only a send on record already is found by its id.
    const aside = (!!input.box || !!(input.threadId && input.drewTo)) && !(input.threadId && await answersWhatWaits(input, input.box));
    // The companion composes the voice block into a voice send: not his words (hint-send.ts upstreamBlocks).
    let text = input.text;
    if (input.inSession || input.relayed) {
      const [{ splitHinted }, { upstreamPersonBlocks }, { sentWords }] = await Promise.all([
        import('../hints/hint-format.js'), import('../sessions/upstream-blocks.js'), import('../sessions/cloud-images.js'),
      ]);
      // Pictures on these paths were saved on the session's host (cloud-images.ts saveImagesViaBridge),
      // which a letter's turn cannot name (it keeps plain names in this leader's IMAGES_DIR:
      // answer-pictures.ts), and a Board choice never takes words with pictures: the send stays a
      // follow-up, which carries them, as a replica's send already does (letter-follow-up.ts viaLeader).
      // The leader's own route, which saved them here, answers a letter with them.
      const sent = sentWords(splitHinted(text, upstreamPersonBlocks())?.text ?? text);
      if (sent.attached || (input.pictures ?? 0) > 0) return null;
      text = sent.words;
    }
    const card = input.threadId ? null : await (await import('./card-answer-thread.js')).cardAnswerLetter(input.taskId, text);
    const threadId = input.threadId ?? card?.threadId;
    if (!threadId) return null;
    const shared = {
      taskId: input.taskId, threadId,
      // The send route names them by path; an answer keeps plain names in this leader's images folder (answer-pictures.ts).
      ...(input.images?.length ? { images: input.images.map((p) => path.basename(p)) } : {}),
      ...(input.confirmOnly || aside ? { confirmOnly: true } : {}),
      ...(input.inSession ? { inSession: input.inSession } : {}),
      ...(input.relayed ? { relayed: input.relayed } : {}),
      ...(input.box ? { box: input.box } : {}),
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

/** The quiet note's source: Walnut's own, so it is held for the session's next message (sessions/quiet-notes.ts). */
export const FOLLOW_UP_ANSWER_SOURCE = 'follow-up-answer';

/**
 * The reading rule when the letter cannot be read: its buttons are unknown, so no yes is taken as one of them.
 * Never longer than letter-ops.ts WORDS_ANSWER_ASK_LINE, the longest rule, so the note keeps its bound.
 */
export const LETTER_UNREAD_LINE = 'They answered in words, with no button: read them against the options in your letter; words that name one '
  + 'are that option, so act on it, else ask them which one (on its thread: its summary, in needs), never the same question and buttons again.';

/**
 * The note's words (English: the models read them). Exported for tests. A letter's half reads as the
 * leader's own reply frame does (letter-ops.ts buildLetterDeliveryText): the letter is answered by his
 * message, and how to read words with no button is the same sentence that frame carries
 * (`wordsAnswerLine`, which the caller hands in), so unclear words still get one specific question, never a pick he did not make
 * (2026-12-04 review, M3: "K" on a letter with no recommended option). It says only that the same
 * question must not go out again as if unanswered. A Board choice's half names what the Board recorded
 * (choiceWordsPick picks only an option his words name).
 */
export function settledInSessionNote(words: string, answer: FollowUpAnswer, wordsLine = ''): string {
  const quoted = words.trim().replace(/\s+/g, ' ');
  const his = `The user's message "${quoted.length > 120 ? `${quoted.slice(0, 117)}...` : quoted}", which reached you while Walnut's leader was away,`;
  if (answer.kind === 'letter') {
    return `${his} was recorded as the answer to your letter ${answer.letterId} (thread ${answer.threadId}): the letter no longer waits on`
      + ` him, so do not send it again as if unanswered.${wordsLine ? ` ${wordsLine}` : ''}`;
  }
  return `${his} was recorded by the Board as the answer to your choice ${answer.choiceId} (thread ${answer.threadId})`
    + `${answer.option ? `: the option "${answer.option}".` : ', as his note with no option.'}`;
}

/**
 * Tell the session that words it already has answered a decision (the drain's `inSession`): one quiet
 * note that starts no turn and rides its next message (or goes on its own once held 15 minutes, as
 * every held note), keyed by the send's id so a redrain holds
 * nothing more (session-send-core.ts holdQuietNote). Never throws.
 */
export async function tellSettledInSession(sessionId: string, messageId: string, words: string, answer: FollowUpAnswer): Promise<void> {
  try {
    // The letter's own buttons decide the reading rule, as on the leader's route (letter-ops.ts wordsAnswerLine);
    // a letter that cannot be read gets the rule that assumes no button of it (2026-12-04 review, N2).
    let wordsLine = '';
    if (answer.kind === 'letter' && isDecisionAck(words)) wordsLine = DECISION_ACK_NEXT;
    else if (answer.kind === 'letter') {
      const letter = await (await import('../human-inbox/store.js')).getLetter(answer.letterId, { deferBodies: true }).catch(() => null);
      wordsLine = letter ? (await import('../human-inbox/letter-ops.js')).wordsAnswerLine(letter.actions) : LETTER_UNREAD_LINE;
    }
    const { performSessionSend } = await import('../sessions/session-send-core.js');
    await performSessionSend({
      to: sessionId, text: settledInSessionNote(words, answer, wordsLine), wake: false, source: FOLLOW_UP_ANSWER_SOURCE, messageId: `${messageId}-answered`,
    });
  } catch (err) {
    log.notif.info('follow-up answer: the session was not told its decision was answered', { sessionId, messageId, error: err instanceof Error ? err.message : String(err) });
  }
}

/**
 * The open decision a picture send left unanswered, named for the node ("your letter lt-..."): on the
 * relay and the drains such a send stays a follow-up (answerFollowUp), and the node is told so
 * (hints/decision-pictures-note.ts). Null when the text names no files and `pictures` is none, or the
 * thread holds no live letter or Board choice (with its experiment on). Never throws.
 */
export async function picturesLeftDecision(taskId: string, threadId: string, text: string, pictures = 0): Promise<string | null> {
  try {
    const { sentWords } = await import('../sessions/cloud-images.js');
    if (!sentWords(text).attached && pictures <= 0) return null;
    const [{ threadHolder }, { liveHeld }] = await Promise.all([import('./threads-store.js'), import('./held-thread-model.js')]);
    const t = (await threadHolder(taskId, threadId))?.thread;
    if (!t || t.closed) return null;
    if (t.letter && liveHeld(t, 'letter') && await (await import('./one-card.js')).oneCardOn()) return `your letter ${t.letter.id}`;
    if (t.choice && liveHeld(t, 'choice') && await (await import('./brief-off.js')).briefOffOn()) return `your Board choice ${t.choice.id}`;
    return null;
  } catch {
    return null;
  }
}

/** On a drain: the node already has his words with the pictures; it is told once, quietly, why they settled nothing. Never throws. */
export async function tellPicturesLeftDecision(sessionId: string, messageId: string, decision: string): Promise<void> {
  try {
    const [{ performSessionSend }, { decisionPicturesText }] = await Promise.all([
      import('../sessions/session-send-core.js'), import('../hints/decision-pictures-note.js'),
    ]);
    await performSessionSend({ to: sessionId, text: decisionPicturesText(decision), wake: false, source: FOLLOW_UP_ANSWER_SOURCE, messageId: `${messageId}-pictures` });
  } catch (err) {
    log.notif.info('follow-up answer: the session was not told a picture send left its decision open', { sessionId, messageId, error: err instanceof Error ? err.message : String(err) });
  }
}
