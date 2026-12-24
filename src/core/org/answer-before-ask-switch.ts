/**
 * The switch of the experiment `threads_answer_before_ask` (experimental.ts; thread-return.ts holds its
 * rule). Its own module with nothing but the cache, so its readers make no cycle.
 */
import { experimentCache } from '../experimental-cache.js';

const flag = experimentCache('threads_answer_before_ask');
/** The experiment as last read (user-status-sync.ts sets it). */
export const setAnswerBeforeAsk = flag.set;
export const answerBeforeAskNow = flag.now;
