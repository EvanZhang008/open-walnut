/**
 * When events of the server may have been missed. The server keeps none for a page that was not listening, so
 * code that waits for an event, and asks nothing meanwhile, has to read again at each of these moments:
 *
 *   connected     the socket is up for the first time: what was read over HTTP before is older than what it will say
 *   reconnected   the socket was down (or the phone's resync says it may have been)
 *   visible       the page is back from the background, where a browser may freeze it
 */
import { wsClient } from '@/api/ws';
import { onPageVisible } from '@/utils/page-visibility';

export type EventsMissedWhy = 'connected' | 'reconnected' | 'visible';

export function onEventsMayBeMissed(cb: (why: EventsMissedWhy) => void): () => void {
  const connected = () => cb('connected');
  const reconnected = () => cb('reconnected');
  wsClient.onEvent('_ws:connected', connected);
  wsClient.onEvent('_ws:reconnected', reconnected);
  const offVisible = onPageVisible(() => cb('visible'));
  return () => {
    wsClient.offEvent('_ws:connected', connected);
    wsClient.offEvent('_ws:reconnected', reconnected);
    offVisible();
  };
}
