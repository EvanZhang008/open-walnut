/**
 * The rows a scroll anchor holds by (useScrollAnchor.ts): which row it picks, how it reads one again, and
 * how it follows a row drawn again under the same key. Kept apart from the hook so that each file stays a
 * readable size.
 */
import { ANCHOR_SLOP_PX, heldPartIndex, holdsRows, type AnchorMark } from './scroll-anchor';
import { coveredTop } from '@/utils/open-at-newest';
import { fieldOf, hasBox, pinOf, readField, type FieldHold } from './scroll-anchor-field';
import { lineTopOf, topLineIn } from '@/components/sessions/line-anchor';

export interface Anchor extends AnchorMark {
  el: Element;
  /** The row the person reads (`reading`): held with room at the top when no scroll can hold it. */
  read?: boolean;
  /** The rows right before and after it when it was picked (see `stillInOrder`). */
  prev: Element | null;
  next: Element | null;
  /** Where those two stood then (a row with a box): in a box with `reading`, one holds the place should the row leave (heldPlace). */
  prevTop?: number;
  nextTop?: number;
  /** A neighbour holding the place of a row that left it: kept until the person moves or scrolls. */
  stand?: boolean;
  /** Its height as it was read (readAnchor): a copy that shrank while cut by the top edge holds its bottom (shrunkCopyTop). */
  height?: number;
  /** Cut by the top edge, with its parts known: what of the part he looks at holds, the first still drawn (lookedPart, partSeen), and whether that part was in the row's last part (cutReadTop). */
  holds?: PartHold[];
  foot?: boolean;
  /** Held by that part wherever the row's top is (PartLook). */
  asked?: boolean;
  /** The field in it his caret is in: that field's own place on the screen is what holds (scroll-anchor-field.ts fieldMoved). */
  field?: FieldHold;
  /** No row was in view: a line of `lines` that was (pickLine), held as the top of the view is. */
  line?: boolean;
  /** The box sat at the end of its range when it was picked, at `at` (enginePull). */
  atEnd?: boolean;
  at?: number;
  /** The rows that stood above it when it was picked, in their order (rowsAbove), in a box that may let new rows in at its top (`topFree`). */
  above?: readonly RowId[];
}

/** What a row is known by across draws: its key (RowKey), else the element itself. */
export type RowId = string | Element;

/**
 * The rows of a box, asked of the page once per look of its keeper (`fn`: it moves the scroll and adds no row): one look read
 * them up to three times, and a press on a list of 60 long cards holds four looks (2026-12-25: 200 ms of a slowed press).
 */
let lookedAt: Map<Element, { rows: string; list: Element[] }> | null = null;
export function inOneLook<T>(fn: () => T): T {
  const outer = lookedAt;
  lookedAt ??= new Map();
  try { return fn(); } finally { lookedAt = outer; }
}
function rowsIn(box: Element, rows: string): Element[] {
  const had = lookedAt?.get(box);
  if (had && had.rows === rows) return had.list;
  const list = Array.from(box.querySelectorAll(rows));
  lookedAt?.set(box, { rows, list });
  return list;
}

/** The rows of `box` drawn before `el`, in their order, each by what it is known by. */
export function rowsAbove(box: HTMLElement, rows: string, el: Element, key?: (row: Element) => string | null, line = false): RowId[] {
  const out: RowId[] = [];
  for (const r of rowsIn(box, rows)) {
    // A held line (pickLine) is no row: the rows above it end at the first that stands after it.
    if (r === el || (line && r.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_PRECEDING)) break;
    out.push(key?.(r) ?? r);
  }
  return out;
}

/**
 * Whether WHICH rows stand above a held row changed, or their order: a row is above it now that was
 * not (a card entered, or came from below it), or the rows that stayed stand in another order (a
 * card placed again). Rows that only changed size, and a row that only left, change nothing here:
 * those are held as ever. Pure.
 */
export function aboveChanged(was: readonly RowId[], now: readonly RowId[]): boolean {
  // Unchanged exactly when `now` is `was` with some rows taken out. Read row by row, never as a set:
  // two rows may share one key (a card and its Watching copy), and one of them leaving is a row
  // that only left.
  let i = 0;
  for (const r of now) {
    while (i < was.length && was[i] !== r) i++;
    if (i === was.length) return true;
    i++;
  }
  return false;
}

