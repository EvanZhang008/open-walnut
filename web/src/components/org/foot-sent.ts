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
import { endInList, keepAt, placeInList, type Place } from '@/hooks/scroll-jump';
import { coveredTop } from '@/utils/open-at-newest';
import { drawnRun, sentInto } from './drawn-open';
import { filedAs, sentNow, type SentInPlace } from './sent-in-place';
import { askedOn, heardOn, localId } from './thread-drawn-now';
import { boxRefOf, type CardBox } from './thread-card-boxes-model';
import { pinnedOf } from './keys-below';
import type { useCardFieldSlot } from './card-field-slot';
import type { OrgThreadMessage } from '@/api/org-threads';
import { useCardStaying } from './useAckStay';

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
 * How far the list may go up with no message he has not read leaving its top: one partly over it already is none. The top is
 * where he sees words begin: under the card's pinned name, and the Request's under that one (2026-12-25: a message hidden
 * behind the name counted as in sight, and the card's end came down by his whole sentence).
 */
export function roomOverUnread(list: HTMLElement): number {
  const view = list.getBoundingClientRect(), top = view.top + coveredTop(list), heads = new Map<Element, number>();
  let room = Infinity;
  for (const key of Array.from(list.querySelectorAll(UNREAD))) {
    const message = key.closest(MESSAGE), card = message?.closest<HTMLElement>('.org-thread');
    if (!message) continue;
    if (card && !heads.has(card)) heads.set(card, pinnedOf(card).head);
    const from = top + (card ? heads.get(card)! : 0) + pinnedHeight(message.closest('[data-request]')?.querySelector<HTMLElement>('.org-request-title'));
    const at = message.getBoundingClientRect().top;
    if (at >= from && at < view.bottom) room = Math.min(room, at - from);
  }
  return room;
}

/** The foot's sends: `on`, the card draws them as messages. `tall`: the field keeps the height it had at the send, till the card's stay ends. */
export function useFootSends(t: OrgThread, slot: Pick<ReturnType<typeof useCardFieldSlot>, 'slot' | 'sent'>, draft: string, on: boolean) {
  const stays = useRef<{ el: Element; was: Place } | null>(null);
  const [tall, setTall] = useState(false);
  const staying = useCardStaying(t.id);
  useEffect(() => { if (!staying) setTall(false); }, [staying]);
  useLayoutEffect(() => {
    const at = stays.current;
    stays.current = null;
    if (at?.el.isConnected) keepAt(at.el, at.was, roomOverUnread);
  }, [slot.sent]);
  return {
    tall,
    /** He sends `words`, a reply to box `to` (none: to the card). Null: not drawn as a message. */
    send: (words: string, images: readonly ImageAttachment[] | undefined, to: CardBox<OrgThreadMessage> | null): SentInPlace | null => {
      if (!on || t.closed) return null;
      const re = to ? boxRefOf(to, t.messages).re : undefined;
      const s: SentInPlace = { ...sentNow(t, words, 0, false, images), foot: re ? { re } : {} };
      const asked = !!re && !!askedOn(t.messages, re).sameAs;
      sentInto(t.id, (asked && drawnRun(t.id, to!.key)) || localId(s.at), s);
      const el = Array.from(document.querySelectorAll('textarea[data-draft-key]')).find((x) => x.getAttribute('data-draft-key') === draft);
      const card = el?.closest('.org-thread'), end = card && endInList(card);
      if (card && end) stays.current = { el: card, was: end };
      else if (el) stays.current = { el, was: placeInList(el) };
      setTall(true);
      slot.slot.sent(s, true);
      return s;
    },
    /** It did not go: his words are in the field again. */
    failed: (s: SentInPlace | null) => { if (s) slot.slot.sent(s, false); },
  };
}
