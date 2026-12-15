/**
 * The switch of thread id links (experiment thread_id_links), handed to the renderer
 * (utils/thread-link-facts.ts: off, no thread id links and the text is drawn as before). Mounted in
 * every window: the app's (inside ThreadLinkOpener.tsx) and a pop-out's (popout/PopoutShell.tsx),
 * whose clicks are sent to the app's window (utils/thread-link-open.ts). Its own file so a pop-out's
 * entry loads none of the opener's code (tests/web/popout-light-entry-guard.test.ts).
 */
import { useEffect } from 'react';
import { useExperimental } from '@/hooks/useExperimental';
import { setThreadLinksOn } from '@/utils/thread-link-facts';

export function ThreadLinksSwitch() {
  const on = useExperimental('thread_id_links');
  useEffect(() => { setThreadLinksOn(on); }, [on]);
  return null;
}
