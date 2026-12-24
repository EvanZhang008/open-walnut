/**
 * What is new to him in the Time view, both ways (experiment threads_time_view): nothing he looks at moves
 * when words come, so the one dot at the top says there is something he has not had in view. New is an item
 * that came in for him, or newer words of the node in one he had; never his own words, and never one he has
 * read. It stays new until he has it in view, also while he is in another view of the list.
 */
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import type { OrgThread } from '@/api/org-threads';
import { useHeldState } from '@/hooks/held-state';
import { scrollBoxOf } from '@/utils/open-at-newest';
import { TopDot } from './FeedDots';
import { PLACES_MAX } from './thread-cards-tree-model';
import { newsAt } from './thread-time-model';
import { viewOf } from './useFeedHold';

/** One item of the list, as the dot reads it. */
export interface NewsItem {
  id: string;
  /** When the node's newest words on it came; '' for none. */
  said: string;
  /** He has nothing to read or decide on it. */
  quiet: boolean;
  /** It asks him to decide: the dot is red, as every other dot of a decision; else the grey of words to read. */
  decides: boolean;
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
 * it, so what came while he was away is new. `itemOf`: an item as drawn, null while it is not.
 */
export function useNews(name: string, list: readonly NewsItem[], root: RefObject<HTMLElement | null>, itemOf: (id: string) => Element | null, back: boolean): { unseen: ReadonlySet<string>; clear: () => void } {
  const [had] = useState(() => (back ? hadOf.get(name) : undefined));
  const said = useRef<ReadonlyMap<string, string> | null>(had?.said ?? null);
  const [unseen, unseenNow, setUnseen] = useHeldState<ReadonlySet<string>>(() => had?.unseen ?? new Set<string>(), (held, next) => (same(held, next) ? held : next));
  useLayoutEffect(() => {
    const before = said.current;
    said.current = new Map(list.map((c) => [c.id, c.said]));
    setUnseen(new Set([...unseenNow.current, ...(before ? list.filter((c) => !c.quiet && before.get(c.id) !== c.said).map((c) => c.id) : [])]));
  }, [list]); // eslint-disable-line react-hooks/exhaustive-deps -- the held state's own
  useLayoutEffect(() => keep(name, { said: said.current ?? new Map(), unseen: unseenNow.current }));
  useEffect(() => {
    const box = scrollBoxOf(root.current);
    if (!box || !unseen.size) return undefined;
    const quiet = new Set(list.filter((c) => c.quiet).map((c) => c.id));
    const here = new Set(list.map((c) => c.id));
    const read = () => {
      if (!box.clientHeight || !root.current) return;
      const view = viewOf(root.current);
      setUnseen(new Set([...unseenNow.current].filter((id) => { const r = itemOf(id)?.getBoundingClientRect(); return here.has(id) && !quiet.has(id) && !(r && hadIn(r, view)); })));
    };
    read();
    box.addEventListener('scroll', read, { passive: true });
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(read);
    ro?.observe(box, { box: 'border-box' });
    return () => { ro?.disconnect(); box.removeEventListener('scroll', read); };
  }, [root, list, unseen]); // eslint-disable-line react-hooks/exhaustive-deps -- itemOf reads the drawn list alone
  return { unseen, clear: () => setUnseen(new Set()) };
}

/** The one dot at the top of the Time view while something is new to him. `onGo`: where its press goes; else to the first of them. */
export function NewsDot({ list, unseen, root, onGo }: { list: readonly NewsItem[]; unseen: ReadonlySet<string>; root: RefObject<HTMLElement | null>; onGo?: () => void }) {
  const first = list.find((c) => unseen.has(c.id));
  if (!first) return null;
  return <div className="thread-feed-layer" data-feed-layer=""><TopDot root={root} id={first.id} decides={list.some((c) => c.decides && unseen.has(c.id))} {...(onGo ? { onGo } : {})} /></div>;
}

/** By thread: the dot of its cards, in the order they are drawn. `forHim`: whether a thread has something for him. */
export function ThreadNews({ name, threads, root, forHim }: { name: string; threads: readonly OrgThread[]; root: RefObject<HTMLElement | null>; forHim: (t: OrgThread) => boolean }) {
  const list = threads.map((t) => ({ id: t.id, said: newsAt(t), quiet: !forHim(t), decides: t.state === 'needs' }));
  // The same list until what it says changes: the parent draws again on every tick of its clock.
  const sig = list.map((c) => `${c.id} ${c.said} ${c.quiet}`).join('\n');
  const [held, setHeld] = useState({ sig, list });
  if (held.sig !== sig) setHeld({ sig, list });
  const itemOf = (id: string) => root.current?.querySelector(`[data-testid="org-thread"][data-thread-id="${CSS.escape(id)}"]:not([data-copy])`) ?? null;
  const { unseen } = useNews(`${name}/thread`, held.list, root, itemOf, true);
  return <NewsDot list={held.list} unseen={unseen} root={root} />;
}
