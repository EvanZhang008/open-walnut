/**
 * What the thread reminder's next pass would send (thread-recheck.ts runThreadRecheck), counted and
 * never sent.
 *
 * A pass itself cannot be tried on a copy of real data: its note goes into the node's session, and
 * a copied node's session is the real one's id. This reads what the pass reads and stops there: no
 * note, no mark on a thread, none of the pass's own closes and settles, no clock moved. It answers
 * ids and counts only, never a title or a message.
 *
 * Where it differs from the pass, and which way:
 *   - the overdue count leaves out a hand-off the pass would first read as settled
 *     (thread-handed-settle.ts settleHandedHolds writes it): a node with such a row says
 *     `unsettled`, and its overdue count can be LOW by those threads;
 *   - the overdue count keeps what the pass closes or settles just before it reads: HIGH by those;
 *
 * Asked through the route (web/routes/thread-note-count-v1.ts, GET /api/v1/thread-note-count), which
 * a server on a copy of a home answers too.
 */
import type { SessionRecord } from '../types.js';
import { hasUnsettledHold } from './thread-handed-settle.js';
import { tasksAtWork } from './thread-tasks-at-work.js';
import { MAX_PER_NOTE, inTurnNow, nodesReminded, personStopped, threadsDueRecheck } from './thread-recheck.js';

/** Where a node's note would go: no session to take it, one the user stopped, one in a turn, or one between turns. */
export type NoteTarget = 'none' | 'stopped' | 'in_turn' | 'between_turns';

export interface NodeNoteCount {
  node: string;
  /** Threads the overdue clock names. */
  overdue: number;
  /** Threads this pass's note names, after its cap. */
  named: { overdue: number };
  /** Due threads that do not fit this pass's note (its cap) and wait for a later one. */
  leftOver: number;
  target: NoteTarget;
  /** A note would go to this node on this pass. */
  wakes: boolean;
  /** A hand-off row the pass would first read against the request records: the overdue count can be low. */
  unsettled: boolean;
}

export interface NoteCount {
  at: string;
  nodes: NodeNoteCount[];
  totals: {
    nodesWithThreads: number; nodesDue: number;
    /** Nodes a note goes to on this pass. */
    nodesWoken: number;
    nodesUnsettled: number;
    overdue: number; leftOver: number;
  };
}

/** The next pass at `nowMs`, counted: every node with something due, and the totals. Reads only. */
export async function countThreadNotes(nowMs = Date.now()): Promise<NoteCount> {
  const out: NoteCount = { at: new Date(nowMs).toISOString(), nodes: [], totals: { nodesWithThreads: 0, nodesDue: 0, nodesWoken: 0, nodesUnsettled: 0, overdue: 0, leftOver: 0 } };
  const { isOrgEnabled } = await import('./org-enabled.js');
  if (!(await isOrgEnabled())) return out;
  const { listTasks } = await import('../task-manager.js');
  const all = await listTasks();
  const { nodeThreadsView } = await import('./node-view.js');
  const { getSessionsForTask } = await import('../session-tracker.js');
  const { pickDeliverySession } = await import('../routines/session-target.js');
  // The nodes the pass itself goes through (thread-recheck.ts nodesReminded).
  const working = await tasksAtWork(all);
  for (const node of await nodesReminded(all)) {
    const threads = (await nodeThreadsView(node.id, { reader: 'note-count' }).catch(() => null))?.threads ?? [];
    if (!threads.length) continue;
    out.totals.nodesWithThreads += 1;
    const overdue = threadsDueRecheck(threads, nowMs, all, { node: node.id, working });
    const unsettled = hasUnsettledHold({ threads });
    if (!overdue.length && !unsettled) continue;
    const sessions = await getSessionsForTask(node.id).catch(() => [] as SessionRecord[]);
    const session = pickDeliverySession(sessions);
    const target: NoteTarget = !session ? 'none' : personStopped(session) ? 'stopped' : await inTurnNow(session) ? 'in_turn' : 'between_turns';
    const wakes = overdue.length > 0 && (target === 'between_turns' || target === 'in_turn');
    const named = wakes ? Math.min(overdue.length, MAX_PER_NOTE) : 0, leftOver = wakes ? overdue.length - named : 0;
    out.nodes.push({ node: node.id, overdue: overdue.length, named: { overdue: named }, leftOver, target, wakes, unsettled });
    if (unsettled) out.totals.nodesUnsettled += 1;
    if (!overdue.length) continue;
    out.totals.nodesDue += 1;
    out.totals.overdue += overdue.length;
    if (wakes) { out.totals.nodesWoken += 1; out.totals.leftOver += leftOver; }
  }
  return out;
}
