/**
 * What is new to him in the Time view, both ways (experiment threads_time_view): nothing he looks at moves
 * when words come, so the one dot at the top says there is something he has not had in view. New is an item
 * that came in for him, or newer words of the node in one he had; never his own words, and never one he has
 * read. It stays new until he has it in view, also while he is in another view of the list.
 */
import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import type { OrgThread } from '@/api/org-threads';
import { RouteShownSignalContext } from '@/contexts/RouteShownContext';
import { useHeldState } from '@/hooks/held-state';
import { tellKeeperOf } from '@/hooks/scroll-jump';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { frameLater } from '@/utils/frame-later';
import { scrollBoxOf } from '@/utils/open-at-newest';
import { markProgrammaticScroll } from '@/utils/programmatic-scroll';
import { TopDot } from './FeedDots';
import { CARD_ROWS } from './leave-motion-names';
import { listTopOf } from './shows-new-at-top';
import { PLACES_MAX } from './thread-cards-tree-model';
import { bringUnderBar } from './thread-focus';
import { STAND_IN } from './thread-list-read';
import { newsAt } from './thread-time-model';
import { newVisit, type TimeVisit } from './thread-by-time';
import { viewOf } from './useFeedHold';

/** One item of the list, as the dot reads it. */
export interface NewsItem {
  id: string;
  /** When the node's newest words on it came; '' for none. */
  said: string;
  /** He has nothing to read or decide on it. */
  quiet: boolean;
}

/** Less of its top than this in the view is not its head yet (px). */
const HEAD = 40;
/** He has had it in view: its head, or half of it (of the view, for a longer one). Its foot alone under the bar row says nothing of it. */
const hadIn = (r: DOMRect, view: { top: number; bottom: number }): boolean =>
  (r.top >= view.top - 1 && r.top < view.bottom - HEAD)
  || Math.min(r.bottom, view.bottom) - Math.max(r.top, view.top) >= Math.min(r.height, view.bottom - view.top) / 2;

/** Each list as he last had it, for as long as the page lives: when each item's words came, and which he has not had in view. */
interface Had { said: ReadonlyMap<string, string>; unseen: ReadonlySet<string> }
const hadOf = new Map<string, Had>();
const keep = (list: string, had: Had): void => {
  hadOf.delete(list);
  hadOf.set(list, had);
  if (hadOf.size > PLACES_MAX) hadOf.delete(hadOf.keys().next().value!);
};

const same = (a: ReadonlySet<string>, b: ReadonlySet<string>): boolean => a.size === b.size && [...b].every((id) => a.has(id));

/**
 * The ids of `list` new to him, and how to say he has them all. `name`: which list this is. `back`: he comes back to
 * it, so what came while he was away is new. `item`, `key`: an item as drawn, and the attribute that holds its id.
 */
export function useNews(name: string, list: readonly NewsItem[], root: RefObject<HTMLElement | null>, item: string, key: string, back: boolean): { unseen: ReadonlySet<string>; clear: () => void } {
  const [had] = useState(() => (back ? hadOf.get(name) : undefined));
  const said = useRef<ReadonlyMap<string, string> | null>(had?.said ?? null);
  const [unseen, unseenNow, setUnseen] = useHeldState<ReadonlySet<string>>(() => had?.unseen ?? new Set<string>(), (held, next) => (same(held, next) ? held : next));
  useLayoutEffect(() => {
    const before = said.current;
    // Words that came while there was nothing for him to do with them are new once there is (its state alone changed then).
    said.current = new Map(list.map((c) => [c.id, c.quiet ? before?.get(c.id) ?? c.said : c.said]));
    setUnseen(new Set([...unseenNow.current, ...(before ? list.filter((c) => !c.quiet && before.get(c.id) !== c.said).map((c) => c.id) : [])]));
  }, [list]); // eslint-disable-line react-hooks/exhaustive-deps -- the held state's own
  useLayoutEffect(() => keep(name, { said: said.current ?? new Map(), unseen: unseenNow.current }));
  useEffect(() => {
    const box = scrollBoxOf(root.current);
    if (!box || !unseen.size) return undefined;
    const quiet = new Set(list.filter((c) => c.quiet).map((c) => c.id));
    const here = new Set(list.map((c) => c.id));
    // In view at the last look, a frame ago. A card that comes in above is in view for a moment as its words are drawn, till the list's
    // keeper has put back what he reads: taken for seen then, it had no dot and he was told nothing. Seen is in view at two looks running.
    let last: ReadonlySet<string> = new Set();
    const read = () => {
      if (!box.clientHeight || !root.current) return;
      const view = viewOf(root.current);
      const now = new Set<string>();
      for (const el of root.current.querySelectorAll(item)) { const id = el.getAttribute(key); if (id && unseenNow.current.has(id) && hadIn(el.getBoundingClientRect(), view)) now.add(id); }
      const had = new Set([...now].filter((id) => last.has(id)));
      last = now;
      if (had.size < now.size) later();
      setUnseen(new Set([...unseenNow.current].filter((id) => here.has(id) && !quiet.has(id) && !had.has(id))));
    };
    // Once a frame, however fast he scrolls.
    const later = frameLater(read);
    read();
    box.addEventListener('scroll', later, { passive: true });
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(later);
    ro?.observe(box, { box: 'border-box' });
    return () => { ro?.disconnect(); box.removeEventListener('scroll', later); later.cancel(); };
  }, [root, list, unseen, item, key]); // eslint-disable-line react-hooks/exhaustive-deps -- the held state's own
  return { unseen, clear: () => setUnseen(new Set()) };
}

