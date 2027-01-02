/**
 * The rows of the boxed card above a chat that a plain one has not (2026-12-06, measured on a copy of
 * the user's data at 1440 x 900: with the line that opens the card whole and a row of task chips, its
 * boxes kept a 24 px window and the newest box showed 0 px). The top of a chat keeps its share of the
 * panel's body (SessionActionStrip useTopRoom) for a plain boxed card: the bar, the head's state line
 * and one line of its title, the boxes, the answer row. Every other row grows the share of the level
 * the card stands at with them inside it (a third, or a half where it spills) by its own height
 * (--session-top-extra, top-thread.css), so it never takes the newest box's window, and the chat
 * gives up that height and nothing more; unless that level without the growth shows more of that
 * box: then that, as before (newestBoxShown). The top never takes more than half of what he sees for
 * them, the most any level takes (SessionActionStrip HALF); a card that needs more drops these rows
 * before any of its words (data-plain, top-thread.css). Paging between cards of different rows moves
 * the card's bottom edge and the chat under it by those rows: accepted, it follows his own click
 * (2026-12-06). The rows are measured, never listed: one the card
 * draws tomorrow counts the day it is drawn. Off a boxed card (its words give way down to their own
 * floor of lines) nothing changes. Guard: tests/web/top-card-rows-guard.test.ts; the class in a
 * browser: tests/e2e/browser/thread-compact-fit.spec.ts.
 */

import { TOP_WORD_BLOCKS_SELECTOR } from './top-word-blocks';

/** The rows every boxed card above a chat has: what its share of the body is made for (its answer row: the plain one, or a card's that waits on him). */
export const PLAIN_ROWS = ['.org-thread-head', '.org-thread-boxes-ground', '.org-thread-actions', '.org-thread-ask'] as const;

/** The rows in the flow under `el`: a row drawn as its children (display: contents) counts them, one out of the flow counts nothing. */
function flowRows(el: Element): HTMLElement[] {
  const out: HTMLElement[] = [];
  for (const c of el.children) {
    if (!(c instanceof HTMLElement)) continue;
    const cs = getComputedStyle(c);
    if (cs.display === 'contents') out.push(...flowRows(c));
    else if (cs.display !== 'none' && cs.position !== 'absolute' && cs.position !== 'fixed') out.push(c);
  }
  return out;
}

/**
 * A row's height in its column: its box, its margins and the column's gap before it. A row that gives
 * way itself (words that scroll inside it, an ask card down to its floor) counts its floor, never
 * the height it has now: counted whole, the room it adds would let it grow into that room.
 */
function rowHeight(row: HTMLElement, gap: number): number {
  const h = row.getBoundingClientRect().height;
  if (h <= 0) return 0;
  const cs = getComputedStyle(row);
  const floor = /px$/.test(cs.minHeight) && (parseFloat(cs.flexShrink) || 0) > 0 ? parseFloat(cs.minHeight) : h;
  return Math.min(h, floor) + (parseFloat(cs.marginTop) || 0) + (parseFloat(cs.marginBottom) || 0) + gap;
}

/**
 * What a card with the least rows still has beside PLAIN_ROWS and its words: their folds, its field, an ask's card, what went wrong, and
 * the words he wrote for another question (thread-box-reply.tsx WordsAtEnd): only the fit takes those out, where the bar then has a key to them
 * (actions/top-give-way.ts withUnsent). Dropped here, they stood nowhere on the page, and what he typed on was lost (2026-12-31).
 */
const KEPT_ROWS = ['.org-thread-follow', '.org-thread-words-left', '.org-thread-held-ask', '.ask-card', '.org-thread-toggle', '.org-thread-error'] as const;
/** A row that is, or holds, a block of the card's words (top-word-blocks.ts): never optional, whatever it is called. */
const holdsWords = (row: HTMLElement) => row.matches(TOP_WORD_BLOCKS_SELECTOR) || row.querySelector(TOP_WORD_BLOCKS_SELECTOR) !== null;

/** Marks the shown card's other rows (data-optional): they go before any of its words do (data-plain, top-thread.css). Read while every row is drawn. */
export function markOptional(top: HTMLElement): void {
  const card = top.querySelector<HTMLElement>('.top-thread:not(.is-hidden) .top-thread-list > .org-thread');
  if (!card) return;
  const mark = (rows: HTMLElement[], kept: readonly string[]) => { for (const row of rows) row.toggleAttribute('data-optional', !kept.some((s) => row.matches(s)) && !holdsWords(row)); };
  mark(flowRows(card), [...PLAIN_ROWS, ...KEPT_ROWS]);
  const ground = card.querySelector<HTMLElement>(':scope > .org-thread-boxes-ground');
  if (ground) mark(flowRows(ground), ['.org-thread-boxes']);
}

