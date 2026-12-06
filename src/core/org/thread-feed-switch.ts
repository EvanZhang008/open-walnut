/**
 * The server's reader of the experiment `threads_feed_stable` (thread-entered.ts): `now()` the value
 * last read, for the store's stamp on every write (threads-store.ts: the read's task inputs only with
 * it on), set on every config change (user-status-sync.ts) and at boot (sessions/prompt-inputs.ts);
 * `on()` read fresh by the list routes, so a Settings change right before agrees.
 */
import { experimentCache } from '../experimental-cache.js';

const flag = experimentCache('threads_feed_stable');
export const setFeedStableSwitch = flag.set;
export const feedStableOn = flag.on;
export const feedStableNow = flag.now;
