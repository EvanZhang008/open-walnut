/**
 * Where the reader is in each chat page, and the one way a pane goes back there
 * (until 2026-11-09, opening another panel from the main chat sent the chat to the
 * bottom; the reading place must survive that).
 *
 * A page (the main conversation, or one question) is drawn by whichever scroll
 * box shows it now: the panel's own timeline, a Tree Mode page beside it, the
 * sibling page, Conversation Mode's timeline for the main conversation. Moving a
 * page from one box to another (Main into the left page when a question opens,
 * back when it closes, a slide of the pages, a switch of view, a remount, a
 * reload) used to start the new box at the bottom, or at a raw scrollTop measured
 * in a box of another width. So the place is kept per PAGE, not per box, and by
 * content: the line the reader looks at (reader-place.ts: the one the reader anchor
 * holds once the page is open), the rows on screen with their height in the box, and
 * whether the reader was at the bottom. A box of the same width puts that line back at
 * the same height; any other, or one that draws the line no more, the first of those
 * rows it draws (the same share of the row when the box is another width and the text
 * rewraps). A row's top alone says where its line is only while every line of the row
 * wraps as it did: a chat's record brings its question map after its rows, which narrows
 * the text, and with the row held, the line read in it came back a line of text off.
 *
 * Kept in memory and in localStorage per session (the newest MAX_SESSIONS
 * sessions), so a reload and a restart of the Mac app, whose web view drops
 * sessionStorage, land there too. Only a reader scroll writes that one, which every
 * window shares. What a window showed as it was left (`keepAsLeft`) is its own:
 * it goes to the tab's sessionStorage, and that window alone goes back there first,
 * until the reader scrolls that page again. A page no box of the window shows any more is not
 * stored there (`pageShown`): it may be read on in another window meanwhile. The pure part is here; the hook that records and restores
 * is useReadingPlace (same folder).
 */

import { keptLineAt, linesToKeep, type KeptLine } from './reader-place';

/** The main conversation's page key (thread-tree's ROOT_THREAD_KEY). */
const ROOT = '';

export interface PlaceRow {
  id: string;
  /** The row's top relative to the box's top edge, px (negative: it starts above). */
  top: number;
  height: number;
}

export interface ReadingPlace {
  /** The rows on screen, top first (at most MAX_ROWS). */
  rows: PlaceRow[];
  /** The line he looks at, and the next few (none: a place of rows alone). */
  lines?: KeptLine[];
  /** The box's content width when it was read: another width rewraps the text. */
  width: number;
  /** Which box read it, and that box's top on screen then. Back in the SAME box,
   *  the rows keep their height on screen when the bar above the box changed
   *  (a path bar or sliver came or went, C4); another box keeps their height in it.
   *  `boxLeft`: with its width, what tells that same box after the page was loaded anew (`sameBox`). */
  box?: string;
  boxTop?: number;
  boxLeft?: number;
  /** The reader was at the end: the page goes back to its end, whatever came since. */
  atBottom: boolean;
  at: number;
}

const MAX_ROWS = 8;
/** As close to the end as "at the bottom" (the follow paths' own band is 80px). */
export const PLACE_BOTTOM_PX = 24;
const STORE_PREFIX = 'walnut:reading-place.v1:';
const MAX_PAGES_PER_SESSION = 40;
/** Sessions kept on this device, the oldest written dropped first. */
const MAX_SESSIONS = 30;
const INDEX_KEY = `${STORE_PREFIX}index`;

const places = new Map<string, Map<string, ReadingPlace>>();

function sessionPlaces(sessionId: string): Map<string, ReadingPlace> {
  let m = places.get(sessionId);
  if (m) return m;
  m = new Map();
  try {
    const raw = localStorage.getItem(STORE_PREFIX + sessionId);
    const obj = raw ? JSON.parse(raw) as Record<string, ReadingPlace> : null;
    if (obj && typeof obj === 'object') {
      for (const [k, v] of Object.entries(obj)) if (v && Array.isArray(v.rows)) m.set(k, v);
    }
  } catch { /* nothing kept */ }
  places.set(sessionId, m);
  return m;
}

