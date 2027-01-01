/**
 * The last view of every page: which tab, filter or toggle was picked, so leaving a page and
 * coming back (another page, a reload, the Mac app restarted) shows it as it was left.
 * Without this, a page would reset to its default tab each time it is left and opened again.
 * The last view is kept for good, and for all pages, not only Org.
 *
 * One place for all of them: a key `open-walnut-view:<page>.<name>` in localStorage, which
 * ui-prefs-sync mirrors to the server's ui-prefs.json (the `open-walnut-` prefix). So a view
 * survives a reload, a restart and cleared browser data; another device takes it on at its
 * next boot (the merge runs once, before the first render, so two open windows never move
 * each other's page).
 *
 * What lives elsewhere, and stays there: a view in the URL (Settings' #section, Memory's
 * ?path, Calendar's ?view) comes back through last-location.ts; the Org page's node and tab
 * through org-place.ts; Home's columns through the layout record. A typed search, a menu,
 * a dialog or a form is a passing thing and starts empty.
 *
 * Each tab shows its own view: with one plugin page open in two tabs, a file picked in one tab
 * must not switch the other, because that would remount its editor in the middle of typing.
 * localStorage is one for every tab of the browser, so reading the view from it on every
 * render would let any re-render (such as a ticking clock) take another tab's latest
 * write. Instead a tab reads a view from storage when it starts showing it (no mount of it on screen
 * in this tab yet: the page loads, a page, a panel or a plugin mounts again; for a view kept per
 * id, the first mount of that id), and from then on only its own writes change it. So the view
 * another tab left is the one this tab shows the next time it opens that view afresh, never in
 * the middle of using it. One load is no such time: the one the page makes by itself (self-move.ts), after
 * which a tab shows the views it had (window-own.ts). Typed text is no view: it lives in the draft store (utils/drafts.ts).
 *
 * tests/web/view-memory-guard.test.ts fails when a page holds a view choice only in
 * component state; tests/web/view-memory-tabs.test.ts pins the one-tab rule.
 */
import { useCallback, useMemo, useSyncExternalStore, type Dispatch, type SetStateAction } from 'react';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { dropOwnView, ownViewsOf, type OwnView } from './window-own';

export const VIEW_PREFIX = 'open-walnut-view:';
/** A view kept per node or per board holds at most this many, the last written kept. */
export const VIEW_IDS_MAX = 64;
/**
 * And never more text than this: the server keeps a pref of at most 8 KB and silently leaves a
 * longer one unsynced (src/web/routes/ui-prefs.ts MAX_VALUE_LEN, 8192), so the oldest ids go first.
 */
export const VIEW_IDS_CHARS = 8000;

export interface IdsRule { max: number; drop?: (v: unknown) => boolean }
const idsRules = new Map<string, IdsRule>();

/**
 * A keyed view that needs more room than VIEW_IDS_MAX ids (still within VIEW_IDS_CHARS), and the
 * pairs an older build wrote that mean nothing (`drop`), cleared by the key's next write.
 */
export function keepViewIds(key: string, max: number, drop?: (v: unknown) => boolean): void {
  idsRules.set(key, { max, drop });
}

const ruleOf = (key: string): IdsRule => idsRules.get(key) ?? { max: VIEW_IDS_MAX };

/** The storage key of one page's view choice. */
export function viewKey(page: string, name: string): string {
  return `${VIEW_PREFIX}${page}.${name}`;
}

const listeners = new Map<string, Set<() => void>>();

/** What a write storage refused (quota, storage off) holds instead, for this load. */
const unstored = new Map<string, string>();

function rawOf(key: string): string | null {
  const held = unstored.get(key);
  if (held !== undefined) return held;
  try { return localStorage.getItem(key); } catch { return null; }
}

/** Each key's text in storage last read while the tab came back with views of its own, and what the two make. */
const openTexts = new Map<string, { raw: string | null; text: string | null }>();
/** What storage holds of `key`, with the views this tab came back with after a load of its own (window-own.ts) in their place. */
function openText(key: string): string | null {
  const raw = rawOf(key), own = ownViewsOf(key);
  if (!own) { openTexts.delete(key); return raw; }
  const held = openTexts.get(key);
  if (held && held.raw === raw) return held.text;
  let text = raw;
  for (const [id, view] of own) {
    if (id === null) text = view;
    else text = view === null ? JSON.stringify(pairsOf(text).filter(([k]) => k !== id)) : storedText(text, id, parse(view), ruleOf(key));
  }
  openTexts.set(key, { raw, text });
  return text;
}

