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
import { registerMemoryHolder, stringCharsOf } from '../observability/memory-ledger.js';
import type { AuditFinding } from './thread-audit-rules.js';
import { readAudit, updateAudit, type NodeAudit, type SentNote } from './thread-audit-store.js';
import { cardsOf, standing, type ThreadFiles } from './thread-audit-stands.js';
import { RIDE_KEY, rideStatus } from './thread-audit-tell.js';
import type { OrgThread } from './threads-model.js';

/** How long after a change of a named task's threads a node's notes are reviewed: a burst of changes is read once. */
export const REVIEW_MS = 3_000;
/**
 * A note that cannot be settled now (its row on its way to the host, the host not answering, a card's
 * file not read) is reviewed again this much later, at most REVIEW_TRIES times; past that it stays on
 * record and the node's next pass reviews it.
 */
export const RETRY_MS = 15_000;
export const REVIEW_TRIES = 20;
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
/** The reviews each unsettled note has had (by its row, or `ride:<node>`): bounded by REVIEW_TRIES. */
const tries = new Map<string, number>();

registerMemoryHolder({
  name: 'thread-audit.notes-on-their-way',
  // One entry a node with a note unread: at most SENT_MAX notes and a riding one, 8 findings each.
  budgetBytes: 4 * 1048576,
  read: () => ({ entries: onTheirWay.size + tries.size, chars: stringCharsOf([...onTheirWay.values()], 6) }),
});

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

/** The check runs: its switch on and the org on, as for a pass. Off leaves the notes on their way alone (reviewed again once it is on). */
async function checkOn(): Promise<boolean> {
  const [{ threadAuditOn }, { isOrgEnabled }] = await Promise.all([import('./thread-audit.js'), import('./org-enabled.js')]);
  return (await threadAuditOn()) && (await isOrgEnabled());
}