/** A row still drawn: in the document, with a box. */
export const drawn = (el: Element | null): el is Element => !!el && el.isConnected && hasBox(el);

/**
 * The index of the first row in `list` (document order) whose box reaches below the top edge, or -1.
 * The search starts at `from`, the row held before: a scroll or a commit moves the view by a few
 * rows, so a long list reads the boxes of a handful of rows instead of every row above the view.
 * Shared with the Threads view search's place (components/org/threads-search-place.ts).
 */
export function firstReaching(list: Element[], edge: number, from: number): number {
  const reaches = (el: Element) => hasBox(el) && el.getBoundingClientRect().bottom - edge > 0;
  let i = Math.max(0, Math.min(from, list.length - 1));
  while (i < list.length && !reaches(list[i])) i++;
  if (i >= list.length) return -1;
  for (let j = i - 1; j >= 0; j--) {
    if (!hasBox(list[j])) continue;
    if (!reaches(list[j])) break;
    i = j;
  }
  return i;
}

/**
 * `i`, or when its row is cut by the top edge (or sits under a header drawn over it, coveredTop), the
 * next row outside it whose top is in view.
 */
export function firstWhole(box: HTMLElement, list: Element[], i: number, edge: number, height: number): number {
  const row = list[i]!;
  const cover = coveredTop(box);
  edge += cover;
  height -= cover;
  if (row.getBoundingClientRect().top - edge >= -0.5) return i;
  for (let j = i + 1; j < list.length; j++) {
    const next = list[j]!;
    if (row.contains(next) || !hasBox(next)) continue;
    const top = next.getBoundingClientRect().top - edge;
    return top >= 0 && top < height ? j : i;
  }
  return i;
}

/**
 * The first row (in document order) that is at least partly in view, then the first row inside it
 * that is too, down to the innermost. A row cut by the top edge therefore holds its OWN line rather
 * than the row below it: what opens inside it (a smart row's accounts, below its line) opens in view
 * and nothing scrolls, where anchoring on the next row down would scroll the opened rows out of view.
 */
export function pickAnchor(box: HTMLElement, rows: string, hint: Element | null, reading: Element | null, still = false, look?: PartLook): Anchor | null {
  const read = reading ? readAnchor(box, rows, reading, look) : null;
  if (read) return read;
  if (box.scrollTop <= 0 && !still) return null;
  const edge = box.getBoundingClientRect().top;
  const height = box.clientHeight;
  if (still && look?.middle) {
    const row = acrossMiddle(rowsIn(box, rows), edge + height / 2, hint);
    const held = row && readAnchor(box, rows, row, look);
    if (held) return { ...held, read: false };
  }
  let found: { el: Element; top: number; prev: Element | null; next: Element | null } | null = null;
  let scope: Element = box;
  for (;;) {
    const list = rowsIn(scope, rows);
    let i = firstReaching(list, edge, scope === box && hint ? Math.max(0, list.indexOf(hint)) : 0);
    if (i < 0) break;
    // `still`: a row cut by the top edge is no row he sees whole; the next one starting in view is held,
    // so a card landed above that is cut at the edge never moves the cards below it as it settles.
    if (still && scope === box) i = firstWhole(box, list, i, edge, height);
    const top = list[i].getBoundingClientRect().top - edge;
    if (top >= height) break;
    found = { el: list[i], top, prev: list[i - 1] ?? null, next: list[i + 1] ?? null };
    scope = list[i];
  }
  if (!found) return null;
  const topOf = (row: Element | null) => (row && hasBox(row) ? row.getBoundingClientRect().top - edge : undefined);
  return { el: found.el, top: found.top, scrollTop: box.scrollTop, prev: found.prev, next: found.next, prevTop: topOf(found.prev), nextTop: topOf(found.next) };
}

