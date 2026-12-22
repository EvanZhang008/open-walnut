/**
 * A thread card with the keys of each conversation at its very bottom (experiment threads_keys_below;
 * 2026-12-22, the design he picked on the live page). The look is thread-keys-below.css; here is what the
 * card's components ask:
 *
 * - keysBelow: the switch. A box says its status in its foot, beside its keys, and names who speaks; its
 *   card (KEYS_BELOW_CARD) is a column with its name pinned at the top and its reply field, then
 *   "Acknowledge n replies", at the bottom.
 * - useReadToEnd / useReadBoxes: which answers he has had on screen, first line and last, so "Acknowledge
 *   n replies" never reads one he has not come to. Kept for the page, by thread and answer.
 */
import { useCallback, useEffect, useSyncExternalStore, type RefObject } from 'react';
import { useExperimental } from '@/hooks/useExperimental';
import { scrollerOf } from '@/hooks/scroll-jump';

export const useKeysBelow = (): boolean => useExperimental('threads_keys_below');

/** The class of a card drawn so. */
export const KEYS_BELOW_CARD = 'is-keys-below';

const read = new Set<string>();
const listeners = new Set<() => void>();
const keyOf = (thread: string, a: { id: string; at: string }): string => `${thread}\n${a.id}\n${a.at}`;
const subscribe = (f: () => void): (() => void) => { listeners.add(f); return () => { listeners.delete(f); }; };

/** What the pinned head and the pinned last rows of the card around `el` cover of its list: a line under them is not on screen. */
function covered(el: HTMLElement): string {
  const card = el.closest<HTMLElement>(`.${KEYS_BELOW_CARD}`);
  const head = card?.querySelector<HTMLElement>(':scope > .org-thread-head, :scope > .ask-card > .ask-card-question');
  const px = (v: string | undefined) => Math.round(Number.parseFloat(v ?? '') || 0);
  const top = head ? px(getComputedStyle(head).top) + head.offsetHeight : 72;
  // The card's own row, and the message's last row that stands on it.
  const row = el.parentElement?.querySelector<HTMLElement>(':scope > .org-thread-entry-meta');
  const bottom = (card ? px(getComputedStyle(card).getPropertyValue('--keys-foot')) : 58) + (row?.offsetHeight ?? 46);
  return `-${top}px 0px -${bottom - 2}px 0px`;
}

/**
 * Marks answer `ack` of thread `thread` read to its end once both the box's first line (`first`) and the
 * end of its words (`last`) have been in the clear part of the list, together or one after the other.
 * `ack` null: nothing to read there.
 */
export function useReadToEnd(thread: string, ack: { id: string; at: string } | null | undefined, first: RefObject<Element | null>, last: RefObject<Element | null>): void {
  const key = ack ? keyOf(thread, ack) : null;
  useEffect(() => {
    const a = first.current;
    const z = last.current;
    if (!key || !a || !z || read.has(key)) return undefined;
    const seen = { a: false, z: false };
    const o = new IntersectionObserver((hits) => {
      for (const h of hits) if (h.isIntersecting) seen[h.target === a ? 'a' : 'z'] = true;
      if (!seen.a || !seen.z) return;
      o.disconnect();
      read.add(key);
      for (const f of listeners) f();
    }, { root: scrollerOf(a as HTMLElement), rootMargin: covered(a as HTMLElement) });
    o.observe(a);
    o.observe(z);
    return () => o.disconnect();
  }, [key, first, last]);
}

/** Whether he has had answer `ack` of thread `thread` on screen to its end; every one, with the switch off. */
export function useReadBoxes(thread: string): (ack: { id: string; at: string }) => boolean {
  const on = useKeysBelow();
  useSyncExternalStore(subscribe, () => read.size);
  return useCallback((ack) => !on || read.has(keyOf(thread, ack)), [on, thread]);
}
