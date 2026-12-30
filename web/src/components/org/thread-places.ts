/**
 * The places a node's Threads come from, level by level (experiment threads_by_place): on the CEO a VP, under it a
 * project, under that a leader; on a VP the projects; on a task that leads others the tasks right below it. The list
 * is narrowed to one of them (`only`), and the ones he does not want to see are left out (`hidden`); the two are kept
 * apart, so looking at one place never changes what he hid. The server says where each thread sits
 * (src/core/org/thread-where.ts); this makes the levels, their counts and what a choice shows. Pure.
 */
import type { OrgThread } from '@/api/org-threads';

export type PlaceThread = Pick<OrgThread, 'id' | 'owner' | 'where' | 'closed'>;
/** The node whose Threads these are: the CEO, a lead (a VP), or a task that leads others. */
export type PlaceViewer = 'main' | 'lead' | 'task';

/** One level of a place. `id` names the whole way to it ("vp:v1/p:garden/t:abc"), so a place covers the ids that begin with its own. */
export interface PlaceStep { id: string; label: string }
export interface Place extends PlaceStep { count: number; kids: Place[] }
export interface PlaceChoice {
  /** The one place shown; null: every place. */
  only: string | null;
  hidden: string[];
  /** What he does with a thread: every one, those he decides, those he only reads. Not offered on the CEO, where nearly all are to decide. */
  kind: 'all' | 'decide' | 'read';
}

export const PLACE_OWN = 'own';
const PLACE_GONE = 'gone';
export const NO_CHOICE: PlaceChoice = { only: null, hidden: [], kind: 'all' };

const isId = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 600;
export const isPlaceChoice = (v: unknown): v is PlaceChoice => {
  const c = v as PlaceChoice | null;
  return !!c && typeof c === 'object' && (c.only === null || isId(c.only)) && Array.isArray(c.hidden) && c.hidden.length <= 500 && c.hidden.every(isId)
    && (c.kind === 'all' || c.kind === 'decide' || c.kind === 'read');
};

/** Whether `place` is `at` or holds it. */
export const covers = (place: string, at: string): boolean => at === place || at.startsWith(`${place}/`);

/** The way to a thread, outermost level first. */
export function placeSteps(t: PlaceThread, viewer: PlaceViewer, name: string): PlaceStep[] {
  const w = t.where;
  const steps: PlaceStep[] = [];
  const add = (key: string, label: string) => { steps.push({ id: `${steps.length ? `${steps[steps.length - 1]!.id}/` : ''}${key}`, label }); };
  if (w && viewer === 'main' && w.vp) add(`vp:${w.vp.id}`, w.vp.title);
  // A project's name is a person's: a "/" in it is no level.
  if (w?.project !== undefined && viewer !== 'task') add(`p:${encodeURIComponent(w.project.trim().toLowerCase())}`, w.project.trim() || 'Inbox');
  if (w?.leader) add(`t:${w.leader.id}`, w.leader.title);
  if (steps.length) {
    // A VP's own threads, as the CEO reads them: a level beside its projects.
    if (viewer === 'main' && w?.vp && w.project === undefined) add(PLACE_OWN, `Asked ${w.vp.title} directly`);
    return steps;
  }
  return t.owner ? [{ id: PLACE_GONE, label: 'A task below' }] : [{ id: PLACE_OWN, label: `Asked ${name} directly` }];
}

export const placeOf = (steps: readonly PlaceStep[]): string => steps[steps.length - 1]!.id;

const isHidden = (at: string, hidden: readonly string[]): boolean => hidden.some((h) => covers(h, at));

/** Whether a thread at `at` shows. A place he looks at shows though it is on his hidden list; what he hid inside it stays hidden. */
export function placeShows(at: string, c: Pick<PlaceChoice, 'only' | 'hidden'>): boolean {
  if (c.only === null) return !isHidden(at, c.hidden);
  const only = c.only;
  return covers(only, at) && !c.hidden.some((h) => h !== only && covers(only, h) && covers(h, at));
}

/** A thread with its way, worked out once per row. */
export interface PlacedThread { id: string; at: string; steps: PlaceStep[]; needs: boolean; closed: boolean }

/**
 * The tree of `threads`' places. `rank` holds the order he saw the places in and gives a new one the end, so no row
 * moves while he is on the page; the first time, a level stands with the node's own threads first, then the most threads that need
 * him. A place keeps its row while it is ranked though its last thread left (`seen`).
 */
