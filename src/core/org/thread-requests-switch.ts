/**
 * The server's reader of the experiment `threads_requests` (thread-requests.ts): `now()` the value
 * last read, for every write of a node's threads (threads-store.ts mutateThreads), set on every config
 * change (user-status-sync.ts) and at boot (sessions/prompt-inputs.ts).
 */
import { experimentCache } from '../experimental-cache.js';

const flag = experimentCache('threads_requests');
export const threadsRequestsOn = flag.on;
export const threadsRequestsNow = flag.now;
export const setThreadsRequests = flag.set;
export const forgetThreadsRequests = flag.forget;
