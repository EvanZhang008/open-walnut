/**
 * The top of a chat in its cards mode (experiment threads_chat_cards with the task's "On, as cards";
 * top-thread-model.ts topForm): one row instead of the card. The chat already draws each thread's
 * card where its reply answers it, so the card above it only repeated them and took most of the
 * window (2026-12-14, the user picked the one row). The row holds the pager, the title of the
 * thread on show (the one that needs him most until he pages) and Show all.
 *
 * A click on the title floats that thread's card over the chat: the same card the top draws today
 * (TopThread.tsx hands it in), portalled, so nothing below moves and the chat keeps its scroll.
 * Escape, a press outside, or a second click on the title closes it. The pager stays the row's: a
 * page while it is open shows the next thread's card in it. Placed by useMenuPlacement under the
 * row, as wide as the row and inside the session panel (web/src/AGENTS.md, menus and overlays).
 */
import { useId, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { decidesHere } from '@open-walnut/thread-view';
import { useMenuPlacement } from '@/hooks/useMenuPlacement';
import { useOverlayLayer } from '@/hooks/useOverlayLayer';
import { DisclosureButton } from '@/components/controls/Disclosure';
import type { OrgThread } from '@/api/org-threads';
import '@/styles/top-thread-row.css';

interface TopThreadRowProps {
  t: OrgThread;
  /** TopPager: the arrows and "1 / N", the bar's own. */
  pager: ReactNode;
  /** TopLeft: "N more · M working" (nothing when there is none). */
  counts: ReactNode;
  /** The key to a decision held on another thread, when there is one: drawn short when its words leave no room. */
  elsewhere?: (short: boolean) => ReactNode;
  /** What the row holds besides the title (its page, counts and the key's words): a change measures the key again. */
  fit?: string;
  /** What the card's Show all opens today: the thread whole in the Threads view. */
  onShowAll: () => void;
  /** Whether its card floats now: held by the top, which closes it when the row has no thread to name. */
  open: boolean;
  onOpen: (open: boolean) => void;
  /** The thread's card, drawn whole, as the top draws it (OrgThreads ThreadItem). */
  card: ReactNode;
}

export function TopThreadRow({ t, pager, counts, elsewhere, fit, onShowAll, open, onOpen, card }: TopThreadRowProps) {
  const rowRef = useRef<HTMLDivElement>(null);
  const titleRef = useRef<HTMLButtonElement>(null);
  const floatId = useId();
  const short = useShortKey(rowRef, elsewhere ? fit ?? '' : undefined);
  return (
    <>
      <div className="top-thread-row" data-testid="top-thread-row" ref={rowRef}>
        <span className="top-row-pager">{pager}</span>
        {/* A disclosure (standard.md, Choice controls): the card it shows floats right under it. No
            aria-haspopup: that is a menu key's mark, whose open look is the accent pill. */}
        <DisclosureButton ref={titleRef} expanded={open} className="top-row-title" data-testid="top-thread-row-title"
          {...(open ? { 'aria-controls': floatId } : {})} onClick={() => onOpen(!open)}>
          <i className={`top-thread-dot${decidesHere(t) ? ' is-needs' : ''}`} aria-hidden="true" />
          <span className="top-row-title-words">{t.title}</span>
        </DisclosureButton>
        {/* The counts give way after the title, before anything else; the keys after them never do. */}
        {counts && <span className="top-row-counts">{counts}</span>}
        {elsewhere && <span className="top-row-key">{elsewhere(short)}</span>}
        <button type="button" className="btn btn-link btn-sm top-row-key top-row-whole" data-testid="top-thread-whole"
          onClick={() => { onOpen(false); onShowAll(); }} title="Open it whole in the Threads view">Show all</button>
      </div>
      {open && <TopRowFloat id={floatId} rowRef={rowRef} titleRef={titleRef} threadId={t.id} title={t.title} onClose={() => onOpen(false)}>{card}</TopRowFloat>}
    </>
  );
}

/**
 * Whether the decision key takes its short form (the dot and the arrow): with its words the row runs
 * past its end, cuts the counts or holds the title under its least (2026-12-15 review: at the
 * narrowest column the words pushed the key and Show all 80 px out of the row). The words are
 * measured where they stand; the key stays short until the row is as wide as they needed, and is
 * measured again when what the row holds changes (`fit`). Undefined `fit`: no key, nothing to do.
 */
function useShortKey(rowRef: RefObject<HTMLDivElement | null>, fit: string | undefined): boolean {
  const [short, setShort] = useState(false);
  const need = useRef<number | null>(null);
  useLayoutEffect(() => { need.current = null; setShort(false); }, [fit]);
  useLayoutEffect(() => {
    const row = rowRef.current;
    if (!row || fit === undefined) return;
    const check = () => {
      const width = row.clientWidth;
      if (!short) {
        const counts = row.querySelector<HTMLElement>('.top-row-counts');
        const title = row.querySelector<HTMLElement>('.top-row-title');
        const words = title?.querySelector<HTMLElement>('.top-row-title-words');
        // A cut title under its least (its flex basis, top-thread-row.css) counts as room the key took.
        const least = title && words && words.scrollWidth > words.clientWidth + 1
          ? Math.max(0, (parseFloat(getComputedStyle(title).flexBasis) || 0) - title.getBoundingClientRect().width) : 0;
        const over = Math.max(0, row.scrollWidth - width) + least
          + (counts ? Math.max(0, counts.scrollWidth - counts.clientWidth) : 0);
        if (over > 1) { need.current = width + over; setShort(true); }
      } else if (need.current !== null && width >= need.current) setShort(false);
    };
    check();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(check);
    ro.observe(row);
    return () => ro.disconnect();
  }, [rowRef, fit, short]);
  return short;
}

/** The most the floating card takes of the window's height: it never fills the screen (rule 8). */
const FLOAT_SHARE = 0.7;

/** Focus is on a text field inside `root`. */
function fieldIn(root: HTMLElement | null): boolean {
  const el = document.activeElement;
  return !!root && el instanceof HTMLElement && root.contains(el)
    && el.matches('textarea, input, select, [contenteditable=""], [contenteditable="true"]');
}

function TopRowFloat({ id, rowRef, titleRef, threadId, title, onClose, children }: {
  id: string; rowRef: RefObject<HTMLDivElement | null>; titleRef: RefObject<HTMLButtonElement | null>;
  threadId: string; title: string; onClose: () => void; children: ReactNode;
}) {
  const floatRef = useRef<HTMLDivElement>(null);
  // It stays inside the chat's own panel, as wide as the row.
  const panelRef = useRef<HTMLElement | null>(null);
  const [width, setWidth] = useState<number | null>(null);
  useLayoutEffect(() => {
    const row = rowRef.current;
    if (!row) return;
    panelRef.current = row.closest<HTMLElement>('.session-panel');
    const measure = () => setWidth(Math.round(row.getBoundingClientRect().width));
    measure();
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    ro?.observe(row);
    return () => ro?.disconnect();
  }, [rowRef]);
  const placement = useMenuPlacement(width !== null, rowRef, floatRef, {
    align: 'start', edgeOverflow: 'clamp', gap: 4, minHeight: 160, boundsRef: panelRef,
    heightCap: Math.round(window.innerHeight * FLOAT_SHARE), anchorKey: `${threadId}:${width}`,
    onAnchorLost: onClose,
  });
  const placed = placement !== null;
  // Focus goes into the card, so the keys reach its choices and its box; Escape gives it back to the title.
  useLayoutEffect(() => {
    if (placed) floatRef.current?.focus({ preventScroll: true });
  }, [placed]);
  // The row is inside: a second click on the title toggles it shut, the pager pages it. The card's
  // own menus (Snooze) are layers of their own above this one, so a press in them is never outside,
  // and their Escape is theirs. A field of the card (its reply box, with its @ and / lists) takes
  // Escape first; only one it leaves unclaimed closes the card (OrgSettingsMenu.tsx, the same rule).
  useOverlayLayer({
    open: true,
    refs: [floatRef, rowRef],
    closeOnEscape: () => (fieldIn(floatRef.current) ? 'if-unclaimed' : true),
    onClose: (reason) => {
      onClose();
      if (reason === 'escape') titleRef.current?.focus({ preventScroll: true });
    },
  });
  return createPortal(
    <div ref={floatRef} id={id} className="top-row-float wn-overlay" role="dialog" aria-label={title} tabIndex={-1}
      data-testid="top-thread-float" data-thread-id={threadId}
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
