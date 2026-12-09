/**
 * The server's reader of the experiment `threads_search` (search/thread-docs.ts): on() reads the
 * config now, so the index, the search and the route agree right after Settings changed it.
 */
import { experimentCache } from '../experimental-cache.js';

const flag = experimentCache('threads_search');
export const threadsSearchOn = flag.on;
export const forgetThreadsSearch = flag.forget;
