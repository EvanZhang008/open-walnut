/**
 * What he sends from a card's own field, at its foot, is a message of the thread from his press on, on both kinds of card
 * (threads_request_response; sent-in-place.ts has the one rule; 2026-12-25: a sentence from the foot was a small "Sent"
 * line under the field till a reload, and no Request held it). The card is drawn from the thread with those words filed as
 * the server files them (thread-drawn-now.ts heardOn), so they stand at once where a reload puts them: in the Request of
 * the message they reply to, by their time, else as a Request of their own. The server's own copy then takes that place.
 *
 * The field he types in stays where it is on the screen, and so does all under it: the words over it go up by the height
 * of his sentence, as in a chat. A message he has not read never goes off the screen for it: what is missing the field
 * comes down by. With the card's end on the screen it is that end which stays, and all at the foot with it: the field is
 * pinned over a card that grew, and held by itself it let his sentence come in behind it. Nothing moves with the field
 * pinned over more of the card.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ImageAttachment } from '@/api/chat';
import type { OrgThread } from '@/api/org-threads';
import { endInList, keepAt, placeInList, scrollerOf, type Place } from '@/hooks/scroll-jump';
import { coveredTop } from '@/utils/open-at-newest';
import { drawnRun, sentInto } from './drawn-open';
import { filedAs, sentNow, type SentInPlace } from './sent-in-place';
import { askedOn, heardOn, localId } from './thread-drawn-now';
import { boxRefOf, type CardBox } from './thread-card-boxes-model';
import { pinEnd, pinnedOf } from './keys-below';
import type { useCardFieldSlot } from './card-field-slot';
import type { OrgThreadMessage } from '@/api/org-threads';
import { useCardStaying } from './useAckStay';
import { sentText, type SentLine } from './thread-sending';

/** Those the thread held once: moved to another card or taken away later, they never come back from here. */
const held = new WeakSet<SentInPlace>();

/** `t` with what he sent from the card's foot and it does not hold yet. `t` itself with none. Pure but for what it held once. */
export function withFootSent(t: OrgThread, sent: readonly SentInPlace[]): OrgThread {
  let out = t;
  for (const s of sent) {
    if (!s.foot) continue;
    if (t.messages.some((m) => filedAs(s, m))) held.add(s);
    if (held.has(s)) continue;
    const { heldAsk } = out;
    out = heardOn(out, undefined, s.words, s.at, s.foot.re ? { re: s.foot.re, seen: null, ...(s.images ? { pictures: true as const } : {}) } : undefined);
    if (heldAsk) out = { ...out, heldAsk };
  }
  return out;
}
export const useFootSent = (t: OrgThread, sent: readonly SentInPlace[]): OrgThread => useMemo(() => withFootSent(t, sent), [t, sent]);

/** A message he has not read, in a card or a Request: it has its Acknowledge, or asks his decision. */
const UNREAD = '[data-testid="org-response-ack"], [data-testid="org-thread-entry-ack"], [data-testid="org-answer-option"]:not([disabled])';
const MESSAGE = '.org-request-response, [data-testid="org-thread-entry"]';
/** How tall `el` is while it stays pinned over what scrolls under it, else 0. */
const pinnedHeight = (el: HTMLElement | null | undefined): number => (el && getComputedStyle(el).position === 'sticky' ? el.offsetHeight : 0);
/**
 * Where he sees words begin in `list` for a message of its cards: under the list's bar, the card's pinned name under that, and
 * the Request's under both (2026-12-26: read by their heights alone, two lines of an unread answer went behind the Request's name).
 */
function wordsTop(list: HTMLElement, message: Element): number {
  const card = message.closest<HTMLElement>('.org-thread'), name = message.closest('[data-request]')?.querySelector<HTMLElement>('.org-request-title');
  return list.getBoundingClientRect().top + Math.max(coveredTop(list), card ? pinnedOf(card).under : 0, pinEnd(name));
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
  return [...all].filter((message) => { const at = message.getBoundingClientRect().top; return at >= wordsTop(list, message) && at < bottom; });
}
/** How far `list` may go up with none of `these` leaving its top. */
export const roomOver = (list: HTMLElement, these: readonly Element[]): number =>
  Math.min(Infinity, ...these.filter((x) => x.isConnected).map((x) => Math.max(0, x.getBoundingClientRect().top - wordsTop(list, x))));

