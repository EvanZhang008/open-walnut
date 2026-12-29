/**
 * A text box fitted to its text, for one box or for every box of the page at once.
 *
 * A fit writes the box's height to auto and reads its scroll height: a write then a read, so each
 * box fitted in turn laid the whole page out again. On the user's Home (43 to 45 boxes mounted:
 * each chat's composer, each thread card's answer box) that was 138 ms at boot, every box fitted by
 * its own mount, and again for each composer whose width moved (a column opening beside them)
 * (2026-12-10, a profile of his data). Boxes asked for together are fitted in phases: every mode
 * decided, every full fit set to auto, every size read, every height written, so the page is laid
 * out once or twice for all of them. A key fits its box the same way, after the commit of its text and
 * still before the frame paints: fitted from the key's own handler, its read came before what the commit
 * writes, and the page was laid out again for that (2026-12-28). What a key asks: chat/key-fit.ts.
 */

import { tryingSizes } from '@/utils/size-try';

/** A full fit (auto, then its height), or only ever taller (a box that got narrower: its lines can only wrap more). */
export type FitMode = 'fit' | 'grow';
type ModeOf = FitMode | (() => FitMode);

/**
 * The computed max-height of a textarea in pixels. Falls back to 200 because getComputedStyle
 * returns "none" when max-height is unset, which makes parseFloat return NaN.
 */
export function maxHeightOf(el: HTMLTextAreaElement): number {
  return parseFloat(getComputedStyle(el).maxHeight) || 200;
}

/** A box drawn again at the height it was left at, as it was left (its height and overflow written,
 *  the width it was fitted at). */
export interface KeptBox { height: string; overflowY: string; width: number }
/** The same box once the frame has laid it out. */
export interface BoxNow { width: number; scrollHeight: number; clientHeight: number; max: number }

/**
 * What a box drawn again at its kept height needs (null: it stands). At another width, what a width
 * change asks: a full fit if wider, only taller if narrower. Left at its max height and scrolling, it
 * stands while that is still its max: a draft longer than the max always scrolls, and asked for a
 * fit on every visit. Taller than its max now (cut by it), a full fit: else it came back too tall
 * once the max grew again, and a fit that only grows never shrinks it. Cut short, only taller.
 */
export function keptBoxFit(kept: KeptBox, now: BoxNow): FitMode | null {
  if (Math.abs(now.width - kept.width) >= 0.5) return now.width < kept.width ? 'grow' : 'fit';
  const height = parseFloat(kept.height);
  if (kept.overflowY === 'auto') return Math.abs(height - now.max) < 0.5 ? null : 'fit';
  if (height > now.max + 0.5) return 'fit';
  return now.scrollHeight > now.clientHeight + 1 ? 'grow' : null;
}

function setHeight(el: HTMLTextAreaElement, scrollHeight: number, max: number): void {
  el.style.height = Math.min(scrollHeight, max) + 'px';
  el.style.overflowY = scrollHeight > max ? 'auto' : 'hidden';
}

/** Fit the textarea to its text, up to its max height. It scrolls only past that height: a
 *  scrollbar between a width change and the re-fit (a column narrowing as a draft opens beside it
 *  re-wraps the placeholder) showed for a frame. */
export function fitTextarea(el: HTMLTextAreaElement): void {
  tryingSizes([el], () => {
    el.style.height = 'auto';
    setHeight(el, el.scrollHeight, maxHeightOf(el));
  });
}

/**
 * Only ever taller, for a box that got narrower (its lines can only wrap more). It never sets the
 * height to auto first: that collapse clamps the transcript beside the composer when it sits at
 * its end, and when the height then comes back the same, nothing resized for its pin to answer,
 * so the newest row stayed 73px under the composer (the scrollbar a full box shows narrows it).
 */
export function growTextarea(el: HTMLTextAreaElement): void {
  if (el.scrollHeight <= el.clientHeight) return;
  setHeight(el, el.scrollHeight, maxHeightOf(el));
}

/** A box's own rules: its most height (read with the sizes), and whether it scrolls only past it. */
export interface FitRules { max: (el: HTMLTextAreaElement) => number; overflow: boolean }
const COMPOSER: FitRules = { max: maxHeightOf, overflow: true };

/** Every ask a box got before its fit, each mode worked out once at the fit (one may keep its own
 *  bookkeeping, a width it was fitted at); any full fit wins. */
interface Asks { modes: ModeOf[]; rules: FitRules }
type Queue = Map<HTMLTextAreaElement, Asks>;

