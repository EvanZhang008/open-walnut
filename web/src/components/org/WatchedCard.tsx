/**
 * The whole card of a watched thread, under the key he pressed in the bar (ThreadWatchBar.tsx, watched-card-open.ts). One per
 * window, mounted beside the clicked-thread card (ThreadPeekHost.tsx), and like it closed when a task opens over the page.
 */
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { NoticeClose } from '@/components/common/NoticeClose';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { useYieldsToTaskOpen } from '@/hooks/useOpenTask';
import { pinnedOf } from './keys-below';
import { newsIn } from './land-on-decision';
import { ThreadFloat } from './ThreadFloat';
import { ThreadRefCard } from './ThreadRefCard';
import { onLeaving, openWatched, useWatchedOpen, type WatchedOpen } from './watched-card-open';

/** As wide as a thread link's card (ThreadPeek.tsx), with a gap to the pane's edges. */
const CARD_PX = 640;
const EDGE_PX = 8;
/** A line of a message: less of it in view is not read. */
const LINE_PX = 20;
const widthIn = (pane: HTMLElement | null) => Math.min(CARD_PX, (pane?.clientWidth || Infinity) - 2 * EDGE_PX, window.innerWidth - 2 * EDGE_PX);

export function WatchedCard() {
  const open = useWatchedOpen();
  return open ? <Card open={open} /> : null;
}

/** What still waits behind "1 new" on a lighter card (thread-light-news.tsx). */
const NEWS_KEY = '[data-testid="thread-light-news"]';
/** A whole line of `el` is what the float shows there: nothing pinned lies over it, the card's rows, its Request's own or the close key's.
 * Only the float's own parts are asked: the menu he picks the next thread in has its backdrop over all of it. */
function lineInSight(box: HTMLElement, el: HTMLElement, top: number, end: number): boolean {
  const r = el.getBoundingClientRect(), x = r.left + Math.min(8, r.width / 2), line = Math.min(LINE_PX, r.height);
  const shows = (y: number) => { const hit = document.elementsFromPoint(x, y).find((h) => box.contains(h)); return !!hit && el.contains(hit); };
  for (let y = Math.max(r.top, top); y + line <= Math.min(r.bottom, end) + 0.5; y += line) if (shows(y + 1) && shows(y + line - 1)) return true;
  return false;
}
/** What came while the card was open was in front of him as he left it: each new message has a line in sight; no message new, the line in its head is. */
function sawNews(root: HTMLElement | null, since: string): boolean {
  const box = root?.closest<HTMLElement>('.top-row-float'), card = box?.querySelector<HTMLElement>('.org-thread');
  if (!box || !card || document.visibilityState !== 'visible') return false;
  if (box.querySelector(NEWS_KEY)) return false;
  const view = box.getBoundingClientRect(), { under, foot } = pinnedOf(card), end = Math.min(view.bottom, foot);
  return newsIn(card, since).every((el) => lineInSight(box, el, view.top + under, end));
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
  // Its dot goes for what came while he had it open, whichever way he leaves it (another key, x, Escape, a press outside).
  const root = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const el = root.current;
    // Its key pressed again while something new waits behind "1 new": that is what he asks for (ThreadFloat.tsx brings it up).
    if (open.again) el?.closest('.top-row-float')?.querySelector<HTMLElement>(NEWS_KEY)?.click();
    return onLeaving(() => { const since = open.news(); if (since && sawNews(el, since)) open.seen(); });
  }, [open]);
  const yields = useLeanCallback(() => openWatched(null), []);
  useYieldsToTaskOpen(yields);
  return (
    <ThreadFloat testId="thread-watch-card" anchorRef={refs.at} insideRef={refs.bar} boundsRef={refs.pane} width={width} since={open.since} threadId={id} title="Watched thread" onClose={close}>
      <ThreadRefCard key={id} viewer={viewer} node={node} id={id} below={viewer !== node} end={<NoticeClose onClose={() => close('close')} label="Close this card" testId="thread-watch-close" />} />
      <span ref={root} hidden />
    </ThreadFloat>
  );
}
