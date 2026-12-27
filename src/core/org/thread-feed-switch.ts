/**
 * The server's reader of the experiment `threads_feed_stable`: `now()` the value last read, for the
 * time each line of a task keeps (task-lines.ts withLineSince), set on every config change
 * (user-status-sync.ts) and at boot (sessions/prompt-inputs.ts).
 */
import { experimentCache } from '../experimental-cache.js';

const flag = experimentCache('threads_feed_stable');
export const setFeedStableSwitch = flag.set;
export const feedStableNow = flag.now;
