/**
 * What of a box he had before him when he began to type a reply, kept beside the draft (`<draft>:seen`), so
 * his send reads that much and no more. Words that came while he typed stay unread, white with their
 * Acknowledge: a send marks as read only what was on screen when the reply began. The box is named by
 * its key and the time its Acknowledge drew then (null: it had nothing to read); a send that goes to another
 * box than the one before him then reads nothing there. A draft with no record (kept by an older version)
 * reads the box as it is drawn. `newest`: the time of the last message the box drew then, so his reply names the
 * message he had over it and not one that came while he typed (box-reply-ref.ts boxReplyRef). `card`: every entry
 * the card drew then, for words that answer its decision, which read the whole card (stay-seen.ts). `drewTo`: how far the card
 * went then, as the server said on it (`drawn_to`), which his send says to the server: what was filed after it stays unread. `over`: what stood
 * right over a Request's own field then, by its names, which his words keep open wherever they are drawn (request-stands.ts overField).
 * `on`: the question he answered that the field stood at then, by the id of the message that asked it: they are on that one wherever they are drawn.
 */
import type { OrgThread } from '@/api/org-threads';
import { clearDraft, readDraftJson, writeDraftJson } from '@/utils/drafts';
import { drewLess, drewNot } from '../../../../src/core/org/box-ref';
import { askedUnder } from '../../../../src/core/org/kept-served';
import { replyOfBox } from '../../../../src/core/org/thread-requests';
import { notHad } from './had-on-screen';
import type { ViewMessage } from '@open-walnut/thread-view';
import { moveNotSent } from './not-sent';
import { replyBoxOf, type CardBox } from './thread-card-boxes-model';

interface Ack { id: string; at: string }
interface Seen { key: string; ack: Ack | null }
/** `at`, `more`: the times of the messages it draws, its own words' and those beside them. */
type SeenBox = Pick<Seen, 'key' | 'ack'> & { at?: string; more?: ReadonlyArray<{ at: string }> };
/** A box as his send from it names it. `upTo`: the last moment he had before him in it, null when that was none of it; left out, the box as it is drawn. */
export interface AsBegun { upTo?: string | null; drewTo?: string; /** The questions of the thread his words leave open (held-press.ts LeavesOpen). */ leaves?: string[]; /** The question he answered whose own Reply this is, by the id of the message that asked it: his words are on that one (box-reply-ref.ts answeredAskOf). */ onAsk?: string }

const newestOf = (b: SeenBox): string | undefined => [b.at, ...(b.more ?? []).map((x) => x.at)].filter((x): x is string => !!x).sort().at(-1);

const seenKey = (draft: string): string => `${draft}:seen`;

const isAck = (x: unknown): x is Ack => !!x && typeof (x as Ack).id === 'string' && typeof (x as Ack).at === 'string';

/** What he had before him as he began the words of `draft`, as kept beside it. */
export function begunWith(draft: string): { key: string; at: string | null; newest?: string; card?: Ack[]; drewTo?: string; over?: string[]; leaves?: string[]; on?: string } | null {
  const v = readDraftJson<unknown>(seenKey(draft));
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  if (typeof o.key !== 'string' || !(o.at === null || typeof o.at === 'string')) return null;
  return { key: o.key, at: o.at, ...(typeof o.newest === 'string' ? { newest: o.newest } : {}), ...(typeof o.drewTo === 'string' ? { drewTo: o.drewTo } : {}), ...(Array.isArray(o.card) ? { card: o.card.filter(isAck) } : {}), ...(Array.isArray(o.over) ? { over: o.over.filter((x): x is string => typeof x === 'string') } : {}), ...(Array.isArray(o.leaves) ? { leaves: o.leaves.filter((x): x is string => typeof x === 'string') } : {}), ...(typeof o.on === 'string' ? { on: o.on } : {}) };
}

/** The field shows `value` now: its first words fix what he had before him; emptied, it is free again. Words kept with no `over`, or no `on`, take what they stand at now. */
export function noteBegun(draft: string, value: string, box: SeenBox | null, card?: readonly Ack[], drewTo?: string, over?: readonly string[], leaves?: readonly string[], on?: string): void {
  const was = value.trim() ? begunWith(draft) : null;
  if (!value.trim()) forgetBegun(draft);
  else if (was) { const more = leaves?.filter((x) => !was.leaves?.includes(x)) ?? []; if ((over && !was.over) || more.length || (on && !was.on)) putBegun(draft, { ...was, ...(on && !was.on ? { on } : {}), ...(over && !was.over ? { over: [...over] } : {}), ...(more.length ? { leaves: [...(was.leaves ?? []), ...more] } : {}) }); } else {
    const newest = box ? newestOf(box) : undefined;
    writeDraftJson(seenKey(draft), { key: box?.key ?? '', at: box?.ack?.at ?? null, ...(newest ? { newest } : {}), ...(card ? { card } : {}), ...(drewTo ? { drewTo } : {}), ...(over ? { over } : {}), ...(leaves?.length ? { leaves } : {}), ...(on ? { on } : {}) });
  }
}