/** The last view this tab wrote of each id of a key no mount subscribes to. */
const wrote = new Map<string, Map<string | null, string | null>>();
/** Every view this tab shows, for the page that comes after a load of its own. */
export function shownViews(): OwnView[] {
  const out: OwnView[] = [];
  for (const [key, ids] of shownIds) for (const id of ids.keys()) out.push([key, id, id === null ? live.get(key) ?? null : ownText(key, live.get(key) ?? null, id)]);
  for (const [key, ids] of wrote) if (!live.has(key)) for (const [id, text] of ids) out.push([key, id, text]);
  return out;
}

/** This tab's text of each key on screen now: read from storage when the first mount of it subscribes, gone when the last one leaves. */
const live = new Map<string, string | null>();
/** How many mounts show each id of a key (null: the key's own view). */
const shownIds = new Map<string, Map<string | null, number>>();

/** The text this tab shows for `key`: its own while the key is on screen, else what storage holds. */
export function shownText(key: string): string | null {
  return live.has(key) ? live.get(key)! : openText(key);
}

/**
 * What a mount of `key` showing `id` reads at render: the tab's text, with `id`'s view as storage
 * holds it when no mount of this tab shows that id yet, so a new mount's first render is already
 * what its subscription settles on (no flash of an older view).
 */
export function snapshotOf(key: string, id: string | null): string | null {
  if (!live.has(key)) return openText(key);
  const mine = live.get(key) ?? null;
  if (id !== null && !shownIds.get(key)?.get(id)) return adoptId(key, mine, openText(key), id);
  return mine;
}

/**
 * What a mount showing `id` under `key` draws from: that id's own view, as text (null: none kept).
 * Every id of a key shares one text, and a write of any of them changes it, so a mount that read
 * the whole text drew again for every other id's write: with a view kept per chat panel, one
 * panel's split view opening or closing drew the body of every open chat (2026-12-17: leaving
 * full screen with a view open drew all of them). A mount's own id is the only part it shows.
 */
export function ownSnapshotOf(key: string, id: string): string | null {
  // An id no mount of this tab shows yet is read from storage (as snapshotOf adopts it).
  const shown = live.has(key) && !!shownIds.get(key)?.get(id);
  return ownText(key, shown ? live.get(key) ?? null : openText(key), id);
}

/** Each key's texts last read (the tab's and storage's), with every id's view as its own text. */
const ownTexts = new Map<string, Array<{ text: string | null; views: Map<string, string> }>>();

function ownText(key: string, text: string | null, id: string): string | null {
  let held = ownTexts.get(key);
  if (!held) ownTexts.set(key, (held = []));
  let entry = held.find((e) => e.text === text);
  if (!entry) {
    // An id's first pair is its view, as storedView reads it for the setter: a text this build
    // did not write (an older build's, a synced one) may hold an id twice.
    const views = new Map<string, string>();
    for (const [k, v] of pairsOf(text)) if (!views.has(k)) views.set(k, JSON.stringify(v));
    entry = { text, views };
    // Two texts at most are in use at once: the tab's own, and storage's for an id about to mount.
    held.unshift(entry);
    held.length = Math.min(held.length, 2);
  }
  return entry.views.get(id) ?? null;
}

/** `mine` with `id`'s view as storage holds it now (the id no mount of this tab shows yet). */
function adoptId(key: string, mine: string | null, stored: string | null, id: string): string | null {
  const theirs = pairsOf(stored).find(([k]) => k === id);
  const own = pairsOf(mine).find(([k]) => k === id);
  if (JSON.stringify(theirs?.[1]) === JSON.stringify(own?.[1])) return mine;
  if (theirs) return storedText(mine, id, theirs[1], ruleOf(key));
  return JSON.stringify(pairsOf(mine).filter(([k]) => k !== id));
}

