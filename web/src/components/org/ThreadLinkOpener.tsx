/**
 * The app's side of a thread id link (utils/id-links.ts, experiment thread_id_links), mounted once
 * per window (App.tsx). It hands the switch to the renderer (utils/thread-link-facts.ts: off, no
 * thread id links and the text is drawn as before), and, in the app's window, opens the thread a
 * click found (utils/thread-link-open.ts) the one way every link to a thread opens (open-thread.ts):
 * the Threads view of the task that holds it, scrolled to that card and marked, whether it is the
 * task whose chat the link is in or another one. A pop-out's clicks arrive on OPEN_THREAD_CHANNEL.
 */
import { useEffect } from 'react';
import { useExperimental } from '@/hooks/useExperimental';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { setThreadLinksOn } from '@/utils/thread-link-facts';
import { OPEN_THREAD_CHANNEL, OPEN_THREAD_EVENT, type ThreadOpenRequest } from '@/utils/thread-link-open';
import { useOpenThread } from './open-thread';

const THREAD_ID_RE = /^th-[0-9a-f]{6,32}$/;

function validRequest(x: unknown): ThreadOpenRequest | null {
  const r = x as Partial<ThreadOpenRequest> | null;
  return r && typeof r.threadId === 'string' && THREAD_ID_RE.test(r.threadId) && typeof r.node === 'string' && r.node ? { threadId: r.threadId, node: r.node } : null;
}

/** The switch alone: a pop-out draws the links and sends its clicks to the app's window. */
export function ThreadLinksSwitch() {
  const on = useExperimental('thread_id_links');
  useEffect(() => { setThreadLinksOn(on); }, [on]);
  return null;
}

/** The app's window: the switch, and the opener of every window's found threads. */
export function ThreadLinkOpener() {
  const openThread = useOpenThread();
  const open = useLeanCallback((x: unknown) => {
    const req = validRequest(x);
    if (!req) return;
    // That task's Threads already on screen beside its chat: the card is brought into view there and
    // nothing else opens (opening the task again would put its chat back over the view).
    const shown = document.querySelector(`[data-testid="session-threads-pane"][data-threads-node="${CSS.escape(req.node)}"]`);
    openThread(req.node, req.threadId, shown ? req.node : undefined);
  }, [openThread]);
  useEffect(() => {
    const onEvent = (e: Event) => open((e as CustomEvent).detail);
    window.addEventListener(OPEN_THREAD_EVENT, onEvent);
    const channel = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel(OPEN_THREAD_CHANNEL) : null;
    if (channel) channel.onmessage = (e: MessageEvent) => {
      open(e.data);
      try { window.focus(); } catch { /* the browser decides */ }
    };
    return () => { window.removeEventListener(OPEN_THREAD_EVENT, onEvent); channel?.close(); };
  }, [open]);
  return <ThreadLinksSwitch />;
}
