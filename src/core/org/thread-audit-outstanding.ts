/**
 * The thread check's notes on their way to a node (thread-audit.ts), kept until they are read.
 *
 * A note told into a session waits in a queue while a turn runs (afterTurn), on this server or on the
 * host that runs the session; a riding note waits in its slot for the next message. Its text is
 * written when it is told, so a merge, a close or a move since can leave it naming a card that is no
 * longer open as itself (2026-11-30, real use: a note waited eleven hours on the host and told the
 * node to merge a thread into its own merged-away id). So each note's findings are kept with it
 * (NodeAudit.sent, NodeAudit.ride) and reviewed against the threads as they are now
 * (thread-audit-stands.ts standing): a note with a finding that no longer stands is taken back (its
 * queue row discarded wherever it waits, its riding line dropped) and what of it still stands is told
 * again by the node's pass. Reviewed at every pass of the node, and REVIEW_MS after a thread of a task
 * one of its notes names changed (no model call; a soon pass then tells what still stands); a row
 * that was read ends its review.
 */
import { log } from '../../logging/index.js';
import { homeWritesStopped } from '../../lib/leader-clocks.js';
import type { AuditFinding } from './thread-audit-rules.js';
import { readAudit, updateAudit, type NodeAudit, type SentNote } from './thread-audit-store.js';
import { cardsOf, standing, type ThreadFiles } from './thread-audit-stands.js';
import { RIDE_KEY, rideStatus } from './thread-audit-tell.js';
import type { OrgThread } from './threads-model.js';

/** How long after a change of a named task's threads a node's notes are reviewed: a burst of changes is read once. */
export const REVIEW_MS = 3_000;
const OF = 'thread audit note';

/** One writer of a node's audit state at a time: its pass (thread-audit.ts auditNode) or a review here. */
const busy = new Set<string>();
export function lockNode(taskId: string): boolean {
  if (busy.has(taskId)) return false;
  busy.add(taskId);
  return true;
}
export function unlockNode(taskId: string): void {
  busy.delete(taskId);
}

/** Each node's notes on their way as its state last said (a few findings a node), and the reviews armed. */
const onTheirWay = new Map<string, Pick<NodeAudit, 'sent' | 'ride'>>();
const reviews = new Map<string, ReturnType<typeof setTimeout>>();

/** At most this many sent notes are kept on their way a node (the oldest is let go: it was most likely read). */
export const SENT_MAX = 5;

const findingsOf = (node: Pick<NodeAudit, 'sent' | 'ride'>): AuditFinding[] => [...(node.sent ?? []).flatMap((n) => n.findings), ...(node.ride?.findings ?? [])];

/** The sent notes with one more, newest last, at most SENT_MAX. Pure. */
export function withSent(list: readonly SentNote[] | undefined, note: SentNote): SentNote[] {
  return [...(list ?? []).filter((n) => n.qm !== note.qm), note].slice(-SENT_MAX);
}

/** The index of a node's notes on their way, as its state now says (after every write of that state). */
export function noteState(taskId: string, node: Pick<NodeAudit, 'sent' | 'ride'> | undefined): void {
  const notes = { ...(node?.sent?.length ? { sent: node.sent } : {}), ...(node?.ride?.findings?.length ? { ride: node.ride } : {}) };
  if (notes.sent || notes.ride) onTheirWay.set(taskId, notes); else onTheirWay.delete(taskId);
}

/** The index read once from the store (the clock's start). Never throws. */
export async function loadNotes(): Promise<void> {
  try {
    for (const [id, node] of Object.entries((await readAudit()).nodes)) noteState(id, node);
  } catch (err) {
    log.task.warn('thread audit: the notes on their way were not read', { error: err instanceof Error ? err.message : String(err) });
  }
}

/** Every review and index dropped (the clock stopped, tests). */
export function clearNotes(): void {
  for (const t of reviews.values()) clearTimeout(t);
  reviews.clear();
  onTheirWay.clear();
}

