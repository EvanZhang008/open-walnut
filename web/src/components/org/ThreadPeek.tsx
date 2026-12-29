/**
 * The window's opener of a thread clicked where nothing closer opens it (experiment
 * threads_ref_cards, utils/thread-open-here.ts): the card above a chat, a search's rows, a merged
 * row, a letter, a notice. The thread's whole card (ThreadRefCard.tsx) floats beside what he
 * clicked; nothing leaves for the task that owns it. When that task's Threads stand beside the very
 * chat he clicked in, its card there is brought into view instead, as before. One per window
 * (ThreadPeekHost.tsx). It closes when a task opens over the page, the thread's own included.
 */
import { useEffect, useRef, useState } from 'react';
import { NoticeClose } from '@/components/common/NoticeClose';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { useYieldsToTaskOpen } from '@/hooks/useOpenTask';
import { lookThreadRef } from '@/components/sessions/thread-refs-store';
import { log } from '@/utils/log';
import { setThreadOpenHere } from '@/utils/thread-open-here';
import { THREAD_LINK_NOTES, showThreadLinkNote } from '@/utils/thread-link-open';
import { ThreadFloat } from './ThreadFloat';
import { ThreadRefCard } from './ThreadRefCard';
import { askThreadFocus } from './thread-focus';
import { shownThreadsPane } from './threads-pane-shown';
import { showMergedHere } from './thread-merged-show';

interface Peek { n: number; id: string; viewer: string; node: string; below: boolean; rect: DOMRect; back: HTMLElement | null; pane: HTMLElement | null }

/** The widest the card floats; a phone's is the window's width, less a gap at each side. */
const WIDTH = 640;
const GAP = 8;
const widthNow = (pane: HTMLElement | null) => Math.min(WIDTH, (pane?.isConnected && pane.clientWidth) || Infinity, window.innerWidth - 2 * GAP);

/** The task whose Threads he clicked in, when the place says it: its leader's way of replying needs it. */
const viewerOf = (from: HTMLElement | null): string => from?.closest<HTMLElement>('[data-threads-node]')?.dataset.threadsNode ?? '';

export function ThreadPeek() {
  const [peek, setPeek] = useState<Peek | null>(null);
  const asks = useRef(0);
  const close = useLeanCallback(() => setPeek(null), []);
  useEffect(() => {
    setThreadOpenHere((threadId, from) => {
      if (showMergedHere(threadId, from)) return;
      const n = asks.current += 1;
      // Taken now: a redraw of the text takes the clicked link off the page.
      const rect = from?.getBoundingClientRect() ?? new DOMRect(window.innerWidth / 2 - WIDTH / 2, window.innerHeight / 5, WIDTH, 0);
      const viewer = viewerOf(from);
      const panel = from?.closest('.session-panel') ?? null;
      const threadsPane = from?.closest<HTMLElement>('.session-threads-pane') ?? null;
      from?.setAttribute('aria-busy', 'true');
      void lookThreadRef(viewer, threadId).then((row) => {
        from?.removeAttribute('aria-busy');
        if (asks.current !== n) return;
        if (!row?.task_id || !row.thread_id || row.gone) {
          const why = !row ? 'failed' : row.gone ? 'gone' : 'missing';
          log.info('thread-refs', 'thread not opened in place', { threadId, why });
          showThreadLinkNote(rect, THREAD_LINK_NOTES[why]);
          return;
        }
        const pane = panel ? shownThreadsPane(row.task_id) : null;
        if (pane && pane.closest('.session-panel') === panel) { askThreadFocus(row.task_id, row.thread_id); return; }
        log.info('thread-refs', 'thread opened where he clicked', { threadId: row.thread_id, owner: row.task_id, viewer });
        setPeek({ n, id: row.thread_id, viewer, node: row.task_id, below: !!row.below, rect, back: from, pane: threadsPane });
      });
    });
    return () => setThreadOpenHere(null);
  }, []);
  if (!peek) return null;
  return <PeekCard key={peek.n} peek={peek} onClose={close} />;
}

function PeekCard({ peek, onClose }: { peek: Peek; onClose: () => void }) {
  useYieldsToTaskOpen(onClose);
  // Where the link stood at his click: the link itself may leave the page with a redraw.
  const spot = useRef<HTMLSpanElement>(null);
  // Inside the Threads pane he clicked in, never over the chat beside it. The pane, not the list: a short list is no taller than its cards.
  const bounds = useRef(peek.pane);
  const [width, setWidth] = useState<number | null>(null);
  useEffect(() => {
    const measure = () => setWidth(widthNow(peek.pane));
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [peek.pane]);
  const { rect } = peek;
  return (
    <>
      <span ref={spot} aria-hidden="true" className="thread-peek-spot" style={{ top: rect.top, left: rect.left, width: rect.width, height: rect.height }} />
      <ThreadFloat testId="thread-peek" anchorRef={spot} {...(peek.pane ? { boundsRef: bounds } : {})} width={width} since="" threadId={peek.id} title="Thread"
        onClose={(reason) => { onClose(); if (reason === 'escape' && peek.back?.isConnected) peek.back.focus({ preventScroll: true }); }}>
        <ThreadRefCard viewer={peek.viewer} node={peek.node} id={peek.id} below={peek.below} end={<NoticeClose onClose={onClose} label="Close this card" testId="thread-peek-close" />} />
      </ThreadFloat>
    </>
  );
}
