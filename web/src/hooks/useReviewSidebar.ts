/**
 * The fullscreen review sidebar's state (utils/review-sidebar.ts): whether it
 * shows, and where each asked passage sits in content coordinates (the same
 * zero-height-layer trick as useThreadCardPlace), so the cards scroll with the
 * text and nothing reads layout per frame.
 *
 * Passages are measured when the marks re-derive (useThreadMarks' onDerived,
 * already once per frame of DOM change at most) and when the box resizes. A
 * measure that moved nothing changes no state.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { useSetOnChange } from '@/hooks/useSetOnChange';
import type { ThreadMark } from '@/utils/thread-mark-hit';
import {
  anchorsSig, clampReviewWidth, isReviewWidth, passageAnchors, REVIEW_CARD_W, reviewGutterOf, reviewMinBox, reviewRoomOf, reviewSidebarOn,
  type PassagePlace, type ReviewGutter,
} from '@/utils/review-sidebar';
import { insideLayerRelease, LAYER_RELEASE_ATTR } from '@/utils/layer-release-mark';
import { usePageView } from '@/utils/view-memory';
import { useReviewSidebarCollapsed } from './useReviewSidebarCollapsed';
import { log } from '@/utils/log';
import { frameLater } from '@/utils/frame-later';
import { isPageHidden, onPageVisible } from '@/utils/page-visibility';
import { useLeanCallback } from './useLeanCallback';
import { REVIEW_OPEN_ATTR, useSheetMark } from './useSheetMark';
import { hadReviewColumn, noteReviewColumn } from '@/utils/thread-map-seen';

export interface ReviewSidebarArgs {
  containerRef: RefObject<HTMLElement | null>;
  conversationMode: boolean;
  hasQuestions: boolean;
  /**
   * The chat, for the room of a column it had when it was loaded last (utils/thread-map-seen.ts): kept from its first
   * draw until a card is there again. `loaded`: its rows and its questions are in. `linear`: it is in Conversation Mode
   * (`conversationMode` also asks for questions, which are still to come then).
   */
  chat?: { id: string; loaded: boolean; linear: boolean };
}

export interface ReviewSidebar {
  /** It can show here (fullscreen, Conversation Mode, wide, questions): the
   *  passages are measured whether the column is open or folded. */
  available: boolean;
  /** What the history box reserves (null: nothing, no card to show). */
  gutter: ReviewGutter;
  /** The card column shows. */
  on: boolean;
  collapsed: boolean;
  setCollapsed: (collapsed: boolean) => void;
  layerRef: RefObject<HTMLDivElement | null>;
  /** Question key to its passage's top in the layer's coordinates. */
  anchors: ReadonlyMap<string, number>;
  /** For useThreadMarks: the marks just derived. */
  onMarks: (marks: readonly ThreadMark[]) => void;
  /** The card column's width, for its bar (ThreadReviewBar). */
  resize: ReviewResize;
}

/**
 * The card column's width, dragged on its bar (the line between the text and
 * the cards). One width for every session,
 * kept with the view memory (mirrored to ui-prefs). It is drawn as the CSS
 * variable `--review-col-w` on the fullscreen sheet and on the history, read by the history's
 * gutter, the cards and the sheet's outward growth (fullscreen-tab.css), and
 * written straight to the DOM while a drag runs: no render per frame.
 */
export interface ReviewResize {
  /** The width drawn now. */
  width: () => number;
  /** The room the cards and the text share now (undefined: the column is not open). */
  room: () => number | undefined;
  /** Draw this width now, not kept (a drag in progress). */
  preview: (width: number) => void;
  /** Draw and keep it. */
  commit: (width: number, via: string) => void;
  /** Back to the default width. */
  reset: () => void;
  /** A drag runs: the box's own resize leaves the width alone meanwhile. */
  setDragging: (on: boolean) => void;
}

export const REVIEW_WIDTH_VAR = '--review-col-w';
/** The bar's height: what the history shows inside its padding (on `.thread-review-bar-slot`). */
const REVIEW_VISIBLE_VAR = '--review-visible-h';

/** A custom property written only when it changes: a write of the same value still restyles in some engines. */
function setVar(box: HTMLElement, name: string, value: string): void {
  if (box.style.getPropertyValue(name) !== value) box.style.setProperty(name, value);
}

const NO_ANCHORS: ReadonlyMap<string, number> = new Map();
const REVIEW_EMPTY_HOLD_MS = 1200;
/** How long a loaded chat's column may stand with no card in it: its older rows are drawn meanwhile, or fetched first. */
const REVIEW_BACK_MS = 5_000;

