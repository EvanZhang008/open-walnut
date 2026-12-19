/**
 * The server's reader of the experiment `threads_apart_own_card` (reply-card-apart.ts: a tangent
 * the reply's line marks apart leaves for a card of its own). `on()` the value read from the config
 * now, for the card-line paths; `now()` the value last read, for the pure filing that needs it
 * (thread-matter-home-switch.ts: that line is how a message filed on the matter's thread goes
 * back out), set on every config change (user-status-sync.ts) and at boot (sessions/prompt-inputs.ts).
 */
import { experimentCache } from '../experimental-cache.js';

export const apartOwnCardFlag = experimentCache('threads_apart_own_card', { kept: true });
export const apartOwnCardNow = apartOwnCardFlag.now;
export const setApartOwnCard = apartOwnCardFlag.set;