const persistTimers = new Map<string, ReturnType<typeof setTimeout>>();
function persist(sessionId: string): void {
  clearTimeout(persistTimers.get(sessionId));
  persistTimers.set(sessionId, setTimeout(() => writePlaces(sessionId), 400));
}

/**
 * Writes now what waits to be written: a page leaving (a reload, a closed window) runs no
 * timer, so a place the reader scrolled to in its last half second was lost (WebKit run of
 * session-reader-split.spec.ts, 2026-11-12: a reload 0.5 s after a wheel came back one row up).
 */
export function flushPlaces(): void {
  for (const sessionId of [...persistTimers.keys()]) writePlaces(sessionId);
}

function writePlaces(sessionId: string): void {
  clearTimeout(persistTimers.get(sessionId));
  persistTimers.delete(sessionId);
  const m = places.get(sessionId);
  if (!m) return;
  try {
    localStorage.setItem(STORE_PREFIX + sessionId, JSON.stringify(Object.fromEntries(m)));
    // Newest last; past MAX_SESSIONS the oldest session's places go.
    let ids: string[] = [];
    try { const raw = JSON.parse(localStorage.getItem(INDEX_KEY) ?? '[]'); if (Array.isArray(raw)) ids = raw.filter((x): x is string => typeof x === 'string'); } catch { /* start over */ }
    ids = [...ids.filter((x) => x !== sessionId), sessionId];
    while (ids.length > MAX_SESSIONS) {
      const old = ids.shift()!;
      localStorage.removeItem(STORE_PREFIX + old);
      places.delete(old);
    }
    localStorage.setItem(INDEX_KEY, JSON.stringify(ids));
  } catch { /* full or off */ }
}

/** This window's own places: what each page showed as the window was left, the session left last at the end. */
const WINDOW_KEY = 'walnut:reading-place.window.v1';
let own: Map<string, Map<string, ReadingPlace>> | null = null;
/** The places this window kept before the page was loaded: their box is gone, and the one drawn where it stood is it. */
let fromBefore = new WeakSet<ReadingPlace>();
function ownPlaces(): Map<string, Map<string, ReadingPlace>> {
  if (own) return own;
  own = new Map();
  try {
    const kept: unknown = JSON.parse(sessionStorage.getItem(WINDOW_KEY) ?? '[]');
    if (Array.isArray(kept)) for (const [id, pages] of kept as Array<[string, Array<[string, ReadingPlace]>]>) {
      const read = pages.filter(([, p]) => p && Array.isArray(p.rows));
      for (const [, p] of read) fromBefore.add(p);
      own.set(id, new Map(read));
    }
  } catch { /* nothing kept */ }
  return own;
}
/** How many boxes of this window show a page. */
const showing = new Map<string, number>();
const showingKey = (sessionId: string, pageKey: string) => `${sessionId}\n${pageKey}`;
function writeOwn(): void {
  const kept = [...ownPlaces()].map(([id, pages]) => [id, [...pages].filter(([key]) => showing.has(showingKey(id, key)))] as const);
  try { sessionStorage.setItem(WINDOW_KEY, JSON.stringify(kept.filter(([, pages]) => pages.length > 0))); } catch { /* full or off */ }
}

/**
 * A box shows the page from now until the returned call. A page left for another chat keeps this window's own place
 * until the window goes (the box may only be drawn anew: full screen, another view), and not past it: opened again
 * after a reload, days later, it is where it was read last, in whichever window that was.
 */
export function pageShown(sessionId: string, pageKey: string): () => void {
  const key = showingKey(sessionId, pageKey);
  const count = (by: number) => {
    const n = (showing.get(key) ?? 0) + by;
    if (n > 0) showing.set(key, n); else showing.delete(key);
    if (ownPlaces().get(sessionId)?.has(pageKey)) writeOwn();
  };
  count(1);
  return () => count(-1);
}

