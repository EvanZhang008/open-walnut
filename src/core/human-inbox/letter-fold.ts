/**
 * One open letter per matter: a letter Walnut writes itself (walnut-letters/) goes into an open
 * letter about the same thing, from any sender, an agent's included, as a turn, instead of making a
 * second letter. 2026-12-21: an agent wrote "the Mac's battery is at 5%, change the charger", and 17
 * minutes later the battery alert wrote "the Mac's battery is at 6%, plug it in" as a letter of its
 * own; the user read two letters about one battery.
 *
 * Each kind says what "the same thing" is (kind.ts `matter`): `same` reads an open letter's subject
 * and preview, `signIn` goes through the sign-in fold (credential-ask.ts), `none` says why no other
 * letter can be about it. The guard (tests/core/walnut-letter-matter.test.ts) fails on a kind that
 * says none of these. The letter that took a send keeps that send's op key in `joinedOps`, so the
 * alert's retry (a restart, its next check) finds it there and adds nothing again. Pure: the store
 * calls it under its write lock.
 */
import type { LetterRecord } from './types.js';
import type { WalnutLetterKind } from './walnut-letters/kind.js';
import { WALNUT_LETTER_KINDS, kindOfLetter } from './walnut-letters/registry.js';
import { JOINED_OPS_MAX } from './normalize.js';

/** The Walnut letter kind an op key belongs to (`<kind id>:...`), or undefined. */
export function kindOfOp(opKey: string | undefined): WalnutLetterKind<unknown> | undefined {
  if (!opKey) return undefined;
  return WALNUT_LETTER_KINDS.find((k) => k.marked && opKey.startsWith(`${k.id}:`));
}

/**
 * The letter that already took this op's send (a sign-in or matter fold), or undefined. Not one its
 * sender or a rule closed since (settled, archived with a reason): the alert's send after that is
 * its own letter (2026-12-21 review: else a settled letter took the same send again and again).
 */
export function letterJoinedBy(opKey: string | undefined, letters: readonly LetterRecord[]): LetterRecord | undefined {
  if (!opKey) return undefined;
  return letters.find((l) => l.joinedOps?.includes(opKey) && !l.settled && !(l.archived && l.archivedReason));
}

/** Still before the user: not archived, answered, settled or pinned (a pinned note is no ask of now). */
function stillOpen(letter: LetterRecord): boolean {
  return !letter.archived && !letter.answered && !letter.settled && !letter.pinned;
}

/** The letters still before the user, newest first: the one the user reads now takes a send. */
function openNewestFirst(letters: readonly LetterRecord[]): LetterRecord[] {
  return letters.filter(stillOpen).sort((a, b) => (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0));
}

/**
 * The newest open letter about the same matter as this op's kind (`matter.same`), or undefined:
 * none for a kind whose matter is a sign-in (the sign-in fold has it) or `none`.
 */
export function matterLetterFor(opKey: string | undefined, letters: readonly LetterRecord[]): LetterRecord | undefined {
  const kind = kindOfOp(opKey);
  if (!kind || !('same' in kind.matter)) return undefined;
  const same = kind.matter.same;
  return openNewestFirst(letters)
    .find((l) => {
      if (l.createdByOp === opKey) return false;
      // Walnut's own letters are not taken: another kind's (an Allow / Deny ask, a report) is its own
      // matter, and this kind's are one per episode, each closed by its episode and the sweep.
      return !kindOfLetter(l) && same(l.subject);
    });
}

/** Remember that `letter` took this op's send. */
export function noteJoinedOp(letter: LetterRecord, opKey: string | undefined): void {
  if (!opKey || letter.createdByOp === opKey) return;
  letter.joinedOps = [...(letter.joinedOps ?? []).filter((o) => o !== opKey), opKey].slice(-JOINED_OPS_MAX);
}

/**
 * The other way round: the open letters Walnut's own alerts sent about the matter a new letter from
 * anyone else (an agent, a plugin) is about, newest first (adoptLetterInto takes it in). Read by the new letter's subject alone: it
 * is what that sender says the letter is about (a report that mentions the battery in its body is no
 * battery letter). 2026-12-21: the agent's letter came 17 minutes before the alert's; the other order
 * made two letters as well (Walnut VP, 12-22).
 */
export function alertLettersAbout(record: LetterRecord, letters: readonly LetterRecord[]): LetterRecord[] {
  // A pinned note, a sign-in ask (the sign-in fold has it), email items or an absence's update keep their own letter.
  if (record.pinned || record.credentialAsk || record.items?.length || record.awayThread || kindOfOp(record.createdByOp) || kindOfLetter(record)) return [];
  return openNewestFirst(letters)
    .filter((l) => {
      const kind = kindOfLetter(l);
      return !!kind && 'same' in kind.matter && kind.matter.same(record.subject);
    });
}

/**
 * The alert letter takes the other sender's letter in, and keeps its id: the push the user got for
 * the alert still opens the one letter about the matter (Walnut VP, 12-22: a push opened the alert
 * letter after it had been closed into the agent's). The sender's words go in as a turn (by the
 * store's addTurn), and the letter becomes that sender's ask: its subject, sender and buttons, and a
 * decision's type (a weaker type never makes an alert read as less), so the user's answer reaches
 * that session under the words it wrote (12-21's agent letter had buttons), and a resend of the same
 * subject meets this letter as its duplicate. The alert's op key stays
 * in joinedOps: its next send and its close find the letter there and leave it to its new sender.
 * Under the store's write lock.
 */
export function adoptLetterInto(alert: LetterRecord, record: LetterRecord): void {
  const alertOp = alert.createdByOp;
  if (record.createdByOp) alert.createdByOp = record.createdByOp;
  else delete alert.createdByOp;
  if (alertOp) noteJoinedOp(alert, alertOp);
  alert.subject = record.subject;
  alert.sender = { ...record.sender };
  if (record.type === 'action_required' || record.actions?.length) alert.type = 'action_required';
  if (record.actions?.length) alert.actions = record.actions.map((a) => ({ ...a }));
  if (record.askRead) alert.askRead = { ...record.askRead };
  if (record.taskRefs?.length) alert.taskRefs = [...new Set([...(alert.taskRefs ?? []), ...record.taskRefs])];
}
