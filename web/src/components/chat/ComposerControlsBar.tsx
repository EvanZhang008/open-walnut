// Controls stay mounted so the add menu can activate their existing handlers and popovers.
import { keptFitKey, useKeptFit } from '@/components/common/kept-fit';
import { createContext, useCallback, useContext, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { RouteShownContext } from '@/contexts/RouteShownContext';
import { useMenuPlacement, menuPlacementStyle } from '@/hooks/useMenuPlacement';
import { useOverlayLayer } from '@/hooks/useOverlayLayer';
import { usePhoneLayout } from '@/hooks/usePhoneLayout';
import { useSameByKey } from '@/hooks/useSameSet';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { detailFits, foldDirectButtons, pickVisibleControls, rowExcess, type ControlFitInput, type RowShape } from './composer-controls-fit';
import { log } from '@/utils/log';
import { RegionErrorBoundary } from '@/components/common/RegionErrorBoundary';
import { ICON_MORE } from '@/components/common/Icons';
import '@/styles/composer-controls.css';

/** What the row tells the controls on it about the room it has. */
export interface ComposerRowFit {
  /** The row is narrower than its controls' natural widths, so a control shows
   *  its short form (the model pill: the family word instead of the full name). */
  condensed: boolean;
  /** In a condensed row, there is still room for a control's detail, the part
   *  it marks `data-condensed-detail` (the model pill's context percentage).
   *  Always true in a wide row. */
  showDetail: boolean;
}

const ComposerRowFitContext = createContext<ComposerRowFit>({ condensed: false, showDetail: true });

/** A control reads this to pick its form. Outside a ComposerControlsBar (the
 *  lane composer, the draft panel) it is always the full form. */
export function useComposerRowFit(): ComposerRowFit {
  return useContext(ComposerRowFitContext);
}

/** The model pill's short form before it has been measured once ("Opus" at 11px). */
const ASSUMED_SHORT_MODEL_WIDTH = 48;

export interface ComposerControl {
  /** Stable id, also the measurement key. */
  id: string;
  /** What this control IS, for its overflow row ("Reply style", "Model"). A pill
   *  reads by position on the row; a menu row has to name itself. Static on
   *  purpose: the STATE next to it is read from the live pill, so there is no
   *  second copy of "Rich"/"MD" or of the model name to keep in sync. */
  name: string;
  /** 1 leaves the row last. */
  priority: number;
  /** Clicking this control opens a surface anchored to it, so the overflow row
   *  pins it onto the row before clicking (model picker, side-thread drawer). */
  anchored?: boolean;
  inAddMenu?: boolean;
  /** Falsy renders nothing and takes no width (a pill the session hides). */
  node: ReactNode;
}

export interface ComposerControlsBarHandle {
  activate: (id: string) => void;
  state: (id: string) => string;
  button: (id: string) => HTMLButtonElement | null;
  /** True while the row has folded this control's direct button (Note, btw)
   *  back into the "+" menu to keep its own controls on the row. */
  folded: (id: string) => boolean;
}

interface ComposerControlsBarProps {
  controls: ComposerControl[];
  /** Extra classes for the row (callers keep `.session-mode-bar` styling). */
  className?: string;
  /** Lets the add menu activate the mounted control without duplicating its logic. */
  handleRef?: RefObject<ComposerControlsBarHandle | null>;
  /** The session these controls are for: named in the row's crash log. */
  sessionId?: string;
}

/** Gap between pills — mirrors `.session-mode-bar { gap: 4px }`. */
const ROW_GAP = 4;
/** What the composer's recall line keeps for itself when the row is tight. */
const RECALL_HINT_MIN_PX = 96;
/** The composer's direct buttons beside this row (ComposerDirectControl). */
const DIRECT_BUTTON = '.composer-direct-control';
/** This bar's own controls: its direct children. A control's node can hold a whole
 *  composer of its own (the side-thread drawer opens INSIDE this bar), and a
 *  descendant query would measure that composer's controls as this row's. */
const OWN_CONTROL = ':scope > [data-control-id]';
const ownControl = (id: string) => `:scope > [data-control-id="${id}"]`;

/**
 * The items of the composer row this bar sits in that match `selector`: the row's
 * direct children only, never a descendant. The side-thread drawer's popover lives
 * inside this bar with its own composer (its own spacer, recall line and buttons),
 * which comes first in document order; measuring ITS spacer as this row's made the
 * room depend on this bar's own fold and condense, so the row flipped between the
 * two on every render until React stopped it ("Maximum update depth exceeded",
 * 2026-11-18: clicking btw took the whole session panel down).
 */
function rowItems(row: Element | null | undefined, selector: string): HTMLElement[] {
  if (!row) return [];
  return Array.from(row.children).filter((el): el is HTMLElement => el instanceof HTMLElement && el.matches(selector));
}

/** A row that measured more than this many times with no frame drawn between them
 *  is not settling but flipping: from then on it measures at most once a frame,
 *  until a measure finds the shape it already has. Flipping on every measure would
 *  otherwise loop inside one commit until React throws (it stops at 50 nested
 *  updates); a real settle takes under ten steps (a jump from a wide column to a
 *  very tight one: fold, condense, drop the detail, move a pill). Counted per frame,
 *  not per 100 ms: on a busy page each commit took 12 ms, so the window never saw 24
 *  and React stopped the loop first (2026-11-23, btw-open-thread-row.spec.ts). */
const MAX_MEASURES_PER_BURST = 24;

/** Each control's width as its own content asks (never as its row squeezes it) and, in a condensed
 *  row, what its detail (`data-condensed-detail`) adds: its width with the detail less its width
 *  without, both read here, the squeeze lifted inline for this one read. The detail's own box
 *  missed the key's flex gap before it (2026-11-23, eeb053ac81) and the 44 px floor of a phone's
 *  key, which the short form fills and the full one does not: the short form then read 4 px
 *  narrower with its detail on the row than off it, and the row showed and hid it every frame
 *  (2026-11-24, 390 px, the model pill beside btw and Notes). */
function readAllWhole(controls: Array<{ el: HTMLElement; unmeasured: boolean }>, condensed: boolean): Array<{ w: number; detailW: number }> {
  // All the row's controls at once: two layouts in all (with the details, then without), not two per
  // control. A control's natural width does not depend on its neighbours', nor its detail's on
  // theirs, so each reads as it did alone. One layout per control was, in a panel's change of size
  // on a heavy page in WebKit, the longest part of the frame.
  const held = controls.map(({ el, unmeasured }) => {
    const before = el.style.cssText;
    if (unmeasured) el.dataset.hidden = 'false';
    el.style.setProperty('flex-shrink', '0', 'important');
    el.style.setProperty('min-width', 'max-content', 'important');
    const detail = condensed ? el.querySelector<HTMLElement>('[data-condensed-detail]') : null;
    return { el, unmeasured, before, detail, detailBefore: detail?.style.cssText ?? '' };
  });
  try {
    const whole = held.map((h) => h.el.getBoundingClientRect().width);
    const withDetail = held.map((h) => !!h.detail && h.detail.getBoundingClientRect().width > 0);
    held.forEach((h, i) => { if (withDetail[i]) h.detail!.style.setProperty('display', 'none', 'important'); });
    return held.map((h, i) => ({
      w: whole[i]!,
      detailW: withDetail[i] ? Math.max(0, whole[i]! - h.el.getBoundingClientRect().width) : 0,
    }));
  } finally {
    for (const h of held) {
      if (h.detail) h.detail.style.cssText = h.detailBefore;
      h.el.style.cssText = h.before;
      if (h.unmeasured) h.el.dataset.hidden = 'true';
    }
  }
}

/**
 * The bar and the other items of its row as a measure read them (rowRoom and directRoom read the row), in
 * words only: no layout read. A commit that only changed the row's width (a side pane opening) is not
 * caught here; the ResizeObserver measures it on the next frame, one frame of the old shape.
 */
function barAsDrawn(bar: HTMLElement | null): string | null {
  if (!bar) return null;
  let key = bar.innerHTML;
  for (const el of Array.from(bar.parentElement?.children ?? [])) {
    if (el !== bar) key += `\u0000${el.className}\u0001${el.textContent ?? ''}`;
  }
  return key;
}

/** Web fonts finished loading since the page opened: a loaded font draws the same words wider or narrower. */
let fontsDone = 0;
let fontsHeard = false;
function fontsKey(): string {
  const fonts = typeof document !== 'undefined' ? (document as Document & { fonts?: FontFaceSet }).fonts : undefined;
  if (!fonts) return '';
  if (!fontsHeard) {
    fontsHeard = true;
    fonts.addEventListener?.('loadingdone', () => { fontsDone++; });
  }
  return `${fonts.status}:${fontsDone}`;
}

/**
 * Whether the page's web fonts are all in: only then does a kept read of the controls stand. While one
 * loads, a rendering can draw the controls in it before document.fonts says so (its status and its
 * 'loadingdone' come in a task of their own), and a measure in that rendering would find the key as
 * it was and keep the widths read in the fallback font; so every measure then reads the controls.
 */
function fontsSettled(): boolean {
  const fonts = typeof document !== 'undefined' ? (document as Document & { fonts?: FontFaceSet }).fonts : undefined;
  return !fonts || fonts.status === 'loaded';
}

/**
 * What the controls' natural widths (readAllWhole) depend on, in words: no layout read. The same key,
 * the same widths: a measure with it reads only the row's room. In it: the bar's own attributes (its
 * condensed form, its fold) and everything drawn inside it (the controls, their words, forms, states,
 * inline styles), the row's other items (barAsDrawn), the class and data attributes of every element
 * above it (a page's, a panel's or a layout's rule restyling the pills: full screen, the phone layout,
 * the input's modality, the theme), the page's language, the pixel ratio (a zoom), and the web fonts
 * loaded so far. Not in it, as nothing that changes them changes alone: the style sheets (the page's
 * own, loaded once), the root's font size variables (set once in globals.css, no media query), and
 * the viewport's media queries (the controls' style sheet has none; the phone layout's rules come
 * with its class, which is in the key, and its measure forgets every width: layoutRef).
 */
function naturalWidthKey(bar: HTMLElement): string {
  let key = `${Array.from(bar.attributes).map((a) => `${a.name}=${a.value}`).join(' ')}\u0002${barAsDrawn(bar)}`;
  for (let el = bar.parentElement; el; el = el.parentElement) {
    const data = Array.from(el.attributes).filter((a) => a.name === 'class' || a.name.startsWith('data-')).map((a) => `${a.name}=${a.value}`).join(' ');
    key += `\u0003${data}`;
  }
  const html = typeof document !== 'undefined' ? document.documentElement : null;
  return `${key}\u0004${html?.getAttribute('lang') ?? ''}\u0004${typeof window !== 'undefined' ? window.devicePixelRatio : 1}\u0004${fontsKey()}`;
}

/**
 * The room a flex row of the composer leaves this bar with its direct buttons
 * folded: the row's content width, less every other item on its line (the recall
 * line keeps only its minimum) and the gaps between them. A row that wraps (the
 * browser side panel's composer) shares its room line by line, so only the items
 * on the bar's own line count. Infinity when the bar does not sit in a flex row,
 * so the caller's own measure stands.
 */
function rowRoom(bar: HTMLElement, spacer: HTMLElement | null, hint: HTMLElement | null, gap: number): number {
  const row = bar.parentElement;
  if (!row) return Infinity;
  const style = getComputedStyle(row);
  if (!style.display.includes('flex') || style.flexDirection.startsWith('column')) return Infinity;
  const line = style.flexWrap === 'nowrap' ? null : bar.getBoundingClientRect();
  let used = 0;
  let items = 0;
  for (const child of row.children) {
    const el = child as HTMLElement;
    if (el.matches(DIRECT_BUTTON)) continue;
    const childStyle = getComputedStyle(el);
    if (childStyle.display === 'none' || childStyle.position === 'absolute' || childStyle.position === 'fixed') continue;
    if (line && el !== bar) {
      const box = el.getBoundingClientRect();
      if (box.bottom <= line.top + 1 || box.top >= line.bottom - 1) continue;
    }
    items += 1;
    if (el === bar || el === spacer) continue;
    const w = el.getBoundingClientRect().width;
    used += el === hint ? Math.min(w, RECALL_HINT_MIN_PX) : w;
  }
  const content = row.clientWidth - (parseFloat(style.paddingLeft) || 0) - (parseFloat(style.paddingRight) || 0);
  return content - used - Math.max(0, items - 1) * gap;
}

/** The row keeps its own crash: a small error with Retry where the controls were, and the
 *  message box beside it (the text, send, the voice keys and their way back to the
 *  keyboard) keeps working (2026-11-23: a looping row took the whole box down, voice keys
 *  included, so an open voice conversation could not be closed). */
export function ComposerControlsBar(props: ComposerControlsBarProps) {
  return (
    <RegionErrorBoundary region="composer-controls" compact ids={{ sessionId: props.sessionId }} resetKey={props.sessionId}>
      <ComposerControlsBarBody {...props} />
    </RegionErrorBoundary>
  );
}

/** What a composer's controls row keeps of its fit (kept-fit.ts): its state and the widths it measured. */
interface KeptRowShape {
  folded: boolean;
  overflow: string[];
  condensed: boolean;
  showDetail: boolean;
  pinned: string | null;
  widths: Map<string, number>;
  shortWidths: Map<string, number>;
  detailWidths: Map<string, number>;
  directWidths: Map<string, number>;
}

function ComposerControlsBarBody({ controls, className, handleRef, sessionId }: ComposerControlsBarProps) {
  const routeShown = useContext(RouteShownContext) !== false;
  // On a phone the model pill's percentage gives way before Note and btw fold (foldDirectButtons).
  const phone = usePhoneLayout();
  const shownRef = useRef(routeShown);
  // Set in the commit, before the effects below read it, never in the render: a page switch renders
  // as a transition, and one taken back before it came never commits.
  useLayoutEffect(() => { shownRef.current = routeShown; }, [routeShown]);
  const present = useMemo(() => controls.filter((c) => !!c.node), [controls]);
  // The row's measure reads each inline control's id and priority. The panel builds `controls`
  // anew on every draw, so the list is kept while those hold: a draw of the panel that changed
  // nothing on the row measures nothing (measuredAs below catches a pill whose words changed).
  const inlineNow = useMemo(() => present.filter((c) => !c.inAddMenu), [present]);
  const inline = useSameByKey(inlineNow, inlineNow.map((c) => `${c.id}:${c.priority}`).join('|'));
  const ids = useMemo(() => present.map((c) => c.id).join('|'), [present]);
  // The fit this row was left in, when it was drawn before (kept-fit.ts): it starts so.
  const keptKey = keptFitKey('composer-row', sessionId, className, ids, phone ? 'phone' : 'desk');
  const keeper = useKeptFit<KeptRowShape>(keptKey);
  const was = keeper.was;
  const wasShape = was?.shape;
  // The controls row's width at the last measure (a kept row is drawn again only at it).
  const rowWidth = useRef(was?.width ?? 0);
  const barRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  /** Last measured natural width per control id; hidden ones keep their last. */
  const widths = useRef(new Map<string, number>(wasShape?.widths));
  /** Last measured width of a control's SHORT form (condensed row, detail excluded). */
  const shortWidths = useRef(new Map<string, number>(wasShape?.shortWidths));
  /** Last measured width of a control's detail, kept while the detail is hidden
   *  so the row can tell when there is room to bring it back. */
  const detailWidths = useRef(new Map<string, number>(wasShape?.detailWidths));
  /** Last measured width of each direct button beside the row, kept while it is
   *  folded so the row can tell when there is room to bring it back. */
  const directWidths = useRef(new Map<string, number>(wasShape?.directWidths));
  /** The layout the widths above were measured in. */
  const layoutRef = useRef(phone);
  /** The natural widths' key (naturalWidthKey) the controls' last read had; null: read them. */
  const readKey = useRef<string | null>(null);
  /** Each control's drawn width as the ResizeObserver last reported it: a change says its box moved. */
  const controlBoxes = useRef(new WeakMap<Element, number>());
  const [folded, setFolded] = useState(wasShape?.folded ?? false);
  const [overflow, setOverflow] = useState<string[]>(wasShape?.overflow ?? []);
  const overflowRef = useRef(overflow);
  overflowRef.current = overflow;
  const [condensed, setCondensed] = useState(wasShape?.condensed ?? false);
  const [showDetail, setShowDetail] = useState(wasShape?.showDetail ?? true);
  const [pinned, setPinned] = useState<string | null>(wasShape?.pinned ?? null);
  const [open, setOpen] = useState(false);
  const placement = useMenuPlacement(open, buttonRef, menuRef, {
    align: 'right', preferSide: 'up', minHeight: 120,
    onAnchorLost: () => setOpen(false),
  });

  /** Measures since the last frame (`reset` ends the count at the next one); while
   *  `throttled`, only the one a frame runs (`inFrame`). */
  const burst = useRef({ count: 0, reset: 0, deferred: 0, throttled: false, inFrame: false, warned: false });
  const measureRef = useRef<() => boolean>(() => false);

  /** Fits the row to its room; true when it read the row and its shape held. */
  const measure = useCallback((): boolean => {
    const bar = barRef.current;
    if (!bar || !shownRef.current) return false;
    const b = burst.current;
    if (!b.reset) b.reset = requestAnimationFrame(() => { b.reset = 0; b.count = 0; });
    if (!b.throttled && ++b.count > MAX_MEASURES_PER_BURST) {
      b.throttled = true;
      if (!b.warned) {
        b.warned = true;
        log.warn('composer', 'controls row kept changing its shape; measuring once a frame', { folded, condensed, showDetail });
      }
    }
    if (b.throttled && !b.inFrame) {
      if (!b.deferred) {
        b.deferred = requestAnimationFrame(() => {
          b.deferred = 0;
          b.inFrame = true;
          try { measureRef.current(); } finally { b.inFrame = false; }
        });
      }
      return false;
    }
    // Widths measured in the other layout (a phone's 44px finger targets, a desktop's labels)
    // say nothing about this one: forget them, so a fold decided on a desktop never stays on a
    // phone, and the next pass measures every control again as it is drawn now.
    if (layoutRef.current !== phone) {
      layoutRef.current = phone;
      for (const m of [widths, shortWidths, detailWidths, directWidths]) m.current.clear();
      readKey.current = null;
    }
    const spacer = rowItems(bar.parentElement, '.chat-input-controls-spacer')[0];
    // The composer's recall line ("2 of 15 back") gives its room up
    // first: it cuts its own words short rather than fold these controls.
    const hint = rowItems(bar.parentElement, '.chat-recall-hint')[0];
    const yielded = hint ? Math.max(0, hint.getBoundingClientRect().width - RECALL_HINT_MIN_PX) : 0;
    const available = bar.getBoundingClientRect().width + (spacer?.getBoundingClientRect().width ?? 0) + yielded;
    rowWidth.current = bar.parentElement?.getBoundingClientRect().width ?? 0;
    // The direct buttons (Note, btw) give their room up before a control leaves
    // the row or loses its detail. Their room is what they take while shown: their
    // remembered widths and a gap each. Only a button whose control is mounted
    // counts; the others take no room either way.
    const controlsRow = bar.parentElement;
    const rowGap = controlsRow ? parseFloat(getComputedStyle(controlsRow).columnGap) || 0 : 0;
    let directRoom = 0;
    // What the buttons take as the row is drawn now, whatever this bar decided about them: each
    // hides and shows itself by watching this bar (ComposerDirectControl), so for a moment after
    // a fold it is still on the row, and after an unfold not yet on it.
    let directDrawn = 0;
    for (const el of rowItems(controlsRow, DIRECT_BUTTON)) {
      const id = el.dataset.addControl ?? '';
      const w = el.getBoundingClientRect().width;
      if (w > 0) directDrawn += w + rowGap;
      if (!bar.querySelector(`${ownControl(id)} button`)) continue;
      if (w > 0) directWidths.current.set(id, w);
      const known = directWidths.current.get(id);
      if (known) directRoom += known + rowGap;
    }
    // The room the row would have with the buttons folded: the same number
    // whether they are folded now or not, so the decision cannot blink. Counted by what is drawn,
    // not by `folded`: read in the commit that folded them, the room lacked theirs, and the model
    // left the row it fits until a later frame (2026-12-24: 0.2 to 2 s on opening a narrow
    // session). Capped by
    // what the row itself leaves once its other items are placed: in a row that
    // overflows, the bar's box cannot shrink below its contents and reports room
    // the row does not have, and folding would then take that room back and give
    // it again on every frame.
    const roomFolded = Math.min(available + directDrawn, rowRoom(bar, spacer ?? null, hint ?? null, rowGap));
    // The room is read first, as the row draws it now. Then every control is read at its natural
    // width: a control squeezed by its row (`.composer-control` may shrink, and on a phone the model
    // pill shrinks first) measured as its squeezed box, and that width then said the row fitted, so
    // the squeeze stayed (2026-11-24: at 390 px the model key showed only the tail of its percentage
    // beside btw and Notes). Inline and `important`, so no layout's own rule can squeeze the read.
    const inlineIds = new Set(inline.map((c) => c.id));
    // A bar whose natural widths' key (naturalWidthKey) is the one its last read had keeps that
    // read's widths: only its room changed (a panel's change of size), and is read alone. Each read
    // of the controls lays the page out (twice: with their details, then without), on a heavy page
    // in WebKit the longest part of a panel's change of size.
    const widthKey = naturalWidthKey(bar);
    const asRead = fontsSettled() && widthKey === readKey.current
      && inline.every((c) => (condensed ? shortWidths.current.has(c.id) : widths.current.has(c.id)));
    const own = asRead ? [] : Array.from(bar.querySelectorAll<HTMLElement>(OWN_CONTROL)).map((el) => ({
      el,
      // A control put into "..." before its short form was ever drawn would be judged on a guess
      // while it stays there (ASSUMED_SHORT_MODEL_WIDTH kept the model off a row with room for it,
      // 2026-11-23): draw it for this one read, hidden again before the browser paints.
      unmeasured: condensed && inlineIds.has(el.dataset.controlId!) && el.dataset.hidden === 'true' && !shortWidths.current.has(el.dataset.controlId!),
    }));
    const read = readAllWhole(own, condensed);
    // The key stands only for a read that found every shown control's box. One that read 0 (an
    // ancestor hidden by an inline style or the `hidden` attribute, neither in the key) kept the
    // widths from before: drawn again, the row would be judged on them.
    if (!asRead) {
      const allRead = own.every(({ el, unmeasured }, i) => read[i]!.w > 0
        || !inlineIds.has(el.dataset.controlId!) || (el.dataset.hidden === 'true' && !unmeasured));
      readKey.current = allRead ? widthKey : null;
    }
    for (let i = 0; i < own.length; i++) {
      const id = own[i]!.el.dataset.controlId!;
      const { w, detailW } = read[i]!;
      if (w <= 0) continue;
      if (!condensed) { widths.current.set(id, w); continue; }
      // A condensed row shows each control's short form, with or without its
      // detail. Record the two natural widths apart, so the decision below
      // never depends on which of them happens to be on the row right now.
      if (detailW > 0) detailWidths.current.set(id, detailW);
      // No detail while the row is showing details = the control has none any
      // more (the percentage went away); a remembered width would still be
      // charged to it and could push it into the menu for nothing.
      else if (showDetail) detailWidths.current.delete(id);
      shortWidths.current.set(id, w - detailW);
    }
    const naturalWidth = inline.reduce((total, control) => total + (widths.current.get(control.id) ?? 64), 0)
      + Math.max(0, inline.length - 1) * ROW_GAP;
    const buttonWidth = buttonRef.current?.getBoundingClientRect().width || 22;
    // A control's short width before the condensed row has been measured once:
    // the model pill as one family word.
    const assumedShort = (c: ComposerControl): number | undefined =>
      c.id === 'model' ? ASSUMED_SHORT_MODEL_WIDTH : widths.current.get(c.id);
    const shortOf = (c: ComposerControl) => shortWidths.current.get(c.id) ?? assumedShort(c) ?? 64;
    const rowShort = inline.reduce((total, c) => total + shortOf(c), 0) + Math.max(0, inline.length - 1) * ROW_GAP;
    const detailTotal = inline.reduce((total, c) => total + (detailWidths.current.get(c.id) ?? 0), 0);
    /** The row's shape in `room` px: condensed or not, with or without the detail
     *  (the model pill's percentage rides along only when the whole row still fits
     *  with it), and which controls go into the "..." menu. */
    const shapeIn = (room: number): RowShape & { compact: boolean } => {
      // Short forms only when the full ones do not fit. A fixed floor here (220px)
      // condensed a row that had room for the full name ("Opus 35%" with blank
      // space beside it, 2026-11-22) once the composer got its reading width.
      const compact = room < naturalWidth;
      const withDetail = !compact || detailFits(rowShort, detailTotal, room);
      const input: ControlFitInput[] = inline.map((c) => ({
        id: c.id,
        priority: pinned === c.id ? 0 : c.priority,
        width: compact
          ? shortOf(c) + (withDetail ? detailWidths.current.get(c.id) ?? 0 : 0)
          : widths.current.get(c.id),
      }));
      const options = { gap: ROW_GAP, overflowButtonWidth: buttonWidth };
      const result = pickVisibleControls(input, room, options);
      return { compact, condensed: compact, withDetail, overflow: result.overflow, excess: rowExcess(input, result, room, options) };
    };
    // A laid-out row whose direct buttons leave nothing has 1px, not "not laid
    // out yet" (which shows every control and lets the buttons crush them).
    const shown = shapeIn(roomFolded > 0 ? Math.max(1, roomFolded - directRoom) : roomFolded - directRoom);
    const foldedShape = directRoom > 0 ? shapeIn(roomFolded) : shown;
    // A row with no room (not laid out yet, or hidden for a moment by a reflow) decides
    // nothing: its shape there means "show all", so the buttons keep where they are.
    const fold = roomFolded > 0 ? directRoom > 0 && foldDirectButtons(shown, foldedShape, { detailFirst: phone }) : folded;
    const next = fold ? foldedShape : shown;
    const held = fold === folded && next.compact === condensed && next.withDetail === showDetail
      && next.overflow.length === overflowRef.current.length && next.overflow.every((id, i) => id === overflowRef.current[i])
      && !(next.overflow.length === 0 && pinned !== null);
    // The shape held: measures run as they come again.
    if (b.throttled && held) {
      b.throttled = false;
      b.count = 0;
    }
    setFolded((prev) => prev === fold ? prev : fold);
    setCondensed((prev) => prev === next.compact ? prev : next.compact);
    setShowDetail((prev) => prev === next.withDetail ? prev : next.withDetail);
    setOverflow((prev) => (prev.length === next.overflow.length && prev.every((id, i) => id === next.overflow[i])
      ? prev : next.overflow));
    // Everything fits again: drop the pin, so a column that grew goes back to
    // the plain priority order instead of remembering one menu click forever.
    if (next.overflow.length === 0) setPinned((p) => (p === null ? p : null));
    return held;
  }, [inline, pinned, condensed, showDetail, folded, phone]);
  measureRef.current = measure;
  useEffect(() => () => {
    cancelAnimationFrame(burst.current.deferred);
    cancelAnimationFrame(burst.current.reset);
    burst.current.deferred = 0;
    burst.current.reset = 0;
  }, []);

  // The bar as its last measure read it (its markup: each pill's words, classes and states). A draw
  // of the panel that left the bar as it was is not measured again: a read then would pay, inside
  // the commit, the style and layout of everything else the commit changed (a sent message's
  // bubble: 40 to 60 ms in a 620-row chat, on the bubble and again on the answer, 2026-11-29).
  // The row's other items count too (the recall hint, the direct Note and btw buttons, the send keys:
  // rowRoom and directRoom read them), so one that appears or changes its words is measured at once.
  const measuredAs = useRef<string | null>(was?.drawnAs ?? null);
  // The row as its last measure left it, kept for the next time it is drawn (kept-fit.ts):
  // after a measure that changed nothing (a new width, the same shape) and after each commit that
  // stands as measured. Copies: the maps here go on changing (a phone switch clears them).
  const keep = useLeanCallback((drawn: string) => {
    const state = `${drawn}|${folded}|${condensed}|${showDetail}|${pinned}|${overflow.join(',')}|${rowWidth.current}`;
    keeper.keep(state, () => ({
      shape: {
        folded, overflow, condensed, showDetail, pinned,
        widths: new Map(widths.current), shortWidths: new Map(shortWidths.current),
        detailWidths: new Map(detailWidths.current), directWidths: new Map(directWidths.current),
      },
      drawnAs: drawn, width: rowWidth.current,
    }));
  // No deps: one identity, so measureNow keeps its own (a new one re-runs the mount effect); it runs
  // the latest committed draw's state.
  }, []);
  // While its page is away (Home behind another page) the row is watched but not measured: a change
  // of its items, or a notice of its room, is owed, and measured in the commit that shows it again
  // (a frame queued just before the page went away is owed too). A row that did not change is not
  // measured on the way back: hidden Home keeps its size (useHiddenHome), and its observer stays on
  // while it is away: each of Home's chats measured its row twice on every return (in the commit,
  // then for a new observer's first notice), four chats 0.8 s in WebKit on a dev host (2026-12-11,
  // page-switch-budget.spec.ts). A window resized while away gives no notice until Home shows at
  // the new size, so that one is measured the frame after, as a live resize is.
  const owed = useRef(false);
  const measureNow = useLeanCallback(() => {
    if (!shownRef.current) { owed.current = true; return; }
    owed.current = false;
    const held = measure();
    // After the measure: its reads put back every inline style they set.
    measuredAs.current = barAsDrawn(barRef.current);
    // A measure that changes the shape is kept by the commit that draws it (a frame's measure
    // commits later: kept now, the old shape would be kept at the new width); one that does not is
    // kept here.
    if (held && measuredAs.current !== null) keep(measuredAs.current);
  }, [measure]);
  useLayoutEffect(() => {
    // A row drawn again as it was left (kept-fit.ts) is not measured here, inside the commit:
    // its observer's first delivery says whether its width held. A row mounted while its page is
    // away is owed its measure (measureNow).
    if (!keeper.takeKeptStart()) measureNow();
    const bar = barRef.current;
    if (!bar || typeof ResizeObserver === 'undefined') return;
    // Measured on the next frame, never inside the observer's callback: condensing the
    // row there resizes what it watches and leaves its notifications undelivered.
    let frame = 0;
    const schedule = () => {
      if (!shownRef.current) { owed.current = true; return; }
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measureNow);
    };
    // A kept row's first delivery (after the frame's layout): at the width it was kept at, it stands.
    // The frame's layout is done here, so the read costs nothing. Away, nothing of hidden Home is
    // read: the notice is owed to the return, which measures, so the kept start is over.
    const ro = new ResizeObserver((entries) => {
      // One of the row's own controls drew at another width: what its natural width depends on may
      // have changed outside the key (a style sheet added later, an inline style above it), so the
      // next measure reads every control again. Its first report only records the width.
      for (const entry of entries) {
        if (entry.target.parentElement !== bar || !(entry.target as HTMLElement).dataset.controlId) continue;
        const w = entry.contentRect.width;
        const was = controlBoxes.current.get(entry.target);
        controlBoxes.current.set(entry.target, w);
        if (was !== undefined && was !== w) readKey.current = null;
      }
      if (!shownRef.current) { owed.current = true; keeper.dropKeptStart(); return; }
      if (keeper.standsAt(() => bar.parentElement?.getBoundingClientRect().width)) return;
      schedule();
    });
    ro.observe(bar);
    for (const el of bar.querySelectorAll<HTMLElement>(OWN_CONTROL)) ro.observe(el);
    // The room is read off the whole controls row (the bar, its spacer, the recall line, Note and
    // btw, the send keys: rowRoom), so every item on it is watched, not only the bar: a condensed
    // bar's own box does not grow when room comes back, only the spacer beside it does, and the row
    // kept its short form with the room for the full one free (2026-11-25, the send keys narrowed
    // past a -12 px squeeze and nothing measured again). An item mounted later is watched too.
    const row = bar.parentElement;
    let mo: MutationObserver | null = null;
    if (row) {
      ro.observe(row);
      const watchItems = () => { for (const el of row.children) ro.observe(el); };
      watchItems();
      if (typeof MutationObserver !== 'undefined') {
        mo = new MutationObserver(() => { watchItems(); schedule(); });
        mo.observe(row, { childList: true });
      }
    }
    return () => { ro.disconnect(); mo?.disconnect(); cancelAnimationFrame(frame); };
    // `ids` covers "a control appeared or disappeared"; `measure` covers the row's own state.
  }, [measure, measureNow, ids]);
  // Every commit: a bar owed a measure (on its page's return), or whose content changed (a pill's
  // label, a control's state), is measured before the paint, as every draw was before; an unchanged
  // one is not. Owed is read every commit, not only when the page's state moves: a hide that never
  // committed (Org clicked, then Home before it came) leaves it owed with the page still shown.
  // A row that stands as its last measure left it is kept for the next time it is drawn.
  useLayoutEffect(() => {
    if (!routeShown || !barRef.current) return;
    const drawn = barAsDrawn(barRef.current);
    if (owed.current || drawn !== measuredAs.current) { measureNow(); return; }
    if (drawn !== null) keep(drawn);
  });

  useOverlayLayer({
    passOutsideClick: true,
    open,
    refs: [menuRef, buttonRef],
    onClose: (reason) => {
      setOpen(false);
      if (reason === 'escape') buttonRef.current?.focus({ preventScroll: true });
    },
  });

  // The control you last touched stays on the row (priority 0) until the column
  // grows enough for everything or you touch another one. Two things need it: a
  // picker portalled to <body> anchors to its pill, so hiding that pill during a
  // resize would leave the picker pointing at a zero rect; and a control you just
  // used is the one you are most likely to use again.
  const pinTouched = useCallback((e: React.PointerEvent) => {
    const target = e.target as HTMLElement | null;
    // A press inside a nested composer (the side-thread drawer's) is that composer's.
    if (target?.closest?.('.chat-input-box') !== barRef.current?.closest('.chat-input-box')) return;
    const el = target?.closest?.('[data-control-id]') as HTMLElement | null;
    const id = el?.parentElement === barRef.current ? el?.dataset.controlId : undefined;
    if (id) setPinned((p) => (p === id ? p : id));
  }, []);

  const activate = useCallback((control: ComposerControl) => {
    const click = () => {
      const el = barRef.current?.querySelector<HTMLElement>(ownControl(control.id));
      (el?.querySelector<HTMLElement>('button, [role="button"]') ?? el)?.click();
    };
    if (control.inAddMenu) { click(); return; }
    if (!control.anchored) { click(); return; }
    setPinned(control.id);
    setOpen(false);
    requestAnimationFrame(() => requestAnimationFrame(click));
  }, []);

  useImperativeHandle(handleRef, () => ({
    activate: (id) => {
      const control = present.find((c) => c.id === id);
      if (control) activate(control);
    },
    button: (id) => barRef.current?.querySelector<HTMLButtonElement>(`${ownControl(id)} button`) ?? null,
    folded: (id) => folded && present.some((c) => c.id === id),
    state: (id) => {
      const button = barRef.current?.querySelector<HTMLElement>(`${ownControl(id)} button`);
      const ariaLabel = button?.getAttribute('aria-label');
      // Reply style answers its style ('rich' | 'markdown'), never the pill's short label.
      return id === 'output' ? button?.dataset.outputMode ?? '' : ariaLabel ?? button?.textContent?.trim() ?? '';
    },
  }), [present, activate, folded]);

  const hidden = new Set(overflow);
  const fit = useMemo<ComposerRowFit>(() => ({ condensed, showDetail: condensed ? showDetail : true }), [condensed, showDetail]);
  return (
    <>
      <div
        ref={barRef}
        className={`composer-controls-bar${className ? ` ${className}` : ''}${condensed ? ' is-condensed' : ''}`}
        data-direct-folded={folded ? 'true' : undefined}
        onPointerDownCapture={pinTouched}
      >
        <ComposerRowFitContext.Provider value={fit}>
          {present.map((c) => (
            <span
              key={c.id}
              className="composer-control"
              data-control-id={c.id}
              data-hidden={hidden.has(c.id) || c.inAddMenu ? 'true' : 'false'}
              data-add-menu={c.inAddMenu ? 'true' : undefined}
            >
              {c.node}
            </span>
          ))}
        </ComposerRowFitContext.Provider>
        {overflow.length > 0 && (
          <button
            ref={buttonRef}
            type="button"
            className="btn btn-icon btn-sm composer-overflow-btn"
            onClick={() => setOpen((o) => !o)}
            aria-haspopup="menu"
            aria-expanded={open}
            aria-label={`More controls (${overflow.length})`}
            title="More controls"
            data-testid="composer-overflow-btn"
          >
            {ICON_MORE}
          </button>
        )}
      </div>
      {open && createPortal(
        <div
          ref={menuRef}
          className="composer-overflow-menu wn-overlay wn-menu"
          role="menu"
          style={menuPlacementStyle(placement)}
          // Portals escape clipping, not bubbling: without this the composer's
          // own drag/pointer handlers see these clicks.
          onPointerDown={(e) => e.stopPropagation()}
          data-testid="composer-overflow-menu"
        >
          {overflow.map((id) => {
            const control = present.find((c) => c.id === id);
            if (!control) return null;
            return <OverflowRow key={id} control={control} barRef={barRef} onActivate={activate} />;
          })}
        </div>,
        document.body,
      )}
    </>
  );
}

