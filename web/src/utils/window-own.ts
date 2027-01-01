/**
 * What this window shows of the stores every window of the browser shares, kept over the load a page
 * makes by itself (self-move.ts).
 *
 * localStorage is one for all windows: a window reads it when it opens and goes by its own memory from
 * then on, so two windows stand side by side with other columns, views and cards. A load reads it again,
 * and would bring back what another window wrote last. So as it leaves, the page writes down in this
 * tab's sessionStorage what it showed, and the page that comes reads that before the shared value.
 *
 * It is this window's answer to a read, never a write: storage, the server's copy and every other window
 * keep what they have until the reader changes something here. That change lets the kept value go. It is
 * read once, by the one load it was written for; a reload the reader asks for reads the shared store.
 *
 * Two kinds: whole values by their key (KEPT, answered in ui-prefs-sync.ts where every read of
 * localStorage passes), and the page views, one value per id under a shared key (view-memory.ts).
 */

/** sessionStorage: `{ keys, views }`, from the page that leaves to the one that comes. */
export const WINDOW_OWN_KEY = 'walnut.selfMove.window';

/**
 * Home's and the frame's: read as the window opens and its own from then on. What it shows is the first
 * read or its own last write; a later read (the Org page looks at Home's columns) shows nothing new.
 */
const FROM_THE_START = /^(open-walnut-layout:(?!org-columns$)|open-walnut-view:tab\.fullscreen$|open-walnut-home-(todo|calendar|routines|scratchpad|chat)-visible$|open-walnut-home-calendar-all-day-height$|open-walnut-sidebar-collapsed$|walnut\.home\.askSlotHasContent$|open-walnut-col-(weights|split)|open-walnut-todo-(width|active-tab|pinned-ratio)|open-walnut-focus-tier-height-|open-walnut-(collapsed-folders|folder-folds)$|walnut-todo-(active-|collapsed-|expanded-parents|filter|dateFilter|groupBy|sortBy|project-s|status-sections|jump-status-sections|list-|tier-))/;
/** The Org page's: read at each visit, so what it shows is the last read or write. */
const EACH_VISIT = /^(open-walnut-layout:org-columns$|open-walnut-org-(list-w$|rail-w-|side-w))/;

type Kind = 'start' | 'visit' | null;
const kinds = new Map<string, Kind>();
function kindOf(key: string): Kind {
  let kind = kinds.get(key);
  if (kind === undefined) kinds.set(key, (kind = FROM_THE_START.test(key) ? 'start' : EACH_VISIT.test(key) ? 'visit' : null));
  return kind;
}

/** A page view as it is kept: its key, its id (null: the key's own view), its text (null: none chosen). */
export type OwnView = [key: string, id: string | null, text: string | null];

const shown = new Map<string, string | null>();
const ownKeys = new Map<string, string | null>();
const ownViews = new Map<string, Map<string | null, string | null>>();
/** Above 0 while the shared value is asked for. */
let past = 0;

/** Takes what the page before this one left in `store`, once. */
export function takeWindowOwn(store: () => Pick<Storage, 'getItem' | 'removeItem'>): void {
  try {
    const raw = store().getItem(WINDOW_OWN_KEY);
    if (raw === null) return;
    store().removeItem(WINDOW_OWN_KEY);
    const left = JSON.parse(raw) as { keys: Array<[string, string | null]>; views: OwnView[] };
    for (const [key, text] of left.keys) ownKeys.set(key, text);
    for (const [key, id, text] of left.views) { if (!ownViews.has(key)) ownViews.set(key, new Map()); ownViews.get(key)!.set(id, text); }
  } catch { /* storage off, or not ours: the shared values */ }
}
takeWindowOwn(() => window.sessionStorage);

/** For the page that leaves: `views`, what it shows of the page views. Throws when the storage does not keep it. Returns the undo. */
export function leaveWindowOwn(views: readonly OwnView[], store: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> = window.sessionStorage): () => void {
  // What it never came to show is handed on: a page that moved twice behind another tab drew only part of itself.
  const keys = new Map([...ownKeys, ...shown]);
  const all = new Map<string, OwnView>();
  for (const [key, ids] of ownViews) for (const [id, text] of ids) all.set(JSON.stringify([key, id]), [key, id, text]);
  for (const view of views) all.set(JSON.stringify([view[0], view[1]]), view);
  const text = JSON.stringify({ keys: [...keys], views: [...all.values()] });
  store.setItem(WINDOW_OWN_KEY, text);
  if (store.getItem(WINDOW_OWN_KEY) !== text) throw new Error('the storage did not keep it');
  return () => { try { store.removeItem(WINDOW_OWN_KEY); } catch { /* storage off */ } };
}

/** The value the page is answered for `key`: its own while it has one, else the shared one. */
export function readAsWindow(key: string, readShared: () => string | null): string | null {
  const kind = past > 0 ? null : kindOf(key);
  if (kind === null) return readShared();
  const own = ownKeys.get(key);
  const value = own !== undefined ? own : readShared();
  if (kind === 'visit' || !shown.has(key)) shown.set(key, value);
  return value;
}

/** The page writes `key`. True: it is what the window came back with, and nothing is to be written. */
export function writesAsWindow(key: string, value: string | null): boolean {
  if (kindOf(key) === null) return false;
  shown.set(key, value);
  if (ownKeys.get(key) === value) return true;
  ownKeys.delete(key);
  return false;
}

/** What `key` shows in this window where the value written holds more (the locked columns of other windows). */
export function showsInWindow(key: string, value: string | null): void {
  if (kindOf(key) !== null) shown.set(key, value);
}

/** Reads past this window's own values: for a write that merges what other windows keep. */
export function asShared<T>(read: () => T): T {
  past += 1;
  try { return read(); } finally { past -= 1; }
}

/** The value the window came back with and has not changed since; undefined: none. */
export const ownValue = (key: string): string | null | undefined => ownKeys.get(key);

/** The page views of `key` the window came back with and has not changed since, by id. */
export const ownViewsOf = (key: string): ReadonlyMap<string | null, string | null> | undefined => ownViews.get(key);
export function dropOwnView(key: string, id: string | null): void {
  const ids = ownViews.get(key);
  if (ids?.delete(id) && ids.size === 0) ownViews.delete(key);
}

export function __resetWindowOwnForTests(): void { shown.clear(); ownKeys.clear(); ownViews.clear(); }
