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
 * goes on); else only the reasons that are on now.
 *
 * Where it differs from the pass, and which way:
 *   - the lines of the reasons beside the overdue clock (`due`, `named.lines`, `named.alone`, `held`)
 *     are the pass's own (the same functions), so they are what the pass names; a node with a line of
 *     a notice of its own (a work end) gets that notice alone on this pass, and its overdue lines and
 *     the other lines wait for the next one (`leftOver`);
 *   - the overdue count leaves out a hand-off the pass would first read as settled
 *     (thread-handed-settle.ts settleHandedHolds writes it): a node with such a row says
 *     `unsettled`, and its overdue count can be LOW by those threads;
 *   - the overdue count keeps what the pass skips for a node whose own work runs on (nodeCarriesOn)
 *     and what the pass closes or settles just before it reads: HIGH by those;
 *   - a node in a turn gets no line beside the overdue ones on this pass (`held`): they go on the
 *     first pass that finds it between turns. On a copy of a home the sessions read as they were
 *     when it was copied, so the nodes a switch would wake are `nodesWoken` plus `nodesHeld`.
 *
 * Asked through the route (web/routes/thread-note-count-v1.ts, GET /api/v1/thread-note-count), which
 * a server on a copy of a home answers too.
 */
import type { SessionRecord } from '../types.js';
import { hasUnsettledHold } from './thread-handed-settle.js';
import { NOTE_REASONS, inTurnNow, noteLinesDue, noteNames, noteReasonsOn, nodesReminded, personStopped, splitAlone, threadsDueRecheck, type NoteReasonName } from './thread-recheck.js';

/** Where a node's note would go: no session to take it, one the user stopped, one in a turn (lines beside the overdue ones wait), or one between turns. */
export type NoteTarget = 'none' | 'stopped' | 'in_turn' | 'between_turns';

export interface NodeNoteCount {
  node: string;
  /** Threads the overdue clock names. */
  overdue: number;
  /** Threads each other reason finds due, before the note's cap. */
  due: Partial<Record<NoteReasonName, number>>;
  /**
   * Lines this pass would send: the note's overdue ones and the other reasons' (after the cap, a
   * thread named once), and `alone` the lines of a reason with a notice of its own (a work end).
   */
  named: { overdue: number; lines: number; alone: number };
  /** Lines of the other reasons held while the node is in a turn: they go on a later pass. */
  held: number;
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
  reasons: NoteReasonName[];
  nodes: NodeNoteCount[];
  totals: {
    nodesWithThreads: number; nodesDue: number;
    /** Nodes a note goes to on this pass. */
    nodesWoken: number;
    /** Nodes not woken on this pass with lines held for the end of their turn. */
    nodesHeld: number;
    nodesUnsettled: number;
    overdue: number; due: Partial<Record<NoteReasonName, number>>; lines: number; held: number; leftOver: number;
  };
}

/** The next pass at `nowMs`, counted: every node with something due, and the totals. Reads only. */
export async function countThreadNotes(nowMs = Date.now(), opts: { every?: boolean } = {}): Promise<NoteCount> {
  const reasons = opts.every ? (Object.keys(NOTE_REASONS) as NoteReasonName[]) : await noteReasonsOn();
  const out: NoteCount = { at: new Date(nowMs).toISOString(), reasons, nodes: [], totals: { nodesWithThreads: 0, nodesDue: 0, nodesWoken: 0, nodesHeld: 0, nodesUnsettled: 0, overdue: 0, due: {}, lines: 0, held: 0, leftOver: 0 } };
  const { isOrgEnabled } = await import('./org-enabled.js');
  if (!(await isOrgEnabled())) return out;
  const { listTasks } = await import('../task-manager.js');
  const all = await listTasks();
  const byId = new Map(all.map((t) => [t.id, t] as const));
  const { nodeThreadsView } = await import('./node-view.js');
  const { getSessionsForTask } = await import('../session-tracker.js');
  const { pickDeliverySession } = await import('../routines/session-target.js');
  // The nodes the pass itself goes through (thread-recheck.ts nodesReminded).
  for (const node of await nodesReminded(all)) {
    const threads = (await nodeThreadsView(node.id).catch(() => null))?.threads ?? [];
    if (!threads.length) continue;
    out.totals.nodesWithThreads += 1;
    const overdue = threadsDueRecheck(threads, nowMs, all);
    const extra = reasons.length ? noteLinesDue(threads, { node, tasks: byId, nowMs }, reasons) : [];
    const unsettled = hasUnsettledHold({ threads });
    if (!overdue.length && !extra.length && !unsettled) continue;
    const sessions = await getSessionsForTask(node.id).catch(() => [] as SessionRecord[]);
    const session = pickDeliverySession(sessions);
    const target: NoteTarget = !session ? 'none' : personStopped(session) ? 'stopped' : await inTurnNow(session) ? 'in_turn' : 'between_turns';
    const reachable = target === 'between_turns' || target === 'in_turn';
    // As the pass does: lines beside the overdue ones wait while the node is in a turn, and a work
    // end goes in a notice of its own which, sent, goes alone on its pass: the overdue note and the
    // other lines wait for the next pass, and only the overdue stretch of its own threads is woken.
    const between = target === 'between_turns';
    const { alone, aloneLeft, rest } = splitAlone(extra);
    const sentAlone = between ? alone : [];
    const aloneOnly = sentAlone.length > 0;
    const sendable = between && !aloneOnly ? rest : [];
    const { lines, shown } = noteNames(aloneOnly ? [] : overdue, sendable);
    const wakes = reachable && (shown.length > 0 || lines.length > 0 || aloneOnly);
    const held = target === 'in_turn' ? extra.length : 0;
    const inLines = new Set(lines.map((l) => l.thread.id));
    const toldAlone = new Set(sentAlone.map((l) => l.thread.id));
    const leftOver = !wakes ? 0 : aloneOnly
      ? rest.length + aloneLeft + overdue.filter((d) => !toldAlone.has(d.thread.id)).length
      : (sendable.length - lines.length) + (overdue.filter((d) => !inLines.has(d.thread.id)).length - shown.length);
    const due: Partial<Record<NoteReasonName, number>> = {};
    for (const l of extra) due[l.reason] = (due[l.reason] ?? 0) + 1;
    out.nodes.push({ node: node.id, overdue: overdue.length, due, named: { overdue: wakes ? shown.length : 0, lines: wakes ? lines.length : 0, alone: wakes ? sentAlone.length : 0 }, held, leftOver, target, wakes, unsettled });
    if (unsettled) out.totals.nodesUnsettled += 1;
    if (!overdue.length && !extra.length) continue;
    out.totals.nodesDue += 1;
    out.totals.overdue += overdue.length;
    for (const [name, n] of Object.entries(due) as Array<[NoteReasonName, number]>) out.totals.due[name] = (out.totals.due[name] ?? 0) + n;
    out.totals.held += held;
    if (wakes) {
      out.totals.nodesWoken += 1;
      out.totals.lines += lines.length + sentAlone.length;
      out.totals.leftOver += leftOver;
    } else if (held) out.totals.nodesHeld += 1;
  }
  return out;
}
