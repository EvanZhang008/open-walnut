/**
 * Compact on a thread card drawn as boxes (experiment threads_compact; the record and its rules are
 * the server's, src/core/org/thread-compact.ts). Pure: the drawing (ThreadCompactBox.tsx,
 * thread-card-boxes.tsx) and the card's menu (thread-compact-menu.tsx) read only this.
 *
 * Several replies he has not read on one thread are drawn as ONE box, in the place of the newest of
 * them: the record's words, a fold "3 replies combined" that shows each reply whole, and one key
 * that reads exactly the replies drawn. Where the words are the newest reply's own (no model's words
 * were taken), the box is that reply and its fold "2 earlier replies" opens only the others
 * (foldView). What is decided here:
 *
 *  - which open boxes fold into the combined one (compactFoldOf): the boxes with their own
 *    Acknowledge that the record still names. An older reply he read since is no open box any more,
 *    so it is out of the fold by itself and drawn where a read reply is (Earlier); once the newest
 *    reply is read or written anew, or fewer than two are left, there is no combined box and the
 *    card is as without a record (the server's rule; a press of his that read the newest reply
 *    alone counts the same while the card stays greyed). The decision's box is never one of them,
 *    nor an answer still being written;
 *  - the keys' shape (compactOwnKey): the card's own "Acknowledge n replies" (CardAckAll.tsx) reads
 *    every box with an Acknowledge, the parts among them. While it reads exactly the parts it is the
 *    one key; the combined box draws its own only where the card's key is not that (the card has
 *    none: a card waiting on his decision, the card above a chat; or it reads other boxes too), so
 *    two keys with the same words never stand beside each other;
 *  - nothing changes under his eyes (latchNext): a record Walnut wrote by itself for a card he is
 *    looking at is drawn only once that card has left his view, or the list is opened again; one he
 *    asked for is drawn at once;
 *  - which reply inside the fold says "Acknowledged" while the card stays greyed for him (partAcked);
 *  - what the card's menu offers (compactMenuOf), and what a run that combined nothing says.
 */
import type { ViewMessage } from '@open-walnut/thread-view';
import type { ThreadsCompactRun } from '@/api/org-threads-compact';
import { COMPACT_HOLD_MIN, sameParts, type CompactPartRef, type CompactRefusal, type ThreadCompact } from '../../../../src/core/org/thread-compact';
import { boxFollowed, boxGreyed, type AckStays } from './ack-stay';
import type { CardBox } from './thread-card-boxes-model';
import { paragraphsOf as paragraphs, runAt } from '../../../../src/core/org/one-reply';

/** The menu's two rows. English UI text. */
export const COMPACT_WORDS = 'Compact replies';
export const UNDO_COMPACT_WORDS = 'Undo compact';
/** The fold's words for `n` replies drawn in it (two or more: fewer is no combined box). English UI text. */
export const combinedLabel = (n: number): string => `${n} replies combined`;
/**
 * The fold's words when the box's words are the newest reply's own (the model's were not taken): it
 * opens the `n` replies before that one, one or more. English UI text.
 */
export const earlierLabel = (n: number): string => (n === 1 ? '1 earlier reply' : `${n} earlier replies`);

/** A reply as its Acknowledge names it, in one string. */
const refKey = (p: CompactPartRef): string => `${p.id}\n${p.at}`;

/** The combined box of a card. */
export interface CompactFold<M extends ViewMessage = ViewMessage> {
  /** The key of the open box it is drawn in the place of: the newest of its parts. */
  key: string;
  /** The record's words. */
  text: string;
  /** The parts still drawn, newest first: each an open box of the card with its own Acknowledge. */
  parts: CardBox<M>[];
  /** What its Acknowledge reads: exactly those parts, oldest first. */
  acks: CompactPartRef[];
  /** His messages those replies answered, drawn once above the combined words: the oldest question among the parts. */
  lead: M[];
  /**
   * The record's words are the newest reply's own, not a model's (the server's `model` false or
   * absent: its words were not taken, or there were none). What he reads is then that one reply, so
   * the box never says the replies were combined (foldView).
   */
  standIn: boolean;
}

/**
 * The combined box, or null (the card as without a record). `open`: the card's open boxes as drawn,
 * oldest first. `drawn`: the record the card draws with the parts it still names (the server's
 * compactDrawnOf: it holds while its newest part is still an unread reply and two or more parts
 * are); null while the experiment is off or the record no longer holds. `greyed`: a reply his press
 * already read while the card stays for him (the list still draws it unread, greyed in place).
 *
 * A press that read the newest reply alone ends it as a read elsewhere does: his Follow up from the
 * box's own field reads only the newest reply, so from then the card is drawn without the record,
 * that reply greyed in its own box and each other reply a box of its own with its own Acknowledge.
 * His Acknowledge of the combined box reads every part: the box stays, greyed.
 */
