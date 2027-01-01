import { useRef, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { useMenuPlacement } from '@/hooks/useMenuPlacement';
import { useOverlayLayer } from '@/hooks/useOverlayLayer';

interface Clear { el: HTMLElement; under: boolean }
/** Room a bubble of a few lines takes (px). */
const BUBBLE_PX = 96;

/** Where a bubble of `field` lies on no key of `card`: under the card where the field stands near its end and the pane goes on, else over the rows of keys that stand right on the field. */
function clearOf(card: HTMLElement, field: HTMLElement): Clear | null {
  const pane = card.parentElement!.getBoundingClientRect();
  const end = card.getBoundingClientRect().bottom, own = field.getBoundingClientRect();
  if (pane.bottom - end >= BUBBLE_PX && end - own.bottom < BUBBLE_PX * 2) return { el: card, under: true };
  const keys = [...card.querySelectorAll<HTMLElement>('button')].filter((b) => !field.contains(b) && b.getClientRects().length > 0).map((el) => ({ el, at: el.getBoundingClientRect() })).sort((a, b) => b.at.bottom - a.at.bottom);
  let top: { el: HTMLElement; at: DOMRect } = { el: field, at: own };
  for (const k of keys) if (k.at.bottom <= top.at.top + 1 && top.at.top - k.at.bottom < BUBBLE_PX) top = k;
  if (top.at.top - pane.top < BUBBLE_PX) return null;
  // The row of that key, which stays as the key goes.
  let row = top.el;
  for (let x = row.parentElement; x && !x.contains(field) && x.getClientRects().length > 0 && x.getBoundingClientRect().top >= top.at.top - 12; x = x.parentElement) row = x;
  return { el: row, under: false };
}

/** Mic controls escape a scrolling field's clipping, but still belong to that mic. */
export function MicPopover({ anchor, owner, className, role, aboveField, onClose, children }: {
  anchor: RefObject<HTMLElement | null>;
  owner: string;
  className: string;
  role?: 'alert' | 'status';
  aboveField?: boolean;
  onClose?: () => void;
  children: ReactNode;
}) {
  const popup = useRef<HTMLDivElement | null>(null);
  // A popup that can close (the error bubble, the retry dropdown) closes on Escape and on a
  // press outside through the shared overlay layer. The mic's whole field and its other popups
  // count as inside, as ownsMicControl reads them, and so does a dialog opened from the dropdown
  // (the A/B diff). The error bubble lets that outside click through (it only hides a notice,
  // and must never hold a menu under it open). Focus stays in the field.
  // A bubble drawn above its field (`aboveField`: the error with its Retry) belongs to that whole
  // field, the text box included: the user who clicks in to type on after the partial words keeps
  // its Retry (2026-11-24: the mic's own row was the scope, so that click hid the bubble).
  const field = useRef<HTMLElement | null>(null);
  field.current = aboveField ? anchor.current?.closest<HTMLElement>('[data-mic-bubble-anchor]') ?? null : null;
  const scope = useRef<HTMLElement | null>(null);
  scope.current = field.current ?? anchor.current?.parentElement ?? null;
  useOverlayLayer({
    open: !!onClose,
    onClose: () => onClose?.(),
    refs: [popup, scope],
    exemptSelectors: ['.wn-scrim', '.wn-dialog', `[data-mic-owner="${CSS.escape(owner)}"]`],
    passOutsideClick: role !== undefined,
    trapFocus: false,
  });
  // Over the field of a decision stand its choices, and he may want one of those instead: there it goes under the field. One card
  // on show by itself (`data-mic-bubble-clear`) has room of its own beside all its keys. Found once: it never changes sides as he reads it.
  const clear = useRef<Clear | null | undefined>(undefined), card = aboveField ? field.current?.closest<HTMLElement>('[data-mic-bubble-clear]') : null;
  if (clear.current === undefined && field.current) clear.current = card ? clearOf(card, field.current) : null;
  const beside = useRef<HTMLElement | null>(null);
  beside.current = clear.current?.el ?? field.current;
  const under = clear.current ? clear.current.under : aboveField && !!anchor.current?.closest('[data-answers-ask]');
  // Only a bubble above its field names an anchor of its own; the retry list opens like any menu
  // from the composer, above the whole composer (menu-vertical-anchor.ts).
  const placement = useMenuPlacement(true, anchor, popup, { preferSide: under ? 'down' : 'up', gap: 6, minHeight: 40, verticalAnchorRef: aboveField ? beside : undefined });
  return createPortal(<div
    ref={popup}
    className={`${className} mic-popover wn-overlay`}
    data-mic-owner={owner}
    role={role}
    style={{ position: 'fixed', bottom: 'auto', top: placement?.top ?? 0, right: placement?.right ?? 0,
      maxHeight: placement?.maxHeight, maxWidth: 'min(320px, calc(100vw - 16px))', overflowY: 'auto',
      visibility: placement ? 'visible' : 'hidden', zIndex: 'var(--z-menu)' }}
    onPointerDown={(e) => e.stopPropagation()}
    onMouseDown={(e) => e.stopPropagation()}
    onClick={(e) => e.stopPropagation()}
    onContextMenu={(e) => e.stopPropagation()}
  >{children}</div>, document.body);
}

/** A popover of a microphone in `field` is open: its menu, or its voice that could not be written down, with the key that tries again. */
export function ownsOpenMicPopover(field: Element): boolean {
  return Array.from(field.querySelectorAll<HTMLElement>('[data-mic-id]')).some((mic) => !!document.querySelector(`[data-mic-owner="${CSS.escape(mic.dataset.micId ?? '')}"]`));
}

export function ownsMicControl(field: Element | null | undefined, target: Node | null): boolean {
  if (!field || !target) return false;
  if (field.contains(target)) return true;
  const owner = (target instanceof Element ? target : target.parentElement)?.closest<HTMLElement>('[data-mic-owner]')?.dataset.micOwner;
  return !!owner && Array.from(field.querySelectorAll<HTMLElement>('[data-mic-id]')).some((mic) => mic.dataset.micId === owner);
}
