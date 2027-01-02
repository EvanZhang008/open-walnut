/**
 * A card of the chat that asks him keeps asking for as long as it is on his screen, though a newer card of its thread stands below by
 * then and asks the same: what he is about to press never goes from under his hand (chat-thread-card.tsx). It is one question, known by
 * its id, so his press on either answers it. Once the card has left his screen the newest one alone asks,
 * unless the chat shows several questions of the thread: each of those waits on the card that put it.
 *
 * Kept by card for the page (pressKey), not in the card: its row is drawn anew as a turn ends, streamed and then saved.
 */
import { useLayoutEffect, useSyncExternalStore, type RefObject } from 'react';
import type { OrgThread } from '@/api/org-threads';
import { asAsked } from '@/components/org/kept-question';
import { offersDecision } from '@/components/org/thread-cards-tree-model';

/** The question each card on his screen asks. */
const asking = new Map<string, string>();
const heard = new Set<() => void>();
const subscribe = (fn: () => void) => { heard.add(fn); return () => { heard.delete(fn); }; };
function put(card: string, ask: string | undefined): void {
  if (asking.get(card) === ask) return;
  if (ask === undefined) asking.delete(card); else asking.set(card, ask);
  for (const fn of [...heard]) fn();
}

/** The question `t` waits on him with, by its id. */
const asksWith = (t: OrgThread | undefined): string | undefined => (t && offersDecision(t) && !t.askedIn ? asAsked(t).askId : undefined);

/** The card `card` asked him on his screen what its thread asks still, or asked last: it stays as it was. One the thread asks since is the newest card's alone. */
export function useAskHeld(card: string, t: OrgThread | undefined): boolean {
  const now = asksWith(t);
  return useSyncExternalStore(subscribe, () => { const kept = asking.get(card); return kept !== undefined && (now === undefined || now === kept); });
}

/** Notes while card `card`, drawn at `el`, asks him (`asks`) whether it is on his screen. */
export function useNoteAsking(card: string, el: RefObject<HTMLElement | null>, t: OrgThread | undefined, asks: boolean): void {
  const ask = asks ? asksWith(t) : undefined;
  const watches = asks || asking.has(card);
  useLayoutEffect(() => {
    const drawn = el.current;
    if (!watches || !drawn || typeof IntersectionObserver === 'undefined') return undefined;
    // Out of a page that is hidden nothing leaves: it is there as he comes back.
    const io = new IntersectionObserver((all) => { const here = all.at(-1)!.isIntersecting; if (!here) put(card, undefined); else if (ask !== undefined) put(card, ask); });
    io.observe(drawn);
    return () => io.disconnect();
  }, [card, el, ask, watches]);
}
