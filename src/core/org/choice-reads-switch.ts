/**
 * The switch of the experiment `threads_choice_reads_box` (experimental.ts): his choice on a decision
 * (an option click, or words typed in the decision's own field) reads the decision's own box alone
 * (choice-reads.ts). Read where his message is filed (threads-store.ts fileThreadMessage reads it from
 * the config first; threads-model.ts fileMessage asks `now`). Off: a choice files as before.
 */
import { experimentCache } from '../experimental-cache.js';

const flag = experimentCache('threads_choice_reads_box');
/** The experiment as last read. */
export const choiceReadsNow = flag.now;
/** The experiment read from the config now. */
export const choiceReadsOn = flag.on;
/** Tests only: set it, or back to the boot state. */
export const setChoiceReads = flag.set;
export const forgetChoiceReads = flag.forget;
