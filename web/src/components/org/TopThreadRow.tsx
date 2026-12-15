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
import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { decidesHere } from '@open-walnut/thread-view';
import { useMenuPlacement } from '@/hooks/useMenuPlacement';
import { useOverlayLayer } from '@/hooks/useOverlayLayer';
import { DisclosureButton } from '@/components/controls/Disclosure';
import { installHoverTip } from '@/components/common/hover-tip';
import type { OrgThread } from '@/api/org-threads';
import { ROW_LEVELS, rowLevel } from './top-row-fit';
import '@/styles/top-thread-row.css';

interface TopThreadRowProps {
  t: OrgThread;
  /** TopPager: the arrows and "1 / N", the bar's own; short where the row has no room for "1 / N" (top-row-fit.ts no-pos). */
  pager: (short: boolean) => ReactNode;
  /** TopLeft: "N more, M working" (nothing when there is none). */
  counts: ReactNode;
  /** The key to a decision held on another thread, when there is one: drawn short when its words leave no room. */
  elsewhere?: (short: boolean) => ReactNode;
  /** What the row holds besides the title (its page, counts and the key's words): a change fits the row again. */
  fit: string;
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
  const level = useRowFit(rowRef, `${fit}/${t.title}/${counts ? 1 : 0}`);
  // A key that lost its words says them in the family's tooltip (hover-tip.ts), as its name does.
  useEffect(installHoverTip, []);
  // The parts a level hides are hidden by the CSS (data-fit); the level names the keys that lose their words.
  const wordless = level >= ROW_LEVELS.indexOf('no-words');
  return (
    <>
      <div className="top-thread-row" data-testid="top-thread-row" ref={rowRef} data-fit={ROW_LEVELS[level]}>
        <span className="top-row-pager">{pager(level >= ROW_LEVELS.indexOf('no-pos'))}</span>
        {/* A disclosure (standard.md, Choice controls): the card it shows floats right under it. No
            aria-haspopup: that is a menu key's mark, whose open look is the accent pill. */}
        <DisclosureButton ref={titleRef} expanded={open} className="top-row-title" data-testid="top-thread-row-title"
          {...(open ? { 'aria-controls': floatId } : {})} {...(wordless ? { 'aria-label': t.title, 'data-hover-tip': t.title } : {})} onClick={() => onOpen(!open)}>
          <i className={`top-thread-dot${decidesHere(t) ? ' is-needs' : ''}`} aria-hidden="true" />
          <span className="top-row-title-words">{t.title}</span>
        </DisclosureButton>
        {/* What gives way as the row narrows, and in which order: top-row-fit.ts. */}
        {counts && <span className="top-row-counts">{counts}</span>}
        {elsewhere && <span className="top-row-key">{elsewhere(level >= ROW_LEVELS.indexOf('key-short'))}</span>}
        <button type="button" className="btn btn-link btn-sm top-row-key top-row-whole" data-testid="top-thread-whole"
          onClick={() => { onOpen(false); onShowAll(); }} title="Open it whole in the Threads view">Show all</button>
      </div>
      {open && <TopRowFloat id={floatId} rowRef={rowRef} titleRef={titleRef} threadId={t.id} title={t.title} onClose={() => onOpen(false)}>{card}</TopRowFloat>}
    </>
  );
}

/**
 * The level the row stands at in its column (top-row-fit.ts): its parts measured whole, then the
 * first level whose parts fit. Measured in one pass before the paint: the row shows every part with
 * nothing cut (`data-fit="measure"`, top-thread-row.css), each part is read, and the level is set.
 * Again when the row's width changes, when what it holds changes (`fit`, its title) and once its
 * fonts have loaded. Its geometry is the CSS's, by `data-fit`; the level answered names the keys
 * that lose their words (their words become their names).
 */
function useRowFit(rowRef: RefObject<HTMLDivElement | null>, fit: string): number {
  const [level, setLevel] = useState(0);
  useLayoutEffect(() => {
    const row = rowRef.current;
    if (!row) return;
    let gone = false;
    const check = () => {
      if (gone) return;
      const at = measureRow(row);
      row.dataset.fit = ROW_LEVELS[at];
      setLevel(at);
    };
    check();
    void document.fonts?.ready.then(check);
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(check);
    ro?.observe(row);
    return () => { gone = true; ro?.disconnect(); };
  }, [rowRef, fit]);
  return level;
}

/** The row's parts at their whole width (data-fit="measure" shows each, none shrinking), and its level. */
function measureRow(row: HTMLElement): number {
  const was = row.dataset.fit;
  row.dataset.fit = 'measure';
  const width = (sel: string) => {
    const el = row.querySelector<HTMLElement>(sel);
    return el ? el.getBoundingClientRect().width : 0;
  };
  const cs = getComputedStyle(row);
  const px = (v: string) => parseFloat(v) || 0;
  const words = width('.top-row-title-words');
  const key = width('.top-row-key:not(.top-row-whole)');
  const parts = {
    pad: px(cs.paddingLeft) + px(cs.paddingRight) + px(cs.borderLeftWidth) + px(cs.borderRightWidth),
    gap: px(cs.columnGap),
    pager: width('.top-row-pager'),
    // The pager without its "1 / N" (no-pos): the arrows, its padding and its rule.
    pagerShort: Math.max(0, width('.top-row-pager') - width('.top-row-pager .top-thread-pos') - px(getComputedStyle(row.querySelector('.top-row-pager') ?? row).columnGap)),
    chrome: Math.max(0, width('.top-row-title') - words - px(getComputedStyle(row.querySelector('.top-row-title > .wn-disclosure-label') ?? row).columnGap)),
    words,
    counts: width('.top-row-counts'),
    key,
    keyShort: key ? Math.max(0, key - width('.top-row-key .top-thread-elsewhere-words') - px(getComputedStyle(row.querySelector('.top-row-key .top-thread-elsewhere') ?? row).columnGap)) : 0,
    whole: width('.top-row-whole'),
  };
  const at = rowLevel(parts, row.getBoundingClientRect().width);
  if (was !== undefined) row.dataset.fit = was;
  return at;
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