/**
 * A mount starts showing `key` (its view of `id`, or the key's own when null). The first mount of
 * the key takes what storage holds now; the first mount of an id takes that id's view from storage.
 * Returns its leave.
 */
export function showKey(key: string, id: string | null, fn: () => void): () => void {
  let set = listeners.get(key);
  if (!set) listeners.set(key, (set = new Set()));
  let ids = shownIds.get(key);
  if (!ids) shownIds.set(key, (ids = new Map()));
  let adopted = false;
  if (set.size === 0) live.set(key, openText(key));
  else if (id !== null && !ids.get(id)) {
    const cur = live.get(key) ?? null;
    const next = adoptId(key, cur, openText(key), id);
    if (next !== cur) { live.set(key, next); adopted = true; }
  }
  ids.set(id, (ids.get(id) ?? 0) + 1);
  set.add(fn);
  // The other mounts of the key read the new text (their own ids' views are as they were).
  if (adopted) for (const other of [...set]) if (other !== fn) other();
  return () => {
    set!.delete(fn);
    const n = (ids!.get(id) ?? 1) - 1;
    if (n > 0) ids!.set(id, n); else ids!.delete(id);
    if (set!.size === 0) { live.delete(key); shownIds.delete(key); ownTexts.delete(key); }
  };
}

/**
 * Sets `id`'s view (or the key's own, id null) to `v` in this tab and in storage, and tells this
 * tab's mounts; `v` undefined removes `id`'s pair (JSON holds no undefined). This tab's text changes only where it wrote: another tab's newer views of other
 * ids stay out of it (they are kept in storage, merged under this write). A pick of what this tab
 * shows already still goes to storage when another tab left something else there, so the user's
 * last pick is the one kept. True when this tab's view changed.
 */
export function writeView(key: string, id: string | null, v: unknown): boolean {
  const want = JSON.stringify(v);
  // Whether a text already holds `v` there. A write of the same value changes nothing, not even
  // the order of the ids: two panels of one key re-writing their own unchanged views would
  // otherwise move each other's text and re-render each other without end.
  const holds = (text: string | null) => {
    if (id === null) return text === want;
    const entry = pairsOf(text).find(([k]) => k === id);
    if (v === undefined) return entry === undefined;
    return entry !== undefined && JSON.stringify(entry[1]) === want;
  };
  const cur = shownText(key);
  const raw = rawOf(key);
  const changed = !holds(cur);
  const kept = holds(raw);
  let mine = wrote.get(key);
  if (!mine) wrote.set(key, (mine = new Map()));
  mine.set(id, want ?? null);
  // The view this tab came back with is no pick of his: another tab's stays in storage until he makes one.
  if (!changed && (kept || ownViewsOf(key)?.has(id))) return false;
  if (changed && live.has(key)) live.set(key, storedText(cur, id, v, ruleOf(key)));
  if (!kept) {
    const stored = storedText(raw, id, v, ruleOf(key));
    // Storage off or full: the choice still holds for this load, it is just not kept.
    try { localStorage.setItem(key, stored); unstored.delete(key); } catch { unstored.set(key, stored); }
  }
  dropOwnView(key, id);
  openTexts.delete(key);
  if (changed) for (const fn of [...(listeners.get(key) ?? [])]) fn();
  return changed;
}

function parse(raw: string | null): unknown {
  if (raw === null) return undefined;
  try { return JSON.parse(raw) as unknown; } catch { return undefined; }
}

/** The ids' views under one key, oldest first, as [id, view] pairs (an object would put an id like "12" first). */
function pairsOf(raw: string | null): Array<[string, unknown]> {
  const v = parse(raw);
  return Array.isArray(v) ? v.filter((p): p is [string, unknown] => Array.isArray(p) && p.length === 2 && typeof p[0] === 'string') : [];
}

/**
 * What the key holds after `id`'s view (or the key's own, id null) is set to `v`, or removed (`v`
 * undefined). The one just written goes last; the oldest go once there are more than `rule.max`
 * or more than VIEW_IDS_CHARS of text, never another.
 */
