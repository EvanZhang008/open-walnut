/**
 * The switch of the experiment `threads_answer_before_ask` (experimental.ts; thread-held-ask.ts holds
 * its rule). Its own module with nothing but the cache, so thread-return.ts reads it with no cycle.
 */
import { experimentCache } from '../experimental-cache.js';

const flag = experimentCache('threads_answer_before_ask');
/** The experiment as last read (user-status-sync.ts sets it). */
export const setAnswerBeforeAsk = flag.set;
export const answerBeforeAskNow = flag.now;
/** Read from a real config in this process yet: before that, no held decision is written for the switch being off. */
export const answerBeforeAskKnown = flag.known;
/** Test seam: back to the boot default, read from no config. */
export const _forgetAnswerBeforeAskForTesting = flag.forget;
/** The experiment, read from the config now. */
export const answerBeforeAskOn = flag.on;
