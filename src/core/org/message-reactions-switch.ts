/**
 * The server's reader of the experiment `message_reactions`, set on every config change (user-status-sync.ts) and at boot
 * (sessions/prompt-inputs.ts). In force, the Threads rules tell an agent to put an emoji on his message where it only received
 * it (thread-rules.ts REACT_RULE). A line that carries one is read, kept and drawn whatever this says: a session told of it
 * before the switch went off still writes it, and its emoji must never turn into a message he has to read.
 */
import { experimentCache } from '../experimental-cache.js';

const flag = experimentCache('message_reactions');
export const messageReactionsNow = flag.now;
export const setMessageReactions = flag.set;
export const forgetMessageReactions = flag.forget;
