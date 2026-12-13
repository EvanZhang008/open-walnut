/**
 * The switch of `threads_settle_seen_own` (2026-12-13, the lead's decision on his words, rq-9ed814be4ec5):
 * rule 3 of the settled close (thread-settle.ts settleVerdict, reactedOnCard) counts as seen only his
 * words on or about the card, never words he wrote in the same chat about something else. Read sync by
 * the pure rule, set on every config change (user-status-sync.ts) and read fresh by each settle pass
 * (thread-settle-run.ts). No store import here: the status sync imports this on demand.
 */
import { experimentCache } from '../experimental-cache.js';

const seenOwnFlag = experimentCache('threads_settle_seen_own');
export const settleSeenOwnNow = seenOwnFlag.now;
export const settleSeenOwnOn = seenOwnFlag.on;
export const setSettleSeenOwn = seenOwnFlag.set;
