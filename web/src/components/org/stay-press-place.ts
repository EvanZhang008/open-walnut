/**
 * His presses on the new Threads screen's old cards (request-view-old-cards.tsx), one store per section
 * and node (useOldCards), each card's press kept while its stay lasts: where on the card it was, and the
 * key itself. A greyed card's label that its usual place would draw out of his view is drawn there
 * instead (stay-label.tsx StayLabel), so nothing scrolls the list for a stay (the task owner,
 * 2026-12-14: "no change just grey out overlay"; the key he pressed is in view by definition), and a
 * click that gave no key the focus (WebKit) is read from the key he pressed (ack-stay-focus.ts).
 * "In view" is the whole label: inside every box that clips it, to the fractional pixel (clip-ancestors.ts viewOf).
 */
import { CARD_ROWS } from './leave-motion-names';
import { viewOf, type Box } from '@/utils/clip-ancestors';

/** His last press on a card: its row's top (spotOf) and its key's left, from the card's top left, the key, the card then, the box it was in (its `data-entry`) and the section. */
export interface PressPlace { dy: number; dx: number; key: HTMLElement; card: HTMLElement; entry?: string; list?: ParentNode }

export interface StayPresses {
  /** His press (a pointer down, or Enter or Space) on `target`: kept by the card it is in. */
  note(target: EventTarget | null): void;
  /** His last press on the card `threadId` (none: no press of his kept there). */
  placeOf(threadId: string): PressPlace | undefined;
  /** The part (`rows`) of the card `threadId` his last press there was in, as drawn now; null when none is kept or drawn. */
  pressedIn(threadId: string, rows: string): HTMLElement | null;
  /** The cards that stay now (`ids`): a press kept for a card whose stay has ended is let go, so a later stay never reads it. */
  settle(ids: ReadonlySet<string>): void;
}

