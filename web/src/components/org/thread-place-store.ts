/**
 * Where each Threads list was read last, one place per view (thread-cards-tree.tsx reads and writes
 * them; thread-cards-tree-model.ts says what a place is). Kept for this tab: in memory while the page
 * lives, and in the tab's sessionStorage, so the list comes back at the card he read after a look at
 * another page, another task or node, and after a reload of the page (his press on the update notice,
 * a crash's recovery, a tab the browser put to sleep). Another tab has its own places; a new tab
 * starts with none.
 *
 * A list is known by the node whose threads it shows and by where on the page it is drawn (listKeyOf):
 * a task's pane beside its chat and the same node's Threads on the Org page are two lists, each read
 * at its own place.
 *
 * Written rarely: a place changes with every frame of a scroll, so a change is kept in memory at once
 * and goes to storage WRITE_MS after the first change not written yet, and as the page is hidden or
 * left (pagehide, visibilitychange), which is the last moment before a reload. Storage off or full:
 * the places still hold while the page lives.
 */
import { PLACES_MAX, type PlacedPart, type PlacedView, type ViewPlace, type ViewPlaces } from './thread-cards-tree-model';
import { PARTS_MAX } from './view-place-parts';

export const PLACES_KEY = 'walnut.threads.places';
/** A change is written this long after the first one not written yet (ms). */
export const PLACES_WRITE_MS = 400;
const VIEWS: readonly PlacedView[] = ['list', 'tree', 'time-thread', 'time-conversation', 'card'];

/** Which list a place is of: its node, and where on the page it is drawn (none given: the node alone). Pure. */
export const listKeyOf = (node: string, surface?: string): string => (surface ? `${surface}/${node}` : node);

const isNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** A stored part of a place, when it is one. Pure. */
function partOf(v: unknown): PlacedPart | null {
  if (!v || typeof v !== 'object') return null;
  const { id, owner, key, offset } = v as Record<keyof PlacedPart, unknown>;
  if (typeof id !== 'string' || typeof key !== 'string' || !isNumber(offset)) return null;
  return { id, key, offset, ...(typeof owner === 'string' ? { owner } : {}) };
}

/** A stored view's place, when it is one. Pure. */
function placeOf(v: unknown): ViewPlace | undefined {
  if (!v || typeof v !== 'object') return undefined;
  const { root, row, parts } = v as { root?: unknown; row?: { id?: unknown; offset?: unknown; owner?: unknown; from?: unknown }; parts?: unknown };
  if (!isNumber(root)) return undefined;
  if (!row || typeof row !== 'object' || typeof row.id !== 'string' || !isNumber(row.offset)) return { root };
  const seen = Array.isArray(parts) ? parts.slice(0, PARTS_MAX).map(partOf).filter((p) => p !== null) : [];
  return { root, ...(seen.length ? { parts: seen } : {}), row: { id: row.id, offset: row.offset, ...(typeof row.owner === 'string' ? { owner: row.owner } : {}), ...(typeof row.from === 'string' ? { from: row.from } : {}) } };
}

/**
 * The places a stored text holds, the list left last the last one, PLACES_MAX at most. A text this
 * build did not write, or a part of it that is no place, holds nothing: that list starts fresh. Pure.
 */
export function parsePlaces(raw: string | null): Map<string, ViewPlaces> {
  const out = new Map<string, ViewPlaces>();
  let stored: unknown;
  try { stored = raw ? JSON.parse(raw) : null; } catch { return out; }
  if (!Array.isArray(stored)) return out;
  for (const entry of stored.slice(-PLACES_MAX)) {
    if (!entry || typeof entry !== 'object' || typeof (entry as { node?: unknown }).node !== 'string') continue;
    const places: ViewPlaces = { node: (entry as { node: string }).node };
    for (const view of VIEWS) {
      const place = placeOf((entry as Record<string, unknown>)[view]);
      if (place) places[view] = place;
    }
    out.set(places.node, places);
  }
  return out;
}

/** The text stored for `kept`, in its order. Pure. */
export const placesText = (kept: ReadonlyMap<string, ViewPlaces>): string => JSON.stringify([...kept.values()]);

type PlaceStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

export interface PlaceStore {
  /** The places kept for this list (none kept: it starts fresh). */
  placesOf: (list: string) => ViewPlaces;
  /** Keeps `place` as the list's place in `view`: the list left last is the last one dropped. */
  keepPlace: (list: string, view: PlacedView, place: ViewPlace) => void;
  /** That view's place is no longer kept: it starts fresh. */
  dropPlace: (list: string, view: PlacedView) => void;
  /** What changed since the last write goes to storage now. */
  flush: () => void;
  /** Every place forgotten, in storage too (a test starts fresh). */
  forget: () => void;
}

/**
 * The places kept over `storage` (asked at each use: reading the tab's storage can throw), a write
 * put off by `later` (which returns its cancel).
 */
export function placeStore(storage: () => PlaceStorage | null, later: (run: () => void, ms: number) => () => void): PlaceStore {
  let kept: Map<string, ViewPlaces> | null = null;
  let cancel: (() => void) | null = null;
  const held = (): PlaceStorage | null => { try { return storage(); } catch { return null; } };
  const all = (): Map<string, ViewPlaces> => {
    if (!kept) { try { kept = parsePlaces(held()?.getItem(PLACES_KEY) ?? null); } catch { kept = new Map(); } }
    return kept;
  };
  const flush = (): void => {
    if (!cancel) return;
    cancel();
    cancel = null;
    try { held()?.setItem(PLACES_KEY, placesText(all())); } catch { /* storage off or full: the places hold while the page lives */ }
  };
  return {
    placesOf: (list) => all().get(list) ?? { node: list },
    keepPlace: (list, view, place) => {
      const places = all();
      const next = { ...(places.get(list) ?? { node: list }), [view]: place };
      places.delete(list);
      places.set(list, next);
      if (places.size > PLACES_MAX) places.delete(places.keys().next().value!);
      cancel ??= later(flush, PLACES_WRITE_MS);
    },
    dropPlace: (list, view) => {
      const { [view]: had, ...rest } = all().get(list) ?? { node: list };
      if (!had) return;
      all().set(list, rest);
      cancel ??= later(flush, PLACES_WRITE_MS);
    },
    flush,
    forget: () => {
      cancel?.();
      cancel = null;
      kept = new Map();
      try { held()?.removeItem(PLACES_KEY); } catch { /* storage off */ }
    },
  };
}

/** This tab's places. */
const tab = placeStore(
  () => (typeof sessionStorage === 'undefined' ? null : sessionStorage),
  (run, ms) => { const id = setTimeout(run, ms); return () => clearTimeout(id); },
);

// The last moments before a reload or the tab's sleep: what is not written yet is written.
if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  window.addEventListener('pagehide', tab.flush);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') tab.flush(); });
}

const onPage = new Set<() => void>();
/** A list is on the page: `keep` keeps the place it stands at. Returns its end. */
export function listOnPage(keep: () => void): () => void {
  onPage.add(keep);
  return () => { onPage.delete(keep); };
}
/**
 * Every list on the page keeps where it stands now. A place is read after a scroll; a card that goes by itself (one he was
 * done with, a minute later) moves the rest with none, and a hidden page is told of no scroll until it is shown.
 */
export function keepPlacesNow(): void { for (const keep of onPage) keep(); }

export const placesOf = tab.placesOf;
export const keepPlace = tab.keepPlace;
export const dropPlace = tab.dropPlace;
/** What changed since the last write goes to the tab's storage now. */
export const flushPlaces = tab.flush;
export const forgetPlaces = tab.forget;
