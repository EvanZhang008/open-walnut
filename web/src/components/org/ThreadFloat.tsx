/**
 * A thread's card floating over the page beside what opened it: the title of the row above a chat
 * (TopThreadRow.tsx) or a thread link anywhere (ThreadPeek.tsx). Portalled, so nothing under it moves,
 * placed by useMenuPlacement (web/src/AGENTS.md, menus and overlays). Escape and a press outside close it.
 */
import { useLayoutEffect, useRef, type CSSProperties, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { useMenuPlacement } from '@/hooks/useMenuPlacement';
import { useOverlayLayer } from '@/hooks/useOverlayLayer';
import { usePhoneLayout } from '@/hooks/usePhoneLayout';
import { useFloating } from './floating-card';
import { landedAt, landOnDecision } from './land-on-decision';
import '@/styles/top-thread-row.css';

/** The most the floating card takes of the window's height: it never fills the screen (rule 8). */
const FLOAT_SHARE = 0.7;
/** Between it and what it stands beside (px). */
export const FLOAT_GAP = 4;

/** Focus is on a text field inside `root`. */
function fieldIn(root: HTMLElement | null): boolean {
  const el = document.activeElement;
  return !!root && el instanceof HTMLElement && root.contains(el)
    && el.matches('textarea, input, select, [contenteditable=""], [contenteditable="true"]');
}

export function ThreadFloat({ id, testId, anchorRef, insideRef, boundsRef, width, room = 0, since, had, threadId, title, onClose, children }: {
  id?: string; testId: string;
  /** What it stands beside; a press in it is not outside the card. */
  anchorRef: RefObject<HTMLElement | null>;
  /** What else a press in is not outside it: the row of keys its opener is one of (ThreadWatchBar.tsx). */
  insideRef?: RefObject<HTMLElement | null>;
  /** It stays inside this element; none: the window. */
  boundsRef?: RefObject<HTMLElement | null>;
  /** Its width; null: not measured yet, so not placed. */
  width: number | null;
  /** The height its place has for it: it takes just that, all of it (none: what its card needs, up to its share of the window). */
  room?: number;
  /** It starts at what he has not read, newer than this ('': whenever it was written); none: at its top, or at his decision. */
  since?: string;
  /** What of that he has had in sight here before (land-on-decision.ts newsKey). */
  had?: ReadonlySet<string>;
  threadId: string; title: string; onClose: (reason: string) => void; children: ReactNode;
}) {
  const floatRef = useRef<HTMLDivElement>(null);
  useFloating(threadId);
  const phone = usePhoneLayout();
  const fills = room > 0;
  const placement = useMenuPlacement(width !== null, anchorRef, floatRef, {
    align: 'start', edgeOverflow: 'clamp', gap: FLOAT_GAP, minHeight: 160, ...(boundsRef ? { boundsRef } : {}),
    heightCap: fills ? room : Math.round(window.innerHeight * FLOAT_SHARE), anchorKey: `${threadId}:${width}:${room}`,
    onAnchorLost: () => onClose('anchor'),
  });
  const placed = placement !== null;
  // Focus goes into the card, so the keys reach its choices and its box; its opener gives it back on Escape.
  useLayoutEffect(() => {
    if (placed) floatRef.current?.focus({ preventScroll: true });
  }, [placed]);
  // Each card he pages to starts at its own top, or at what he decides; one he opened to read, at what he has not read (land-on-decision.ts).
  useLayoutEffect(() => {
    const box = floatRef.current;
    return placed && box ? landOnDecision(box, since, had) : undefined;
  }, [placed, threadId, since, had]);
  // The card's own menus (Snooze) are layers of their own above this one, so a press in them is never
  // outside, and their Escape is theirs. A field of the card (its reply box, with its @ and / lists)
  // takes Escape first; only one it leaves unclaimed closes the card (OrgSettingsMenu.tsx, the same rule).
  useOverlayLayer({
    open: true,
    refs: [floatRef, anchorRef, ...(insideRef ? [insideRef] : [])],
    // The keys start at what the card was brought to, what he reads or decides, not at its head far above that.
    tabFrom: () => (floatRef.current ? landedAt(floatRef.current) : null),
    closeOnEscape: () => (fieldIn(floatRef.current) ? 'if-unclaimed' : true),
    onClose,
  });
  return createPortal(
    <div ref={floatRef} id={id} className={`top-row-float wn-overlay${phone ? ' is-phone-layer' : ''}`} role="dialog" aria-label={title} tabIndex={-1}
      data-testid={testId} data-thread-id={threadId} {...(fills ? { 'data-fills': '' } : {})}
      onPointerDown={(e) => e.stopPropagation()}
      style={{
        top: placement?.top, right: placement?.right, width: width ?? undefined,
        visibility: placement ? undefined : 'hidden',
        ['--menu-max-height' as string]: placement ? `${placement.maxHeight}px` : undefined,
      } as CSSProperties}>
      {children}
    </div>,
    document.body,
  );
}
