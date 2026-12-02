/**
 * The switch of the experiment `threads_one_matter` (experimental.ts; thread-one-matter.ts holds its
 * rules). Its own module with nothing but the cache, so a switch that needs it too (reply-is-card-switch.ts,
 * read by the thread store) imports no rule module and no store.
 */
import { experimentCache } from '../experimental-cache.js';

const flag = experimentCache('threads_one_matter');
/** The experiment as last read (user-status-sync.ts and prompt-inputs.ts set it). */
export const setOneMatter = flag.set;
export const oneMatterNow = flag.now;
/** The experiment, read from the config now. */
export const oneMatterOn = flag.on;
