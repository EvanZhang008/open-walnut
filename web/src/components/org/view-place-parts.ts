/**
 * Where a Threads list comes back when it is drawn again (thread-cards-tree.tsx, for each way back: by the List / Time switch, the
 * Threads key, another task or page and back, a reload): what the reader saw inside the cards, before the card itself. What is done
 * with is folded as the list is drawn again, so its card is shorter: read far below its name and put back by that name alone, the
 * list would show another card. A switch inside Walnut keeps the reading position.
 */
import { pinOf } from '@/hooks/scroll-anchor-field';
import { drawn } from '@/hooks/scroll-anchor-rows';
import type { OrgThread } from '@/api/org-threads';
import { pickLabelOf } from '../../../../src/core/org/thread-repick';
import type { ThreadReply } from '../../../../src/core/org/thread-requests';
import type { PlacedPart, ViewPlace } from './thread-cards-tree-model';
import { questionNameOf } from './kept-question';
import { replyIdOf } from './request-each';
import { askName } from './request-pieces';
import { STAND_IN } from './thread-list-read';

/** How far under the view's top a line stands whose part began above it: clear of a pinned card name. */
const LINE_IN_PX = 48;
/** How many parts a place keeps: those nearest the middle. */
export const PARTS_MAX = 8;

/**
 * The parts of a view kept with its place: those that show between `edge` and `end`, nearest its middle first. One that holds others
 * (`holds`: a Request with its answers) comes after all of those: what is inside it may fold, and its own top says nothing of them. Pure.
 */
export function nearestParts<T extends { top: number; bottom: number; holds?: boolean }>(parts: readonly T[], edge: number, end: number): T[] {
  const mid = (edge + end) / 2;
  const off = (p: T): number => Math.max(0, p.top - mid, mid - p.bottom);
  return parts.filter((p) => p.bottom > edge + 1 && p.top < end - 1)
    .sort((a, b) => Number(!!a.holds) - Number(!!b.holds) || off(a) - off(b) || (a.bottom - a.top) - (b.bottom - b.top)).slice(0, PARTS_MAX);
}

/**
 * The part a view comes back at, and where: the first of `parts` drawn whole now, at the distance it had; with every one folded, the
 * first drawn as its line, brought into the upper part of the view (`height`) where the part's own top was above it. `find`: how a
 * part is drawn now (null: not at all). Pure.
 */
export function standingPart(parts: readonly PlacedPart[], find: (p: PlacedPart) => { top: number; line: boolean } | null, height: number): { top: number; offset: number } | null {
  let line: { top: number; offset: number } | null = null;
  for (const p of parts) {
    const now = find(p);
    if (now && !now.line) return { top: now.top, offset: p.offset };
    if (now) line ??= { top: now.top, offset: Math.min(Math.max(p.offset, LINE_IN_PX), Math.max(LINE_IN_PX, height * 0.4)) };
  }
  return line;
}

/** A row of the view, by what it is known by. */
export interface PlaceRow { el: HTMLElement; id: string; owner: string | undefined }

/** What a card draws of its thread: each Request or message, whole or as its one line, and each answer in a Request. */
const PARTS = '[data-testid="org-thread-entry"][data-entry], .org-request-response[data-reply]';
const partKey = (el: HTMLElement): string => (el.dataset.reply ? `reply:${el.dataset.reply}` : el.dataset.request || el.dataset.entry!);
/** The field with unsent words in a card, as a part of it. */
const FIELD = 'his-field';
const fieldIn = (row: Element): HTMLElement | undefined => [...row.querySelectorAll('textarea')].find((f) => f.value.trim() && drawn(f));
/**
 * Where that field stands on the screen by its card. One in the card's foot is where that foot stands at the card's end: the foot stays at
 * the view's bottom while the card goes on below, wherever the card is, so its screen position alone would bring the card back too low.
 * `goesOn`: the card goes on below.
 */
function fieldAt(field: Element, row: Element, end: number): { top: number; goesOn: boolean } {
  const { top } = field.getBoundingClientRect(), foot = pinOf(field, row);
  if (!foot) return { top, goesOn: false };
  const { bottom } = row.getBoundingClientRect();
  return { top: bottom - (foot.getBoundingClientRect().bottom - top), goesOn: bottom > end };
}
const named = (row: PlaceRow, key: string, offset: number): PlacedPart => ({ id: row.id, ...(row.owner ? { owner: row.owner } : {}), key, offset });

/**
 * What the reader sees inside the cards `rows`, by the box's top `edge` (`below`: the bottom of what covers it; `end`: the box's bottom).
 * With unsent words in the card being read (`by`) and their field in view, that field: nothing else is held before it. While that card
 * goes on below its foot, what shows in it, before any other card's.
 */
