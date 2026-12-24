/**
 * The dots of a Threads list that keeps still (experiment threads_feed_stable, useFeedHold.ts): the
 * one plain red dot (UI rule 17: no number, no word) at the place where cards wait to land, and the
 * one at the top edge of the list for a card for him that landed above the view. Each is a real
 * button (the keyboard reaches it; its label says what it does, and the app's hover tip shows the same
 * words on hover and keyboard focus, no text always on) positioned out of the layout, so it adds
 * nothing to any row or gap: absolute, against the list's root (.org-threads.is-feed-stable), in the
 * middle of the list's width. A place dot sits in the middle of the gap between the card before the
 * place and whatever follows it (the next card, or the next row below the list); the top dot at the
 * view's top edge.
 *
 * A dot among drawn cards is drawn in the list itself, where the cards will land (its place in the
 * keyboard's order too), and set between its neighbours; a dot for a section none of whose cards is
 * drawn yet sits in the root's layer, where that section will start.
 */
import { useEffect, useLayoutEffect, useRef, type ReactNode, type RefObject } from 'react';
import { installHoverTip } from '@/components/common/hover-tip';
import { frameLater } from '@/utils/frame-later';
import type { OrgThread } from '@/api/org-threads';
import { scrollCardToTop } from './thread-focus';
import { placeY, viewOf, type FeedHold, type FeedSections } from './useFeedHold';
import { scrollBoxOf } from '@/utils/open-at-newest';

/** What a place dot says (its name and its hover tip): one card waits there, or more. */
export const feedDotLabel = (n: number): string => (n > 1 ? 'Show new cards' : 'Show new card');
export const FEED_TOP_LABEL = 'Go to new card';
/** The key's height (.btn-icon.btn-sm): its middle is the place. */
const DOT_BOX = 24;

/** Put `el` with its middle at page height `y`, against its containing block. */
function setAt(el: HTMLElement, y: number | null): void {
  const cb = el.offsetParent as HTMLElement | null;
  if (y === null || !cb) { el.style.visibility = 'hidden'; return; }
  el.style.visibility = '';
  el.style.top = `${Math.round(y - cb.getBoundingClientRect().top - cb.clientTop + cb.scrollTop - DOT_BOX / 2)}px`;
}

