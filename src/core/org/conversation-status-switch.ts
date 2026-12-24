/**
 * The server's reader of the experiment `threads_conversation_status` (thread-status5.ts holds the
 * rule; thread-status5-served.ts serves it): `now()` the value last read, for the answer shaper every
 * threads route answers through (org-threads-v1.ts shapeAnswer, synchronous), set on every config change
 * (user-status-sync.ts) and at boot (sessions/prompt-inputs.ts); `on()` the config now. Its own module
 * with nothing but the cache, so the config sync imports no rule module but the one that asks it (reads-nothing.ts statusReads).
 */
import { experimentCache } from '../experimental-cache.js';
import { setStatusReads } from './reads-nothing.js';

const flag = experimentCache('threads_conversation_status');
export const conversationStatusOn = flag.on;
export const conversationStatusNow = flag.now;
export const setConversationStatus = flag.set;
setStatusReads(flag.now);
