/**
 * The switch of thread id links, handed to the renderer: Threads as a whole (thread_id_links was its
 * own experiment, part of Threads since 2026-12-20; utils/thread-link-facts.ts: off, no thread id links
 * and the text is drawn as before), with the
 * memory of what earlier clicks learned (utils/thread-link-memory.ts), taken in before the links are
 * first drawn so a reload draws a deleted task's thread as it was left. Mounted in every window: the
 * app's (inside ThreadLinkOpener.tsx) and a pop-out's (popout/PopoutShell.tsx), whose clicks are sent
 * to the app's window (utils/thread-link-open.ts). Its own file so a pop-out's entry loads none of the
 * opener's code (tests/web/popout-light-entry-guard.test.ts).
 */
import { useEffect } from 'react';
import { useThreadsOn } from '@/hooks/useExperimental';
import { keepThreadLinkFacts, setThreadLinksOn } from '@/utils/thread-link-facts';
import { threadLinkMemory } from '@/utils/thread-link-memory';

export function ThreadLinksSwitch() {
  const on = useThreadsOn();
  useEffect(() => {
    if (on) keepThreadLinkFacts(threadLinkMemory);
    setThreadLinksOn(on);
  }, [on]);
  return null;
}
