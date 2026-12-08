/**
 * The server's reader of the experiment `threads_below` (thread-below-notice.ts, thread-below-list.ts):
 * `now()` the value last read, for every write of a node's threads (threads-store.ts mutateThreads),
 * set on every config change (user-status-sync.ts) and at boot (sessions/prompt-inputs.ts).
 */
import { experimentCache } from '../experimental-cache.js';

const flag = experimentCache('threads_below');
export const threadsBelowOn = flag.on;
export const threadsBelowNow = flag.now;
export const setThreadsBelow = flag.set;
export const forgetThreadsBelow = flag.forget;
