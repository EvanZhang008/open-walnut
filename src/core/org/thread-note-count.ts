/**
 * What the thread reminder's next pass would send (thread-recheck.ts runThreadRecheck), counted and
 * never sent: for a look at a reason's first pass before its switch goes on.
 *
 * A pass itself cannot be tried on a copy of real data: its note goes into the node's session, and
 * a copied node's session is the real one's id. This reads what the pass reads and stops there: no
 * note, no mark on a thread, none of the pass's own closes and settles, no clock moved. It answers
 * ids and counts only, never a title or a message.
 *
 * `every`: count every reason of NOTE_REASONS as if its switch were on (the look before a switch
 * goes on); else only the reasons that are on now. The overdue count is the reminder's own, before
 * its skip for a node whose work runs on, so it is an upper bound. Asked through the route
 * (web/routes/thread-note-count-v1.ts, GET /api/v1/thread-note-count), which a server on a copy of a
 * home answers too.
 */
import type { SessionRecord, Task } from '../types.js';
import { keepsThreads } from './keeps-threads.js';
import { NOTE_REASONS, inTurnNow, noteLinesDue, noteNames, noteReasonsOn, personStopped, threadsDueRecheck, type NoteReasonName } from './thread-recheck.js';

/** Where a node's note would go: no session to take it, one the user stopped, one in a turn (lines beside the overdue ones wait), or one between turns. */
export type NoteTarget = 'none' | 'stopped' | 'in_turn' | 'between_turns';

export interface NodeNoteCount {
  node: string;
  /** Threads the overdue clock names. */
  overdue: number;
  /** Threads each other reason finds due, before the note's cap. */
  due: Partial<Record<NoteReasonName, number>>;
  /** Lines the note would carry: overdue ones, and the other reasons' (after the cap, a thread named once). */
  named: { overdue: number; lines: number };
  /** Due lines that do not fit this note and wait for a later one. */
  leftOver: number;
  target: NoteTarget;
  /** A note would go to this node on the pass. */
  wakes: boolean;
}

export interface NoteCount {
  at: string;
  reasons: NoteReasonName[];
  nodes: NodeNoteCount[];
  totals: { nodesWithThreads: number; nodesDue: number; nodesWoken: number; overdue: number; due: Partial<Record<NoteReasonName, number>>; lines: number; leftOver: number };
}

/** The next pass at `nowMs`, counted: every node with something due, and the totals. Reads only. */
export async function countThreadNotes(nowMs = Date.now(), opts: { every?: boolean } = {}): Promise<NoteCount> {
  const reasons = opts.every ? (Object.keys(NOTE_REASONS) as NoteReasonName[]) : await noteReasonsOn();
  const out: NoteCount = { at: new Date(nowMs).toISOString(), reasons, nodes: [], totals: { nodesWithThreads: 0, nodesDue: 0, nodesWoken: 0, overdue: 0, due: {}, lines: 0, leftOver: 0 } };
  const { isOrgEnabled } = await import('./org-enabled.js');
  if (!(await isOrgEnabled())) return out;
  const { listTasks } = await import('../task-manager.js');
  const all = await listTasks();
  const { teamOf } = await import('../sessions/team-stop.js');
  const quieted = new Set(all.filter((t) => t.team_stop).flatMap((root) => teamOf(root, all).map((m) => m.id)));
  const nodes = all.filter((t: Task) => keepsThreads(t) && t.phase !== 'COMPLETE' && !t.plugin_only && !quieted.has(t.id));
  const byId = new Map(all.map((t) => [t.id, t] as const));
  const { nodeThreadsView } = await import('./node-view.js');
  const { getSessionsForTask } = await import('../session-tracker.js');
  const { pickDeliverySession } = await import('../routines/session-target.js');
  for (const node of nodes) {
    const threads = (await nodeThreadsView(node.id).catch(() => null))?.threads ?? [];
    if (!threads.length) continue;
    out.totals.nodesWithThreads += 1;
    const overdue = threadsDueRecheck(threads, nowMs, all);
    const extra = reasons.length ? noteLinesDue(threads, { node, tasks: byId, nowMs }, reasons) : [];
    if (!overdue.length && !extra.length) continue;
    const sessions = await getSessionsForTask(node.id).catch(() => [] as SessionRecord[]);
    const session = pickDeliverySession(sessions);
    const target: NoteTarget = !session ? 'none' : personStopped(session) ? 'stopped' : await inTurnNow(session) ? 'in_turn' : 'between_turns';
    // As the pass does: lines beside the overdue ones wait while the node is in a turn.
    const sendable = target === 'between_turns' ? extra : [];
    const { lines, covered, shown } = noteNames(overdue, sendable);
    const wakes = (target === 'between_turns' || target === 'in_turn') && (shown.length > 0 || lines.length > 0);
    const due: Partial<Record<NoteReasonName, number>> = {};
    for (const l of extra) due[l.reason] = (due[l.reason] ?? 0) + 1;
    const leftOver = sendable.length - lines.length - covered.length;
    out.nodes.push({ node: node.id, overdue: overdue.length, due, named: { overdue: wakes ? shown.length : 0, lines: wakes ? lines.length : 0 }, leftOver: wakes ? leftOver : 0, target, wakes });
    out.totals.nodesDue += 1;
    out.totals.overdue += overdue.length;
    for (const [name, n] of Object.entries(due) as Array<[NoteReasonName, number]>) out.totals.due[name] = (out.totals.due[name] ?? 0) + n;
    if (wakes) {
      out.totals.nodesWoken += 1;
      out.totals.lines += lines.length;
      out.totals.leftOver += leftOver;
    }
  }
  return out;
}