/** Tests: the nodes with a note on its way, and the rows they wait in. */
export function notesOnTheirWay(): { nodes: string[]; rows: string[] } {
  return { nodes: [...onTheirWay.keys()], rows: [...onTheirWay.values()].flatMap((n) => (n.sent ?? []).map((x) => x.qm)) };
}

/** The thread files of the tasks these findings name (a file that could not be read is left out: its findings read as unknown). */
export async function filesFor(findings: readonly AuditFinding[]): Promise<Map<string, { threads: OrgThread[] }>> {
  const { readThreads } = await import('./threads-store.js');
  const out = new Map<string, { threads: OrgThread[] }>();
  for (const taskId of new Set(findings.flatMap(cardsOf).map((c) => c.taskId))) {
    const file = await readThreads(taskId).catch(() => null);
    if (file) out.set(taskId, { threads: [...file.threads] });
  }
  return out;
}

/** Take back a sent note's queue row, here or on the host that runs the session: taken, gone (read, or in its CLI's hands), or unknown (the host could not be asked). */
export async function takeBackSent(sent: Pick<SentNote, 'sid' | 'qm'>): Promise<'taken' | 'gone' | 'unknown'> {
  const { takeBackRow } = await import('./thread-reply-rows.js');
  const r = await takeBackRow(sent.qm, sent.sid, OF);
  return !r.asked ? 'unknown' : r.taken ? 'taken' : 'gone';
}

export interface Reviewed {
  /** The node's state with each note that was taken back or ended removed. */
  node: NodeAudit;
  /** What of a note taken back still stands: told again. */
  retell: AuditFinding[];
  tookBack: number;
}

/**
 * A node's notes on their way, against the threads as read (`files`): one whose findings all stand
 * (or whose files were not read) stays; one with a finding that no longer stands is taken back and
 * what of it still stands is returned to be told again. A riding note no message carried and the slot
 * lost is told again the same way. A row the host could not be asked about stays for the next review;
 * a row already read ends its review. Never throws.
 */
export async function reviewNotes(taskId: string, node: NodeAudit, files: ThreadFiles): Promise<Reviewed> {
  let next = node;
  const retell: AuditFinding[] = [];
  let tookBack = 0;
  try {
    const kept: SentNote[] = [];
    for (const sent of node.sent ?? []) {
      const s = standing(sent.findings, files);
      if (!s.gone.length) { kept.push(sent); continue; }
      const back = await takeBackSent(sent);
      if (back === 'unknown') kept.push(sent);
      if (back === 'taken') { tookBack++; retell.push(...s.stand); }
      log.task.info('thread audit: a note on its way names a card no longer open as itself', { taskId, messageId: sent.qm, gone: s.gone.map((f) => f.key), back });
    }
    if (kept.length !== (node.sent ?? []).length) {
      const { sent: _sent, ...rest } = next;
      next = kept.length ? { ...rest, sent: kept } : rest;
    }
    const ride = node.ride;
    if (ride?.findings?.length) {
      const s = standing(ride.findings, files);
      if (s.gone.length) {
        const status = await rideStatus(ride);
        if (status.pending.size) {
          const { unrideLine } = await import('../sessions/status-riding.js');
          unrideLine(ride.sid, RIDE_KEY);
          tookBack++;
        }
        if (status.pending.size || status.lost.size) retell.push(...s.stand);
        const { ride: _ride, ...rest } = next;
        next = rest;
        log.task.info('thread audit: a riding note names a card no longer open as itself', { taskId, gone: s.gone.map((f) => f.key), pending: status.pending.size > 0 });
      }
    }
  } catch (err) {
    log.task.warn('thread audit: the notes on their way were not reviewed', { taskId, error: err instanceof Error ? err.message : String(err) });
  }
  return { node: next, retell, tookBack };
}

/** A thread of `taskId` changed: each node whose note on its way names a card of it is reviewed soon. */
export function threadsChangedOn(taskId: string): void {
  for (const [node, notes] of onTheirWay) if (findingsOf(notes).some((f) => cardsOf(f).some((c) => c.taskId === taskId))) armReview(node);
}