/**
 * Where a passage is beside the text (utils/review-sidebar.ts PassagePlace), its top from the
 * layer's top `origin`. Only on a turn the timeline has loaded and draws: a question whose passage
 * sits before "Load earlier turns" has no row here, so it has no card and no place on the bar
 * (the folded bar must not count an ask on a turn above the loaded ones).
 * A row WebKit's layer release has out (release-offscreen-layers.ts) reads no rect: `out`, kept
 * where it was.
 */
function placeOfPassage(range: Range, container: HTMLElement | null, origin: number): PassagePlace {
  const node = range.startContainer;
  if (!container || !node.isConnected) return null;
  const el = node.nodeType === 1 ? (node as Element) : node.parentElement;
  const row = el?.closest('[data-message-id]');
  if (!el || !row || !container.contains(row)) return null;
  if (insideLayerRelease(el)) return 'out';
  const rect = range.getClientRects()[0] ?? range.getBoundingClientRect();
  if (!rect || (rect.width === 0 && rect.height === 0)) return null;
  return Math.round(rect.top - origin);
}

/** The session panel around `el` is fullscreen (useFullscreen's class). */
function inFullscreen(el: HTMLElement | null): boolean {
  return !!el?.closest('.open-walnut-fullscreen');
}

export function useReviewSidebar(a: ReviewSidebarArgs): ReviewSidebar {
  const { containerRef, chat } = a;
  const chatId = chat?.id, loaded = !chat || chat.loaded;
  // The chat whose column has come, or is known not to.
  const [came, setCame] = useState<string | null>(null);
  const toCome = chatId !== undefined && came !== chatId && hadReviewColumn(chatId);
  const conversationMode = a.conversationMode || (toCome && !loaded && chat!.linear);
  const hasQuestions = a.hasQuestions || (toCome && !loaded);
  const [fullscreen, setFullscreen] = useState(false);
  // Only whether the box is wide enough, and only measured in fullscreen: a
  // width in state re-rendered the whole timeline on every frame of a column
  // drag (React bails out on an unchanged boolean).
  const [wide, setWide] = useSetOnChange(false);
  const [want, setWant] = usePageView('session', 'reviewWidth', REVIEW_CARD_W, isReviewWidth);
  const wantRef = useRef(want);
  wantRef.current = want;
  const available = reviewSidebarOn({ fullscreen, boxWidth: wide ? reviewMinBox(want) : 0, conversationMode, hasQuestions, cardWidth: want });
  const [collapsed, setCollapsed] = useReviewSidebarCollapsed();

  // The width drawn: the one wanted, clamped to what the box leaves the text.
  const appliedRef = useRef(clampReviewWidth(want));
  const hostRef = useRef<HTMLElement | null>(null);
  const draggingRef = useRef(false);
  // The bar's visible height and the cards' width, on the bar's slot and the cards' layer only:
  // small boxes, so a change restyles them and not the chat around them.
  const visibleRef = useRef<string | null>(null);
  const paintBoxes = useLeanCallback(() => {
    const el = containerRef.current;
    if (!el) return;
    const v = visibleRef.current;
    if (v) for (const slot of el.querySelectorAll<HTMLElement>('.thread-review-bar-slot')) setVar(slot, REVIEW_VISIBLE_VAR, v);
    for (const layer of el.querySelectorAll<HTMLElement>('.thread-review-layer')) setVar(layer, REVIEW_WIDTH_VAR, `${appliedRef.current}px`);
  }, [containerRef]);
  const apply = useCallback((w: number) => {
    appliedRef.current = w;
    const el = containerRef.current;
    const host = el?.closest<HTMLElement>('.open-walnut-fullscreen') ?? null;
    if (hostRef.current && hostRef.current !== host) hostRef.current.style.removeProperty(REVIEW_WIDTH_VAR);
    hostRef.current = host;
    // On each box that reads it: the sheet (its outward growth), the history (its gutter) and the
    // cards' layer (their width). The variable is not inherited (fullscreen-tab.css): inherited,
    // a new width on the sheet or the history restyled the whole chat (2026-12-11, Chromium on a
    // heavy chat, going full screen). The history keeps it after the sheet goes.
    if (host) setVar(host, REVIEW_WIDTH_VAR, `${w}px`);
    if (el) setVar(el, REVIEW_WIDTH_VAR, `${w}px`);
    paintBoxes();
  }, [containerRef]);
  const room = useCallback((): number | undefined => {
    const el = containerRef.current;
    if (!el || el.getAttribute('data-review-sidebar') !== 'open') return undefined;
    const cs = getComputedStyle(el);
    return reviewRoomOf({
      boxWidth: el.clientWidth, padLeft: parseFloat(cs.paddingLeft) || 0, padRight: parseFloat(cs.paddingRight) || 0, cardWidth: appliedRef.current,
    });
  }, [containerRef]);
  // The box resized, the column opened, or the wanted width changed: draw what fits.
  const fit = useCallback(() => {
    if (draggingRef.current) return;
    apply(clampReviewWidth(wantRef.current, room()));
  }, [apply, room]);
  const fitRef = useRef(fit);
  fitRef.current = fit;

  // Fullscreen is a class on the panel root: follow it.
  // This step, the box's width and the passages' first measure run before the paint, each
  // as a layout effect: a state set there is drawn before the frame. As passive effects
  // each was a render after a painted frame, so switching to Conversation Mode in full screen
  // drew the text at the narrow width first and rewrapped it 150 to 175 ms later, when the
  // column opened (2026-11-30, session-reading-place.spec.ts checks the first frame). They
  // run when the view, full screen or the column's width change, never on a send.
  useLayoutEffect(() => {
    const el = containerRef.current;
    if (!el || !conversationMode || !hasQuestions) return;
    const panel = el.closest('.session-panel') ?? el.parentElement;
    const read = () => setFullscreen(inFullscreen(el));
    read();
    const mo = new MutationObserver(read);
    if (panel) mo.observe(panel, { attributes: true, attributeFilter: ['class'] });
    return () => mo.disconnect();
  }, [containerRef, conversationMode, hasQuestions]);
  // The box's width, while fullscreen only. Its visible height (inside the
  // header and composer padding) goes straight to a CSS variable on the bar's
  // slot (paintBoxes), never into state: a column drag must not re-render the
  // timeline per frame.
  useLayoutEffect(() => {
    const el = containerRef.current;
    if (!el || !fullscreen) { setWide(false); return; }
    const read = () => {
      setWide(el.clientWidth >= reviewMinBox(wantRef.current));
      const cs = getComputedStyle(el);
      const pad = (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0);
      visibleRef.current = `${Math.max(120, Math.round(el.clientHeight - pad - 8))}px`;
      paintBoxes();
      fitRef.current();
    };
    read();
    // A later resize is drawn on the next frame: the width goes on the full screen sheet, an
    // ancestor of the observed box (and on the history and the cards' layer).
    const later = frameLater(read);
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(later);
    ro?.observe(el);
    return () => {
      ro?.disconnect();
      later.cancel();
      hostRef.current?.style.removeProperty(REVIEW_WIDTH_VAR);
      hostRef.current = null;
    };
  }, [containerRef, fullscreen, paintBoxes]);
  // A width picked here or in another panel: draw it, and see whether the box still fits.
  useLayoutEffect(() => {
    const el = containerRef.current;
    if (!el || !fullscreen) return;
    setWide(el.clientWidth >= reviewMinBox(want));
    fit();
  }, [want, fullscreen, containerRef, fit]);

  const resize = useMemo<ReviewResize>(() => ({
    width: () => appliedRef.current,
    room,
    preview: (w) => apply(w),
    commit: (w, via) => {
      draggingRef.current = false;
      apply(w);
      wantRef.current = w;
      log.info('thread-review', 'column width set', { width: w, via });
      setWant(w);
    },
    reset: () => {
      draggingRef.current = false;
      log.info('thread-review', 'column width set', { width: REVIEW_CARD_W, via: 'reset' });
      wantRef.current = REVIEW_CARD_W;
      setWant(REVIEW_CARD_W);
      fitRef.current();
    },
    setDragging: (on) => { draggingRef.current = on; },
  }), [apply, room, setWant]);

  const layerRef = useRef<HTMLDivElement | null>(null);
  const marksRef = useRef<readonly ThreadMark[]>([]);
  const [anchors, setAnchors] = useSetOnChange<ReadonlyMap<string, number>>(NO_ANCHORS);
  // The anchors last measured: a passage whose row is out keeps its top from here.
  const anchorsRef = useRef<ReadonlyMap<string, number>>(NO_ANCHORS);
  const sigRef = useRef('');
  const onRef = useRef(available);
  onRef.current = available;

  const measure = useCallback(() => {
    const layer = layerRef.current;
    if (!onRef.current) return;
    if (!layer) {
      if (sigRef.current) { sigRef.current = ''; anchorsRef.current = NO_ANCHORS; setAnchors(NO_ANCHORS); }
      return;
    }
    const origin = layer.getBoundingClientRect().top;
    const next = passageAnchors(marksRef.current, anchorsRef.current, (m) => placeOfPassage(m.range, containerRef.current, origin));
    const sig = anchorsSig(next);
    if (sig === sigRef.current) return;
    sigRef.current = sig;
    // Which questions the bar counts, by head id (a key carries the quote's words).
    const heads = marksRef.current.filter((m) => next.has(m.key)).map((m) => m.headId ?? '?');
    log.info('thread-review', 'passages beside the text', { count: next.size, headIds: [...new Set(heads)] });
    anchorsRef.current = next.size ? next : NO_ANCHORS;
    setAnchors(anchorsRef.current);
  }, [containerRef]);

  const onMarks = useCallback((marks: readonly ThreadMark[]) => {
    marksRef.current = marks;
    measure();
  }, [measure]);

  // Text rewraps on a resize and images load without a DOM change of the rows. The first
  // measure, when the column becomes available, is before the paint (see the fullscreen step).
  useLayoutEffect(() => {
    const el = containerRef.current;
    if (!available || !el) { sigRef.current = ''; anchorsRef.current = NO_ANCHORS; setAnchors(NO_ANCHORS); return; }
    measure();
    let raf = 0;
    const later = () => { if (!raf) raf = requestAnimationFrame(() => { raf = 0; measure(); }); };
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(later);
    ro?.observe(el);
    el.addEventListener('load', later, true);
    el.addEventListener('toggle', later, true);
    // A row back from the layer release: its passages are read again (kept where they were while out).
    const back = typeof MutationObserver === 'undefined' ? null : new MutationObserver((records) => {
      if (records.some((r) => !(r.target as Element).hasAttribute(LAYER_RELEASE_ATTR))) later();
    });
    back?.observe(el, { attributes: true, subtree: true, attributeFilter: [LAYER_RELEASE_ATTR] });
    return () => {
      back?.disconnect();
      ro?.disconnect();
      el.removeEventListener('load', later, true);
      el.removeEventListener('toggle', later, true);
      if (raf) cancelAnimationFrame(raf);
    };
  }, [available, containerRef, measure]);

  // The column comes at once and goes only after no card has been on screen
  // for REVIEW_EMPTY_HOLD_MS: a frame in which the marks re-derive to nothing
  // (content replaced, a page of turns loading) must not reflow the text twice.
  const [held, setHeld] = useSetOnChange(false);
  useEffect(() => {
    if (!available) { setHeld(false); return; }
    if (anchors.size > 0) { setHeld(true); return; }
    const t = setTimeout(() => setHeld(false), REVIEW_EMPTY_HOLD_MS);
    return () => clearTimeout(t);
  }, [available, anchors.size]);
  useEffect(() => {
    if (!toCome || (!loaded && anchors.size === 0)) return;
    if (anchors.size > 0) { setCame(chatId!); return; }
    // Not one to show here: as it is drawn first, its sheet and its width are not read yet.
    const ms = available ? REVIEW_BACK_MS : REVIEW_EMPTY_HOLD_MS;
    // Only the time in view counts: a page that is hidden draws no older rows, and it is loaded hidden when it moves
    // itself to a newer build, so the wait was over, and the column with it, before he was back.
    let t: ReturnType<typeof setTimeout> | undefined, off: (() => void) | undefined;
    const wait = () => {
      off?.();
      clearTimeout(t);
      t = setTimeout(() => { if (isPageHidden()) off = onPageVisible(wait); else setCame(chatId!); }, ms);
    };
    if (isPageHidden()) off = onPageVisible(wait); else wait();
    return () => { off?.(); clearTimeout(t); };
  }, [toCome, loaded, available, anchors.size, chatId]);
  // Folded, the bar is there only while a card would be: its count is never 0.
  const gutter = reviewGutterOf({ available, collapsed, cards: anchors.size > 0 || ((held || toCome) && !collapsed) ? Math.max(1, anchors.size) : 0 });
  // Only full screen says so: the same chat in a column has none, and its next load may be in full screen again.
  useEffect(() => { if (chatId !== undefined && loaded && fullscreen && !toCome) noteReviewColumn(chatId, gutter === 'open'); }, [chatId, loaded, fullscreen, toCome, gutter]);
  // The cards' layer comes with the column, the bar's slot once a card is measured (the gutter):
  // each gets its numbers in the commit that mounts it, so the first frame draws them right.
  useLayoutEffect(paintBoxes, [available, collapsed, gutter, paintBoxes]);
  // The sheet grows outward by the column's width while its chat reserves the open column
  // (fullscreen-tab.css): the chat says so on the sheet, in the commit that draws the gutter.
  useSheetMark(containerRef, REVIEW_OPEN_ATTR, gutter === 'open');
  return { available, gutter, on: gutter === 'open', collapsed, setCollapsed, layerRef, anchors, onMarks, resize };
}
