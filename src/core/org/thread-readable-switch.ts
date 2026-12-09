/**
 * The server's reader of the experiment `threads_request_readable` (thread-readable-write.ts):
 * `now()` the value last read, for every write of a node's threads (threads-store.ts mutateThreads),
 * set on every config change (user-status-sync.ts) and at boot (sessions/prompt-inputs.ts).
 */
import { experimentCache } from '../experimental-cache.js';

const flag = experimentCache('threads_request_readable');
export const threadsReadableOn = flag.on;
export const threadsReadableNow = flag.now;
export const setThreadsReadable = flag.set;
export const forgetThreadsReadable = flag.forget;
