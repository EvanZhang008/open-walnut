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
 * - useKeysFoot: the card's own last rows as tall as they are now (a line under the field, a second line
 *   typed), which a message's pinned row stands on: --keys-foot; its keys alone, which the field stands on
 *   where they are under it: --keys-row; and their width, which it leaves them beside it: --keys-width.
 */
import { useEffect, useSyncExternalStore, type RefObject } from 'react';
import { useExperimental } from '@/hooks/useExperimental';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { scrollerOf } from '@/hooks/scroll-jump';
import { frameLater } from '@/utils/frame-later';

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

/** The card's own last rows, pinned at the list's bottom: the field, "Acknowledge n replies", the tools. */
const FOOT = [':scope > .org-thread-follow.is-card-field', ':scope > .ask-card-answer', ':scope > .org-thread-actions', ':scope > .ask-card.org-thread-ask', ':scope.is-popped > .ask-card > .ask-card-answer'].join(', ');
const footOf = (card: HTMLElement): HTMLElement[] => Array.from(card.querySelectorAll<HTMLElement>(FOOT));
const watched = new WeakMap<Element, HTMLElement>();
const changed = new Set<HTMLElement>();
let sizes: ResizeObserver | undefined;

/** One observer for every card: a frame later it reads all that changed, then writes, so a list of cards is laid out once. */
const keepRoom = frameLater(() => {
  const cards = [...changed].filter((card) => card.isConnected);
  changed.clear();
  const read = cards.map((card) => {
    const parts = footOf(card);
    const tall = (field: boolean) => Math.max(0, ...parts.filter((el) => el.classList.contains('is-card-field') === field).map((el) => el.offsetHeight));
    const field = tall(true), keys = tall(false);
    // Narrow, the field stands on the keys (its own `bottom`); else they are side by side.
    const on = parts.find((el) => el.classList.contains('is-card-field'));
    const stacked = !!on && Number.parseFloat(getComputedStyle(on).bottom) > 0;
    const wide = Math.max(0, ...parts.filter((el) => el !== on).map((el) => el.offsetWidth));
    return { card, room: { '--keys-foot': stacked ? field + keys : Math.max(field, keys), '--keys-row': keys, '--keys-width': wide } };
  });
  for (const { card, room } of read) for (const [name, px] of Object.entries(room)) if (px && card.style.getPropertyValue(name) !== `${px}px`) card.style.setProperty(name, `${px}px`);
});

function onSizes(hits: ResizeObserverEntry[]): void {
  for (const h of hits) { const card = watched.get(h.target); if (card && h.target.isConnected) changed.add(card); else sizes?.unobserve(h.target); }
  keepRoom();
}

/** Keeps --keys-foot, --keys-row and --keys-width of the card around `at` (any part of it) the size its own last rows have. */
export function useKeysFoot(at: RefObject<Element | null>, on: boolean): void {
  // After every draw: a row that came with it is watched too.
  useEffect(() => {
    const card = on && typeof ResizeObserver !== 'undefined' ? at.current?.closest<HTMLElement>(`.${KEYS_BELOW_CARD}`) : null;
    if (!card) return;
    sizes ??= new ResizeObserver(onSizes);
    for (const el of footOf(card)) if (!watched.has(el)) { watched.set(el, card); sizes.observe(el); }
  });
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
    // In the list's clear part, and in the window too: hidden Home moves its lists away whole
    // (utils/home-away.ts), so in the list alone a line there stays in sight while he is on another page.
    const list = scrollerOf(a as HTMLElement);
    const roots = list ? [list, null] : [null];
    const within = roots.map(() => ({ a: false, z: false }));
    const watches: IntersectionObserver[] = [];
    const stop = () => { for (const o of watches) o.disconnect(); };
    roots.forEach((root, i) => {
      const o = new IntersectionObserver((hits) => {
        for (const h of hits) {
          const end = h.target === a ? 'a' : 'z';
          within[i]![end] = h.isIntersecting;
          if (within.every((w) => w[end])) seen[end] = true;
        }
        if (!seen.a || !seen.z || read.has(key)) return;
        stop();
        read.add(key);
        for (const f of listeners) f();
      }, { root, rootMargin: root === list ? covered(a as HTMLElement) : '0px' });
      watches.push(o);
      o.observe(a);
      o.observe(z);
    });
    return stop;
  }, [key, first, last]);
}

/** Whether he has had answer `ack` of thread `thread` on screen to its end; every one, with the switch off. */
export function useReadBoxes(thread: string): (ack: { id: string; at: string }) => boolean {
  const on = useKeysBelow();
  useSyncExternalStore(subscribe, () => read.size);
  return useLeanCallback((ack: { id: string; at: string }) => !on || read.has(keyOf(thread, ack)), [on, thread]);
}
