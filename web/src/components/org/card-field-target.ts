/**
 * Where a send from a thread card's one reply field goes (thread-card-field.tsx CardField), decided at the
 * first keystroke, never at the send: otherwise a follow-up would go as the answer to a question that
 * opened during typing, and an answer would become a follow-up when the question was answered elsewhere.
 * Pure.
 *
 * - From empty to words, the field locks on what it would file under then: the open decision (its id and
 *   ask), else a reply to the thread's newest message. The lock is kept beside the card's draft
 *   (thread-box-draft.ts cardTargetKey), so a reload keeps it with the words; emptied or sent, it goes.
 * - While the field has words a quiet line under it says where they go (targetLineOf); empty, the line's
 *   room stays under the field, hidden (thread-card-field.tsx), so the first word moves nothing below.
 * - A decision lock whose decision is no longer the open one (answered, changed, a different question)
 *   is gone: the line says so, and the send files as a reply to the newest message, never as an answer
 *   to a question that was not shown when the words were begun.
 * - A reply lock stays a reply when a question opens meanwhile.
 */
import type { ViewMessage } from '@open-walnut/thread-view';
import { withoutCredentials } from '../../../../src/core/credential-text';
import { stripMarkdown } from '../../../../src/core/boards/board-summary-text';
import { replyBoxOf, type CardBox, type CardBoxes } from './thread-card-boxes-model';

/**
 * The decision open in the card now (its slot holds an entry, not held by the user's choice): decisionOf names it.
 * `id` and `ask` say which decision it is; `question` is only the words its line shows.
 */
export interface OpenDecision { id: string; ask: string; question: string; /** Of the thread's own ask: the id it is asked by, the same as when it was its task's. */ askId?: string }

/**
 * Which decision the card asks, by the thread's own record of it, the same while its drawing changes
 * kind: a held ask stays one ask when it goes a step behind and comes back (thread-card-decision.tsx),
 * though its field's key changes then (the ask's own, then the thread's decision's: the slot's id is
 * no name for it); a letter, a Board choice or the thread's own ask is another decision. Named by that
 * record and the ask's own words where there are some, never by the thread's title: a
 * rename of the thread would make the same open letter "no longer open". The title is only the words
 * the line shows where the decision has none of its own.
 */
export function decisionOf(t: { ask?: string; title: string; heldAsk?: { id: string; ask: string }; letter?: { id: string }; choice?: { board: string; id: string }; askId?: string }): OpenDecision {
  const id = t.heldAsk ? `ask:${t.heldAsk.id}` : t.letter ? `letter:${t.letter.id}` : t.choice ? `choice:${t.choice.board}:${t.choice.id}` : 'own';
  const ask = t.heldAsk?.ask ?? t.ask ?? '';
  return { id, ask, question: ask || t.title, ...(id === 'own' && t.askId ? { askId: t.askId } : {}) };
}

/** What the field's words were begun for. */
export type FieldLock = { to: 'decision'; id: string; ask: string; question: string } | { to: 'reply' };

/** The lock a first keystroke takes now. */
export function lockOf(open: OpenDecision | null): FieldLock {
  return open ? { to: 'decision', id: open.id, ask: open.ask, question: open.question } : { to: 'reply' };
}

/** A lock read back from the drafts store: only a well-formed one. */
export function parsedLock(v: unknown): FieldLock | null {
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  if (o.to === 'reply') return { to: 'reply' };
  if (o.to === 'decision' && typeof o.id === 'string' && typeof o.ask === 'string' && typeof o.question === 'string') return { to: 'decision', id: o.id, ask: o.ask, question: o.question };
  return null;
}

/** Two locks say the same (a lock another window wrote, read back here). */
export function sameLock(a: FieldLock | null, b: FieldLock | null): boolean {
  if (!a || !b) return a === b;
  return a.to === 'reply' ? b.to === 'reply' : b.to === 'decision' && a.id === b.id && a.ask === b.ask && a.question === b.question;
}

export type SendTarget<M extends ViewMessage> =
  | { to: 'decision' }
  /** `gone`: the words were begun for a decision that is no longer open. */
  | { to: 'box'; box: CardBox<M>; gone: boolean }
  | { to: 'card'; gone: boolean };

/**
 * Where a send goes: the locked decision while it is still the open one, else a reply to the newest
 * message (the newest box that takes words, replyBoxOf over the boxes as drawn; none: the card's own
 * Follow up). No lock (words that came with no keystroke, dictation): as a keystroke would lock now.
 */
export function sendTargetOf<M extends ViewMessage>(lock: FieldLock | null, open: OpenDecision | null, b: Pick<CardBoxes<M>, 'open'>): SendTarget<M> {
  const at = lock ?? lockOf(open);
  if (at.to === 'decision' && open && open.id === at.id && open.ask === at.ask) return { to: 'decision' };
  const gone = at.to === 'decision';
  const box = replyBoxOf(b);
  return box ? { to: 'box', box, gone } : { to: 'card', gone };
}

/** The target as the field marks it (FollowUp `data-files-under`): 'decision', a box's key, or 'card'. */
export function filesUnderOf<M extends ViewMessage>(s: SendTarget<M>): string {
  return s.to === 'box' ? s.box.key : s.to;
}

/** The first few words of a message, one line, as plain words: a link reads as its title, a picture as its name. A password or key in it is masked. */
export function firstWords(text: string, n = 6): string {
  const words = stripMarkdown(withoutCredentials(text)).split(' ').filter(Boolean);
  return words.length > n ? `${words.slice(0, n).join(' ')}…` : words.join(' ');
}

export const REPLY_LINE = 'Reply to the newest message';
export const GONE_LINE = 'That question is no longer open: this goes as a reply to the newest message';
/** Under words written for a question a task's report asks no more (actions/ask-words.tsx): which one, and that they answer no other. */
export const writtenForLine = (question: string | undefined): string => `${question ? `For "${firstWords(question)}", no longer open` : 'That question is no longer open'}: this goes to the chat`;
/** In its place once they went. */
export const WENT_LINE = 'Sent to the chat';
/** Where words written for one question go. */
export const answersLine = (question: string): string => `Answers: ${firstWords(question)}`;

/** The quiet line under the field while it has words: where they go. None while it is empty. */
export function targetLineOf<M extends ViewMessage>(words: boolean, lock: FieldLock | null, open: OpenDecision | null, s: SendTarget<M>): string | null {
  if (!words) return null;
  if (s.to === 'decision') return answersLine(lock?.to === 'decision' ? lock.question : open?.question ?? '');
  return s.gone ? GONE_LINE : REPLY_LINE;
}