/** Rows a session read: a sent note among them is no longer on its way. */
export function rowsDelivered(ids: readonly string[] | undefined): void {
  for (const qm of ids ?? []) {
    const node = [...onTheirWay].find(([, n]) => n.sent?.some((x) => x.qm === qm))?.[0];
    if (node) void forgetSent(node, qm);
  }
}

function armReview(taskId: string, wait = REVIEW_MS): void {
  if (reviews.has(taskId)) return;
  const t = setTimeout(() => { reviews.delete(taskId); void reviewNode(taskId); }, wait);
  t.unref?.();
  reviews.set(taskId, t);
}

/** Write what the review or a delivery changed of a node's notes, onto its state as it is now. */
async function writeNotes(taskId: string, patch: (n: NodeAudit) => NodeAudit): Promise<void> {
  let after: NodeAudit | undefined;
  await updateAudit((cur) => {
    const n = cur.nodes[taskId];
    if (!n) return cur;
    after = patch(n);
    return { ...cur, nodes: { ...cur.nodes, [taskId]: after } };
  });
  noteState(taskId, after);
}

async function forgetSent(taskId: string, qm: string): Promise<void> {
  if (!lockNode(taskId)) return;
  try {
    await writeNotes(taskId, (n) => {
      const left = (n.sent ?? []).filter((x) => x.qm !== qm);
      if (left.length === (n.sent ?? []).length) return n;
      const { sent: _sent, ...rest } = n;
      return left.length ? { ...rest, sent: left } : rest;
    });
  } catch (err) {
    log.task.warn('thread audit: a note read was not recorded', { taskId, messageId: qm, error: err instanceof Error ? err.message : String(err) });
  } finally {
    unlockNode(taskId);
  }
}

/**
 * The review a change armed: the node's notes against its threads now, no model call. What of a note
 * taken back still stands is not told from here (its words may be fixed since, which only the rules
 * read): its keys wait in `again` for the node's next pass, which a soon read starts, and is told
 * there if that pass still finds it. A pass of the node running now: asked again shortly. Never throws.
 */
export async function reviewNode(taskId: string): Promise<Reviewed | null> {
  if (!lockNode(taskId)) { armReview(taskId); return null; }
  let retold = false;
  try {
    const { isFollower } = await import('../server-role.js');
    if (isFollower() || homeWritesStopped()) return null;
    const known = onTheirWay.get(taskId);
    if (!known) return null;
    // Read the store only when a note on its way names a card that no longer stands (the threads change often, the store is big).
    if (!standing(findingsOf(known), await filesFor(findingsOf(known))).gone.length) return null;
    const node = (await readAudit()).nodes[taskId];
    if (!node) { noteState(taskId, undefined); return null; }
    const r = await reviewNotes(taskId, node, await filesFor(findingsOf(node)));
    if (r.node === node) return r;
    const again = [...new Set([...(node.again ?? []), ...r.retell.map((f) => f.key)])];
    // Every writer of this node's state holds its lock, so the notes are as this review read them.
    await writeNotes(taskId, (n) => {
      const { sent: _sent, ride: _ride, again: _again, ...rest } = n;
      return { ...rest, ...(r.node.sent ? { sent: r.node.sent } : {}), ...(r.node.ride ? { ride: r.node.ride } : {}), ...(again.length ? { again } : {}) };
    });
    retold = r.retell.length > 0;
    return r;
  } catch (err) {
    log.task.warn('thread audit: a review of the notes on their way failed', { taskId, error: err instanceof Error ? err.message : String(err) });
    return null;
  } finally {
    unlockNode(taskId);
    // What still stands is told by the node's next pass, soon (buffered: no two-card floor).
    if (retold) void import('./thread-audit.js').then((m) => m.auditSoonUnchecked(taskId)).catch(() => {});
  }
}