/** Puts `value` last, and drops the first ones past `most`. */
function putLast<T>(map: Map<string, T>, key: string, value: T, most: number): void {
  map.delete(key);
  map.set(key, value);
  while (map.size > most) map.delete(map.keys().next().value as string);
}

/** The page shows `place` as this window is left. No other window hears of it. */
export function keepAsLeft(sessionId: string, pageKey: string, place: ReadingPlace): void {
  const pages = ownPlaces().get(sessionId) ?? new Map<string, ReadingPlace>();
  putLast(pages, pageKey, place, MAX_PAGES_PER_SESSION);
  putLast(ownPlaces(), sessionId, pages, MAX_SESSIONS);
  writeOwn();
}

export function getPlace(sessionId: string, pageKey: string): ReadingPlace | undefined {
  return ownPlaces().get(sessionId)?.get(pageKey) ?? sessionPlaces(sessionId).get(pageKey);
}

export function setPlace(sessionId: string, pageKey: string, place: ReadingPlace): void {
  putLast(sessionPlaces(sessionId), pageKey, place, MAX_PAGES_PER_SESSION);
  if (ownPlaces().get(sessionId)?.delete(pageKey)) writeOwn();
  persist(sessionId);
}

/** The timeline's top-level rows (a merged run's members carry ids inside it). */
function topRows(el: HTMLElement): HTMLElement[] {
  return Array.from(el.querySelectorAll<HTMLElement>('[data-message-id]'))
    .filter((row) => !row.parentElement?.closest('[data-message-id]'));
}

/** Read where the reader is in `el`, or null when the box is not laid out. `lines`: with the line he looks at. */
export function readPlace(el: HTMLElement, boxId?: string, lines = false): ReadingPlace | null {
  if (!el.isConnected || el.clientHeight === 0) return null;
  const gap = el.scrollHeight - el.clientHeight - el.scrollTop;
  const box = el.getBoundingClientRect();
  const rows: PlaceRow[] = [];
  for (const row of topRows(el)) {
    const r = row.getBoundingClientRect();
    if (!r.height || r.bottom <= box.top) continue;
    if (r.top >= box.bottom) break;
    rows.push({ id: row.dataset.messageId ?? '', top: Math.round(r.top - box.top), height: Math.round(r.height) });
    if (rows.length >= MAX_ROWS) break;
  }
  return {
    rows: rows.filter((x) => x.id), width: Math.round(el.clientWidth), atBottom: gap <= PLACE_BOTTOM_PX, at: Date.now(),
    ...(lines && gap > PLACE_BOTTOM_PX ? { lines: linesToKeep(el) } : {}),
    ...(boxId ? { box: boxId, boxTop: Math.round(box.top), boxLeft: Math.round(box.left) } : {}),
  };
}

/**
 * The row's wanted top in a box of `width` when it is now `height` tall: the
 * same px in the same width; in another width, a row that started above the
 * edge keeps the same share of itself above it (the text rewrapped), one below
 * keeps its px.
 */
export function wantedTop(row: PlaceRow, placeWidth: number, width: number, height: number): number {
  if (Math.abs(placeWidth - width) <= 2 || row.top >= 0 || row.height <= 0) return row.top;
  return Math.round((row.top / row.height) * height);
}

/**
 * Whether `el` is the box that read the place: itself, or, for what this window kept as the page was loaded anew, the
 * box that stands in the same column. What lies over a chat (a thread's card) can be there as it is left and not yet
 * as it is drawn again, and by its height in the box the line would stand that card's height off on the screen.
 */
function sameBox(el: HTMLElement, box: DOMRect, place: ReadingPlace, boxId?: string): place is ReadingPlace & { boxTop: number } {
  if (!boxId || place.boxTop === undefined) return false;
  return place.box === boxId
    || (fromBefore.has(place) && place.boxLeft === Math.round(box.left) && Math.abs(place.width - Math.round(el.clientWidth)) <= 2);
}

