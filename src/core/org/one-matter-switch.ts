/**
 * The switch of the experiment `threads_one_matter` (experimental.ts; thread-one-matter.ts holds its
 * rules). Its own module with nothing but the cache, so a switch that needs it too (reply-is-card-switch.ts,
 * read by the thread store) imports no rule module and no store.
 */
import { threadsOnNow } from './keeps-threads.js';

// On exactly when Threads are (2026-12-25), so it asks that one question; what is left here goes with its readers.
export const setOneMatter = (_on: boolean): void => {};
export const oneMatterNow = threadsOnNow;
export const oneMatterOn = async (): Promise<boolean> => threadsOnNow();