const gapOf = (el: Element) => parseFloat(getComputedStyle(el).rowGap) || 0;

/**
 * The height of the shown boxed card's optional rows inside `top` (the top of a chat): its rows past
 * the plain ones, the rows in its boxes' block other than the boxes (the line that opens the card
 * whole), and its head past one line of its title (a title that wraps, a latest line). 0 with no
 * boxed card shown.
 */
export function optionalRowsHeight(top: HTMLElement): number {
  const card = top.querySelector<HTMLElement>('.top-thread:not(.is-hidden) .top-thread-list > .org-thread.is-boxed');
  const ground = card?.querySelector<HTMLElement>(':scope > .org-thread-boxes-ground');
  if (!card || !ground) return 0;
  let extra = 0;
  const cardGap = gapOf(card);
  for (const row of flowRows(card)) if (!PLAIN_ROWS.some((s) => row.matches(s))) extra += rowHeight(row, cardGap);
  const groundGap = gapOf(ground);
  for (const row of flowRows(ground)) if (!row.matches('.org-thread-boxes')) extra += rowHeight(row, groundGap);
  const head = card.querySelector<HTMLElement>(':scope > .org-thread-head');
  const title = head?.querySelector<HTMLElement>('.org-thread-title');
  // A tight room draws no name, only what is new of the card in its place (top-thread-light.css).
  if (head && title?.getClientRects().length) {
    const cs = getComputedStyle(title);
    const line = parseFloat(cs.lineHeight) || (parseFloat(cs.fontSize) || 13) * 1.45;
    const pad = parseFloat(getComputedStyle(head).paddingBottom) || 0;
    // Past a pixel or two of rounding: a title on one line is the plain head.
    const over = head.getBoundingClientRect().bottom - pad - (title.getBoundingClientRect().top + line);
    if (over > 2) extra += over;
  }
  return Math.ceil(extra);
}

/** The shown boxed card's boxes' block in the top of a chat. */
const BOXES_OF = '.top-thread:not(.is-hidden) .top-thread-list > .org-thread.is-boxed > .org-thread-boxes-ground';

/** How much of the shown boxed card's newest box its boxes' window shows, in px; null with no boxed card shown. */
export function newestBoxShown(top: HTMLElement): number | null {
  const ground = top.querySelector<HTMLElement>(BOXES_OF);
  const boxes = ground?.querySelectorAll<HTMLElement>(':scope > ol.org-thread-boxes:not(.is-earlier) > li');
  const box = boxes?.[boxes.length - 1];
  if (!ground || !box) return null;
  const g = ground.getBoundingClientRect();
  const b = box.getBoundingClientRect();
  return Math.max(0, Math.min(b.bottom, g.top + ground.clientHeight) - Math.max(b.top, g.top));
}

/** The words of the newest box in the boxes' block (its answer, or the words being written), and their line. A Request holds several
 *  (RequestCard.tsx, the lighter card): the first that waits for him, else its last. */
export function newestAnswer(ground: HTMLElement): { el: HTMLElement; line: number } | null {
  const boxes = ground.querySelectorAll<HTMLElement>(':scope > ol.org-thread-boxes:not(.is-earlier) > li');
  const all = [...(boxes[boxes.length - 1]?.querySelectorAll<HTMLElement>('[data-testid="org-thread-desc"], [data-testid="org-thread-live"]') ?? [])];
  const el = boxes[boxes.length - 1]?.matches('.is-request') ? all.find((words) => words.closest('[data-needs-him]')) ?? all.at(-1) : all[0];
  if (!el) return null;
  const text = el.querySelector<HTMLElement>('p, li') ?? el;
  const cs = getComputedStyle(text);
  return { el, line: parseFloat(cs.lineHeight) || (parseFloat(cs.fontSize) || 14) * 1.5 };
}

/**
 * The boxes' block of the shown boxed card keeps two lines of its newest answer (2026-12-06, review:
 * at 1440 x 700 and 800 x 600 the window held his question and not one line of the answer). Its words
 * are brought to the window's top when its question would take it (thread-card-boxes-sight.ts), the
 * rows above them (his question, the line that opens the card whole) scrolled out above. No answer in
 * the newest box: no floor of its own.
 * `lines`: more of them for an answer he opened.
 */
export function floorBoxes(top: HTMLElement, lines = 2): void {
  const ground = top.querySelector<HTMLElement>(BOXES_OF);
  if (!ground) return;
  const answer = newestAnswer(ground);
  ground.style.minHeight = answer ? `${Math.ceil(lines * answer.line)}px` : '';
}
