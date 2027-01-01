/**
 * While the editor of a queued message is open, the server holds the message (src/core/sessions/edit-hold.ts): this says
 * so when it opens, as its words change, again while it is open, and after the connection comes back. Cancel, or a Save that changed nothing,
 * ends it; a saved edit ends it on the server. An editor that goes any other way (the panel follows its task to a new
 * session, the page closes, the computer sleeps) only stops saying so, for the editor that opens there goes on; a message
 * whose words were changed waits for it, however long.
 */
import { useEffect } from 'react';
import { wsClient } from '@/api/ws';
import { log } from '@/utils/log';

/** Well inside the server's lease (EDIT_LEASE_MS), also where a hidden tab's timers run once a minute. */
const RENEW_MS = 20_000;

function say(messageId: string, open: boolean, changed?: boolean): void {
  // Not said (the connection is down, an older server): the message goes when its turn comes, as it always did.
  wsClient.sendRpc('session:queue-editor', { messageId, open, ...(changed === undefined ? {} : { changed }) }).catch((e: Error) => log.warn('queued-edit', 'the server was not told of the editor', { messageId, open, error: e.message }));
}

/** The edit ended with nothing to save. */
export function endEditHold(messageId: string): void { say(messageId, false); }

/** `changed`: the box holds other words than the message. */
export function useEditHold(messageId: string, changed: boolean): void {
  useEffect(() => {
    const again = () => say(messageId, true, changed);
    again();
    const timer = setInterval(again, RENEW_MS);
    wsClient.onEvent('_ws:reconnected', again);
    return () => { clearInterval(timer); wsClient.offEvent('_ws:reconnected', again); };
  }, [messageId, changed]);
}
