/**
 * A thread card with the keys of each conversation at its very bottom (experiment threads_keys_below;
 * 2026-12-22, the design he picked on the live page). The look is thread-keys-below.css; here is what the
 * card's components ask:
 *
 * - keysBelow: the switch. A box says its status in its foot, beside its keys, and names who speaks; its
 *   card (KEYS_BELOW_CARD) is a column with its name pinned at the top and its reply field, then
 *   "Acknowledge n replies", at the bottom.
 * - useKeysFoot: the card's own last rows as tall as they are now (a line under the field, a second line
 *   typed), which a message's pinned row stands on: --keys-foot; its keys alone, which the field stands on
 *   where they are under it, and as tall as which the row stays while his press greys the card: --keys-row; and their width, which it leaves them beside it: --keys-width; what they
 *   had as his press greyed the card, which the greyed label fits in: --keys-held (thread-keys-below.css);
 *   and what of the card is over them before they are pinned: --pin-room.
 */
import { createContext, useContext, useEffect, type RefObject } from 'react';
import { useExperimental } from '@/hooks/useExperimental';
import { frameLater } from '@/utils/frame-later';
import { lineRow } from './pinned-line';

/**
 * Does the place draw its cards so? Not the bounded card above a chat, which has no room for it: the
 * node's own card and one of a task below read alike there (OrgThreads.tsx ThreadItem gives it, for both; ThreadAskCard.tsx for a task
 * with Threads off).
 */
export const KeysBelowPlace = createContext(true);
export const useKeysBelow = (): boolean => {
  const on = useExperimental('threads_keys_below');
  return useContext(KeysBelowPlace) && on;
};

/** The class of a card drawn so. */
export const KEYS_BELOW_CARD = 'is-keys-below';

/** The card's own last rows, pinned at the list's bottom: the field, "Acknowledge n replies", the tools. */
const FOOT = [':scope > .org-thread-follow.is-card-field', ':scope > .ask-card-answer', ':scope > .org-thread-actions', ':scope > .ask-card.org-thread-ask', ':scope.is-popped > .ask-card > .ask-card-answer'].join(', ');
const GROUND = ':scope > .org-thread-boxes-ground, :scope.is-popped > .ask-card > .ask-card-detail';
const HEAD = ':scope > .org-thread-head, :scope > .ask-card > .ask-card-question';
/** The card's own words in sight, at least, over its pinned row (px). */
const WORDS_OVER = 140;
/** A press of his holds the card where it stands: it is greyed, or live again past a decision he answered on it (thread-decided.ts). */
const HELD = '[data-ack-stay], :has(.org-thread-box[data-kind="decided"])';
/** Greyed by his own press: what stands in the place of its keys has their width, whatever it says. What another's write did may take more (its words are a sentence). */
const GREYED = '[data-ack-stay]:not([data-ack-gone])';
/** The width each card's keys had, by thread: drawn anew greyed (the Undo of Clear all), it has no keys to read it from. */
const keysHeld = new Map<string, number>();
/** And how tall their row was: a card drawn anew greyed (Undo of Clear all) has no keys to read it off (2026-12-27: 4 px shorter). */
const rowHeld = new Map<string, number>();
const footOf = (card: HTMLElement): HTMLElement[] => Array.from(card.querySelectorAll<HTMLElement>(FOOT));

/** How far down from the top of its list `el` reaches while it is pinned there: under the list's own bar, which it is pinned below. One that does not stay: 0. */
export function pinEnd(el: HTMLElement | null | undefined): number {
  const pin = el && getComputedStyle(el);
  return pin?.position === 'sticky' ? (parseFloat(pin.top) || 0) + el!.offsetHeight : 0;
}

/**
 * How far down a Request's name pinned under its card's own reaches; one that does not stay: 0. Read off the card's name as it stands
 * now: `--thread-head`, which pins it, is told a frame later (request-folds.tsx). Read off that, a fit that made the card's name shorter
 * gave the next look more room, that look dropped the fit, and the options went 56 px up and down without end (2026-12-30).
 */
