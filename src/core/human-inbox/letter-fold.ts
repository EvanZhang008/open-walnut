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
import type { LetterRecord, ThreadEntry } from './types.js';
import type { WalnutLetterKind } from './walnut-letters/kind.js';
import type { ByLang, LetterLang } from './walnut-letters/languages.js';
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
 * anyone else (an agent, a plugin) is about, newest first. Read by the new letter's subject alone: it
 * is what that sender says the letter is about (a report that mentions the battery in its body is no
 * battery letter). 2026-12-21: the agent's letter came 17 minutes before the alert's; the other order
 * made two letters as well (Walnut VP, 12-22).
 */
export function alertLettersAbout(record: LetterRecord, letters: readonly LetterRecord[]): LetterRecord[] {
  if (record.pinned || record.credentialAsk || kindOfOp(record.createdByOp) || kindOfLetter(record)) return [];
  return openNewestFirst(letters)
    .filter((l) => {
      const kind = kindOfLetter(l);
      return !!kind && 'same' in kind.matter && kind.matter.same(record.subject);
    });
}

/** What a moved alert letter is closed with: where it went on. `{subject}`: the letter that took it. */
export const ALERT_MOVED: ByLang<string> = {
  en: 'Continued in the letter "{subject}": one letter for one matter.',
  zh: '\u5df2\u5e76\u5165\u4fe1\u300c{subject}\u300d\uff1a\u4e00\u4ef6\u4e8b\u53ea\u7559\u4e00\u5c01\u4fe1\u3002',
};

/**
 * Move Walnut's open alert letters about this matter into `into` (the new letter, which may carry
 * buttons of its own: 12-21's agent letter did): each alert's words, and the turns of its thread,
 * become turns of it, oldest first; its op keys join it (the alert's next send and its close find
 * `into`, letterJoinedBy), and the alert letter is closed by `close` (the store's settle) saying
 * where it went. Under the store's write lock. Returns the letters moved.
 */
export function moveAlertLettersInto(into: LetterRecord, alerts: readonly LetterRecord[], lang: LetterLang,
  close: (letter: LetterRecord, reason: string) => void): LetterRecord[] {
  const turns: ThreadEntry[] = [];
  for (const alert of alerts) {
    turns.push({ from: 'agent', text: alert.textPreview || alert.subject, at: Number(alert.createdAt) || Date.now(), sender: alert.sender });
    // Its later words too (a fold's turns), text only: the bodies stay its own. The user's replies
    // stay in the alert letter, which keeps them in the archive: a reply is delivered to its letter.
    for (const t of alert.thread) if (t.from === 'agent') turns.push({ from: 'agent', text: t.text, at: t.at, ...(t.sender ? { sender: t.sender } : {}) });
  }
  into.thread.push(...turns.sort((a, b) => a.at - b.at));
  for (const alert of alerts) {
    for (const op of [...(alert.joinedOps ?? []), ...(alert.createdByOp ? [alert.createdByOp] : [])]) noteJoinedOp(into, op);
    close(alert, ALERT_MOVED[lang].replace('{subject}', () => into.subject.slice(0, 120)));
  }
  return [...alerts];
}
