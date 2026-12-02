/**
 * The nodes whose threads Walnut's own background reads look at (the thread check, thread-audit.ts;
 * Walnut's placing under parents, thread-layers-auto.ts): one filter, so a read never spends model
 * calls on a node the user is done with. A node is read when it keeps Threads (keeps-threads.ts), its
 * task is not complete, it is not a plugin's own record (plugin_only), and its team was not stopped
 * in one step (team-stop.ts: such a team is left alone, as the re-check leaves it).
 */
import { keepsThreads } from './keeps-threads.js';
import { teamOf } from '../sessions/team-stop.js';
import type { Task } from '../types.js';

/** The ids of `all` Walnut's background reads may look at, in `all`'s order. Pure. */
export function nodesWalnutReads(all: readonly Task[]): string[] {
  const quieted = new Set(all.filter((t) => t.team_stop).flatMap((root) => teamOf(root, all).map((m) => m.id)));
  return all.filter((t) => keepsThreads(t) && t.phase !== 'COMPLETE' && !t.plugin_only && !quieted.has(t.id)).map((t) => t.id);
}