/** The box he had before him when he began the words of `draft`, by its key; none: not kept. */
export const begunOn = (draft: string): string | undefined => begunWith(draft)?.key || undefined;

/**
 * How far the card of `t` went as he began the words of `draft` (no words kept there: as it is drawn, by what the server said on it), less
 * what has not been on his screen by now (had-on-screen.ts) and the replies in `also`. `to`: that time, where the caller holds it.
 */
export const hadTo = (t: OrgThread, draft?: string, to?: string, also: readonly string[] = []): string | undefined => { const at = to ?? (draft ? begunWith(draft)?.drewTo : undefined) ?? t.drawn_to; return at && drewLess(at, [...notHad(t), ...also]); };

/** The same for his answer to what the card asks him: that question is before him as he answers it, whether or not what draws it says so. */
export const hadToAnswer = (t: OrgThread, draft?: string): string | undefined => {
  const at = hadTo(t, draft), its = askedUnder(t as Parameters<typeof askedUnder>[0])?.r.id;
  return at && its ? drewLess(at, [...drewNot(at)].filter((id) => id !== its)) : at;
};

/** `was` (begunWith) is what the words of `draft` were begun with; null: nothing is known of it. */
export function putBegun(draft: string, was: ReturnType<typeof begunWith>): void {
  if (was) writeDraftJson(seenKey(draft), was); else if (readDraftJson<unknown>(seenKey(draft)) !== undefined) clearDraft(seenKey(draft));
}

export function forgetBegun(draft: string): void {
  for (const key of [seenKey(draft), asksKey(draft)]) if (readDraftJson<unknown>(key) !== undefined) clearDraft(key);
}

const asksKey = (draft: string): string => `${draft}:asks`;
/**
 * The question the words of `draft` are for, by the id a send names it with (box-ref.ts PressRef), kept beside them: brought back once that
 * question is over (the card opened again, a reload), or moved to another field, they still say which one they answer. Gone with them.
 */
export function asksOf(draft: string): string | undefined {
  const id = readDraftJson<unknown>(asksKey(draft));
  return typeof id === 'string' && id ? id : undefined;
}
/** `ask`: the question their field asks now; undefined: the field is empty. Written only where that changes something. */
export function noteAsks(draft: string, ask: string | undefined): void {
  if (asksOf(draft) === ask) return;
  if (ask) writeDraftJson(asksKey(draft), ask); else clearDraft(asksKey(draft));
}

/** His words go from one field to the other (a decision that left, a Reply that takes the card's words): what he had before him goes with them, the question they are for, and that they did not go. */
export function moveBegun(from: string, to: string): void {
  moveNotSent(from, to);
  const was = begunWith(from), asks = asksOf(from);
  forgetBegun(to);
  if (was) putBegun(to, was);
  noteAsks(to, asks);
  forgetBegun(from);
}

/** Box `b` as he had it before him when he began: what his send from `draft` names and reads. `strict`: words he began on another card, which read nothing when what he had before him is not kept. */
export function asBegun<B extends SeenBox & { ackId?: string; messages?: ReadonlyArray<{ id: string }> }>(draft: string, b: B, strict = false): B & AsBegun {
  const was = begunWith(draft);
  if (was?.drewTo) b = { ...b, drewTo: was.drewTo };
  if (was?.leaves) b = { ...b, leaves: was.leaves };
  if (!b.ack || (!was && !strict)) return b;
  // A box known by one reply's name would still name it, and the server reads what a send names: his message there instead.
  const upTo = was?.key === b.key ? was.newest ?? was.at : null;
  const none = (): B & AsBegun => ({ ...b, upTo, ack: null, ...(b.ackId && replyOfBox(b.ackId) ? { ackId: b.messages?.at(-1)?.id ?? 'description' } : {}) });
  if (!was || was.key !== b.key || was.at === null) return none();
  if (was.at >= b.ack.at) return { ...b, upTo };
  // A key that names one reply reads that one, whatever time it is given: it came after he began.
  return replyOfBox(b.ack.id) ? none() : { ...b, upTo, ack: { ...b.ack, at: was.at } };
}

/**
 * The box a line from the card's one field files under when it answers no open decision, as he had it before him: the
 * newest that takes words. With none and a decision open (`asks`), which came as he typed, that decision's own box, none of
 * it read: a line that names no box is his answer to the server, and the card, greyed whole, would hide a question he never
 * saw. Null: no box takes it, a plain Follow up of the card.
 */
export function lineBoxOf<M extends ViewMessage>(draft: string, b: { open: CardBox<M>[]; decision: CardBox<M> | null }, asks: boolean): CardBox<M> | null {
  const to = replyBoxOf(b);
  if (to) return asBegun(draft, to);
  return !asks ? null : b.decision ? { ...b.decision, ack: null, ...(begunWith(draft)?.drewTo ? { drewTo: begunWith(draft)!.drewTo } : {}) } : { key: 'decision', ackId: 'description', kind: 'decision', messages: [], at: '', ack: null };
}
