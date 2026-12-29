/**
 * The whole card of a watched thread, under the key he pressed in the bar (ThreadWatchBar.tsx, watched-card-open.ts). One per
 * window, mounted beside the clicked-thread card (ThreadPeekHost.tsx), and like it closed when a task opens over the page.
 */
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { NoticeClose } from '@/components/common/NoticeClose';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { useYieldsToTaskOpen } from '@/hooks/useOpenTask';
import { newsIn } from './land-on-decision';
import { ThreadFloat } from './ThreadFloat';
import { ThreadRefCard } from './ThreadRefCard';
import { openWatched, useWatchedOpen, type WatchedOpen } from './watched-card-open';

/** As wide as a thread link's card (ThreadPeek.tsx), with a gap to the pane's edges. */
const CARD_PX = 640;
const EDGE_PX = 8;
const widthIn = (pane: HTMLElement | null) => Math.min(CARD_PX, (pane?.clientWidth || Infinity) - 2 * EDGE_PX, window.innerWidth - 2 * EDGE_PX);

export function WatchedCard() {
  const open = useWatchedOpen();
  return open ? <Card open={open} /> : null;
}

/** What came while the card was open was in front of him as he left it: the new messages in the float's view, or a new line in the card's head. */
function sawNews(root: HTMLElement | null, since: string): boolean {
  const box = root?.closest<HTMLElement>('.top-row-float'), card = box?.querySelector<HTMLElement>('.org-thread');
  if (!box || !card || document.visibilityState !== 'visible') return false;
  const view = box.getBoundingClientRect(), fresh = newsIn(card, since);
  return fresh.every((el) => { const r = el.getBoundingClientRect(); return r.top < view.bottom - 1 && r.bottom > view.top + 1; });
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
    return () => { const since = open.news(); if (since && sawNews(el, since)) open.seen(); };
  }, [open]);
  const yields = useLeanCallback(() => openWatched(null), []);
  useYieldsToTaskOpen(yields);
  return (
    <ThreadFloat testId="thread-watch-card" anchorRef={refs.at} insideRef={refs.bar} boundsRef={refs.pane} width={width} since={open.since} threadId={id} title="Watched thread" onClose={close}>
      <span ref={root} hidden />
      <ThreadRefCard key={id} viewer={viewer} node={node} id={id} below={viewer !== node} end={<NoticeClose onClose={() => close('close')} label="Close this card" testId="thread-watch-close" />} />
    </ThreadFloat>
  );
}
