/**
 * The switch of the experiment `threads_layers` (thread-layers.ts): read sync by the split and the
 * prompt builder, set on every config change (user-status-sync.ts). No store import here: the
 * prompt builder imports this.
 */
import { experimentCache } from '../experimental-cache.js';

export const threadsLayersFlag = experimentCache('threads_layers');
export const threadsLayersNow = threadsLayersFlag.now;
export const threadsLayersOn = threadsLayersFlag.on;
export const setThreadsLayers = threadsLayersFlag.set;

/**
 * The switch of `threads_followup_joins` (thread-followup-joins.ts: his follow-up joins the card it is
 * about, never a sub-thread under it), read here so the prompt builder and the Stop hold word the
 * under= clause by it without the store. In force only with threads_layers on.
 */
export const followUpJoinsFlag = experimentCache('threads_followup_joins');
export const followUpJoinsNow = (): boolean => followUpJoinsFlag.now() && threadsLayersNow();
export const setFollowUpJoins = followUpJoinsFlag.set;

/**
 * The switch of `threads_branch_keeps_parent`: a card with an open sub-card under it stays open (the
 * settle rule, the day clock, a node's close are told), and a session's new sub-card under a card
 * Walnut closed opens it again (thread-layers.ts openedForBranch). Read sync by the pure rules.
 */
export const branchKeepsParentFlag = experimentCache('threads_branch_keeps_parent');
export const branchKeepsParentNow = branchKeepsParentFlag.now;
export const setBranchKeepsParent = branchKeepsParentFlag.set;