/** The innermost row of `list` across `y` on the screen, looked for from `hint`, the row held before; null in a gap or past the rows. */
function acrossMiddle(list: Element[], y: number, hint: Element | null): Element | null {
  const i = firstReaching(list, y, hint ? Math.max(0, list.indexOf(hint)) : 0);
  if (i < 0 || list[i]!.getBoundingClientRect().top > y) return null;
  let row = list[i]!;
  for (let j = i + 1; j < list.length && row.contains(list[j]!); j++) {
    const r = list[j]!.getBoundingClientRect();
    if (r.height > 0 && r.top <= y && r.bottom > y) row = list[j]!;
  }
  return row;
}

/**
 * The first of `lines` whose top is in view, for a view that shows no row (pickAnchor found none): a
 * Threads list scrolled past its last card shows its folded groups' heads alone, and a card landing
 * above the view pushed them all down by its height (2026-12-24, 403 px). Not at the very top: what
 * lands there is above no one.
 */
export function pickLine(box: HTMLElement, lines: string): Anchor | null {
  if (box.scrollTop <= 0) return null;
  const edge = box.getBoundingClientRect().top;
  const list = Array.from(box.querySelectorAll(lines)).filter(hasBox);
  const topOf = (el: Element | undefined) => (el ? el.getBoundingClientRect().top - edge : undefined);
  const i = list.findIndex((el) => topOf(el)! >= 0);
  if (i < 0 || topOf(list[i])! >= box.clientHeight) return null;
  return { el: list[i]!, line: true, top: topOf(list[i])!, scrollTop: box.scrollTop, prev: list[i - 1] ?? null, next: list[i + 1] ?? null, prevTop: topOf(list[i - 1]), nextTop: topOf(list[i + 1]) };
}

/**
 * The row being read, held where it is while any of it is in view (null otherwise: the usual pick).
 * A container (the box, a list of rows) is no row: the usual pick, with the person still at the box.
 */
export function readAnchor(box: HTMLElement, rows: string, el: Element, look?: PartLook): Anchor | null {
  if (!box.contains(el) || !hasBox(el) || holdsRows(box, rows, el)) return null;
  const edge = box.getBoundingClientRect().top;
  const r = el.getBoundingClientRect();
  if (r.bottom <= edge || r.top - edge >= box.clientHeight) return null;
  const list = rowsIn(box, rows);
  const i = list.indexOf(el);
  const prev = i > 0 ? list[i - 1] : null;
  const next = i >= 0 ? list[i + 1] ?? null : null;
  const topOf = (row: Element | null) => (row && hasBox(row) ? row.getBoundingClientRect().top - edge : undefined);
  const seen = look && (look.asked || look.middle || r.top - edge < -ANCHOR_SLOP_PX) ? lookedPart(el, look, edge, box.clientHeight) : null;
  const field = look?.field && el.contains(look.field) ? readField(box, el, look.field) : null;
  return { el, read: true, top: r.top - edge, height: r.height, scrollTop: box.scrollTop, prev, next, prevTop: topOf(prev), nextTop: topOf(next), ...(field ? { field } : {}), ...(seen ? { holds: seen.holds, foot: seen.foot, asked: look!.asked } : {}) };
}

/**
 * The parts of a row (`parts`, a selector inside it) and the parts his last press was in, as he pressed
 * (`pressed`, the innermost first: pressedParts): lookedPart. Kept as elements, so a part drawn again
 * where he pressed (his field turned into his words) leaves the part around it his.
 */
export interface PartLook {
  parts: string;
  pressed: readonly Element[];
  /** That part is to hold though the row's top is in view (scroll-jump.ts holdInBox): what stands above it in the row changes next. */
  asked?: boolean;
  /** The field his caret is in (scroll-anchor-field.ts caretHold). */
  field?: Element | null;
  /** The part he looks at holds wherever the row's top is, and with no row of his the row across the middle of the view is his:
   *  content drawn into a card above the line being read and under the card's head would move that line otherwise. */
  middle?: boolean;
}

/** The parts (`parts`) `target` is in, the innermost first: what his press was on (PartLook). */
export function pressedParts(target: Element | null, parts: string): Element[] {
  const out: Element[] = [];
  for (let at = target?.closest(parts) ?? null; at; at = at.parentElement?.closest(parts) ?? null) out.push(at);
  return out;
}