/**
 * Where `kept` belongs in `el` now: its height in the box, moved by how far the
 * box itself moved on screen when it is the box that read the place, as long as
 * that stays inside the box.
 */
function targetIn(el: HTMLElement, box: DOMRect, place: ReadingPlace, kept: PlaceRow, height: number, boxId?: string): number {
  const inBox = wantedTop(kept, place.width, Math.round(el.clientWidth), height);
  if (!sameBox(el, box, place, boxId)) return inBox;
  const onScreen = inBox + (place.boxTop - Math.round(box.top));
  return onScreen + height > 0 && onScreen < el.clientHeight ? onScreen : inBox;
}

/** How far the line the reader looks at stands from where it was kept (px down), by the first of the kept lines drawn.
 *  Null in a box of another width, and when none of them is drawn or would stand in the box. */
function lineDrift(el: HTMLElement, box: DOMRect, place: ReadingPlace, boxId?: string): number | null {
  if (!place.lines?.length || Math.abs(place.width - Math.round(el.clientWidth)) > 2) return null;
  const down = sameBox(el, box, place, boxId) ? place.boxTop - Math.round(box.top) : 0;
  for (const line of place.lines) {
    const at = keptLineAt(el, line);
    if (!at) continue;
    const wanted = line.top + down;
    if (wanted + (at.bottom - at.top) > 0 && wanted < el.clientHeight) return (at.top - box.top) - wanted;
  }
  return null;
}

export type ApplyResult = 'bottom' | 'restored' | 'missing';

/** Put `el` back at `place`: its end, the kept line at its height, or else the first kept row it draws. */
export function applyPlace(el: HTMLElement, place: ReadingPlace, boxId?: string): ApplyResult {
  if (place.atBottom) {
    el.scrollTop = el.scrollHeight;
    return 'bottom';
  }
  const box = el.getBoundingClientRect();
  const off = lineDrift(el, box, place, boxId);
  if (off !== null) {
    if (Math.abs(off) > 0.5) el.scrollTop += off;
    return 'restored';
  }
  for (const kept of place.rows) {
    const row = el.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(kept.id)}"]`);
    if (!row) continue;
    const r = row.getBoundingClientRect();
    if (!r.height) continue;
    const delta = (r.top - box.top) - targetIn(el, box, place, kept, r.height, boxId);
    if (Math.abs(delta) > 0.5) el.scrollTop += delta;
    return 'restored';
  }
  return 'missing';
}

/** How far `el` is off `place` now (px), for the hold; null when no kept line or row is drawn. */
export function placeDrift(el: HTMLElement, place: ReadingPlace, boxId?: string): number | null {
  if (place.atBottom) return el.scrollHeight - el.clientHeight - el.scrollTop;
  const box = el.getBoundingClientRect();
  const off = lineDrift(el, box, place, boxId);
  if (off !== null) return off;
  for (const kept of place.rows) {
    const row = el.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(kept.id)}"]`);
    if (!row) continue;
    const r = row.getBoundingClientRect();
    if (!r.height) continue;
    return (r.top - box.top) - targetIn(el, box, place, kept, r.height, boxId);
  }
  return null;
}

/** The page key a timeline keeps its place under: Conversation Mode shows the
 *  main conversation, so it shares Main's place with Tree Mode's Main page. */
export function placeKeyOf(stackMode: boolean, currentKey: string): string {
  return stackMode ? currentKey : ROOT;
}

/** The reading pane's own place for a page (SessionReaderPane): kept apart from the
 *  page's, so the pane and the chat under it each go back to where they were left. */
export function readerPlaceKey(pageKey: string, reader: boolean): string {
  return reader ? `${pageKey}@reader` : pageKey;
}

/** For tests: forget every place. */
export function clearPlacesForTest(): void {
  places.clear();
  own = null;
  fromBefore = new WeakSet();
  showing.clear();
  try { sessionStorage.removeItem(WINDOW_KEY); } catch { /* none */ }
}
