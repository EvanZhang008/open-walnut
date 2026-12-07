/**
 * The switch of the experiment `threads_box_input` (experimental.ts): each box of a boxed card has
 * its own Follow up field, and a send from one names its box (thread-box-follow-up.ts). Read where a
 * send is filed (thread-capture.ts): off, a box a send names is ignored and it files as before.
 */
import { experimentCache } from '../experimental-cache.js';

const flag = experimentCache('threads_box_input');
/** The experiment read from the config now. */
export const boxInputOn = flag.on;
/** Tests only: back to the boot state. */
export const forgetBoxInput = flag.forget;