/** Asks made in a commit (fitted in a microtask after it) and asks made by a resize (in the next
 *  frame), kept apart: a commit inside an observer's delivery never fits a box early. */
const afterCommit: Queue = new Map();
const nextFrame: Queue = new Map();
let frame = 0;
/** Read then written once the commit's boxes are fitted: a height that depends on theirs. */
let afterFits: Array<() => (() => void) | void> = [];

function add(due: Queue, el: HTMLTextAreaElement, mode: ModeOf, rules: FitRules): void {
  const asks = due.get(el);
  if (!asks) { due.set(el, { modes: [mode], rules }); return; }
  // The same ask again (a box's width moved twice before its frame) is the one ask.
  if (!asks.modes.includes(mode)) asks.modes.push(mode);
  asks.rules = rules;
}

/** Fitted once this commit's effects are done, before the frame paints, with every box asked in it. `mode` may be worked out then (it reads the box). */
export function fitAfterCommit(el: HTMLTextAreaElement, mode: ModeOf, rules: FitRules = COMPOSER): void {
  if (afterCommit.size === 0) queueMicrotask(() => fitDue(afterCommit));
  add(afterCommit, el, mode, rules);
}

/** Fitted in the next frame with every box asked before it. `mode` may be worked out then (it reads the box). */
export function fitNextFrame(el: HTMLTextAreaElement, mode: ModeOf, rules: FitRules = COMPOSER): void {
  add(nextFrame, el, mode, rules);
  if (frame) return;
  frame = requestAnimationFrame(() => { frame = 0; fitDue(nextFrame); });
}

/** Takes back a box's ask for the next frame (its observer went); the frame is not asked for when
 *  no box is left in it. A fit asked by a commit stays: StrictMode's cleanup runs on a box that stays. */
export function dropFitNextFrame(el: HTMLTextAreaElement): void {
  nextFrame.delete(el);
  if (nextFrame.size > 0 || !frame) return;
  cancelAnimationFrame(frame);
  frame = 0;
}

/** A fit asked for this box has not run yet: its height is not the one for its width and text. */
export function fitAsked(el: HTMLTextAreaElement): boolean {
  return afterCommit.has(el) || nextFrame.has(el);
}

/**
 * `measure` runs after the boxes asked in this commit are fitted, with every other one asked here
 * (all their reads, then the writes they return). An element that holds a box (a panel's composer,
 * whose height pads the transcript) is read with the box's new height in the same frame. Nothing
 * waits when no box was asked, nor, given `within`, when none of them is inside it (a question's
 * answer box in another panel moves nothing here).
 */
export function afterCommitFits(measure: () => (() => void) | void, within?: Node): void {
  if (afterCommit.size === 0) return;
  if (within) {
    let inside = false;
    for (const box of afterCommit.keys()) if (within.contains(box)) { inside = true; break; }
    if (!inside) return;
  }
  afterFits.push(measure);
}

function modeOf(asks: Asks): FitMode {
  // Every mode is worked out, each once: one may record what it decided.
  const modes = asks.modes.map((m) => (typeof m === 'function' ? m() : m));
  return modes.includes('fit') ? 'fit' : 'grow';
}

/** Every box asked, in phases: modes (their reads), autos (writes), sizes (reads), heights (writes). */
export function fitDue(due: Queue = afterCommit): void {
  const jobs = [...due].filter(([el]) => el.isConnected);
  due.clear();
  const then = due === afterCommit ? afterFits : [];
  if (due === afterCommit) afterFits = [];
  const modes = jobs.map(([, a]) => modeOf(a));
  // One set to auto that stood taller than that gives its room to the chat beside it for the read. A box not fitted yet has no height to lose.
  const shrinks = jobs.filter(([el], i) => modes[i] === 'fit' && el.style.height && el.style.height !== 'auto').map(([el]) => el);
  tryingSizes(shrinks, () => {
    jobs.forEach(([el], i) => { if (modes[i] === 'fit') el.style.height = 'auto'; });
    const sizes = jobs.map(([el, a]) => ({ scroll: el.scrollHeight, client: el.clientHeight, max: a.rules.max(el) }));
    jobs.forEach(([el, a], i) => {
      const s = sizes[i]!;
      if (modes[i] === 'grow' && s.scroll <= s.client) return;
      if (a.rules.overflow) setHeight(el, s.scroll, s.max);
      else el.style.height = Math.min(s.scroll, s.max) + 'px';
    });
  });
  const writes = then.map((measure) => measure());
  for (const write of writes) write?.();
}