export function compactFoldOf<M extends ViewMessage>(open: readonly CardBox<M>[], drawn: { record: Pick<ThreadCompact, 'text' | 'model'>; parts: readonly CompactPartRef[] } | null, greyed: (a: CompactPartRef) => boolean = () => false): CompactFold<M> | null {
  if (!drawn) return null;
  const named = new Set(drawn.parts.map(refKey));
  const parts = open.filter((b) => b.kind !== 'decision' && !b.live && !b.part && !!b.ack && named.has(refKey(b.ack)));
  if (parts.length < COMPACT_HOLD_MIN) return null;
  // Its place: the box of the reply the shared rule names as the record's newest (compactDrawnOf says
  // whether that reply still holds the record; nothing here decides it again). Asked with a record
  // that was not worked out from these boxes, that reply may be no box here: then there is no place.
  const last = refKey(drawn.parts[drawn.parts.length - 1]!);
  const place = parts.find((b) => refKey(b.ack!) === last);
  if (!place) return null;
  const newest = place.ack!;
  if (greyed(newest) && parts.some((b) => !greyed(b.ack!))) return null;
  return {
    key: place.key,
    text: drawn.record.text,
    parts: [...parts].reverse(),
    acks: parts.map((b) => ({ id: b.ack!.id, at: b.ack!.at })),
    lead: parts.find((b) => b.messages.length > 0)?.messages ?? [],
    standIn: drawn.record.model !== true,
  };
}

/** A reply inside the fold: its box, the words drawn for it, and his messages drawn with it (none that are drawn above the box's words). */
export interface FoldPart<M extends ViewMessage = ViewMessage> { box: CardBox<M>; text: string; asked: M[] }

/**
 * What the combined box draws: his messages above its words, the words, the tasks handed on drawn with
 * them, the fold's words ('' and no fold when it opens nothing) and the replies it opens.
 */
export interface FoldView<M extends ViewMessage = ViewMessage> { above: M[]; words: string; handedTo: string[]; label: string; parts: FoldPart<M>[] }

/**
 * A reply's words without the words the box shows (`shown`), as written (its own spacing, indents and
 * line ends kept): the run of whole paragraphs that is `shown` taken out once; '' when it says nothing
 * else (it is that run, or a run of `shown`'s paragraphs itself); `text` as it is otherwise (a sentence
 * of it inside another paragraph is that reply's own words), and an empty one stays empty. Why: one
 * reply of the node can be filed whole under one of his messages and in part under another (a reply
 * to two of them), so a reply in the fold can hold the shown one and more, or be a part of it
 * (2026-12-18, the replay on his data: a fold whose first reply held the shown reply, then an older
 * one). Pure.
 */
export function withoutShown(text: string, shown: string): string {
  const have = paragraphs(text);
  const want = paragraphs(shown);
  if (!have.length || !want.length) return text;
  // All it says is inside the shown words.
  if (runAt(want, have.map((x) => x.flat)) >= 0) return '';
  const i = runAt(have, want.map((x) => x.flat));
  if (i < 0) return text;
  const before = text.slice(0, have[i]!.from).trimEnd();
  // Only the blank lines between: the next paragraph's own indent is its words (code, a list).
  const after = text.slice(have[i + want.length - 1]!.to).replace(/^(?:[ \t]*\r?\n)+/, '');
  return before && after ? `${before}\n\n${after}` : before || after;
}

/**
 * The model's words: his oldest question above them, "n replies combined", every reply in the fold.
 * The newest reply's own words standing in: the box IS that reply, so it shows it as it is now, with
 * its own question above it, and the fold, "n earlier replies", opens only the replies before it,
 * each with its own question (2026-12-18: a card showing one reply said "6 replies combined" and its
 * fold showed that reply again). No words of the box are drawn twice: a reply in the fold that holds
 * the shown words is drawn without them, and one that says nothing else is no reply of the fold (its
 * question goes above the words with the newest's, the tasks it handed on are drawn with them). `n`
 * counts what the fold opens. The newest is the reply the box stands in the place of (fold.key), the
 * one rule every part of the box reads. Pure.
 */