/**
 * On a key that opens words over itself ("46 more lines" at the end of an opening): its own line is none that holds, its part does.
 * Held, the key stayed at the top edge and the words he asked for opened out of sight above it (2026-12-28, 390 px: 272 px).
 * So is the word of what he did with an answer ("Acknowledged"): his Undo takes it away, and the same word on the card's top line
 * was taken for it, which scrolled the list there.
 */
export const OPENS_ABOVE = 'data-opens-above';
const holdsNot = (line: Node): boolean => !!line.parentElement?.closest(`[${OPENS_ABOVE}]`);

/** One thing of the part he looks at that holds (partSeen): a part, or a line in it (a character of a text node, or a picture), and its top in the row as read. */
export interface PartHold { node: Node; offset: number; top: number; /** His field, his words in it as it was read. */ typed?: boolean; /** A part's own name (PART_NAME) and its height as it was read: openedAgain. */ name?: string; tall?: number }

/** What names a part of a row for as long as it is one: a folded Request and the same one open are two elements with one name. */
const PART_NAME = 'data-request';

/**
 * The part of `row` that stands now where `h`, drawn anew, stood: the only one of its name, as tall or taller. The line he pressed is
 * another element once open, and held by what stood at the middle under it, it went up by all that opened (2026-12-30: 205 px).
 * One that got shorter folded away: what he reads under it holds then.
 */
function openedAgain(h: PartHold, row: Element): Element | null {
  if (!h.name || h.tall === undefined) return null;
  const same = Array.from(row.querySelectorAll(`[${PART_NAME}]`)).filter((p) => p.getAttribute(PART_NAME) === h.name && hasBox(p)), now = same[0];
  return now && same.length === 1 && now.getBoundingClientRect().height >= h.tall ? now : null;
}

/**
 * The part of `row` he looks at, the row cut by the top edge `edge` of a box `view` tall (heldPartIndex):
 * the part his last press was in while any of it is in view, else the part at the middle of what is in
 * view of the row, or nearest it (null when the row has none), and whether that part, or that middle, is
 * in the row's last part drawn in its flow (`foot`, footOf: a card's answer row, drawn at its bottom edge).
 * `holds`, the first still drawn holding (partSeen): the line of the part at the top edge when the edge
 * cuts the part too (the words he reads there: what grows in the part above the view moves nothing in
 * view; review of rsfix2, medium 1), then the part, then each part around it in the row (his field drawn
 * anew where he pressed leaves the box around it: minor 1).
 */
