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
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { decidesHere } from '@open-walnut/thread-view';
import { DisclosureButton } from '@/components/controls/Disclosure';
import { installHoverTip } from '@/components/common/hover-tip';
import type { OrgThread } from '@/api/org-threads';
import { needsHim5 } from '../../../../src/core/org/thread-status5';
import type { ServedStatus5 } from './conversation-status';
import { usePhoneLayout } from '@/hooks/usePhoneLayout';
import { FLOAT_GAP, ThreadFloat } from './ThreadFloat';
import { ROW_LEVELS, rowLevel } from './top-row-fit';
import '@/styles/top-thread-row.css';

/** The chat's own composer (ChatInput.tsx), never the answer field of a card in the chat, which is the same box and comes first. */
const COMPOSER = '.session-panel-input .chat-input-row';

/** The share of the window's height between the row and the composer that a card is read in. */
const ROOM_ENOUGH = 0.6;

interface TopThreadRowProps {
  t: OrgThread & ServedStatus5;
  /** TopPager: the arrows and "1 / N", the bar's own; short where the row has no room for "1 / N" (top-row-fit.ts no-pos). */
  pager: (short: boolean) => ReactNode;
  /** TopLeft: "N more, M working" (nothing when there is none). */
  counts: ReactNode;
  /** The key to a decision held on another thread, when there is one: drawn short when its words leave no room. */
  elsewhere?: (short: boolean) => ReactNode;
  /** What he just answered on another card, or that it was not sent (top-onward.tsx): in the title's place. */
  note?: { key: ReactNode; word: string; refused: boolean };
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

export function TopThreadRow({ t, pager, counts, elsewhere, note, fit, onShowAll, open, onOpen, card }: TopThreadRowProps) {
  const rowRef = useRef<HTMLDivElement>(null);
  const titleRef = useRef<HTMLButtonElement>(null);
  const floatId = useId();
  const level = useRowFit(rowRef, `${fit}/${t.title}/${counts ? 1 : 0}/${open}/${note ? 1 : 0}`);
  // A key that lost its words says them in the family's tooltip (hover-tip.ts), as its name does.
  useEffect(installHoverTip, []);
  // The parts a level hides are hidden by the CSS (data-fit); the level names the keys that lose their words.
  // An answer that was not sent is said by the key itself where the row has no room for its words.
  const named = note?.refused ? `${note.word}: ${t.title}` : t.title;
  // Open, the card right under it says the title: the row says it once more nowhere (2026-12-23, a reader who had not seen it).
  const wordless = open || !!note || level >= ROW_LEVELS.indexOf('no-words');
  return (
    <>
      <div className="top-thread-row" data-testid="top-thread-row" ref={rowRef} data-fit={ROW_LEVELS[level]} {...(open || note ? { 'data-untitled': '' } : {})} {...(note ? { 'data-note': '' } : {})}>
        <span className="top-row-pager">{pager(level >= ROW_LEVELS.indexOf('no-pos'))}</span>
        {/* A disclosure (standard.md, Choice controls): the card it shows floats right under it. No
            aria-haspopup: that is a menu key's mark, whose open look is the accent pill. */}
        <DisclosureButton ref={titleRef} expanded={open} className="top-row-title" data-testid="top-thread-row-title"
          {...(open ? { 'aria-controls': floatId } : {})} {...(wordless ? { 'aria-label': named, 'data-hover-tip': named } : {})} onClick={() => onOpen(!open)}>
          <i className={`top-thread-dot${decidesHere(t) || needsHim5(t.status5?.thread) || note?.refused ? ' is-needs' : ''}`} aria-hidden="true" />
          <span className="top-row-title-words">{t.title}</span>
        </DisclosureButton>
        {note && <span className="top-row-note">{note.key}</span>}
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
  const titled = width('.top-row-title-words');
  const gap = px(cs.columnGap);
  const note = width('.top-row-note');
  const words = note ? note + gap : titled;
  const key = width('.top-row-key:not(.top-row-whole)');
  const parts = {
    pad: px(cs.paddingLeft) + px(cs.paddingRight) + px(cs.borderLeftWidth) + px(cs.borderRightWidth),
    gap,
    pager: width('.top-row-pager'),
    // The pager without its "1 / N" (no-pos): the arrows, its padding and its rule.
    pagerShort: Math.max(0, width('.top-row-pager') - width('.top-row-pager .top-thread-pos') - px(getComputedStyle(row.querySelector('.top-row-pager') ?? row).columnGap)),
    chrome: Math.max(0, width('.top-row-title') - titled - (titled ? 1 : 0) * px(getComputedStyle(row.querySelector('.top-row-title > .wn-disclosure-label') ?? row).columnGap)),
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

/** Its card floating under the row, as wide as the row and inside the chat's own panel (ThreadFloat.tsx). */
function TopRowFloat({ id, rowRef, titleRef, threadId, title, onClose, children }: {
  id: string; rowRef: RefObject<HTMLDivElement | null>; titleRef: RefObject<HTMLButtonElement | null>;
  threadId: string; title: string; onClose: () => void; children: ReactNode;
}) {
  const panelRef = useRef<HTMLElement | null>(null);
  const [width, setWidth] = useState<number | null>(null);
  const [room, setRoom] = useState(0);
  const phone = usePhoneLayout();
  useLayoutEffect(() => {
    const row = rowRef.current;
    if (!row) return;
    panelRef.current = row.closest<HTMLElement>('.session-panel');
    // It may run down to the composer, so no line of the chat stands cut under its end; on a phone over it,
    // so the card's field is the one field in sight, and so in a window too low to read in over the composer.
    const measure = () => {
      const at = row.getBoundingClientRect(), panel = panelRef.current;
      const over = panel?.querySelector(COMPOSER)?.getBoundingClientRect().top, bottom = panel?.getBoundingClientRect().bottom;
      const end = !phone && over !== undefined && over - at.bottom >= window.innerHeight * ROOM_ENOUGH ? over : bottom;
      setWidth(Math.round(at.width));
      setRoom(end === undefined ? 0 : Math.max(0, Math.floor(end - at.bottom - 2 * FLOAT_GAP)));
    };
    measure();
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    // The panel and the composer too: a shorter window, a taller draft.
    for (const el of [row, panelRef.current, panelRef.current?.querySelector(COMPOSER)]) if (el) ro?.observe(el);
    return () => ro?.disconnect();
  }, [rowRef, phone]);
  // The row is inside: a second click on the title toggles it shut, the pager pages it.
  return (
    <ThreadFloat id={id} testId="top-thread-float" anchorRef={rowRef} boundsRef={panelRef} width={width} room={room} threadId={threadId} title={title}
      onClose={(reason) => { onClose(); if (reason === 'escape') titleRef.current?.focus({ preventScroll: true }); }}>{children}</ThreadFloat>
  );
}