const KEYS = 'button, a[href], input, textarea, select, [role="button"]';
/** The old cards' section (request-view-old-cards.tsx): where a card drawn anew is looked up. */
const SECTION = '[data-testid="org-request-old"]';
const quoted = (v: string): string => v.replace(/["\\]/g, '\\$&');

/**
 * The row a label drawn at a press on `key` stands in (across, it stands at the key): the key's own, or the part
 * its box names (`data-stay-press-at`, a selector inside that box). An approval names its Approve and Deny row, so
 * his "Approve, and stop asking me" or its title (the dialog's Approve) puts the label over that row, never over
 * the link it keeps in sight under it (QA 1215e item 4: the link's hidden room left 37 px blank under "Approved").
 */
function spotOf(key: HTMLElement): HTMLElement {
  const box = key.closest<HTMLElement>('[data-stay-press-at]');
  const at = box?.dataset.stayPressAt;
  return (at && box.querySelector<HTMLElement>(at)) || key;
}

/** A new store: one per section and node (a press on one node's card is never read on another's). */
export function stayPresses(): StayPresses {
  const places = new Map<string, PressPlace>();
  let held = new Set<string>();
  return {
    note(target) {
      if (!(target instanceof Element)) return;
      const card = target.closest<HTMLElement>(CARD_ROWS);
      const id = card?.dataset.threadId;
      if (!card || !id) return;
      const key = target.closest<HTMLElement>(KEYS) ?? (target as HTMLElement);
      const c = card.getBoundingClientRect();
      const k = key.getBoundingClientRect();
      const row = spotOf(key).getBoundingClientRect();
      const entry = key.closest<HTMLElement>('[data-entry]')?.dataset.entry;
      places.set(id, { dy: row.top - c.top, dx: k.left - c.left, key, card, ...(entry !== undefined ? { entry } : {}), list: card.parentElement?.closest(SECTION) ?? card.ownerDocument });
    },
    placeOf: (id) => places.get(id),
    pressedIn(id, rows) {
      const p = places.get(id);
      if (!p) return null;
      if (p.key.isConnected) return p.key.closest<HTMLElement>(rows);
      // The key drawn anew since (a re-render): the card as drawn now, by its id in the section, and the box by its key (review ov6 r2 m5).
      const card = p.card.isConnected ? p.card : p.list?.querySelector<HTMLElement>(`${CARD_ROWS}[data-thread-id="${quoted(id)}"]:not([data-copy])`) ?? null;
      const box = card && p.entry !== undefined ? card.querySelector<HTMLElement>(`[data-entry="${quoted(p.entry)}"]`) : null;
      return (box ?? card)?.closest<HTMLElement>(rows) ?? null;
    },
    settle(ids) {
      for (const id of held) if (!ids.has(id)) places.delete(id);
      held = new Set(ids);
    },
  };
}

/** What of the label must be seen: its own box with every key in it (a key's margin may reach past the box). */
function extentOf(slot: HTMLElement): Box {
  const s = slot.getBoundingClientRect();
  const e = { top: s.top, bottom: s.bottom, left: s.left, right: s.right };
  for (const k of Array.from(slot.children)) {
    const r = k.getBoundingClientRect();
    if (!r.width && !r.height) continue;
    e.top = Math.min(e.top, r.top); e.bottom = Math.max(e.bottom, r.bottom); e.left = Math.min(e.left, r.left); e.right = Math.max(e.right, r.right);
  }
  return e;
}

/** Kept this far inside his view's edge once moved, so a layout's snap to a device pixel never cuts it. */
const EDGE = 2;

const within = (e: Box, v: Box): boolean => e.top >= v.top && e.bottom <= v.bottom && e.left >= v.left && e.right <= v.right;

/** The label `slot` is drawn and some of it is outside his view (every box that clips it, the list's included). */
export function outOfView(slot: HTMLElement): boolean {
  return slot.getClientRects().length > 0 && !within(extentOf(slot), viewOf(slot));
}

/**
 * The label `slot`, drawn absolutely in `host` (the card or box it greys, stay-label.tsx), moved so its
 * drawn extent stands where his press on that card was, clamped into his view and the host (inside its
 * padding across, never on its border). Placed by what is drawn, not by sums over its containing block:
 * the style is set, the label read back and moved by what it missed, up to three times (2026-12-14 at
 * 390 px: a key's margin drew it 4 px low; a layout may snap it to a pixel). In the host's own box, it
 * moves with its card when anything above changes or he scrolls; no box inside the card clips it.
 */
export function placeAtPress(slot: HTMLElement, host: HTMLElement, press: PressPlace): void {
  const card = host.closest<HTMLElement>(CARD_ROWS);
  if (!card || !slot.getClientRects().length) return;
  for (let pass = 0; pass < 3; pass++) {
    const view = viewOf(slot);
    const e = extentOf(slot);
    const c = card.getBoundingClientRect();
    const h = host.getBoundingClientRect();
    const cs = getComputedStyle(host);
    const side = { left: h.left + (host.clientLeft || 0) + (parseFloat(cs.paddingLeft) || 0), right: h.right - (parseFloat(cs.borderRightWidth) || 0) - (parseFloat(cs.paddingRight) || 0) };
    const lo = { top: Math.max(h.top, view.top + EDGE), left: Math.max(side.left, view.left + EDGE) };
    const hi = { bottom: Math.min(h.bottom, view.bottom - EDGE), right: Math.min(side.right, view.right - EDGE) };
    const top = Math.max(Math.min(c.top + press.dy, hi.bottom - (e.bottom - e.top)), lo.top);
    const left = Math.max(Math.min(c.left + press.dx, hi.right - (e.right - e.left)), lo.left);
    const dy = top - e.top;
    const dx = left - e.left;
    if (Math.abs(dy) < 0.01 && Math.abs(dx) < 0.01) return;
    slot.style.top = `${(parseFloat(slot.style.top) || 0) + dy}px`;
    slot.style.left = `${(parseFloat(slot.style.left) || 0) + dx}px`;
  }
}