export function partsIn(rows: readonly PlaceRow[], by: NonNullable<ViewPlace['row']>, below: number, edge: number, end: number): PlacedPart[] {
  const mine = rows.find((r) => r.id === by.id && r.owner === by.owner), field = mine && fieldIn(mine.el), seenAt = field?.getBoundingClientRect();
  const writes = mine && field && seenAt && seenAt.bottom > below && seenAt.top < end ? mine : null, at = writes && fieldAt(field!, writes.el, end);
  if (writes && at && !at.goesOn) return [named(writes, FIELD, at.top - edge)];
  const parts = rows.filter(({ el }) => { const r = el.getBoundingClientRect(); return r.bottom > below && r.top < end; })
    .flatMap((row) => [...row.el.querySelectorAll<HTMLElement>(PARTS)].map((el) => { const { top, bottom } = el.getBoundingClientRect(); return { row, key: partKey(el), top, bottom, holds: !!el.querySelector(PARTS) }; }))
    .filter((p) => p.bottom > p.top);
  // Two of one name in a card: neither is known by it when the view comes back.
  const his = writes ? nearestParts(parts.filter((p) => p.row === writes), below, end) : [];
  const seen = his.length ? his : nearestParts(parts, below, end), alone = (p: (typeof seen)[number]) => parts.every((x) => x === p || x.row !== p.row || x.key !== p.key);
  return seen.filter(alone).map((p) => named(p.row, p.key, p.top - edge));
}

/** The line in `root` that holds `key` with others: Requests of one card, or conversations of the Time view. */
const lineOf = (root: Element, key: string): HTMLElement | undefined => [...root.querySelectorAll<HTMLElement>('[data-within]')].find((x) => x.dataset.within!.split('\n').includes(key) && drawn(x));

/**
 * The key of the line in `root`, the card of thread `t`, that holds the question he picked the option `label` says on, the inmost one there is
 * now; null: that question stands in no line. By the names the lines are known by, so no other line is ever opened for it.
 */
export function foldOver(root: Element, t: OrgThread, label: (said: string) => boolean): HTMLElement | null {
  const from = [...(t.opener ? [{ ...(t.opener as Holder), id: 'opener' }] : []), ...(t.messages as Holder[])];
  const held = from.flatMap((m) => (m.replies ?? []).flatMap((r) => { const said = r.kind === 'ask' ? pickLabelOf(r, t) : undefined; return said && label(said) ? [{ m, r }] : []; })).sort((a, b) => (a.r.acted?.at ?? '').localeCompare(b.r.acted?.at ?? '')).pop();
  if (!held) return null;
  const { m, r } = held, own = [...root.querySelectorAll<HTMLElement>('[data-testid="org-thread-entry"][data-folded]')].find((x) => drawn(x) && (x.dataset.entry === m.id || (!!m.req && x.dataset.n === `${m.req}`)));
  const line = (m.id ? lineOf(root, `reply:${replyIdOf({ ...m, id: m.id }, r)}`) : undefined) ?? lineOf(root, askName(questionNameOf(r))) ?? own ?? (m.id ? lineOf(root, m.id) : undefined);
  return !line ? null : line.matches(SHUT) ? line : line.querySelector<HTMLElement>(SHUT);
}
type Holder = { id?: string; req?: number; reqNode?: string; replies?: ThreadReply[] };
const SHUT = '[aria-expanded="false"]';

/** How a part seen before is drawn now: whole, or as its line (its own, its card's, or one it shares with others). */
function partNow(root: Element, rows: readonly PlaceRow[], p: PlacedPart): { el: HTMLElement; line: boolean; row?: HTMLElement } | null {
  const row = rows.find((r) => r.id === p.id && r.owner === p.owner)?.el;
  if (!row) { const el = lineOf(root, p.id); return el ? { el, line: true } : null; }
  if (p.key === FIELD) { const el = fieldIn(row); return el ? { el, line: false, row } : null; }
  // Two of one name (an answered decision, and the next one asked): neither is known to be the one that was read.
  const all = [...row.querySelectorAll<HTMLElement>(PARTS)], same = all.filter((x) => partKey(x) === p.key && drawn(x));
  if (same.length === 1) return { el: same[0]!, line: same[0]!.dataset.folded !== undefined };
  const el = lineOf(row, p.key) ?? (all.length || !drawn(row) ? undefined : row);
  return el ? { el, line: true } : null;
}

/**
 * The part of `parts` the view comes back at, in the list `root` as its `rows` are drawn now (standingPart); null when none of them is, and
 * while the card being read is still a title that waits (cards-soon.tsx): that title stands for it. A part of another card would come first
 * then: in a list whose order has changed that card stands elsewhere, and a press before the rest is drawn would leave the view there.
 */
export const standsNow = (parts: readonly PlacedPart[], root: Element, rows: readonly PlaceRow[], edge: number, height: number): ReturnType<typeof standingPart> =>
  parts[0] && rows.find((r) => r.id === parts[0]!.id && r.owner === parts[0]!.owner)?.el.matches(STAND_IN) ? null : standingPart(parts, (p) => { const now = partNow(root, rows, p); return now && { top: (now.row ? fieldAt(now.el, now.row, Infinity).top : now.el.getBoundingClientRect().top) - edge, line: now.line }; }, height);
