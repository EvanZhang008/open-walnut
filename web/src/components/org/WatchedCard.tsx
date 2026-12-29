/**
 * The whole card of a watched thread, under the key he pressed in the bar (ThreadWatchBar.tsx, watched-card-open.ts). One per
 * window, mounted beside the clicked-thread card (ThreadPeekHost.tsx), and like it closed when a task opens over the page.
 */
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { NoticeClose } from '@/components/common/NoticeClose';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { useYieldsToTaskOpen } from '@/hooks/useOpenTask';
import { frameLater } from '@/utils/frame-later';
import { whenPressServed } from '@/utils/press-served';
import { pinnedOf } from './keys-below';
import { FADE_PX, newsIn, newsKey, REQUEST_KEYS } from './land-on-decision';
import { ThreadFloat } from './ThreadFloat';
import { ThreadRefCard } from './ThreadRefCard';
import { hadInSight, onLeaving, openWatched, useWatchedOpen, type WatchedOpen } from './watched-card-open';

/** As wide as a thread link's card (ThreadPeek.tsx), with a gap to the pane's edges. */
const CARD_PX = 640;
const EDGE_PX = 8;
/** A line of a message: less of it in view is not read. */
const LINE_PX = 20;
/** The card stands still this long before what it shows counts as seen. */
const SETTLED_MS = 120;
/** A new message the card does not draw is still on its way (a task below is read as its card opens); past this it is one the card has folded away. */
const NOT_DRAWN_MS = 3000;
const widthIn = (pane: HTMLElement | null) => Math.min(CARD_PX, (pane?.clientWidth || Infinity) - 2 * EDGE_PX, window.innerWidth - 2 * EDGE_PX);

export function WatchedCard() {
  const open = useWatchedOpen();
  return open ? <Card open={open} /> : null;
}

/** What still waits behind "1 new" on a lighter card (thread-light-news.tsx). */
const NEWS_KEY = '[data-testid="thread-light-news"]';
/** What the card pins under a message's words. */
const PINNED_UNDER = `${REQUEST_KEYS}, .is-card-field, .ask-card-answer, .org-thread-actions`;
/** Each line of words in `el`, as it is drawn; one of pictures alone: its box, a line of it at a time. */
function* linesOf(el: HTMLElement): Generator<{ of: Element; left: number; top: number; bottom: number }> {
  const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT), range = document.createRange();
  let any = false;
  for (let node = walk.nextNode(); node; node = walk.nextNode()) {
    if (!node.nodeValue?.trim()) continue;
    range.selectNodeContents(node);
    for (const r of range.getClientRects()) if (r.height >= LINE_PX / 2 && r.width > 1) { any = true; yield { of: node.parentElement!, left: r.left, top: r.top, bottom: r.bottom }; }
  }
  if (any) return;
  const r = el.getBoundingClientRect(), line = Math.min(LINE_PX, r.height);
  for (let y = r.top; line > 0 && y + line <= r.bottom + 0.5; y += line) yield { of: el, left: r.left, top: y, bottom: y + line };
}
/** A whole line of `el` is what the float shows there: nothing pinned lies over it, nor fades it: the card's rows, its Request's own or the close key's.
 * Only the float's own parts are asked: the menu he picks the next thread in has its backdrop over all of it. */
function lineInSight(box: HTMLElement, el: HTMLElement, top: number, end: number): boolean {
  const all = el.getBoundingClientRect();
  if (all.bottom <= top || all.top >= end) return false;
  for (const line of linesOf(el)) {
    if (line.top < top - 0.5) continue;
    if (line.bottom > end + 0.5) return false;
    const at = (y: number) => document.elementsFromPoint(line.left + 2, y).find((h) => box.contains(h));
    const pin = (hit: Element | undefined) => { const row = hit?.closest(PINNED_UNDER); return row && !row.contains(line.of) ? row : null; };
    const shows = (y: number) => { const hit = at(y); return !!hit && el.contains(hit) && !pin(hit); };
    if (!shows(line.top + 1) || !shows(line.bottom - 1)) continue;
    // Its own row stands right under its last line; another's there fades it.
    const under = pin(at(line.bottom + FADE_PX - 4));
    if (!under || el.contains(under)) return true;
  }
  return false;
}
/** What is new on the open card and in front of him now goes with what he has had in sight; whether that is all of it. No message new: the line in its head is. `awaits`: one is new, so a card with none has not got it yet. */
function sawNews(root: HTMLElement | null, id: string, since: string, awaits: boolean): boolean {
  const box = root?.closest<HTMLElement>('.top-row-float'), card = box?.querySelector<HTMLElement>('.org-thread');
  if (!box || !card || document.visibilityState !== 'visible') return false;
  const view = box.getBoundingClientRect(), { under, foot } = pinnedOf(card), end = Math.min(view.bottom, foot), had = hadInSight(id);
  const news = newsIn(card, since);
  if (!news.length && awaits) return false;
  const left = news.filter((el) => {
    if (had.has(newsKey(el))) return false;
    if (!lineInSight(box, el, view.top + under, end)) return true;
    had.add(newsKey(el));
    return false;
  });
  return !left.length && !box.querySelector(NEWS_KEY);
}