export function lookedPart(row: Element, look: PartLook, edge: number, view: number): { part: Element | null; foot: boolean; holds: PartHold[] } {
  const list = Array.from(row.querySelectorAll(look.parts)).filter(hasBox);
  const r = row.getBoundingClientRect();
  const at = list.map((p) => {
    const b = p.getBoundingClientRect();
    return { top: b.top - edge, bottom: b.bottom - edge, pressed: look.pressed.includes(p) };
  });
  const drop = (k: number) => { list.splice(k, 1); at.splice(k, 1); };
  const looked = () => heldPartIndex(at, r.top - edge, r.bottom - edge, view);
  const add = (k: number): void => {
    const p = list[k]!, line = at[k]!.top < -ANCHOR_SLOP_PX ? topLineIn(p, edge, edge + view) : null;
    if (line && !holdsNot(line.node)) holds.push({ node: line.node, offset: line.offset, top: line.top - r.top });
    for (const o of pressedParts(p, look.parts)) {
      if (o === row || !row.contains(o)) continue;
      const b = o.getBoundingClientRect(), name = o.getAttribute(PART_NAME);
      holds.push({ node: o, offset: 0, top: b.top - r.top, typed: !!fieldOf(o, look.parts)?.value, ...(name ? { name, tall: b.height } : {}) });
    }
  };
  const holds: PartHold[] = [];
  let i = looked();
  // A part pinned at the box's bottom stands where the box puts it, not where the row does: held, it scrolled the
  // card he typed in by what came in above it (2026-12-23: 54 px at 800, his Follow up). Another holds.
  while (i >= 0 && r.bottom > edge + view && pinnedBelow(list[i]!, row)) { drop(i); i = looked(); }
  const part = i >= 0 ? list[i]! : null;
  // While he does nothing, the line at the middle of the view comes first: what grows in the part over that line moves it by
  // nothing, and it is found again by its words when the part is drawn anew (drawnAgain).
  // Never a line under the row's last message, its keys and its "+ Task": what is said next comes in over those, and one of them held took all
  // he reads up by the height of it (152 px at 1568 as the answer to his pick came). With that message out of view over the edge, they hold.
  const told = look.middle ? list.filter((p) => !fieldOf(p, look.parts)) : [];
  const ends = Math.max(...told.filter((p) => !told.some((o) => o !== p && p.contains(o))).map((p) => p.getBoundingClientRect().bottom)), last = ends > edge ? ends : Infinity;
  const addMiddle = (k: number, end = edge + view): void => {
    // None there from the middle down (it is under a message's last words, or in the head over them): the row's next line or the last
    // one over the middle, the nearer. The part's own top moved the words he reads by what came in between (2026-12-30: 82, then 132 px).
    const mid = edge + view / 2, from = at[k]!.top < view / 2 && mid < end, own = from ? topLineIn(list[k]!, mid, Math.min(end, last)) : null;
    const next = from && !own ? topLineIn(row, mid, Math.min(end, last)) : null, before = from && !own ? linesOver(list[k]!, edge, Math.min(mid, last), r.top).find((x) => !holdsNot(x.node)) : undefined;
    const over = before && (!next || mid - (before.top + r.top) < next.top - mid), line = own ?? (over ? null : next);
    if (over) holds.push(before);
    if (line && !holdsNot(line.node)) holds.push({ node: line.node, offset: line.offset, top: line.top - r.top });
    add(k);
  };
  if (part) {
    // Where the middle is, whatever he pressed.
    const k = look.middle ? heldPartIndex(at.map((p) => ({ top: p.top, bottom: p.bottom })), r.top - edge, r.bottom - edge, view) : -1;
    // The pressed part comes first; with that line in it, or in a part inside it, the line does: what comes into it over the line
    // moves the line by nothing (a reply opened under an answer must not push the answer's words down).
    const inIt = k >= 0 && part.contains(list[k]!);
    if (inIt) addMiddle(k); else add(i);
    // The pressed part leaves when something newer folds over it: what stands at the middle holds then, not the card's top, which
    // would take the words being read up by the height of what left.
    if (k >= 0 && !inIt && !fieldOf(part, look.parts)) addMiddle(k);
  }
  // A field holds while it has typed words in it. Sent, or with none in it, the part being read holds, and the sent message
  // and its answer grow below that, so they do not push the words above the field up.
  if (part && fieldOf(part, look.parts)) {
    const typed = holds.splice(0);
    for (let k = list.length - 1; k >= 0; k--) if (fieldOf(list[k]!, look.parts) || !(at[k]!.bottom > 0 && at[k]!.top < view)) drop(k);
    const words = looked();
    // The line at the middle first: what grows in that very part over it moves it by nothing.
    const over = part.getBoundingClientRect().top;
    if (words >= 0) { if (look.middle) addMiddle(words, over); else add(words); }
    // With his field over that line, the nearest line over the field: sent, the field gives up its lines, and all under it goes up by
    // them (2026-12-30: nine lines in a decision's own answer took every card up 81 px, 69 at 390, as he sent them).
    if (look.middle && over <= edge + view / 2 && fieldOf(part, look.parts)!.value) holds.unshift(...linesOver(row, edge, over, r.top));
    // That part may be drawn anew (the answer being written, once it is stored): the others in view hold then, the ones
    // above it first, never the empty field, which the whole answer pushes down.
    for (let k = words - 1; k >= 0; k--) add(k);
    for (let k = words + 1; k < list.length; k++) add(k);
    // None of them in view, or all drawn anew: the row's own words over the field hold, the nearest first: in a narrow
    // card with its messages folded, a summary cut by the top edge that gets a line longer would push all below it down.
    holds.push(...linesOver(row, edge, Math.min(over, edge + view), r.top, look.parts));
    // The field itself alone comes before the words, never the parts around it: sent, it is gone, and the top of the message it stood
    // in held then, so what a send brings into that message would move the line being read by its height.
    // Nor what stands in it under the typed words, its mic: that goes up by the lines the field gives up.
    const own = typed.filter((h) => h.typed && fieldOf(part, look.parts)!.value);
    holds.unshift(...own);
    holds.push(...typed.filter((h) => !own.includes(h)));
  }
  const foot = footOf(row);
  if (!foot) return { part, foot: false, holds };
  if (part) return { part, foot: foot.contains(part), holds };
  const mid = (Math.max(edge, r.top) + Math.min(edge + view, r.bottom)) / 2;
  const f = foot.getBoundingClientRect();
  return { part, foot: f.top <= mid && mid < f.bottom, holds };
}

