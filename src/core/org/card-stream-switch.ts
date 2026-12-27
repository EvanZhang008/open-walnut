/**
 * The switch of the experiment `threads_card_stream` (experimental.ts): a session that keeps Threads
 * opens each thread's words with an opening line (lib/card-tag.ts CARD_OPEN_FORM), so the card
 * beside its chat can show them while they are written (web/src/components/org/card-stream.ts). In
 * force only while Threads are on. It decides only what the
 * rule says: the reader reads and hides an opening line whatever it says (a session told the rule may
 * outlive a flip). No store import here: the prompt builder reads it.
 */
import { experimentCache } from '../experimental-cache.js';

const flag = experimentCache('threads_card_stream');
/** The experiment as last read (sessions/prompt-inputs.ts and user-status-sync.ts set it). */
export const setCardStream = flag.set;
/** The experiment as last read: by the prompt rule and by every reader that keeps a reply with an opening line whole off every card. */
export const cardStreamNow = flag.now;
/** Tests only: back to the boot state. */
export const forgetCardStream = flag.forget;
