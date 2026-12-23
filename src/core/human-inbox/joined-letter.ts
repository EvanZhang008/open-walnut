/**
 * A send that made no new letter says so, and says whose letter it landed in.
 *
 * 2026-12-01: a sign-in ask from one task folded into another task's open sign-in letter for the
 * same machine (credential-ask.ts findCredentialLetter: one letter per machine's sign-in, from any
 * sender). The send answered `{ id: <that letter>, outcome: 'letter' }` and the op told the caller
 * "The letter is in the human's inbox ... continue the thread with that letterId", so the caller
 * took the other task's letter for its own (and settled it as its own). Now every send that lands
 * in a letter it did not just create carries `joined`: the letter's id, whether the caller sent it
 * itself, who did, and whether these words were added to it at all. The user's answer to that
 * letter goes to its sender only (letter-ops.ts deliverLetterToOrigin), never to a joined caller,
 * and the words say that too. Pure: the store and letter-ops.ts call it.
 */
import type { LetterRecord, LetterSender } from './types.js';
import { senderKey } from './duplicate-letter.js';

export interface JoinedLetter {
  /** The letter the send landed in. Not a new letter. */
  id: string;
  /**
   * Why it joined: the same machine's sign-in is asked in one letter (credential-ask.ts), or a
   * letter Walnut writes itself went into an open letter about the same matter (letter-fold.ts).
   */
  why: 'same_sign_in' | 'same_matter';
  /** The caller sent that letter itself (the same task, session or plugin). */
  yours: boolean;
  /** Who sent that letter, in words. */
  sentBy: string;
  sentByTaskId?: string;
  /** These words were added to it as a new turn; false: it already asks this, nothing was added. */
  turnAdded: boolean;
  /**
   * The user's answer reaches this caller's session: the letter's sender session is the caller's
   * (deliverLetterToOrigin answers `letter.sender.sessionId` only). A task's letter from an earlier
   * session of the same task is `yours` without it.
   */
  answerHere: boolean;
  /** A sign-in ask: the caller's own machine, by its key in Settings, to report it renewed with (sign-in-renewed.ts). */
  machine?: string;
}

/** Proven the same sender: the same task or session, or the same plugin. A caller with no identity never is. */
export function sameSender(a: LetterSender | undefined, b: LetterSender | undefined): boolean {
  if (!a || !b) return false;
  if (a.pluginId || b.pluginId) return !!a.pluginId && a.pluginId === b.pluginId;
  const key = senderKey(a);
  return key !== null && key === senderKey(b);
}

/** The sender of a letter, as a caller reads it. */
export function senderWords(sender: LetterSender): string {
  if (sender.pluginId) return `plugin ${sender.pluginName ?? sender.pluginId}`;
  if (sender.taskId) return `task ${sender.taskId}${sender.taskTitle ? ` "${sender.taskTitle}"` : ''}`;
  if (sender.via === 'api') return 'a script with no session';
  if (!sender.sessionId || sender.sessionId === 'external') return 'Walnut itself';
  return `session ${sender.sessionId}`;
}

export function joinedLetterOf(kept: Pick<LetterRecord, 'id' | 'sender'>, caller: LetterSender, turnAdded: boolean,
  why: JoinedLetter['why'] = 'same_sign_in', machine?: string): JoinedLetter {
  return {
    id: kept.id, why, yours: sameSender(kept.sender, caller), sentBy: senderWords(kept.sender),
    ...(kept.sender.taskId ? { sentByTaskId: kept.sender.taskId } : {}), turnAdded,
    answerHere: !!caller.sessionId && caller.sessionId !== 'external' && kept.sender.sessionId === caller.sessionId,
    ...(machine ? { machine } : {}),
  };
}

/** What the caller of human_inbox_send reads when its letter joined another. */
export function joinedInstruction(j: JoinedLetter): string {
  const added = j.turnAdded
    ? 'Your words were added to it as a new turn, and it is unread for the user again. '
    : 'It already asks this, so nothing new was added to it. ';
  const matter = j.why === 'same_matter' ? 'this matter is told in one open letter' : 'this machine\'s sign-in is asked in one letter';
  if (j.yours) {
    return `No new letter: ${matter}, and that is your own letter ${j.id}. ${added}`
      + (j.answerHere ? 'If the user answers, the answer arrives in this session.'
        : 'An earlier session of your task sent it, and the user\'s answer goes to that session, not to this one.');
  }
  return `No new letter, and none of yours: ${j.why === 'same_matter' ? 'this matter is already told' : 'this machine\'s sign-in is already asked'} in letter ${j.id}, sent by ${j.sentBy}, `
    + `so your ask joined it. ${added}`
    + `It is not your letter: do not treat ${j.id} as one you sent, and do not reply in it, archive it or settle it as yours. `
    + `The user's answer goes to its sender, not to this session; to know when ${j.why === 'same_matter' ? 'it is over, check the matter' : 'the sign-in is done, check the sign-in'} itself`
    + (j.sentByTaskId ? ` or ask task ${j.sentByTaskId}.` : '.')
    + (j.machine ? ` Once you checked that ${j.machine === '__local__' ? 'its' : `${j.machine}'s`} sign-in was renewed, say so: human_inbox_mark {"id":"${j.id}","renewed":{"host":"${j.machine}"}} (with "valid_until", the new expiry, while the old one is still ahead); the letter closes itself once every machine in it is renewed.` : '');
}
