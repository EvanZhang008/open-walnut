/**
 * The server's reader of the experiment `threads_requests` (thread-requests.ts): `now()` the value
 * last read, for every write of a node's threads (threads-store.ts mutateThreads), set on every config
 * change (user-status-sync.ts) and at boot (sessions/prompt-inputs.ts).
 */
import { threadsOnNow } from './keeps-threads.js';

// On exactly when Threads are (2026-12-25), so it asks that one question; what is left here goes with its readers.
export const threadsRequestsOn = async (): Promise<boolean> => threadsOnNow();
export const threadsRequestsNow = threadsOnNow;
export const setThreadsRequests = (_on: boolean): void => {};
export const forgetThreadsRequests = (): void => {};