export function nameEnd(card: HTMLElement, name: HTMLElement): number {
  if (getComputedStyle(name).position !== 'sticky') return 0;
  const head = [...card.querySelectorAll<HTMLElement>(HEAD)].find((el) => el.offsetWidth > 0 && getComputedStyle(el).position === 'sticky');
  return head ? pinEnd(head) - lineRow(head) + name.offsetHeight : pinEnd(name);
}
/** What of a card stays pinned over its words now: how tall its head is there, how far down from the list's top it reaches (`under`), and where its last rows start (the window's px; none: Infinity). */
export function pinnedOf(card: HTMLElement): { head: number; under: number; foot: number } {
  const pinned = (el: HTMLElement) => el.offsetWidth > 0 && getComputedStyle(el).position === 'sticky';
  const heads = [...card.querySelectorAll<HTMLElement>(HEAD)].filter(pinned);
  return {
    head: Math.max(0, ...heads.map((el) => el.offsetHeight)),
    under: Math.max(0, ...heads.map(pinEnd)),
    foot: Math.min(Infinity, ...footOf(card).filter(pinned).map((el) => el.getBoundingClientRect().top)),
  };
}
/** What holds a card's messages: the room a floated card has left goes under it (land-on-decision.ts). */
export const groundOf = (card: HTMLElement): HTMLElement | null => card.querySelector<HTMLElement>(GROUND);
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
    const beside = besideField(on, parts);
    // What of the card stays over its pinned row: its head and a few lines of its words, or all of them.
    const over = card.querySelector<HTMLElement>(GROUND)?.offsetHeight ?? 0;
    const head = card.querySelector<HTMLElement>(HEAD)?.offsetHeight ?? 0;
    const said = (name: string) => Number.parseFloat(card.style.getPropertyValue(name)) || 0;
    // Greyed, the field keeps its width whatever stands in the place of the keys: the label took the rest from it (2026-12-26: 187 px,
    // and with the hidden words of a closed thread beside it, all). Else a key that goes while his press holds the card gives its room to nothing under his eyes.
    const id = card.dataset.threadId ?? '', greyed = card.matches(GREYED);
    const held = greyed ? said('--keys-held') || keysHeld.get(id) || 0 : beside;
    const wide = greyed && held ? held : Math.max(beside, card.matches(HELD) ? said('--keys-width') : 0);
    if (id && beside && !greyed) keysHeld.set(id, beside);
    if (id && keys && !greyed) rowHeld.set(id, keys);
    const row = greyed ? Math.max(keys, said('--keys-row') || rowHeld.get(id) || 0) : keys;
    return { card, drawn: card.offsetWidth > 0, held, room: { '--pin-room': Math.min(over, head + WORDS_OVER), '--keys-foot': stacked ? field + keys : Math.max(field, keys), '--keys-row': row, '--keys-width': wide } };
  });
  for (const { card, held } of read) {
    if (!held) { if (card.offsetWidth) card.style.removeProperty('--keys-held'); } else if (card.style.getPropertyValue('--keys-held') !== `${held}px`) card.style.setProperty('--keys-held', `${held}px`);
  }
  for (const { card, drawn, room } of read) for (const [name, px] of Object.entries(room)) if ((px || (drawn && name === '--keys-width')) && card.style.getPropertyValue(name) !== `${px}px`) card.style.setProperty(name, `${px}px`);
});

const FIELD = ':scope > .org-thread-follow .org-answer-words, :scope > .org-answer-words';
/**
 * How wide the card's keys are beside its field; 0 with none beside it. A row with no field yet, or under it on a narrow card, is
 * as wide as the card: read as the keys' width and kept by his press, it left the field nothing. The card of a task below has its
 * field in that row, so there it is what the field leaves of it.
 */
function besideField(on: HTMLElement | undefined, parts: readonly HTMLElement[]): number {
  if (on) return on.offsetWidth ? Math.max(0, ...parts.filter((el) => el !== on && el.offsetTop < on.offsetTop + on.offsetHeight).map((el) => el.offsetWidth)) : 0;
  const row = parts.find((el) => el.matches('.ask-card-answer')), field = row?.querySelector<HTMLElement>(FIELD);
  const left = row && field?.offsetWidth ? row.clientWidth - field.offsetWidth - KEYS_GAP : 0;
  return left > KEYS_GAP ? left : 0;
}
/** Between the field and its keys (thread-keys-below.css). */
const KEYS_GAP = 8;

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
    for (const el of [...footOf(card), ...card.querySelectorAll<HTMLElement>(`${GROUND}, :scope.is-popped > .ask-card > .ask-card-answer .org-answer-words`)]) if (!watched.has(el)) { watched.set(el, card); sizes.observe(el); }
  });
}