export function foldView<M extends ViewMessage>(fold: CompactFold<M>): FoldView<M> {
  const newest = fold.parts.find((b) => b.key === fold.key)!;
  if (!fold.standIn) {
    const above = fold.lead;
    return { above, words: fold.text, handedTo: [], label: combinedLabel(fold.parts.length), parts: fold.parts.map((box) => ({ box, text: box.text ?? '', asked: partMessages({ lead: above }, box) })) };
  }
  const words = newest.text ?? fold.text;
  const others = fold.parts.filter((b) => b.key !== fold.key).map((box) => {
    const own = box.text ?? '';
    const text = withoutShown(own, words);
    return { box, text, same: !!own.trim() && !text.trim() };
  });
  // A reply that says only the shown words: the box says it; its question is asked above them (oldest first).
  const same = others.filter((x) => x.same).map((x) => x.box).reverse();
  const above = [...same.flatMap((b) => b.messages), ...newest.messages];
  const handedTo = [...new Set([...same, newest].flatMap((b) => b.handedTo ?? []))];
  const inside = others.filter((x) => !x.same);
  // Nothing left to open: no fold (its words would say "0 earlier replies").
  return { above, words, handedTo, label: inside.length ? earlierLabel(inside.length) : '', parts: inside.map(({ box, text }) => ({ box, text, asked: partMessages({ lead: above }, box) })) };
}

/** The open boxes the card draws as boxes of their own: every one but the parts inside the fold (the newest part's place is the combined box's). */
export function openWithFold<M extends ViewMessage>(open: readonly CardBox<M>[], fold: CompactFold<M> | null): CardBox<M>[] {
  if (!fold) return open as CardBox<M>[];
  const inside = new Set(fold.parts.map((b) => b.key));
  return open.filter((b) => b.key === fold.key || !inside.has(b.key));
}

/** His messages a part draws inside the fold: its own question when it is not the one drawn above the combined words. */
export function partMessages<M extends ViewMessage>(fold: Pick<CompactFold<M>, 'lead'>, part: Pick<CardBox<M>, 'messages'>): M[] {
  const above = new Set(fold.lead.map((m) => m.id));
  return part.messages.filter((m) => !above.has(m.id));
}

/** The quiet head of a part inside the fold: when, the newest marked; never the card's own task again (thread-box-head.ts). English UI text. */
export function partHead(when: string, newest: boolean): string {
  return [when, ...(newest ? ['newest'] : [])].filter(Boolean).join(' · ');
}

/** The combined box's own key: how many replies it says, and what its press reads. */
export interface CompactKey { n: number; acks: CompactPartRef[] }

/**
 * The combined box's own "Acknowledge n replies", or null. `parts`: what the fold draws. `cardReads`:
 * what the card's own key reads at a press now (thread-card-ack.ts ackAllNow), null when the card
 * draws no such key. `greyed`: a reply his press already greyed while the card stays.
 *
 * Null when nothing of it is left to read, and when the card's key reads exactly what is left of it:
 * that key is then the combined box's one key. Else its own, for its parts alone (the card's key then
 * reads more, or there is none).
 */
export function compactOwnKey(parts: ReadonlyArray<CompactPartRef & { words?: string }>, cardReads: readonly CompactPartRef[] | null, greyed: (a: CompactPartRef) => boolean = () => false): CompactKey | null {
  const left = parts.filter((a) => !greyed(a));
  if (!left.length) return null;
  if (cardReads && cardReads.length === left.length && new Set(cardReads.map(refKey)).size === left.length && left.every((a) => cardReads.some((c) => refKey(c) === refKey(a)))) return null;
  return { n: left.length, acks: left.map(({ id, at, words }) => ({ id, at, ...(words !== undefined ? { words } : {}) })) };
}

/**
 * A reply inside the fold says "Acknowledged": his Acknowledge read it and the card still stands
 * greyed for him. Read from what the card's list holds of his presses (ack-stay.ts), never written:
 * the box that reply is stands greyed by its Acknowledge (not by his Follow up, which says its own
 * word), or the card stands greyed whole by his Acknowledge (not by a choice, a snooze or a fold,
 * which say their own word on the card, nor closed by its node). Pure.
 */
export function partAcked(m: AckStays, threadId: string, part: CompactPartRef): boolean {
  const s = m.stays.get(threadId);
  if (!s) return false;
  if (s.whole) return !s.word && !s.gone;
  return boxGreyed(m, threadId, part.id, part.at) && !boxFollowed(m, threadId, part.id);
}

/** What a card draws of the record now (`shown`), and a record that waits for the card to leave his view (`held`). */
export interface CompactLatch { shown: ThreadCompact | null; held: ThreadCompact | null }