/** The list at its very top, its keeper told: his press on the dot. Where the list's own first rows (its older cards' line) leave the first card no room to show whole, as on a phone, that card under the bar. */
export function listToTop(root: HTMLElement | null): void {
  const box = scrollBoxOf(root);
  if (!box) return;
  tellKeeperOf(box);
  markProgrammaticScroll(box);
  box.scrollTop = 0;
  // Once the new order is drawn, in the frame that shows it.
  requestAnimationFrame(() => {
    // A card not drawn yet counts by its stand-in: else the first one drawn, somewhere down the list, was taken for the start.
    const first = root?.querySelector<HTMLElement>(`${CARD_ROWS}, ${STAND_IN}, .thread-time-item`);
    if (first && first.getBoundingClientRect().bottom > viewOf(first).bottom) bringUnderBar(root!, first);
    DOT_AT.set(box, box.scrollTop);
  });
}

/** Where the dot's last press left each list: its top, to him, though the rows above its first card are out of view. */
const DOT_AT = new WeakMap<Element, number>();

/** He is at the list's top: its very top, or where the dot took him. */
export function atListTop(root: HTMLElement | null): boolean {
  const box = scrollBoxOf(root);
  return listTopOf(root).atTop || (!!box && box.scrollTop <= (DOT_AT.get(box) ?? 0));
}

/**
 * By thread, the order made by time again (kept-order.ts `view`): at his press on the dot, and when he leaves the page
 * from the top (Home stays mounted behind the others). In between no card moves, however new its words are.
 */
export function useTimeTurn(root: RefObject<HTMLElement | null>, way: 'thread' | 'conversation' | null): { n: number; toTop: () => void; visit: TimeVisit | null } {
  const [n, setTurn] = useState(0);
  // His visit of the view: over once he picks another one, or leaves the page.
  const [left, setLeft] = useState(0);
  const visit = useMemo(() => (way ? newVisit() : null), [way, left]); // eslint-disable-line react-hooks/exhaustive-deps -- `left`: a new visit
  const shown = useContext(RouteShownSignalContext);
  useEffect(() => (way ? shown?.watch((here) => { if (here) return; setLeft((x) => x + 1); if (way === 'thread' && atListTop(root.current)) setTurn((x) => x + 1); }) : undefined), [shown, root, way]);
  return { n, visit, toTop: useLeanCallback(() => { setTurn((x) => x + 1); listToTop(root.current); }, []) };
}

/** The one dot at the top of the Time view while something is new to him. `onGo`: where its press goes. */
export function NewsDot({ list, unseen, root, onGo }: { list: readonly NewsItem[]; unseen: ReadonlySet<string>; root: RefObject<HTMLElement | null>; onGo: () => void }) {
  // The dot finds its list's scroll box as it mounts: a commit after the list, never with it.
  const [on, setOn] = useState(false);
  useEffect(() => setOn(true), []);
  const first = on ? list.find((c) => unseen.has(c.id)) : undefined;
  if (!first) return null;
  return <div className="thread-feed-layer" data-feed-layer=""><TopDot root={root} id={first.id} onGo={onGo} /></div>;
}

/** By thread: the dot of its cards, in the order they are drawn. `forHim`: whether a thread has something for him. */
export function ThreadNews({ name, threads, root, forHim, onGo }: { name: string; threads: readonly OrgThread[]; root: RefObject<HTMLElement | null>; forHim: (t: OrgThread) => boolean; onGo: () => void }) {
  const list = threads.map((t) => ({ id: t.id, said: newsAt(t), quiet: !forHim(t) }));
  // The same list until what it says changes: the parent draws again on every tick of its clock.
  const sig = list.map((c) => `${c.id} ${c.said} ${c.quiet}`).join('\n');
  const [held, setHeld] = useState({ sig, list });
  if (held.sig !== sig) setHeld({ sig, list });
  const { unseen, clear } = useNews(`${name}/thread`, held.list, root, '[data-testid="org-thread"]:not([data-copy])', 'data-thread-id', true);
  // Pressed, it has said it: gone at once, whatever the cards at the top turn out to be.
  return <NewsDot list={held.list} unseen={unseen} root={root} onGo={() => { clear(); onGo(); }} />;
}
