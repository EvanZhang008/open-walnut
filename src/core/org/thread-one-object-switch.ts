/**
 * The server's reader of the experiment `threads_one_matter_open` (thread-one-object.ts and its
 * doors): `now()` the value last read, set on every config change (user-status-sync.ts) and at boot
 * (sessions/prompt-inputs.ts).
 */
import { experimentCache } from '../experimental-cache.js';

const flag = experimentCache('threads_one_matter_open');
export const oneMatterOpenOn = flag.on;
export const oneMatterOpenNow = flag.now;
export const setOneMatterOpen = flag.set;
export const forgetOneMatterOpen = flag.forget;