export function storedText(cur: string | null, id: string | null, v: unknown, rule: IdsRule = { max: VIEW_IDS_MAX }): string {
  if (id === null) return JSON.stringify(v);
  const pairs = pairsOf(cur).filter(([k, was]) => k !== id && !rule.drop?.(was));
  if (v !== undefined) pairs.push([id, v]);
  const kept = pairs.slice(-rule.max);
  // Each pair's text and its comma, and the two brackets around them all, less one comma.
  let chars = 1 + kept.reduce((n, p) => n + JSON.stringify(p).length + 1, 0);
  while (kept.length > 1 && chars > VIEW_IDS_CHARS) chars -= JSON.stringify(kept.shift()).length + 1;
  return JSON.stringify(kept);
}

/** The view a key holds (for `id`, or its own), when `accept` takes it. */
export function storedView<T>(raw: string | null, id: string | null, accept: (v: unknown) => v is T): T | undefined {
  const v = id === null ? parse(raw) : pairsOf(raw).find(([k]) => k === id)?.[1];
  return accept(v) ? v : undefined;
}

/** Every id's view a key holds, oldest first, as [id, view] pairs (checked by the reader). */
export function storedViews(raw: string | null): Array<[string, unknown]> {
  return pairsOf(raw);
}

function useView<T>(key: string, id: string | null, initial: T | (() => T), accept: (v: unknown) => v is T): [T, Dispatch<SetStateAction<T>>, () => void] {
  // Every mount of this key in this tab shows one text, and a write from one of them shows in all
  // (two file explorers open on Home, say); another tab's write never does (see the header).
  // A view kept per id reads that id's view alone (ownSnapshotOf): another id's write is not its change.
  const raw = useSyncExternalStore(
    useCallback((fn) => showKey(key, id, fn), [key, id]),
    () => (id === null ? snapshotOf(key, null) : ownSnapshotOf(key, id)),
    () => null,
  );
  const orInitial = (v: T | undefined): T => {
    if (v !== undefined) return v;
    return typeof initial === 'function' ? (initial as () => T)() : initial;
  };
  /** From the key's whole text (what the setter reads). */
  const pick = (r: string | null): T => orInitial(storedView(r, id, accept));
  // `raw` is one view as text either way: the key's own, or with an id that id's own (ownSnapshotOf).
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `initial` and `accept` are fixed per call site
  const value = useMemo(() => orInitial(storedView(raw, null, accept)), [raw, id]);
  const set = useCallback<Dispatch<SetStateAction<T>>>((next) => {
    const prev = pick(shownText(key));
    const v = typeof next === 'function' ? (next as (p: T) => T)(prev) : next;
    // An updater that hands back what it read changes nothing (React's rule too): no write.
    if (typeof next === 'function' && Object.is(v, prev)) return;
    writeView(key, id, v);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `initial` and `accept` are fixed per call site
  }, [key, id]);
  // An id's view back to `initial` by removing its pair, so it holds none of the key's room.
  const clear = useLeanCallback(() => { if (id !== null) writeView(key, id, undefined); }, [key, id]);
  return [value, set, clear];
}

/**
 * `useState` for a page's view choice, kept under `viewKey(page, name)`. A value that no longer
 * passes `accept` (a tab a later build removed) reads as `initial`. Written in the setter only,
 * so opening a page never writes what it just read.
 */
export function usePageView<T>(page: string, name: string, initial: T | (() => T), accept: (v: unknown) => v is T): [T, Dispatch<SetStateAction<T>>] {
  const [value, set] = useView(viewKey(page, name), null, initial, accept);
  return [value, set];
}

/**
 * The same, one value per `id` (an Org node, a board's owner), all under one key so a deleted
 * node's view never piles up: the last VIEW_IDS_MAX written are kept (keepViewIds for more). The
 * third is `clear`: `id`'s pair removed, its view back to `initial`.
 */
export function usePageViewOf<T>(page: string, name: string, id: string, initial: T | (() => T), accept: (v: unknown) => v is T): [T, Dispatch<SetStateAction<T>>, () => void] {
  return useView(viewKey(page, name), id, initial, accept);
}

export const isBoolean = (v: unknown): v is boolean => typeof v === 'boolean';
