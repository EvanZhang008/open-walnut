/**
 * What he sends from a card's own field, at its foot, is a message of the thread from his press on, on both kinds of card
 * (threads_request_response; sent-in-place.ts has the one rule; 2026-12-25: a sentence from the foot was a small "Sent"
 * line under the field till a reload, and no Request held it). The card is drawn from the thread with those words filed as
 * the server files them (thread-drawn-now.ts heardOn), so they stand at once where a reload puts them: in the Request of
 * the message they reply to, by their time, else as a Request of their own. The server's own copy then takes that place.
 *
 * The field he types in stays where it is on the screen, and so does all under it: the words over it go up by the height
 * of his sentence, as in a chat. A message he has not read never goes off the screen for it: what is missing the field
 * comes down by. His own words come first: what of them is behind a Request's pinned last row comes up over that row,
 * whatever goes off the top (underRow). With the card's end on the screen it is that end which stays, and all at the foot
 * with it: the field is pinned over a card that grew, and held by itself it let his sentence come in behind it. Nothing
 * moves with the field pinned over more of the card.
 */
import { lineTopOf, topLineIn } from '@/components/sessions/line-anchor';
import { useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from 'react';
import type { ImageAttachment } from '@/api/chat';
import type { OrgThread, OrgThreadMessage } from '@/api/org-threads';
import { useHeldState } from '@/hooks/held-state';
import { endInList, holdInBox, keepAt, placeInList, scrollerOf, type Place } from '@/hooks/scroll-jump';
import { coveredTop } from '@/utils/open-at-newest';
import { drawnRun, useDrawingOf } from './drawn-open';
import { filedAs, pairSends, sentNow, settle, unansweredYet, type SentInPlace } from './sent-in-place';
import { askedOn, heardOn, repliedOn, type HeardBox } from './thread-drawn-now';
import { boxReplyRef } from './box-reply-ref';
import { wordsRefOf, type CardBox } from './thread-card-boxes-model';
import { pinEnd, pinnedOf } from './keys-below';
import { LIGHT_CARD } from './light-card';
import { barEndOf } from './thread-focus';
import type { useCardFieldSlot } from './card-field-slot';
import { useCardStaying } from './useAckStay';
import type { ThreadBox } from './thread-follow-up-send';
import { sentLine, type SentLine } from './thread-sending';

/** The words of a send are this card's to pair (sent-in-place.ts sendOf): the same words the thread holds already are another send's. */
const NOT_FILED = () => undefined;

/** The box his send names. */
const boxOf = (s: SentInPlace): HeardBox | undefined => (s.re ? { re: s.re, ...(s.replies ? { replies: s.replies } : {}), ...(s.reply ? { reply: s.reply } : {}), ...(s.drewTo ? { drewTo: s.drewTo } : {}), seen: null, ...(s.images || s.pictures ? { pictures: true as const } : {}) } : undefined);
/** `t` with what he sent from the card's foot and it does not hold yet, and with what his words from a message's Reply read, till it holds those. `t` itself with none. */
export function withFootSent(t: OrgThread, sent: readonly SentInPlace[]): OrgThread {
  pairSends(t.id, t.messages);
  let out = t;
  for (const s of sent) {
    if (s.from !== 'foot' && !(s.from === 'reply' && s.re)) continue;
    const mine = t.messages.filter((m) => filedAs(s, m));
    if (mine.some((m) => m.id === s.filed)) s.held = true;
    if (s.held || mine.length) continue;
    if (s.from === 'reply') { out = repliedOn(out, s.words, s.at, boxOf(s)!); continue; }
    const { heldAsk } = out;
    out = heardOn(out, undefined, s.words, s.at, boxOf(s), undefined, NOT_FILED);
    if (heldAsk) out = { ...out, heldAsk };
  }
  return out;
}
/**
 * The record of `words` he sends from the card's foot, a reply to box `to` (none: to the card). All his send names is kept on it:
 * by the message alone his line was drawn in the Request of that message, and left it once filed (2026-12-27).
 */
export function footSent(t: OrgThread, words: string, images: readonly ImageAttachment[] | undefined, to: CardBox<OrgThreadMessage> | null, /** The card's drawing (drawn-open.ts drawingOf). */ drawing = t.id): SentInPlace {
  const ref: ThreadBox | undefined = to ? boxReplyRef(t, to) ?? wordsRefOf(t, to) : undefined, s = sentNow(t, words, { from: 'foot', images, ...(ref ? { re: ref.re, replies: ref.replies, reply: ref.reply, drewTo: ref.drewTo } : {}) });
  s.run = (ref && askedOn(t, ref).sameAs && drawnRun(drawing, to!)) || s.key;
  return s;
}
export const useFootSent = (t: OrgThread, sent: readonly SentInPlace[]): OrgThread => useMemo(() => withFootSent(t, sent), [t, sent]);

/** A message he has not read, in a card or a Request: it has its Acknowledge, or asks his decision. */
const UNREAD = '[data-needs-him] [data-testid="org-response-ack"], [data-testid="org-thread-entry-ack"], [data-testid="org-answer-option"]:not([disabled])';
const MESSAGE = '.org-request-response, [data-testid="org-thread-entry"]';
/** How tall `el` is while it stays pinned over what scrolls under it, else 0. */
const pinnedHeight = (el: HTMLElement | null | undefined): number => (el && getComputedStyle(el).position === 'sticky' ? el.offsetHeight : 0);
/**
 * Where he sees words begin in `list` for a message of its cards: under the list's bar, the card's pinned name under that, and
 * the Request's under both (2026-12-26: read by their heights alone, two lines of an unread answer went behind the Request's name).
 */
function wordsTop(list: HTMLElement, message: Element): number {
  const card = message.closest<HTMLElement>('.org-thread'), name = message.closest('[data-request]')?.querySelector<HTMLElement>('.org-request-title');
  const top = list.getBoundingClientRect().top;
  // No name of the lighter card is pinned: what it ends under is the list's own bar.
  const root = card?.classList.contains(LIGHT_CARD) ? card.closest('.org-threads') : null, bar = root ? (barEndOf(root) ?? top) - top : 0;
  return top + Math.max(coveredTop(list), card ? pinnedOf(card).under : 0, pinEnd(name), bar);
}
/**
 * The messages in `list` he has not read and has in sight whole from their first word: one partly over the top is none. Read
 * at his press: his sentence may read the one it answers, and what comes in higher up may push others into sight, both in
 * the same draw. The top is where he sees words begin (2026-12-25: a message hidden behind the card's name counted as in
 * sight, and the card's end came down by his whole sentence).
 */
export function unreadInSight(list: HTMLElement): Element[] {
  const { bottom } = list.getBoundingClientRect(), all = new Set<Element>();
  for (const key of Array.from(list.querySelectorAll(UNREAD))) { const message = key.closest(MESSAGE); if (message) all.add(message); }
  // The key at a Request's foot reads the messages in it: each of those is one, never the Request round them, whose name goes off the top first.
  for (const message of [...all]) if ([...all].some((x) => x !== message && message.contains(x))) all.delete(message);
  return [...all].filter((message) => { const at = message.getBoundingClientRect().top; return at >= wordsTop(list, message) && at < bottom; });
}
/** How far `list` may go up with none of `these` leaving its top. */
export const roomOver = (list: HTMLElement, these: readonly Element[]): number =>
  Math.min(Infinity, ...these.filter((x) => x.isConnected).map((x) => Math.max(0, x.getBoundingClientRect().top - wordsTop(list, x))));

/** What stays on the screen as his sentence comes in over the field he types in: `el` where `was` says, and the messages he has not read (`unread`) under the list's top. `line`: the line of `el` at the middle of the view, which he may be reading. `row`: its last row as it stood pinned over it at his press. */
export interface FieldStays { el: Element; was: Place | null; unread: readonly Element[]; line?: Line | null; row?: RowOver | null }
/** The last row of a Request pinned over it: how much of the Request is behind and under it (`under`), and how tall the row is. */
interface RowOver { under: number; tall: number }
interface Line { node: Node; offset: number; top: number }
const lineAtMiddle = (list: Element, el: Element): Line | null => {
  const r = list.getBoundingClientRect(), mid = r.top + r.height / 2;
  return el.getBoundingClientRect().top < mid ? topLineIn(el, mid, r.bottom) : null;
};
/** How far what came in over `line` in the same draw took it down: the list goes up by that first, whatever it takes off the top. */
const tookDown = (list: Element, { line, was }: FieldStays): number => {
  const now = line?.node.isConnected ? lineTopOf(line.node, line.offset) : null;
  return now === null ? 0 : Math.max(0, now - line!.top - (list.getBoundingClientRect().top - was!.listTop));
};
/** Once his sentence is drawn: the list goes up by its height. The one way for the card's own field and for a Reply's (thread-box-reply.tsx). */
export function keepField(at: FieldStays | null): void {
  const list = at?.was && at.el.isConnected ? scrollerOf(at.el) : null, stood = list?.scrollTop;
  if (list && at!.row) at = { ...at!, was: { ...at!.was!, top: at!.was!.top - broughtUp(list, at!.el, at!.row) } };
  if (at?.was && at.el.isConnected) keepAt(at.el, at.was, (list) => Math.max(roomOver(list, at.unread) + tookDown(list, at), underRow(list, at.el)));
  // The list's keeper goes on from there: it let go for this scroll, and what is drawn before the next frame moved him by all of its height.
  if (list && list.scrollTop !== stood) holdInBox(list, { el: at!.el });
}
const lastRow = (el: Element) => el.querySelector<HTMLElement>(':scope > .org-thread-entry-meta');
/** The last row of `el` pinned over it; null at its own place. */
function rowOver(el: Element): RowOver | null {
  const row = lastRow(el);
  if (!row || !pinnedHeight(row)) return null;
  const box = getComputedStyle(el), px = (v: string) => Number.parseFloat(v) || 0;
  const under = el.getBoundingClientRect().bottom - px(box.paddingBottom) - px(box.borderBottomWidth) - px(getComputedStyle(row).marginBottom) - row.getBoundingClientRect().bottom;
  const words = el.querySelector(':scope > .org-thread-box-last')?.previousElementSibling;
  const room = words ? px(getComputedStyle(words).paddingBottom) - px(getComputedStyle(row, '::before').height) : 0;
  return under > Math.max(1, room) ? { under, tall: row.offsetHeight } : null;
}
/** How much of `el` he has in sight over its last row. */
const inSight = (list: HTMLElement, el: Element): number => lastRow(el)!.getBoundingClientRect().top - wordsTop(list, el);
/**
 * How much of `el` is behind and under its last row, pinned at the list's end: his next sentence comes in there. 0 with the row at its own place,
 * and with more of it than he has in sight: the words before him would all go for it. 0 too while only the room under the last words is there, less
 * the shade over the row: no word of his is covered, so nothing has to move for it.
 */
export function underRow(list: HTMLElement, el: Element): number {
  const over = rowOver(el);
  return over && over.under < inSight(list, el) ? over.under : 0;
}
/**
 * The same of the row as it stood at his press (`was`), once his sentence is drawn: a field of several lines is one line high again, so what stood
 * behind those lines is in sight and counts on neither side (2026-12-31, 390 px: six lines of a field left 10 px of the words over it, and the end
 * of what he sent stayed 100 px behind the row).
 */
function broughtUp(list: HTMLElement, el: Element, was: RowOver): number {
  const row = lastRow(el);
  return row && was.under - Math.max(0, was.tall - row.offsetHeight) < inSight(list, el) ? was.under : 0;
}
/**
 * The same for the field of a Reply in `el`, a Request or a decision: the end of `el` stays, and the field, its last row,
 * with it (2026-12-26: it came back lower by his sentence, behind the card's pinned last row, and he typed the next one unseen).
 * What he has not read in `el` itself he replies to now, so it may go up with the rest.
 * With that end under the view the row stands pinned over it, and his sentence would come in behind the row: the end comes up to it (broughtUp).
 */
export function replyStays(el: Element | null | undefined): FieldStays | null {
  const list = el && scrollerOf(el);
  return list ? { el, was: { ...placeInList(el, el.getBoundingClientRect().bottom), end: true }, unread: unreadInSight(list).filter((x) => !el.contains(x)), line: lineAtMiddle(list, el), row: rowOver(el) } : null;
}

/** The field he sent from, and how far down its message it stands: found there once the field is drawn no more. */
export interface SentFrom { field: Element; message: Element | null; down: number }
export function sentFrom(field: Element | null): SentFrom | null {
  const message = field?.closest(MESSAGE) ?? null;
  return field && { field, message, down: message ? field.getBoundingClientRect().top - message.getBoundingClientRect().top : 0 };
}
/** Where that field stands on the screen, or stood before the server had his words and only they are drawn there. Null: nor is its message. */
function placeOfSent({ field, message, down }: SentFrom): Place | null {
  if (field.getClientRects().length) return placeInList(field);
  return message?.getClientRects().length ? placeInList(message, message.getBoundingClientRect().top + down) : null;
}

/**
 * The same for `field`, which comes in for what he types on with after a send from another one, `from`: it stands where that one stands, or he would look for his next letter
 * lower down (2026-12-26: 94 px at 1568, 130 px at 390), and where it stood, when the server was faster than his next letter (2026-12-29: 80 px). Null: neither it nor its message is drawn any more.
 */
export function fieldStays(field: Element, from: SentFrom | null): FieldStays | null {
  const was = from && placeOfSent(from), list = was && scrollerOf(field);
  return list ? { el: field, was, unread: unreadInSight(list).filter((x) => !x.contains(field)) } : null;
}

/** About a line of his words, in px: that much of a message in sight is his words in sight. */
const A_LINE = 20;
/** Whether he sees the message drawn under one of `ids` in `card`: in what the list shows of it, between its pinned name and its own last rows. Drawn nowhere: no. */
export function seesMessage(card: HTMLElement, ids: readonly string[]): boolean {
  const el = Array.from(card.querySelectorAll('[data-message]')).find((x) => ids.includes(x.getAttribute('data-message')!));
  if (!el) return false;
  const list = scrollerOf(el);
  if (!list) return true;
  // The Request's own last row stays pinned over its messages too, on the card's.
  const row = el.closest('[data-request]')?.querySelector<HTMLElement>(':scope > .org-thread-entry-meta');
  const { foot } = pinnedOf(card), at = el.getBoundingClientRect(), end = Math.min(list.getBoundingClientRect().bottom, foot, pinnedHeight(row) ? row!.getBoundingClientRect().top : Infinity);
  return at.bottom - A_LINE >= wordsTop(list, el) && at.top + A_LINE <= end;
}

/**
 * The foot's sends: `on`, the card draws them as messages. `key`: the draft key of its field.
 * `tall`: the field keeps the height it had at the send while it is on its way and while his press holds the card. Let go after
 * that, the card's end stays where it is (2026-12-26: with two answers unread nothing held the card, so nothing ended it, and
 * the field stood ten lines tall till a reload).
 * `far`: those whose message he does not see (its Request is higher up, or the card goes on under what the list shows), said
 * in the line under the field: he sent, and nothing in sight said so (2026-12-25). Over once he sees it, once it is answered
 * and once the card has it no more.
 */
export function useFootSends(t: OrgThread, { slot, sent }: Pick<ReturnType<typeof useCardFieldSlot>, 'slot' | 'sent'>, key: string, on: boolean) {
  const drawing = useDrawingOf(t.id), stays = useRef<(FieldStays & { s: SentInPlace | null }) | null>(null);
  const [far, farNow, setFar] = useHeldState<readonly SentInPlace[]>([]);
  // A send is changed in place as it settles (sent-in-place.ts): drawn again then.
  const [, settled] = useReducer((n: number) => n + 1, 0);
  const messages = useRef(t.messages);
  messages.current = t.messages;
  // This card, never another copy of it on the page (2026-12-26: Home stays mounted behind a page, and its hidden field was read).
  const cardNow = () => slot.ground.current?.closest<HTMLElement>('.org-thread') ?? null;
  const unseen = (s: SentInPlace): boolean => {
    const card = cardNow();
    if (!card || !unansweredYet(s, messages.current) || (s.held && !messages.current.some((m) => filedAs(s, m)))) return false;
    return !seesMessage(card, [...s.ids]);
  };
  const look = useRef(() => {});
  look.current = () => { const all = farNow.current, out = all.filter(unseen); if (out.length < all.length) setFar(out); };
  const [tall, setTall] = useState(false);
  const staying = useCardStaying(t.id), waits = sent.some((s) => s.from === 'foot' && s.state === 'waiting');
  useEffect(() => {
    if (!tall || staying || waits) return;
    const card = cardNow();
    if (card) stays.current = { s: null, el: card, was: endInList(card), unread: [] };
    setTall(false);
  }, [tall, staying, waits]);
  useLayoutEffect(() => {
    const at = stays.current;
    stays.current = null;
    keepField(at);
    const s = at?.s;
    if (s) { const all = farNow.current, out = [...all, s].filter(unseen); if (out.length || all.length) setFar(out); }
  }, [sent, tall]);
  // Whatever brought it in sight: the card drawn anew, its height, his scroll.
  useLayoutEffect(() => { if (far.length) look.current(); });
  useEffect(() => {
    const card = far.length ? cardNow() : null, list = card && scrollerOf(card);
    if (!card) return undefined;
    let asked = 0;
    const soon = () => { asked = asked || requestAnimationFrame(() => { asked = 0; look.current(); }); };
    list?.addEventListener('scroll', soon, { passive: true });
    const sized = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(soon);
    sized?.observe(card, { box: 'border-box' });
    if (list) sized?.observe(list, { box: 'border-box' });
    return () => { list?.removeEventListener('scroll', soon); sized?.disconnect(); cancelAnimationFrame(asked); };
  }, [far.length > 0]); // eslint-disable-line react-hooks/exhaustive-deps -- the card is one element for as long as it is drawn
  return {
    tall,
    far: far.map((s): SentLine => sentLine(s)),
    /** He sends `words`, a reply to box `to` (none: to the card). Null: not drawn as a message. */
    send: (words: string, images: readonly ImageAttachment[] | undefined, to: CardBox<OrgThreadMessage> | null): SentInPlace | null => {
      if (!on || t.closed) return null;
      const s = footSent(t, words, images, to, drawing);
      const card = cardNow(), end = card && endInList(card);
      const el = card && Array.from(card.querySelectorAll('textarea[data-draft-key]')).find((x) => x.getAttribute('data-draft-key') === key), list = el && scrollerOf(el), unread = list ? unreadInSight(list) : [];
      const line = card && list && lineAtMiddle(list, card);
      if (card) stays.current = end || !el ? { s, el: card, was: end, unread, line } : { s, el, was: placeInList(el), unread, line };
      setTall(true);
      slot.sent(s, true);
      return s;
    },
    /** It did not go: his words are in the field again, which is as tall as they are. */
    failed: (s: SentInPlace | null) => { if (!s) return; settle(s, 'failed'); slot.sent(s, false); setTall(false); setFar(farNow.current.filter((x) => x !== s)); },
    /** The server took it. */
    taken: (s: SentInPlace | null) => { if (s) { settle(s, 'taken'); settled(); } },
  };
}