/**
 * One menu row: the control's name, plus whatever its hidden pill currently
 * says. The state half is read from the DOM on open (and whenever the pill's
 * text changes) so the row cannot drift from the control: no second copy of
 * "Rich"/"MD", of the model name, or of the context percentage to keep in sync.
 */
function OverflowRow({ control, barRef, onActivate }: {
  control: ComposerControl;
  barRef: React.RefObject<HTMLDivElement | null>;
  onActivate: (control: ComposerControl) => void;
}) {
  const [label, setLabel] = useState('');
  useEffect(() => {
    const el = barRef.current?.querySelector<HTMLElement>(ownControl(control.id));
    if (!el) return;
    const read = () => setLabel((el.textContent ?? '').replace(/\s+/g, ' ').trim());
    read();
    if (typeof MutationObserver === 'undefined') return;
    const mo = new MutationObserver(read);
    mo.observe(el, { subtree: true, characterData: true, childList: true });
    return () => mo.disconnect();
  }, [barRef, control.id]);
  const norm = (t: string) => t.toLowerCase().replace(/[^a-z0-9]+/g, '');
  // A control that shows its own name plus a count ("Side chat 2") keeps only the count.
  const value = !label || norm(label) === norm(control.name) ? ''
    : label.startsWith(control.name) ? label.slice(control.name.length).trim() : label;
  return (
    <button
      type="button"
      className="composer-overflow-item"
      role="menuitem"
      onClick={() => onActivate(control)}
      data-testid={`composer-overflow-item-${control.id}`}
    >
      <span className="composer-overflow-item-name">{control.name}</span>
      {value && <span className="composer-overflow-item-value">{value}</span>}
    </button>
  );
}