/**
 * The lines of `row` in view between `edge` and `end` (on screen), the lowest first; with `parts`, only its own, in none of them: a
 * card's id, its description, its Load earlier. Not what is pinned or laid over it, which stands where the box puts it.
 */
function linesOver(row: Element, edge: number, end: number, top: number, parts?: string): PartHold[] {
  const out: PartHold[] = [];
  const walker = document.createTreeWalker(row, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
    acceptNode(n) {
      if (n.nodeType === Node.TEXT_NODE) return (n as Text).data.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
      const b = (n as Element).getBoundingClientRect();
      if ((parts && (n as Element).matches(parts)) || (b.height > 0 && (b.bottom <= edge || b.top >= end))) return NodeFilter.FILTER_REJECT;
      return ['sticky', 'fixed', 'absolute'].includes(getComputedStyle(n as Element).position) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_SKIP;
    },
  });
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const at = lineTopOf(n, 0);
    if (at !== null && at >= edge && at < end) out.unshift({ node: n, offset: 0, top: at - top });
  }
  return out;
}

/**
 * Whether `part` of `row` is pinned at the bottom of the box's view, or in what is (a Threads card's field,
 * in sight under a card longer than the list). Asked while the row ends below the view: with its end in
 * view the part stands at its own place, a part as any other.
 */
const pinnedBelow = (part: Element, row: Element): boolean => pinOf(part, row) !== null;

/** The last part of `row` drawn in its flow, looked for inside a part that is all of it (a card drawn as one ask card); null when it has none or one only. */
function footOf(row: Element): Element | null {
  let at = row;
  for (let depth = 0; depth < 4; depth++) {
    const flow = Array.from(at.children).filter((c) => hasBox(c) && !/^(absolute|fixed)$/.test(getComputedStyle(c).position));
    if (flow.length !== 1) return flow.length ? flow[flow.length - 1]! : null;
    at = flow[0]!;
  }
  return null;
}

/**
 * What stands in `row` now for `gone`, a line or a part of it drawn anew: the one with the very same words. None for a word or two,
 * or when two say it: either could be the wrong place. Without it the card would hold its top, and what opens over the line being
 * read in the same drawing would push that line down by all of its height.
 */
export function drawnAgain(gone: Node, row: Element): Node | null {
  const words = gone.textContent ?? '';
  if (words.trim().length < 12) return null;
  let found: Node | null = null;
  const text = gone.nodeType === Node.TEXT_NODE, of = row.ownerDocument.createTreeWalker(row, text ? NodeFilter.SHOW_TEXT : NodeFilter.SHOW_ELEMENT);
  for (let n = of.nextNode(); n; n = of.nextNode()) {
    if (n.nodeName !== gone.nodeName || (!text && (n as Element).className !== (gone as Element).className) || n.textContent !== words) continue;
    if (found && !found.contains(n)) return null;
    found ??= n;
  }
  return found;
}

/**
 * What `held` saw of itself (lookedPart) as cutReadTop reads it: how far the first of its holdings still drawn in it moved in it since it was read (undefined once none is), and whether its part was in its foot. Undefined when its parts are not known.
 * `edge` and `view` (the box's top edge and height): read before the scroll is put back, so the row may
 * stand where the change left it. While it ends below the view, a holding pinned at the box's bottom (or
 * a line in one) stands where the box puts it, not where the row does (lookedPart's rule, at the keep
 * too), and is not read: a card 855 px tall landed above the card he typed in, cut by the top edge, its
 * end went below the view, the field he had pressed in was pinned 157 px up in its card, that was read
 * as the field's own move, and the card was held 157 px lower for good (2026-12-23, typing mid list).
 */
