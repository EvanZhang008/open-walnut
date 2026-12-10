/**
 * The server's reader of the experiment `threads_reply_said` (reply-said.ts): `now()` the value last
 * read, for the card line reader (reply-card.ts, reply-card-stop.ts) and every write of a node's
 * threads (threads-store.ts mutateThreads), set on every config change (user-status-sync.ts) and at
 * boot (sessions/prompt-inputs.ts). It acts only with threads_requests on: no requests layer, no reply.
 */
import { experimentCache } from '../experimental-cache.js';

const flag = experimentCache('threads_reply_said');
export const replySaidOn = flag.on;
export const replySaidNow = flag.now;
export const setReplySaid = flag.set;
export const forgetReplySaid = flag.forget;