function Card({ open }: { open: WatchedOpen }) {
  const { id, viewer, node, at, bar, pane } = open;
  const [width, setWidth] = useState<number | null>(null);
  const refs = useMemo(() => ({ at: { current: at }, bar: { current: bar }, pane: { current: pane } }), [at, bar, pane]);
  useLayoutEffect(() => {
    const measure = () => setWidth(widthIn(pane));
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [pane]);
  const close = useLeanCallback((reason: string) => {
    // Its key left the bar (he closed the thread here, or stopped watching it): the card stays where it is, its Undo in reach, until he closes it.
    if (reason === 'anchor' && bar?.isConnected && bar.offsetWidth > 0) return;
    openWatched(null);
    if (reason !== 'outside' && reason !== 'anchor' && at.isConnected) at.focus({ preventScroll: true });
  }, [at, bar]);
  // Its dot goes once all that was new as he opened it has been in sight (2026-12-29: it went on the press, the newest words below the
  // card's end); for what came while he had it open, as he leaves it, whichever way (another key, x, Escape, a press outside).
  const root = useRef<HTMLSpanElement>(null);
  // As he opened it: what he sees from here on moves nothing under his eyes.
  const had = useMemo(() => new Set(hadInSight(open.id)), [open]);
  useLayoutEffect(() => {
    const el = root.current;
    // Its key pressed again while something new waits behind "1 new": that is what he asks for (ThreadFloat.tsx brings it up).
    if (open.again) el?.closest('.top-row-float')?.querySelector<HTMLElement>(NEWS_KEY)?.click();
    const box = el?.closest<HTMLElement>('.top-row-float');
    let opened = !!open.since, gone = false, late = false;
    const saw = () => { const since = open.news(); return !!since && sawNews(el, id, since, !late && open.words()); };
    const look = () => { if (saw() && opened) { opened = false; open.seen(); } };
    // Where he scrolls, at once; what the card still settles into, once it stands.
    const scrolled = frameLater(look);
    let still: ReturnType<typeof setTimeout> | undefined;
    const settled = () => { clearTimeout(still); still = setTimeout(() => whenPressServed('watched card', open, () => { if (!gone) look(); }), SETTLED_MS); };
    const drawn = setTimeout(() => { late = true; settled(); }, NOT_DRAWN_MS);
    const sizes = new ResizeObserver(settled);
    if (box) for (const part of [box, ...box.children]) sizes.observe(part);
    settled();
    box?.addEventListener('scroll', scrolled, { passive: true });
    const stop = onLeaving(() => { if (saw()) open.seen(); });
    return () => { gone = true; stop(); sizes.disconnect(); clearTimeout(still); clearTimeout(drawn); scrolled.cancel(); box?.removeEventListener('scroll', scrolled); };
  }, [open, id]);
  const yields = useLeanCallback(() => openWatched(null), []);
  useYieldsToTaskOpen(yields);
  return (
    <ThreadFloat testId="thread-watch-card" anchorRef={refs.at} insideRef={refs.bar} boundsRef={refs.pane} width={width} since={open.since} had={had} threadId={id} title="Watched thread" onClose={close}>
      <ThreadRefCard key={id} viewer={viewer} node={node} id={id} below={viewer !== node} end={<NoticeClose onClose={() => close('close')} label="Close this card" testId="thread-watch-close" />} />
      <span ref={root} hidden />
    </ThreadFloat>
  );
}