/** Re-placed after every commit and whenever `watch` changes size. */
function usePlaced(ref: RefObject<HTMLElement | null>, watch: () => Element | null, at: () => number | null): void {
  useLayoutEffect(() => { if (ref.current) setAt(ref.current, at()); });
  useLayoutEffect(() => {
    const el = ref.current;
    const target = watch();
    if (!el || !target || typeof ResizeObserver === 'undefined') return;
    // A frame later: the write moves the dot, which the observed box holds (resize-observer-writes-ratchet).
    const later = frameLater(() => setAt(el, at()));
    const ro = new ResizeObserver(later);
    ro.observe(target);
    return () => { ro.disconnect(); later.cancel(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the watched box is found once per mount
  }, []);
}

function DotButton({ label, testId, ids, onClick, grey }: { label: string; testId: string; ids: string; onClick: () => void; grey?: boolean }) {
  useEffect(installHoverTip, []);
  return (
    <button type="button" className="btn btn-ghost btn-icon btn-sm" aria-label={label} data-hover-tip={label} data-testid={testId} data-ids={ids} onClick={onClick}>
      <i className={`task-unread-dot${grey ? ' is-read' : ''}`} aria-hidden="true" />
    </button>
  );
}

const shownBox = (el: Element | null | undefined) => (el && el.getClientRects().length && el.getBoundingClientRect().height > 0 ? el.getBoundingClientRect() : null);

/** What follows `el` on the page below it: its next drawn sibling, else its list's, up to the list's root (the dots' own layer left out). */
function nextBelow(el: Element): DOMRect | null {
  for (let at: Element | null = el; at && !at.matches('.org-threads'); at = at.parentElement) {
    for (let n = at.nextElementSibling; n; n = n.nextElementSibling) {
      if (n.hasAttribute('data-feed-layer') || n.classList.contains('thread-feed-dot')) continue;
      const r = shownBox(n);
      if (r) return r;
    }
  }
  return null;
}

/** The middle of the gap between the row before a dot and what follows it. Pure but for the page. */
export function dotGapY(el: Element): number | null {
  const prev = shownBox(el.previousElementSibling);
  const next = nextBelow(el);
  return prev && next ? (prev.bottom + next.top) / 2 : prev ? prev.bottom + 3 : next ? next.top - 3 : null;
}

/** A dot among the drawn cards of a list: in the gap after the row before it. */
function DotInList({ ids, onLand }: { ids: string[]; onLand: () => void }) {
  const ref = useRef<HTMLLIElement>(null);
  usePlaced(ref, () => ref.current?.parentElement ?? null, () => (ref.current ? dotGapY(ref.current) : null));
  return <li ref={ref} className="thread-feed-dot" role="presentation"><DotButton label={feedDotLabel(ids.length)} testId="thread-feed-dot" ids={ids.join(',')} onClick={onLand} /></li>;
}

/**
 * The cards of one section as drawn: the waiting ones left out, and one dot at the place of each run
 * of waiting cards that has a drawn card beside it (FeedSections' layer draws the others).
 */
export function feedItems(list: readonly OrgThread[], feed: FeedHold | null | undefined, card: (t: OrgThread) => ReactNode): ReactNode[] {
  if (!feed?.waiting.size) return list.map((t) => card(t));
  const out: ReactNode[] = [];
  let run: string[] = [];
  const end = (hasDrawn: boolean) => {
    if (run.length && hasDrawn) { const ids = run; out.push(<DotInList key={`dot-${ids[0]}`} ids={ids} onLand={() => feed.land(ids)} />); }
    run = [];
  };
  const anyDrawn = list.some((t) => !feed.waiting.has(t.id));
  for (const t of list) {
    if (feed.waiting.has(t.id)) { run.push(t.id); continue; }
    end(true);
    out.push(card(t));
  }
  end(anyDrawn);
  return out;
}

/** One dot of the layer, where an empty section will start. */
function DotInLayer({ root, sections, place, ids, onLand }: { root: RefObject<HTMLElement | null> } & { sections: FeedSections; place: FeedHold['dots'][number]['place']; ids: string[]; onLand: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  usePlaced(ref, () => root.current, () => (root.current ? placeY(root.current, place, sections) : null));
  return <div ref={ref} className="thread-feed-dot"><DotButton label={feedDotLabel(ids.length)} testId="thread-feed-dot" ids={ids.join(',')} onClick={onLand} /></div>;
}

/** The dot at the top edge of the view, kept there while he scrolls (one write a frame). `onGo`: where its press goes (the Time view's: its very top); else to the card `id`. `decides` false: what is new asks him nothing, so the dot is the grey of words to read. */
export function TopDot({ root, id, onSeen, onGo, decides = true }: { root: RefObject<HTMLElement | null>; id: string; onSeen?: (id: string) => void; onGo?: () => void; decides?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const at = () => (root.current ? viewOf(root.current).top + DOT_BOX / 2 : null);
  usePlaced(ref, () => root.current, at);
  useLayoutEffect(() => {
    const box = scrollBoxOf(root.current);
    if (!box) return;
    let frame = 0;
    const move = () => { if (!frame) frame = requestAnimationFrame(() => { frame = 0; if (ref.current) setAt(ref.current, at()); }); };
    box.addEventListener('scroll', move, { passive: true });
    return () => { cancelAnimationFrame(frame); box.removeEventListener('scroll', move); };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one box per mount
  }, []);
  const go = () => { if (onGo) { onGo(); return; } if (root.current) scrollCardToTop(root.current, id); onSeen?.(id); };
  return <div ref={ref} className="thread-feed-dot is-top"><DotButton label={FEED_TOP_LABEL} testId="thread-feed-top-dot" ids={id} onClick={go} grey={!decides} /></div>;
}

/** The root's layer: the top dot, and the dots of sections with no card drawn yet. */
export function FeedLayer({ root, feed: held, sections, noTop }: { root: RefObject<HTMLElement | null>; feed: FeedHold | null; sections: FeedSections | null; /** The list says what is new above with a dot of its own (the Time view: thread-news.tsx). */ noTop?: boolean }) {
  const feed = held && noTop && held.above ? { ...held, above: null } : held;
  if (!feed || !sections) return null;
  const lone = feed.dots.filter((d) => !d.place.after && !d.place.before);
  if (!lone.length && !feed.above) return null;
  return (
    <div className="thread-feed-layer" data-feed-layer="">
      {feed.above && <TopDot key={feed.above} root={root} id={feed.above} onSeen={feed.seen} />}
      {lone.map((d) => <DotInLayer key={d.key} root={root} sections={sections} place={d.place} ids={d.ids} onLand={() => feed.land(d.ids)} />)}
    </div>
  );
}