/** The index read once from the store (the clock's start). Never throws. */
export async function loadNotes(): Promise<void> {
  try {
    if (!(await checkOn())) return;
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
  tries.clear();
}

/** Tests: the nodes with a note on its way, and the rows they wait in. */
export function notesOnTheirWay(): { nodes: string[]; rows: string[] } {
  return { nodes: [...onTheirWay.keys()], rows: [...onTheirWay.values()].flatMap((n) => (n.sent ?? []).map((x) => x.qm)) };
}

/** The thread files of the tasks these findings name, beside `have` (a file that could not be read is left out: its findings read as unknown). */
export async function filesFor(findings: readonly AuditFinding[], have: ThreadFiles = new Map()): Promise<Map<string, { threads: OrgThread[] }>> {
  const { readThreads } = await import('./threads-store.js');
  const out = new Map<string, { threads: OrgThread[] }>([...have].map(([k, v]) => [k, { threads: [...v.threads] }]));
  for (const taskId of new Set(findings.flatMap(cardsOf).map((c) => c.taskId))) {
    if (out.has(taskId)) continue;
    const file = await readThreads(taskId).catch(() => null);
    if (file) out.set(taskId, { threads: [...file.threads] });
  }
  return out;
}

/**
 * Take back a sent note's queue row: `taken` (removed here or on a host, or in no queue we asked:
 * what of it stands is told again), `read` (in its CLI's hands here), `moving` (on its way to the
 * host, a transit or the spool: asked again later), `unknown` (a host could not be asked). A row
 * keeps its id when its session is replaced (session-queue-park.ts migrateSessionQueue), so the host
 * of the node's session now is asked too.
 */
export async function takeBackSent(taskId: string, sent: Pick<SentNote, 'sid' | 'qm'>): Promise<'taken' | 'read' | 'moving' | 'unknown'> {
  const { rowOnTheWay } = await import('../session-queue-transit.js');
  if (await rowOnTheWay(sent.qm)) return 'moving';
  const { takeBackRow } = await import('./thread-reply-rows.js');
  const r = await takeBackRow(sent.qm, sent.sid, OF);
  if (!r.asked) return 'unknown';
  if (r.taken) return 'taken';
  if (r.row) return r.row.status === 'processing' ? 'read' : 'moving';
  const { currentSessionOf } = await import('./thread-audit-tell.js');
  const now = await currentSessionOf(taskId);
  if (now && now !== sent.sid) {
    const again = await takeBackRow(sent.qm, now, OF);
    if (!again.asked) return 'unknown';
    if (again.row) return again.taken ? 'taken' : again.row.status === 'processing' ? 'read' : 'moving';
  }
  // In no queue we asked, after we asked to remove it: a host that removed it and answered late, or a
  // pass that took it back and stopped before it wrote. A read row ends its review by its delivered
  // event first (rowsDelivered), so this is a note taken back: what of it stands is told again.
  return 'taken';
}

/** One more review of an unsettled note, while it has tries left. */
function retryLater(taskId: string, key: string): void {
  const n = (tries.get(key) ?? 0) + 1;
  tries.set(key, n);
  if (n <= REVIEW_TRIES) armReview(taskId, RETRY_MS);
}

export interface Reviewed {
  /** The node's state with each note that was taken back or ended removed. */
  node: NodeAudit;
  /** What of a note taken back still stands: told again. */
  retell: AuditFinding[];
  tookBack: number;
}

/**
 * A node's notes on their way, against the threads as read (`files`, with the file of any task a
 * note names that they lack): one whose findings all stand stays; one with a finding that no longer
 * stands is taken back and what of it still stands or is not known is returned to be told again. One
 * that also names a card whose file could not be read is left on its way and reviewed again (a
 * finding not known is never dropped), as is a row on its way to the host or a host that could not be
 * asked. A riding note no message carried and the slot lost is told again the same way. A row in its
 * CLI's hands ends its review. Never throws.
 */
export async function reviewNotes(taskId: string, node: NodeAudit, files: ThreadFiles): Promise<Reviewed> {
  let next = node;
  const retell: AuditFinding[] = [];
  let tookBack = 0;
  try {
    const all = await filesFor(findingsOf(node), files);
    const kept: SentNote[] = [];
    for (const sent of node.sent ?? []) {
      const s = standing(sent.findings, all);
      if (!s.gone.length) { kept.push(sent); tries.delete(sent.qm); continue; }
      const unsure = s.unknown.length > 0 && (tries.get(sent.qm) ?? 0) < REVIEW_TRIES;
      const back = unsure ? 'unknown' : await takeBackSent(taskId, sent);
      if (back === 'unknown' || back === 'moving') { kept.push(sent); retryLater(taskId, sent.qm); }
      else tries.delete(sent.qm);
      if (back === 'taken') { tookBack++; retell.push(...s.stand, ...s.unknown); }
      log.task.info('thread audit: a note on its way names a card no longer open as itself', { taskId, messageId: sent.qm, gone: s.gone.map((f) => f.key), unknown: s.unknown.length, back });
    }
    if (kept.length !== (node.sent ?? []).length) {
      const { sent: _sent, ...rest } = next;
      next = kept.length ? { ...rest, sent: kept } : rest;
    }
    const ride = node.ride;
    if (ride?.findings?.length) {
      const s = standing(ride.findings, all);
      const key = `ride:${taskId}`;
      if (s.gone.length && s.unknown.length && (tries.get(key) ?? 0) < REVIEW_TRIES) retryLater(taskId, key);
      else if (s.gone.length) {
        tries.delete(key);
        const status = await rideStatus(ride);
        if (status.pending.size) {
          const { unrideLine } = await import('../sessions/status-riding.js');
          unrideLine(ride.sid, RIDE_KEY);
          tookBack++;
        }
        if (status.pending.size || status.lost.size) retell.push(...s.stand, ...s.unknown);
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
    // A patch that changed nothing hands back the file as read: nothing to write.
    if (after === n) return cur;
    return { ...cur, nodes: { ...cur.nodes, [taskId]: after } };
  });
  noteState(taskId, after);
}

async function forgetSent(taskId: string, qm: string, attempt = 0): Promise<void> {
  if (homeWritesStopped()) return;
  // A pass or a review holds the node: asked again shortly (a read row must never read as taken back later).
  if (!lockNode(taskId)) {
    if (attempt < REVIEW_TRIES) setTimeout(() => { void forgetSent(taskId, qm, attempt + 1); }, 1_000).unref?.();
    return;
  }
  try {
    tries.delete(qm);
    if (!(await checkOn())) return;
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
    if (isFollower() || homeWritesStopped() || !(await checkOn())) return null;
    const known = onTheirWay.get(taskId);
    if (!known) return null;
    // Read the store only when a note on its way names a card that no longer stands (the threads change often, the store is big).
    if (!standing(findingsOf(known), await filesFor(findingsOf(known))).gone.length) return null;
    const node = (await readAudit()).nodes[taskId];
    if (!node) { noteState(taskId, undefined); return null; }
    const r = await reviewNotes(taskId, node, new Map());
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