export function partSeen(held: Pick<Anchor, 'el' | 'holds' | 'foot'>, edge = -Infinity, view = Infinity): { moved: number | undefined; foot: boolean } | undefined {
  if (held.foot === undefined) return undefined;
  const row = held.el.getBoundingClientRect();
  const below = row.bottom > edge + view;
  for (const h of held.holds ?? []) {
    const node = h.node.isConnected ? h.node : h.typed ? null : openedAgain(h, held.el) ?? drawnAgain(h.node, held.el);
    if (!node || !held.el.contains(node) || (node.nodeType === 1 && !drawn(node as Element))) continue;
    if (h.typed && !(node as Element).querySelector('textarea')?.value) continue;
    const el = node.nodeType === 1 ? (node as Element) : node.parentElement;
    if (below && el && pinnedBelow(el, held.el)) continue;
    const at = lineTopOf(node, h.offset);
    if (at !== null) return { moved: at - row.top - h.top, foot: held.foot };
  }
  return { moved: undefined, foot: held.foot };
}

/**
 * Whether the held row still sits between the rows it sat between. A row that moved in the list (a
 * drop, a re-sort) is no longer where the person reads: holding it would scroll the whole list after
 * it, so it is let go and a row is picked afresh with no correction, as the browser's own anchoring
 * lets go of a node that moves. Rows added or removed around it keep the order of those that stay.
 */
export function stillInOrder(held: Anchor): boolean {
  if (held.prev?.isConnected && !(held.el.compareDocumentPosition(held.prev) & Node.DOCUMENT_POSITION_PRECEDING)) return false;
  if (held.next?.isConnected && !(held.el.compareDocumentPosition(held.next) & Node.DOCUMENT_POSITION_FOLLOWING)) return false;
  return true;
}

/**
 * Room kept at one edge of a box for the row being read, as padding on that edge. The box's own
 * padding there is read once, as the room is first made: a stylesheet change while the room is kept
 * (a breakpoint) is not seen until the room goes (restoring the inline value is always right).
 * Shared with a Threads list's own room under a card that left (components/org/leave-motion.ts).
 */
export function edgeRoom(side: 'paddingTop' | 'paddingBottom') {
  let was: { inline: string; px: number } | null = null;
  const r = {
    px: 0,
    set(box: HTMLElement, px: number) {
      if (px === r.px) return;
      if (!was) was = { inline: box.style[side], px: parseFloat(getComputedStyle(box)[side]) || 0 };
      box.style[side] = px > 0 ? `${was.px + px}px` : was.inline;
      if (px === 0) was = null;
      r.px = px;
    },
  };
  return r;
}

/**
 * A held row drawn again in another form in its own place (a Threads card its × folded to one line,
 * that line's Show opening it again: a new element under the same key) is the same row: the anchor
 * follows it there, so only what is below it moves (2026-11-27: folding the first card left 728px of
 * room at the list's top, its next card held in its old place). The key says what stays the same (a
 * Threads card: its thread and its group), and the rows on both sides must be those it stood between:
 * a card drawn again in another group is a row that left, held by its neighbour.
 */
export type RowKey = (row: Element) => string | null;

export function followRedrawn(held: Pick<Anchor, 'el' | 'prev' | 'next'>, box: HTMLElement, rows: string, key: RowKey | undefined): void {
  if (!key || held.el.isConnected) return;
  const k = key(held.el);
  if (!k) return;
  const list = rowsIn(box, rows);
  // The same neighbour on each side; none then means none now (the first row stays the first). Only a
  // neighbour itself drawn again (gone from the page) is not asked. Every row under the key is tried: a
  // watched thread's copy (Watching, above the groups) carries the same key and is not it.
  const side = (was: Element | null, now: Element | null) => (was ? !was.isConnected || was === now : now === null);
  const i = list.findIndex((r, j) => key(r) === k && drawn(r) && side(held.prev, list[j - 1] ?? null) && side(held.next, list[j + 1] ?? null));
  if (i >= 0) held.el = list[i];
}