export function placeTree(threads: readonly PlacedThread[], hidden: readonly string[], rank: Map<string, number>, seen: Map<string, PlaceStep>): Place[] {
  const counts = new Map<string, { shown: number; all: number }>();
  const met = new Set<string>();
  for (const t of threads) {
    // A closed row is a place to look at only while something open stands there.
    if (t.closed || met.has(`${t.id} ${t.at}`)) continue;
    met.add(`${t.id} ${t.at}`);
    for (const s of t.steps) {
      if (!seen.has(s.id) || seen.get(s.id)!.label !== s.label) seen.set(s.id, s);
      const c = counts.get(s.id) ?? { shown: 0, all: 0 };
      if (t.needs) { c.all++; if (!isHidden(t.at, hidden)) c.shown++; }
      counts.set(s.id, c);
    }
  }
  const byParent = new Map<string, Place[]>();
  for (const s of seen.values()) {
    const cut = s.id.lastIndexOf('/');
    const parent = cut < 0 ? '' : s.id.slice(0, cut);
    const c = counts.get(s.id);
    const place: Place = { id: s.id, label: s.label, count: c ? c.shown || c.all : 0, kids: [] };
    const level = byParent.get(parent);
    if (level) level.push(place); else byParent.set(parent, [place]);
  }
  const own = (p: Place) => (p.id === PLACE_OWN || p.id.endsWith(`/${PLACE_OWN}`) ? 0 : 1);
  const ordered = (parent: string): Place[] => {
    const level = byParent.get(parent) ?? [];
    for (const p of level.filter((x) => !rank.has(x.id)).sort((a, b) => own(a) - own(b) || b.count - a.count || a.label.localeCompare(b.label))) rank.set(p.id, rank.size);
    level.sort((a, b) => rank.get(a.id)! - rank.get(b.id)!);
    for (const p of level) p.kids = ordered(p.id);
    return level;
  };
  return ordered('');
}

const find = (tree: readonly Place[], id: string): Place | undefined => {
  for (const p of tree) { if (p.id === id) return p; if (covers(p.id, id)) return find(p.kids, id); }
  return undefined;
};
export const placeAt = find;

/** The first places below that differ, past every level that holds only one: with two or more, the place opens. */
export function kidsOf(p: Place): Place[] {
  let kids = p.kids;
  while (kids.length === 1) kids = kids[0]!.kids;
  return kids;
}

/** How many places he hid that are here now. One whose last thread left stays hidden and is no row to count. */
export const hiddenPlaces = (tree: readonly Place[], hidden: readonly string[]): number => hidden.filter((h) => find(tree, h)).length;

/** What he hid of the place he looks at shown again; the rest stays hidden. */
export const showHiddenHere = (c: PlaceChoice): PlaceChoice =>
  ({ ...c, hidden: c.only === null ? [] : c.hidden.filter((h) => !covers(c.only!, h) && !covers(h, c.only!)) });

/** Shown whole, in part, or not at all (his ticks). */
export function placeTick(p: Place, hidden: readonly string[]): 'all' | 'some' | 'none' {
  if (isHidden(p.id, hidden)) return 'none';
  if (!p.kids.length) return 'all';
  const kids = p.kids.map((k) => placeTick(k, hidden));
  return kids.every((k) => k === 'all') ? 'all' : kids.every((k) => k === 'none') ? 'none' : 'some';
}

/** His press on a place's tick. A place he is looking at that he hides is no longer looked at. */
export function tickPlace(c: PlaceChoice, tree: readonly Place[], id: string): PlaceChoice {
  const place = find(tree, id);
  if (!place) return c;
  if (placeTick(place, c.hidden) === 'all') {
    const hidden = c.hidden.filter((h) => !covers(id, h)).concat(id);
    return { ...c, hidden, only: c.only !== null && covers(id, c.only) ? null : c.only };
  }
  // Shown again: out of the list, and out of what holds it, whose other places stay hidden.
  const hidden = c.hidden.filter((h) => !covers(id, h) && !covers(h, id));
  for (const h of c.hidden) {
    if (h === id || !covers(h, id)) continue;
    for (let at = find(tree, h); at && at.id !== id; at = at.kids.find((k) => covers(k.id, id))) hidden.push(...at.kids.filter((k) => !covers(k.id, id)).map((k) => k.id));
  }
  return { ...c, hidden };
}

/** The choice that brings a thread at `at` into view, changed as little as can be: a link or a jump goes to it. */
export function choiceShowing(c: PlaceChoice, at: string): PlaceChoice {
  const all: PlaceChoice = { ...c, only: null, kind: 'all' };
  return placeShows(at, all) ? all : { ...all, only: at };
}

/** How many threads that need him his ticks leave out of the place he looks at. */
export const hiddenHere = (threads: readonly PlacedThread[], c: PlaceChoice): number =>
  new Set(threads.filter((t) => t.needs && !t.closed && isHidden(t.at, c.hidden) && !placeShows(t.at, c) && (c.only === null || covers(c.only, t.at))).map((t) => t.id)).size;