const NONE_WENT: ReadonlySet<SentInPlace> = new Set();
/** The card's own field, by its draft's key, and that card. */
const fieldOf = (draft: string): Element | null => Array.from(document.querySelectorAll('textarea[data-draft-key]')).find((x) => x.getAttribute('data-draft-key') === draft) ?? null;
const cardOf = (draft: string): HTMLElement | null => fieldOf(draft)?.closest<HTMLElement>('.org-thread') ?? null;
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
 * The foot's sends: `on`, the card draws them as messages. `tall`: the field keeps the height it had at the send, till the card's stay ends.
 * `far`: those whose message he does not see at his send (its Request is higher up, or the card goes on under what the list
 * shows), said in the line under the field till he comes to them: he sent, and nothing in sight said so (2026-12-25).
 */
export function useFootSends(t: OrgThread, slot: Pick<ReturnType<typeof useCardFieldSlot>, 'slot' | 'sent'>, draft: string, on: boolean) {
  const stays = useRef<{ s: SentInPlace; el: Element | null; was: Place | null; unread: readonly Element[] } | null>(null);
  const [far, setFar] = useState<readonly SentInPlace[]>([]);
  const [went, setWent] = useState<ReadonlySet<SentInPlace>>(NONE_WENT);
  const messages = useRef(t.messages);
  messages.current = t.messages;
  const unseen = (s: SentInPlace): boolean => { const card = cardOf(draft); return !!card && !seesMessage(card, [localId(s.at), ...messages.current.filter((m) => filedAs(s, m)).map((m) => m.id)]); };
  const [tall, setTall] = useState(false);
  const staying = useCardStaying(t.id);
  useEffect(() => { if (!staying) setTall(false); }, [staying]);
  useLayoutEffect(() => {
    const at = stays.current;
    stays.current = null;
    if (at?.el?.isConnected) keepAt(at.el, at.was!, (list) => roomOver(list, at.unread));
    if (at) setFar((all) => { const out = [...all, at.s].filter(unseen); return out.length || all.length ? out : all; });
  }, [slot.sent]);
  // He came to it: it says itself.
  useEffect(() => {
    const list = far.length ? scrollerOf(cardOf(draft) ?? document.body) : null;
    if (!list) return undefined;
    let asked = 0;
    const look = () => { asked = asked || requestAnimationFrame(() => { asked = 0; setFar((all) => { const out = all.filter(unseen); return out.length < all.length ? out : all; }); }); };
    list.addEventListener('scroll', look, { passive: true });
    return () => { list.removeEventListener('scroll', look); cancelAnimationFrame(asked); };
  }, [far.length > 0, draft]); // eslint-disable-line react-hooks/exhaustive-deps -- `unseen` reads what is drawn at the call
  return {
    tall,
    far: useMemo(() => far.map((s): SentLine => ({ text: sentText(s.words.trim(), s.images?.length ?? 0), mark: went.has(s) ? 'Sent' : 'Sending' })), [far, went]),
    /** He sends `words`, a reply to box `to` (none: to the card). Null: not drawn as a message. */
    send: (words: string, images: readonly ImageAttachment[] | undefined, to: CardBox<OrgThreadMessage> | null): SentInPlace | null => {
      if (!on || t.closed) return null;
      const re = to ? boxRefOf(to, t.messages).re : undefined;
      const s: SentInPlace = { ...sentNow(t, words, 0, false, images), foot: re ? { re } : {} };
      const asked = !!re && !!askedOn(t.messages, re).sameAs;
      sentInto(t.id, (asked && drawnRun(t.id, to!.key)) || localId(s.at), s);
      const el = fieldOf(draft), card = cardOf(draft), end = card && endInList(card), list = el && scrollerOf(el), unread = list ? unreadInSight(list) : [];
      stays.current = card && end ? { s, el: card, was: end, unread } : { s, el, was: el && placeInList(el), unread };
      setTall(true);
      slot.slot.sent(s, true);
      return s;
    },
    /** It did not go: his words are in the field again. */
    failed: (s: SentInPlace | null) => { if (s) { slot.slot.sent(s, false); setFar((all) => all.filter((x) => x !== s)); } },
    /** The server took it. */
    taken: (s: SentInPlace | null) => { if (s) setWent((all) => new Set(all).add(s)); },
  };
}