/** Two records are the same one: written at the same time, the same words over the same parts. */
export function sameRecord(a: ThreadCompact | null, b: ThreadCompact | null): boolean {
  if (!a || !b) return a === b;
  return a.at === b.at && a.text === b.text && sameParts(a.parts, b.parts);
}

/**
 * What a card draws when its thread is read again with `record` (null: none, or the experiment off).
 * `was`: what it held before; undefined on its first draw (the list was opened, or the card came into
 * it). `inView`: the card is in front of him now, asked only for a record Walnut wrote by itself that
 * the card does not draw yet.
 *
 * Why: a card that turns from three boxes into one while he reads it is a change under his eyes that
 * he did not ask for. So a record with `auto` that arrives for a card in view is held, the card drawn
 * as it was (with the record it drew before, or none), and taken once the card has left his view
 * (call again with `inView` false) or is drawn anew. A record he asked for, one that comes for a card
 * out of view, and a record taken off (Undo) are drawn at once. Pure.
 */
export function latchNext(was: CompactLatch | undefined, record: ThreadCompact | null, inView: () => boolean): CompactLatch {
  if (!record) return was && !was.shown && !was.held ? was : { shown: null, held: null };
  if (!was) return { shown: record, held: null };
  if (sameRecord(record, was.shown)) return was.held ? { shown: was.shown, held: null } : was;
  if (!record.auto || !inView()) return { shown: record, held: null };
  return sameRecord(record, was.held) ? was : { shown: was.shown, held: record };
}

/** What the card's menu offers. */
export interface CompactMenu { compact: boolean; undo: boolean }
export const NO_COMPACT_MENU: CompactMenu = { compact: false, undo: false };

/**
 * The card's menu: "Compact replies" while the server would take the ask (`refusal` null: its
 * compactRefusal from two replies), "Undo compact" while a combined box is drawn. Neither with the
 * experiment off or on a closed card. Pure.
 */
export function compactMenuOf(x: { on: boolean; closed: boolean; refusal: CompactRefusal | null; drawn: boolean }): CompactMenu {
  if (!x.on || x.closed) return NO_COMPACT_MENU;
  return { compact: x.refusal === null, undo: x.drawn };
}

/** A run that did not combine, said on the card. English UI text. */
export const COMPACT_FAILED_WORDS = 'Its agent was not asked. Try again.';
/** Its agent was asked: the card's replies stay a box each until it writes one. English UI text. */
export const COMPACT_ASKED_WORDS = 'Asked its agent to write one reply in their place. Until it does, they stay as they are.';
export const COMPACT_ASKED_BEFORE_WORDS = 'Its agent was asked within the hour. Until it writes one reply, they stay as they are.';
export const COMPACT_NO_SESSION_WORDS = 'Not asked: this task has no session. Start it, then try again.';
export const COMPACT_STOPPED_WORDS = 'Not asked: its session is stopped. Resume it, then try again.';
export const COMPACT_CHANGED_WORDS = 'The replies changed meanwhile. Try again.';
export const COMPACT_NOTHING_WORDS = 'Nothing to combine here now.';
export const UNDO_COMPACT_FAILED_WORDS = 'The compact was not undone. Try again.';
export const UNDO_COMPACT_NOTHING_WORDS = 'There was no compact to undo.';
/** His Undo named a record the server holds no more: Walnut combined the replies again since. English UI text. */
export const UNDO_COMPACT_STALE_WORDS = 'These replies were combined again since. The card now shows the newer version.';

/**
 * What his Compact of ONE thread says: whom it asked (`said`), or why nobody was; null when the answer
 * itself combined the replies. Pure.
 */
export function compactRunWords(run: ThreadsCompactRun): { words: string; said?: true } | null {
  if (run.compacted.length > 0) return null;
  const { asked } = run;
  if (asked?.sent.length) return { words: COMPACT_ASKED_WORDS, said: true };
  if (asked?.failed.length) return { words: COMPACT_FAILED_WORDS };
  if (asked?.unsure?.length || asked?.askedBefore) return { words: COMPACT_ASKED_BEFORE_WORDS, said: true };
  if (asked?.unreached.length) return { words: asked.unreached[0]!.why === 'stopped' ? COMPACT_STOPPED_WORDS : COMPACT_NO_SESSION_WORDS };
  const why = run.skipped[0]?.why;
  if (why === 'changed') return { words: COMPACT_CHANGED_WORDS };
  // Nothing left to combine (he read one meanwhile, the thread closed, a record covers them already), or a card its agent is not asked about.
  return { words: COMPACT_NOTHING_WORDS };
}

