/**
 * Where a send from a thread card's one reply field goes (thread-card-field.tsx CardField), decided at his
 * first keystroke, never at his send (2026-12-20, review r2 finding 1: a follow-up he began went as the
 * answer to a question that opened while he typed, and an answer he began became a follow-up when the
 * question was answered elsewhere). Pure.
 *
 * - From empty to words, the field locks on what it would file under then: the open decision (its id and
 *   ask), else a reply to the thread's newest message. The lock is kept beside the card's draft
 *   (thread-box-draft.ts cardTargetKey), so a reload keeps it with his words; emptied or sent, it goes.
 * - While the field has words a quiet line under it says where they go (targetLineOf).
 * - A decision lock whose decision is no longer the open one (answered, changed, a different question)
 *   is gone: the line says so, and the send files as a reply to the newest message, never as an answer
 *   to a question he did not see when he began.
 * - A reply lock stays a reply when a question opens meanwhile.
 */
import type { ViewMessage } from '@open-walnut/thread-view';
import { drawsBoxField, replyBoxOf, type CardBox, type CardBoxes } from './thread-card-boxes-model';

/**
 * The decision open in the card now (its slot holds an entry, not held by his choice): decisionOf names it.
 * `id` and `ask` say which decision it is; `question` is only the words its line shows.
 */
export interface OpenDecision { id: string; ask: string; question: string }

/**
 * Which decision the card asks, by the thread's own record of it, the same while its drawing changes
 * kind: a held ask stays one ask when it goes a step behind and comes back (thread-card-decision.tsx),
 * though its field's key changes then (the ask's own, then the thread's decision's: the slot's id is
 * no name for it); a letter, a Board choice or the thread's own ask is another decision. Named by that
 * record and the ask's own words where there are some, never by the thread's title (review r3 finding 2:
 * the node renaming the thread made the same open letter "no longer open"). The title is only the words
 * the line shows where the decision has none of its own.
 */
export function decisionOf(t: { ask?: string; title: string; heldAsk?: { id: string; ask: string }; letter?: { id: string }; choice?: { board: string; id: string } }): OpenDecision {
  const id = t.heldAsk ? `ask:${t.heldAsk.id}` : t.letter ? `letter:${t.letter.id}` : t.choice ? `choice:${t.choice.board}:${t.choice.id}` : 'own';
  const ask = t.heldAsk?.ask ?? t.ask ?? '';
  return { id, ask, question: ask || t.title };
}

/** What his words were begun for. */
export type FieldLock = { to: 'decision'; id: string; ask: string; question: string } | { to: 'reply' };

/** The lock his first keystroke takes now. */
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

/**
 * The message he pressed Reply on while the card's one field stood for it (thread-box-reply.tsx): by thread,
 * until those words are sent or taken out. A newer message that comes while he types never takes them.
 */
const pinned = new Map<string, string>();
export const pinReply = (threadId: string, boxKey: string | null): void => { if (boxKey) pinned.set(threadId, boxKey); else pinned.delete(threadId); };
export const pinnedReply = (threadId: string): string | undefined => pinned.get(threadId);

export type SendTarget<M extends ViewMessage> =
  | { to: 'decision' }
  /** `gone`: his words were begun for a decision that is no longer open. */
  | { to: 'box'; box: CardBox<M>; gone: boolean; older?: true }
  | { to: 'card'; gone: boolean };

/**
 * Where a send goes: the locked decision while it is still the open one, else a reply to the newest
 * message (the newest box that takes words, replyBoxOf over the boxes as drawn; none: the card's own
 * Follow up); `pin`: the message he pressed Reply on, while it is there. No lock (words that came with no keystroke, dictation): as his keystroke would lock now.
 */
export function sendTargetOf<M extends ViewMessage>(lock: FieldLock | null, open: OpenDecision | null, b: Pick<CardBoxes<M>, 'open'>, pin?: string): SendTarget<M> {
  const at = lock ?? lockOf(open);
  if (at.to === 'decision' && open && open.id === at.id && open.ask === at.ask) return { to: 'decision' };
  const gone = at.to === 'decision';
  const newest = replyBoxOf(b);
  const box = b.open.find((x) => x.key === pin && drawsBoxField(x)) ?? newest;
  return box ? { to: 'box', box, gone, ...(box !== newest ? { older: true as const } : {}) } : { to: 'card', gone };
}

/** The target as the field marks it (FollowUp `data-files-under`): 'decision', a box's key, or 'card'. */
export function filesUnderOf<M extends ViewMessage>(s: SendTarget<M>): string {
  return s.to === 'box' ? s.box.key : s.to;
}

/** The first few words of a question, one line. */
export function firstWords(text: string, n = 6): string {
  const words = text.replace(/[*_`#>]+/g, ' ').split(/\s+/).filter(Boolean);
  return words.length > n ? `${words.slice(0, n).join(' ')}…` : words.join(' ');
}

export const REPLY_LINE = 'Reply to the newest message';
export const GONE_LINE = 'That question is no longer open: this goes as a reply to the newest message';

/** The quiet line under the field while it has words: where they go. None while it is empty. */
export function targetLineOf<M extends ViewMessage>(words: boolean, lock: FieldLock | null, open: OpenDecision | null, s: SendTarget<M>): string | null {
  if (!words) return null;
  if (s.to === 'decision') return `Answers: ${firstWords(lock?.to === 'decision' ? lock.question : open?.question ?? '')}`;
  if (s.to === 'box' && s.older) return `Reply to: ${firstWords(s.box.messages[0]?.text ?? s.box.text ?? '')}`;
  return s.gone ? GONE_LINE : REPLY_LINE;
}
