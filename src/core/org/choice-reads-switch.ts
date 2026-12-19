/**
 * The switch of the experiment `threads_choice_reads_box` (experimental.ts): his choice on a decision
 * (an option click, or words typed in the decision's own field) reads the decision's own box alone
 * (choice-reads.ts), and a box his card drew then that he has not read keeps the card listed for him
 * (thread-view.ts choiceLeftUnread, which reads this through reads-nothing.ts) while the card's boxes are
 * on too (threads_card_boxes: the box draws its own Acknowledge there). Read where his message
 * is filed (threads-store.ts fileThreadMessage reads it from the config first; threads-model.ts
 * fileMessage asks `now`) and set by the status sync on every config change (user-status-sync.ts).
 * Off: a choice files as before, and a `chose` mark lists nothing.
 */
import { experimentCache } from '../experimental-cache.js';
import { setChoiceReadsRead } from './reads-nothing.js';
import { cardBoxesNow } from './holding-ack-switch.js';

const flag = experimentCache('threads_choice_reads_box', { kept: true });
/** The experiment as last read. */
export const choiceReadsNow = flag.now;
/** The experiment read from the config now. */
export const choiceReadsOn = flag.on;
/** Tests and the status sync: set it, or back to the boot state. */
export const setChoiceReads = flag.set;
export const forgetChoiceReads = flag.forget;
// Where a card is listed for a box his choice left unread reads this switch (reads-nothing.ts choiceReadsRead),
// in force only with the card's boxes (threads_card_boxes), where each such box draws its own Acknowledge.
setChoiceReadsRead(() => choiceReadsNow() && cardBoxesNow());
