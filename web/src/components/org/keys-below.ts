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

/** What the pinned head and the pinned foot of a card cover of the list, about: a line under them is not on screen. */
const COVERED = '-72px 0px -96px 0px';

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
    }, { root: scrollerOf(a as HTMLElement), rootMargin: COVERED });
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
