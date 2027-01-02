/**
 * Cloud → primary task-op dispatch (Phase 4).
 *
 * BEFORE: a phone task edit hit the cloud REST route, which emitted a bus event,
 * whose cloud-only subscriber wrote tasks/outbox/<opId>.json into the DATA GIT
 * REPO. That file needed a cloud commit → a hub push → a Mac pull before
 * applyOutboxOnPrimary() could run it: three git hops, 1-3 minutes, with
 * every external sync-plugin push and every phase hook waiting behind it.
 *
 * NOW: the op is applied SYNCHRONOUSLY over the existing cloud→Mac RPC lane —
 *   dispatchTaskOp() → `session.control` action `server.tasks.apply`
 *   (sessionId '__server__') → v1-control-relay callPrimaryControl() → the
 *   primary's daemon (which forwards the action string opaquely — zero daemon
 *   changes) → handleSessionControlRelay → applyTaskOp().
 * ~100ms, and the RPC reply is authoritative for the op itself. The phone's
 * HTTP response is unaffected either way: this whole module runs off a bus
 * subscriber, i.e. AFTER the route already answered 200 optimistically.
 *
 * WRITE-AHEAD: the op is on disk (its queue file) before dispatchTaskOp first waits,
 * so before the route answers, and leaves only once the Mac or the journal has it.
 * The relay may hold it for seconds (a redial, a Mac that fell asleep with its link
 * open): kept in memory only, a restart then lost a write already answered
 * (2026-12-24). A file a stopped process left is a queued op like any other.
 *
 * FALLBACK LADDER when the RPC does not land (this is the whole point of the
 * module — the old lane's one virtue was that git buffered offline):
 *
 *   bridge_offline / timeout  → queue the op under cache/task-queue/<opId>.json
 *     (NON-git; cache/ is gitignored on both boxes). Drained on the primary's
 *     bridge reconnect, on the next successful dispatch, and by a 60s sweep.
 *     Nothing is written into git — the dual-write is dead.
 *
 *   needs_upgrade (400)       → queue file AND the LEGACY git outbox file.
 *     An OLD primary answers `Unknown control action: server.tasks.apply`; it
 *     will NEVER answer this action, so a queue-only fallback would strand the
 *     op until the Mac is upgraded. The legacy file keeps the pre-Phase-4
 *     consumption path (applyOutboxOnPrimary after git pull) delivering, and
 *     the queued copy converges the instant the Mac upgrades. Double delivery
 *     is harmless: applyTaskOp is idempotent (absolute snapshot + LWW + the
 *     recently-applied opId set).
 *
 *   domain error (4xx/5xx)    → dropped, logged. The primary RAN the op and
 *     rejected it; retrying forever would wedge the queue behind a poison op.
 *
 * ORDER: the writes of one task go in the order they were made, on every path: one
 * on its way is waited for (pendingInLine), one queued or journaled is joined
 * (queuedForSameTask, journaledTaskIds), and the sweep is oldest-first (opIds sort
 * chronologically). Each field write names the value it was made on, so an older one
 * that arrives last reads as the only change and wins. Two tasks have no order. An
 * order op has no clock: the Mac takes the last one to arrive (behindOlderOrder).
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { CLOUD_MODE, TASK_QUEUE_DIR } from '../constants.js';
import { isFollower } from './server-role.js';
import { noteDiskWrite } from './observability/disk-writes.js';
import { jsonFileText, writeJsonFile } from '../utils/fs.js';
import { log } from '../logging/index.js';
import { projectOrInbox } from './inbox-project.js';
import type { Task } from './types.js';
import type { TaskOp } from './task-outbox.js';
import { mintTaskOpId } from './task-op-id.js';
import { personWrote, type TaskWriter } from './user-ask-park.js';
import { QUEUEABLE_TASK_FIELDS } from '../providers/offline-host-core.js';
import type { CarriedReport } from './offline-merge/carried-report.js';
import { _clearCompanionBasesForTesting, companionBaseOf, forgetCompanionBases, putCompanionBases, wholeBaseRow, writtenBaseRow } from './companion-bases.js';
import { COMPANION_TASK_FIELDS } from './offline-merge/companion-task-fields.js';
import { macMergesCompanionFields } from './companion-journal.js';
import { rowNeedsWholeCreate } from './leader/primary-task-fields.js';

/** Placeholder sessionId for box-level `server.*` relay actions (routines-v1 uses the same). */
const SERVER_RELAY_SID = '__server__';

/** A task op is small; the primary re-validates with its own cap. 20s is well
 *  under the daemon's 45s control-relay budget, and a task write never needs
 *  the 30s the history/terminate actions do. */
const TASK_RPC_TIMEOUT_MS = 20_000;

/** Sweep cadence for the offline queue. Unref'd — never holds the process open. */
const FLUSH_INTERVAL_MS = 60_000;

/** Max ops per sweep. A long outage can bank hundreds; firing them all at once
 *  would burst the shared bridge socket (and every op triggers a primary store
 *  write + plugin push). The next sweep picks up the rest. */
const FLUSH_BATCH_MAX = 100;

/** What a replica-side mutation hands to dispatchTaskOp. `touched`/`append`
 *  scope an update (see TaskOp in task-outbox.ts); the two reorder kinds carry
 *  whole-list ordering (no per-row LWW clock). */
export type TaskOpInput =
  | { type: 'create'; task: Task; callerSid?: string; makerUnknown?: boolean; humanTouchAt?: string }
  | { type: 'update'; task: Task; touched?: string[]; append?: { note?: string }; fields?: TaskFieldWrites; by?: TaskWriter; report?: CarriedReport }
  | { type: 'delete'; id: string; ended?: string[] }
  | { type: 'reorder'; project: string; taskIds: string[] }
  | { type: 'reorder-pins'; taskIds: string[] };

export function buildTaskOp(op: TaskOpInput): TaskOp {
  const opId = mintTaskOpId();
  const at = new Date().toISOString();
  switch (op.type) {
    case 'delete':
      return { opId, type: 'delete', at, id: op.id, ...(op.ended?.length ? { ended: op.ended } : {}) };
    case 'reorder':
      return { opId, type: 'reorder', at, project: op.project, taskIds: op.taskIds };
    case 'reorder-pins':
      return { opId, type: 'reorder-pins', at, taskIds: op.taskIds };
    case 'create':
      return { opId, type: 'create', at, task: op.task, ...(op.callerSid ? { callerSid: op.callerSid } : {}), ...(op.makerUnknown ? { makerUnknown: true as const } : {}), ...(op.humanTouchAt ? { humanTouchAt: op.humanTouchAt } : {}) };
    case 'update':
      return {
        opId, type: 'update', at, task: op.task,
        ...(op.touched?.length ? { touched: op.touched } : {}),
        ...(op.append?.note ? { append: { note: op.append.note } } : {}),
        ...(op.fields && Object.keys(op.fields).length ? { fields: op.fields } : {}),
        ...(op.by ? { by: op.by } : {}),
        ...(op.report ? { report: op.report } : {}),
      };
  }
}

// ── Per-field bases (WP13): the companion's queue merged by the section 7 rules ──

/** One field of an update: what the row held before, what was written, when (this box's clock, ms). */
export type TaskFieldWrites = Record<string, { base: unknown; value: unknown; at: number }>;

/** Fields the Mac merges (offline-host-core.ts QUEUEABLE_TASK_FIELDS). */
const MERGEABLE = new Set<string>(QUEUEABLE_TASK_FIELDS);
/**
 * The fields only this box writes for the Mac (offline-merge/companion-task-fields.ts: a watch, a
 * Brief): their bases are kept like the rest, and a write of one goes by field only while the Mac
 * said it merges them (macMergesCompanionFields); else it is left out of the bases, as any field the
 * Mac does not take from an update (the routes that write them refuse first: they ask the same).
 */
const COMPANION_ONLY = new Set<string>(COMPANION_TASK_FIELDS);
/** Derived by the write that sets the phase, never written on their own. */
const DERIVED = new Set(['completed_at', 'updated_at']);
/** A field this box has no value for: the Mac takes the newer write (task-fields.ts UNKNOWN_BASE). */
const UNKNOWN_BASE = 'unknown';

/**
 * The last value of each field of a task this box knows: the Mac's row as the task
 * copy took it, then every write made here. The base of the next write here.
 * On disk (companion-bases.ts), so a restart or a task not copied since boot keeps it.
 */
function baseRowOf(task: Task): Record<string, unknown> {
  const row: Record<string, unknown> = {};
  for (const f of [...MERGEABLE, ...COMPANION_ONLY]) row[f] = (task as unknown as Record<string, unknown>)[f] ?? null;
  return row;
}

/**
 * Tasks with a live op on its way to the Mac: sent, neither applied there nor queued
 * here yet. Such a task's base is held the way a queued op holds it (task-replica-store.ts
 * heldIds, and the two functions below): a copy round that lands meanwhile carries the
 * Mac's row from before this write, and taking that as the base would make this box's
 * next write to the field read as a second writer on the Mac (a false conflict letter).
 * A count per task: two writes to one task may be on their way at once.
 */
const liveInFlight = new Map<string, number>();
/** Every live op on its way, the order ops (no task) included. */
let liveOps = 0;

/** Creates of tasks born here whose op is on its way (the Mac, the journal or the queue takes it next). */
const createsInFlight = new Map<string, Promise<void>>();

/**
 * The writes of one task on their way, in the order they were made: the last one's hand-over (applied,
 * journaled, queued or refused) per task, which the next one waits for. Every write waits, not only one
 * behind a create: a write that still tried the Mac was overtaken by the next, which found nothing queued
 * or journaled of the task and went first; the older one then landed on top (2026-12-31: a task read
 * NEED_ACTION after its session had gone on). A write also never reaches the Mac ahead of its task's
 * create, which would read as a write to a deleted task. Order ops wait the same way for the one before
 * them that sets the same order (orderOf): the Mac takes an order by arrival.
 */
const pendingInLine = new Map<string, Promise<void>>();

/** The next place in a line, taken at once, in call order: `ahead` is the one before it, `leave` lets the next one go. */
function joinLine(line: string): { ahead?: Promise<void>; leave: () => void } {
  const ahead = pendingInLine.get(line);
  let gone!: () => void;
  const mine = new Promise<void>((resolve) => { gone = resolve; });
  pendingInLine.set(line, mine);
  return { ...(ahead ? { ahead } : {}), leave: () => { if (pendingInLine.get(line) === mine) pendingInLine.delete(line); gone(); } };
}

/**
 * Run `run` in the place of a write of task `id` made now (dispatchTaskOp): after those made before it and
 * the creates of the tasks it names, ahead of any later one, the task's base held meanwhile. For a record
 * that goes into the journal as it is (leader/own-machine-writes.ts).
 */
export async function inTaskLine<T>(id: string, named: readonly string[], run: () => Promise<T>): Promise<T> {
  const place = joinLine(id);
  holdLive(id);
  try {
    await place.ahead;
    for (const other of named) await createsInFlight.get(other);
    return await run();
  } finally {
    releaseLive(id);
    place.leave();
  }
}

/** A create of this task, made here, is on its way to the Mac (dispatchTaskOp has not handed it over yet). */
export function createInFlight(id: string): boolean {
  return createsInFlight.has(id);
}

/** Whether a live op for this task is on its way to the Mac (dispatchTaskOp). */
export function taskOpInFlight(id: string): boolean {
  return liveInFlight.has(id);
}

/** How many live ops are on their way, any kind (a forwarded task write waits behind them, v1-forward/proxy.ts). */
export function liveTaskOpsInFlight(): number {
  return liveOps;
}

function holdLive(id: string): void {
  liveInFlight.set(id, (liveInFlight.get(id) ?? 0) + 1);
}

function releaseLive(id: string): void {
  const n = (liveInFlight.get(id) ?? 0) - 1;
  if (n > 0) liveInFlight.set(id, n);
  else liveInFlight.delete(id);
}

/**
 * The task copy took these rows from the Mac (replication/task-replica-store.ts). A row
 * the copy did not store (`skipped`) or whose live op is still on its way keeps its base.
 */
export function noteKnownTaskRows(rows: readonly Task[], skipped: readonly string[] = []): void {
  const held = new Set(skipped);
  putCompanionBases(rows.filter((t) => t && typeof t.id === 'string' && !held.has(t.id) && !liveInFlight.has(t.id)).map((t) => ({ id: t.id, row: wholeBaseRow(baseRowOf(t), t.updated_at) })));
}

/** These tasks are gone here: their bases go with them (not one whose live op is on its way). */
export function forgetKnownTaskRows(ids: readonly string[]): void {
  forgetCompanionBases(ids.filter((id) => !liveInFlight.has(id)));
}

/**
 * The per-field writes of one update made here, with their bases, or undefined
 * when it set no field the Mac merges (the op then goes as before).
 * A field it set that the Mac never takes from an update (no merge rule and not in
 * task-outbox.ts UPDATE_WHITELIST, which is all merged or derived: a close's
 * `result_report`, `sync_hold`, `source`) is left out of the bases, never a reason to
 * send the whole op on the old whole-row gate: that gate drops every write to a task
 * this box made while the Mac was away (its drained create moves `updated_at` to the
 * drain's clock), so a close with a report was lost and the start kept for the Mac
 * ran on a task its asker had closed (2026-12-16).
 * Each is timed now, as it is made: a replica stamps no field times (task-manager.ts stampedFieldTimes), so
 * the ones on its row are the Mac's own, from before the write. 2026-12-25: a phone's close went with the
 * Mac's last phase time, read there as made before the message he had just sent, and the task reopened.
 * Remembers the row as written: the base of the next write.
 */
export function companionFieldWrites(task: Task, touched: readonly string[] | undefined): TaskFieldWrites | undefined {
  const known = companionBaseOf(task.id);
  const times: Record<string, number> = {};
  try {
    // An event that names no fields: the ones whose value moved from this box's base (the Mac's row as
    // copied, then every write made here), so it is merged by field too, never sent as a whole row the
    // Mac's gate drops once its row moved on (2026-12-16: a cleared focus tier, every session-link write).
    const named = touched ?? (known ? changedFromBase(task, known) : []);
    const companion = named.some((f) => COMPANION_ONLY.has(f)) && macMergesCompanionFields();
    const fields = named.filter((f) => !DERIVED.has(f) && (MERGEABLE.has(f) || (companion && COMPANION_ONLY.has(f))));
    if (fields.length === 0) return undefined;
    const row = task as unknown as Record<string, unknown>;
    const fallback = Date.parse(task.updated_at) || Date.now();
    const out: TaskFieldWrites = {};
    const madeNow = isFollower() ? Date.now() : 0;
    for (const f of fields) {
      const at = madeNow || Date.parse(task.field_at?.[f] ?? '') || fallback;
      out[f] = { base: known && f in known ? known[f] : UNKNOWN_BASE, value: row[f] ?? null, at };
      times[f] = at;
    }
    return out;
  } finally {
    putCompanionBases([{ id: task.id, row: writtenBaseRow(baseRowOf(task), touched ?? [], known, times) }]);
  }
}

/**
 * `task`'s row now shows `fields` of a write that is in the journal already (leader/own-machine-writes.ts):
 * the next write here is made on them. Not a write of now: their times stay those of the last one here.
 */
export function noteShownFields(task: Task, fields: readonly string[]): void {
  putCompanionBases([{ id: task.id, row: writtenBaseRow(baseRowOf(task), fields, companionBaseOf(task.id)) }]);
}

/**
 * Never derived from the base: pin fields, whose clear (`null`) reads on the Mac as "not named"
 * (offline-merge/pin-fields.ts), so a derived one would be acked and not applied; and the long text
 * fields, which a projection import may hold as a preview (task-outbox.ts LEGACY_NEVER_APPLY): a
 * derived preview would replace the Mac's whole text. They stay a named write's.
 */
const NEVER_DERIVED = new Set(['pinned', 'focus_tier', 'pin_order', 'summary', 'description', 'note', ...COMPANION_TASK_FIELDS]);

/** The fields the Mac merges whose value on `task` is not the base's. */
function changedFromBase(task: Task, base: Record<string, unknown>): string[] {
  const row = baseRowOf(task);
  return Object.keys(row).filter((f) => !NEVER_DERIVED.has(f) && f in base && JSON.stringify(row[f]) !== JSON.stringify(base[f] ?? null));
}

/** Tests only. */
export function _resetKnownTaskRowsForTesting(): void {
  liveInFlight.clear();
  createsInFlight.clear();
  pendingInLine.clear();
  onTheirWay.clear();
  _clearCompanionBasesForTesting();
}

function queueFile(opId: string): string {
  return path.join(TASK_QUEUE_DIR, `${opId}.json`);
}

/** Only ids we minted land in filenames — reject anything else outright. */
const SAFE_OP_ID_RE = /^[A-Za-z0-9_-]+$/;

/**
 * Ops this process is handing over now: their file is on disk (writeAhead) in case it stops, but
 * they are not queued, so no sweep sends one twice and no reader takes one for a queued op. In
 * memory on purpose: after a restart every file left is a queued op.
 */
const onTheirWay = new Set<string>();

/**
 * Put the op on disk before anything waits. Synchronous, so it is there before the route that made
 * the write answers. When the disk refuses it, the send goes on, and enqueue writes the file after it.
 */
function writeAhead(op: TaskOp): void {
  const file = queueFile(op.opId);
  // writeJsonFile's temp name: tmp-sweep.ts clears one a crash left.
  const tmp = path.join(TASK_QUEUE_DIR, `.open-walnut-${crypto.randomBytes(8).toString('hex')}.tmp`);
  try {
    fs.mkdirSync(TASK_QUEUE_DIR, { recursive: true });
    const text = jsonFileText(op);
    fs.writeFileSync(tmp, text);
    fs.renameSync(tmp, file);
    noteDiskWrite(file, Buffer.byteLength(text));
    onTheirWay.add(op.opId);
  } catch (err) {
    log.task.error('task-queue: could not save an op before sending it; a restart now would lose it', {
      opId: op.opId, type: op.type, err: String(err),
    });
  }
}

/** The Mac or the journal has the op (or the Mac refused it): its file goes. */
function dropAhead(op: TaskOp): void {
  try { fs.rmSync(queueFile(op.opId), { force: true }); } catch { /* sent again by the sweep, applied once */ }
  onTheirWay.delete(op.opId);
}

/** The queued ops' files, oldest first; not those of ops on their way. Throws when there is no queue dir. */
async function queuedNames(): Promise<string[]> {
  return (await fsp.readdir(TASK_QUEUE_DIR))
    .filter((n) => n.endsWith('.json') && !onTheirWay.has(n.slice(0, -'.json'.length))).sort();
}

/** Leave the op to the sweeps: its write-ahead file becomes a queued op, or it is written now. */
async function enqueue(op: TaskOp): Promise<void> {
  if (onTheirWay.delete(op.opId)) {
    log.task.info('task-queue: op queued for retry', { opId: op.opId, type: op.type });
    return;
  }
  if (!SAFE_OP_ID_RE.test(op.opId)) return;
  try {
    await writeJsonFile(queueFile(op.opId), op);
    log.task.info('task-queue: op queued for retry', { opId: op.opId, type: op.type });
  } catch (err) {
    log.task.error('task-queue: FAILED to queue op — cloud task change will not reach primary', {
      opId: op.opId, type: op.type, err: String(err),
    });
  }
}

/**
 * needs_upgrade only: ALSO drop the op into the legacy git outbox so an OLD
 * primary (which can never answer server.tasks.apply) still receives it over
 * git-sync. Retires itself — once the Mac runs Phase 4 code this branch is
 * never taken again.
 *
 * WRITE-ONCE: the queued copy of a needs_upgrade op survives every sweep (it is
 * what converges the instant the Mac upgrades), so a blind write here would
 * re-touch a GIT-TRACKED file every 60s forever — the exact churn Phase 3/4
 * exist to kill. Skip when the file is already there; if the primary consumed
 * and deleted it, the queued copy's RPC is what delivers next.
 *
 * Stage 4d: never for a Mac that drains the journal's task kinds. Such a Mac is
 * no pre-Phase-4 primary (its relay failed on the way, an older daemon of its
 * own), the journal or the queued copy carries the op, and the file is the git
 * path the box stops writing.
 */
async function writeLegacyOutboxFallback(op: TaskOp): Promise<void> {
  // An old primary's consumption loop predates the order ops — a legacy file
  // it can't parse would be retried on every git pull forever. Ordering is
  // cosmetic; the queued copy converges the moment the primary upgrades.
  if (op.type === 'reorder' || op.type === 'reorder-pins') return;
  if (await macDrainsTaskKinds()) return;
  try {
    const { OUTBOX_DIR } = await import('./task-outbox.js');
    const file = path.join(OUTBOX_DIR, `${op.opId}.json`);
    if (await fsp.stat(file).then(() => true).catch(() => false)) return;
    await writeJsonFile(file, op);
    log.task.warn('task-queue: primary predates server.tasks.apply — wrote LEGACY git outbox file', {
      opId: op.opId, type: op.type,
    });
  } catch (err) {
    log.task.error('task-queue: legacy outbox fallback write failed', {
      opId: op.opId, err: String(err),
    });
  }
}

type SendOutcome = 'applied' | 'retry' | 'needs_upgrade' | 'rejected' | 'primary_error';

/**
 * One `server.tasks.apply` RPC. Never throws. An update goes with this box's clock
 * (`sentAt`, the Mac measures the offset of its field times from it) and the flush
 * it is part of (`flush`: one drain on the Mac, one letter); neither is stored.
 */
async function sendOp(op: TaskOp, flush?: string): Promise<SendOutcome> {
  const { callPrimaryControl } = await import('../web/routes/v1-control-relay.js');
  const sent: TaskOp = op.type === 'update' ? { ...op, sentAt: Date.now(), ...(flush ? { flush } : {}) } : op;
  const reply = await callPrimaryControl('server.tasks.apply', SERVER_RELAY_SID, { op: sent }, TASK_RPC_TIMEOUT_MS);
  if (reply.ok) {
    log.task.info('task-queue: op applied on primary via bridge RPC', {
      opId: op.opId, type: op.type,
      applied: reply.result.applied, reason: reply.result.reason,
    });
    // It runs there, so the primary kept the task: the row is no longer deleted here, and its next copy brings it back.
    if (op.type === 'delete' && reply.result.reason === 'blocked') deleteTombstones.delete(op.id);
    return 'applied';
  }
  if (reply.failure.kind === 'needs_upgrade') return 'needs_upgrade';
  if (reply.failure.kind === 'bridge_offline') {
    log.task.info('task-queue: bridge unavailable — falling back to the offline queue', {
      opId: op.opId, type: op.type, reason: reply.failure.message,
    });
    return 'retry';
  }
  // A 5xx is the primary FAILING, not refusing: applyTaskOp threw on a write
  // lock timeout / EIO, and the relay reports that as errorKind 'internal'.
  // Dropping it here would re-open the same silent loss the primary's own
  // narrowed catch just closed — the whole point of letting it throw is that
  // SOMEBODY still holds the op. Bank it and retry.
  if (reply.failure.status >= 500) {
    log.task.warn('task-queue: primary FAILED to apply op (not a refusal) — queueing for retry', {
      opId: op.opId, type: op.type, status: reply.failure.status, err: reply.failure.message,
    });
    return 'primary_error';
  }
  // The primary RAN it and refused (bad shape, oversized, domain error). A
  // retry would produce the identical refusal forever — drop it loudly.
  log.task.error('task-queue: primary rejected op — dropping (would never succeed on retry)', {
    opId: op.opId, type: op.type, code: reply.failure.code, err: reply.failure.message,
  });
  return 'rejected';
}

/**
 * CLOUD box: send one task mutation to the primary. Never throws — the local
 * sqlite write already succeeded and the phone already has its 200; a failure
 * here degrades to the offline queue.
 */
export async function dispatchTaskOp(input: TaskOpInput): Promise<void> {
  if (!CLOUD_MODE) return;
  // Tombstone BEFORE the RPC: the projection import must never resurrect a
  // locally-deleted row, and the race window opens the moment the local
  // delete committed (the caller emits the bus event after its own write).
  if (input.type === 'delete') { recordDeleteTombstone(input.id); forgetCompanionBases([input.id]); }
  if (input.type === 'reorder' || input.type === 'reorder-pins') noteLocalOrderOp();
  const op = buildTaskOp(input);
  writeAhead(op);
  // From here until the Mac applied it, refused it, or it is queued, the task's base is
  // held (liveInFlight above). Taken at once: the local write already happened.
  const heldId = taskIdOf(op);
  if (heldId) holdLive(heldId);
  // Taken before the first await too: a start that follows the create at once finds it made here.
  const creating = op.type === 'create' && heldId && !createsInFlight.has(heldId) ? heldId : undefined;
  let created: (() => void) | undefined;
  if (creating) createsInFlight.set(creating, new Promise<void>((resolve) => { created = resolve; }));
  // In line behind the writes of the task made before it, or the same order set before (taken before any
  // await, in call order).
  const line = heldId ?? orderOf(op);
  const place = line ? joinLine(line) : undefined;
  const named = namedTasks(op);
  liveOps++;
  try {
    await place?.ahead;
    // A parent or a dependency made here goes before the write that names it: the Mac drops a link to a
    // task it does not have yet. Only creates are waited for, and a create names older tasks alone.
    for (const id of named) await createsInFlight.get(id);
    // An older op for the same task still queued goes first: the Mac applies them in
    // the order they were made (a newer edit ahead of an older one of the same field
    // would read as two writers), so this one joins the queue behind it.
    if (await queuedForSameTask(op) || await behindOlderOrder(op) || await behindNamedCreate(named)) {
      await enqueue(op);
      void flushTaskQueue();
      return;
    }
    // Records of this task still in the journal go first too: this one joins them, or
    // waits in the queue until the Mac took them (flushTaskQueue holds it).
    const journaled = await journaledTaskIds();
    if ((heldId && journaled.has(heldId)) || named.some((id) => journaled.has(id))) {
      if (await journalOp(op)) dropAhead(op);
      else await enqueue(op);
      return;
    }
    const outcome = await sendOp(op);
    if (outcome === 'applied') {
      dropAhead(op);
      // A successful RPC means the bridge is up — good moment to drain anything
      // that piled up during an earlier outage.
      void flushTaskQueue();
      return;
    }
    if (outcome === 'rejected') { dropAhead(op); return; }
    // The Mac did not answer (or its relay predates the action, while it drains the
    // journal): a field write it merges goes into the journal it drains.
    if ((outcome === 'retry' || outcome === 'needs_upgrade') && (await journalOp(op))) { dropAhead(op); return; }
    await enqueue(op);
    if (outcome === 'needs_upgrade') await writeLegacyOutboxFallback(op);
  } catch (err) {
    // Unexpected (module load, serialization) — never lose the op over it.
    log.task.error('task-queue: dispatch failed unexpectedly — queueing', {
      opId: op.opId, err: String(err),
    });
    await enqueue(op).catch(() => {});
  } finally {
    // Applied, refused, or queued (a queued op holds the task from its file).
    if (heldId) releaseLive(heldId);
    if (creating) { createsInFlight.delete(creating); created?.(); }
    place?.leave();
    liveOps--;
  }
}

/** The Mac drains the journal's task kinds (its last drain named them). */
async function macDrainsTaskKinds(): Promise<boolean> {
  try {
    const { macDrains } = await import('./companion-journal.js');
    return macDrains('task-fields') || macDrains('task-create');
  } catch {
    return false;
  }
}

/**
 * Stage 3a (docs/plan/walnut-companion-unified-replica.md): an update whose fields the
 * Mac merges, made while it does not answer, is kept in the companion's journal
 * (companion-journal.ts) rather than this queue; the Mac drains it. False when the
 * queue keeps it: not such an update, a Mac that does not drain the kind yet, or a
 * journal that refused it. The op id is the record's, so a live send that did land
 * (a timeout, not a dead link) is applied once (the task's applied_ops key).
 */
async function journalOp(op: TaskOp): Promise<boolean> {
  if (op.type === 'create') return journalCreate(op);
  if (op.type !== 'update' || op.append || !op.fields || Object.keys(op.fields).length === 0) return false;
  try {
    const { journalTaskFields } = await import('./companion-journal.js');
    // person: who wrote it rides the record, so the Mac's drain lets only a person's park through.
    return journalTaskFields({ opId: op.opId, taskId: op.task.id, fields: op.fields, ...(personWrote(op.by) ? { person: true } : {}), ...(op.report ? { report: op.report as unknown as Record<string, unknown> } : {}) })?.ok === true;
  } catch (err) {
    log.task.warn('task-queue: the journal did not take a task write, queueing it', { opId: op.opId, err: String(err) });
    return false;
  }
}

/** Where a create places its task (offline-host-core.ts task-create `placement`); the rest are its fields. */
const CREATE_PLACEMENT = new Set(['project', 'group_id', 'parent_task_id', 'focus_tier']);
/** Never sent with a create: the phase decides the status, the Mac keeps its own order and unread mark. */
const CREATE_SKIPPED = new Set(['status', 'pin_order', 'unread']);

/**
 * A task born here, as a host's `task-create` names it: the fields set on the row, and its pin (another
 * born default, an empty value, the born TODO phase are left to the Mac's create), and
 * where it goes. Exported for the tests.
 */
export function createRecordOf(task: Task): { fields: Record<string, unknown>; placement: { parentTaskId?: string; project?: string; groupId?: string; tier?: string } } {
  const row = task as unknown as Record<string, unknown>;
  // On the board or not is said either way: a create with no word of it is pinned by the Mac's default, or
  // takes the pin its maker's task has when the record gets there, not the one its maker was told here.
  const fields: Record<string, unknown> = { title: task.title, pinned: task.pinned === true };
  for (const f of MERGEABLE) {
    if (f === 'title' || f === 'pinned' || CREATE_PLACEMENT.has(f) || CREATE_SKIPPED.has(f)) continue;
    const v = row[f];
    if (v === undefined || v === null || v === '' || v === false || (Array.isArray(v) && v.length === 0)) continue;
    if (f === 'phase' && v === 'TODO') continue;
    fields[f] = v;
  }
  const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);
  return {
    fields,
    placement: {
      project: typeof task.project === 'string' ? task.project : '',
      ...(str(task.group_id) ? { groupId: task.group_id } : {}),
      ...(str(task.parent_task_id) ? { parentTaskId: task.parent_task_id } : {}),
      ...(str(task.focus_tier) ? { tier: task.focus_tier } : {}),
    },
  };
}

/**
 * What this box says of outside services for a task whose maker did not ask for local only (one that did never
 * comes here: rowNeedsWholeCreate): by the tasks above it as they are here. Nothing when who made it is not known here.
 */
async function saysOfLocal(op: Extract<TaskOp, { type: 'create' }>): Promise<{ says?: 'notLocal' | 'localOnly' | 'asAbove' }> {
  if (op.makerUnknown) return {};
  const { localAboveHere } = await import('./private-tasks/above.js');
  const above = await localAboveHere(op.task.parent_task_id ? [op.task.parent_task_id] : []);
  return { says: above === 'open' ? 'notLocal' : above === 'kept' ? 'localOnly' : 'asAbove' };
}

/** Slice 3d: a task born here while the Mac does not answer goes into the journal as `task-create`. */
async function journalCreate(op: Extract<TaskOp, { type: 'create' }>): Promise<boolean> {
  // Its local-only mark and the like ride the whole row alone: the queue keeps it, and a start kept for it waits (asked-starts.ts).
  if (rowNeedsWholeCreate(op.task)) return false;
  try {
    const { journalTaskCreate } = await import('./companion-journal.js');
    // A worker's subtask in its own project carries the session, so the Mac's drain files it
    // beside its leader (apply-v2.ts). One the user named another project for carries none: an
    // older Mac would refuse it under its old rule, and the companion already applied the new one.
    return journalTaskCreate({
      opId: op.opId, taskId: op.task.id, ...createRecordOf(op.task),
      ...await saysOfLocal(op),
      ...(op.humanTouchAt ? { humanTouchAt: op.humanTouchAt } : {}),
      ...(op.callerSid ? { actor: { kind: 'session' as const, sid: op.callerSid } } : {}),
    })?.ok === true;
  } catch (err) {
    log.task.warn('task-queue: the journal did not take a new task, queueing it', { opId: op.opId, err: String(err) });
    return false;
  }
}

/** Tasks with records the Mac has not taken from the journal yet (their ops wait behind them). */
async function journaledTaskIds(): Promise<Set<string>> {
  try {
    return (await import('./companion-journal.js')).companionJournalTaskIds();
  } catch {
    return new Set();
  }
}

let flushing = false;
/** A flush was asked for while one ran: it runs again after (an op queued behind it). */
let flushAgain = false;
let flushSeq = 0;

/** The task an op writes (none for the order ops). */
function taskIdOf(op: TaskOp): string | undefined {
  if (op.type === 'create' || op.type === 'update') return op.task?.id;
  if (op.type === 'delete') return op.id;
  return undefined;
}

/** The fields of a phase write (a close, a reopen): what may pass a queued note of its task. */
const PHASE_ONLY = new Set(['phase', 'status']);

/** An appended note (task-outbox.ts appendNote): the Mac adds it to the note as it is then, in any order with a phase write. */
const isAppendedNote = (q: TaskOp): boolean => q.type === 'update' && !!q.append?.note && !!q.fields
  && Object.keys(q.fields).every((f) => f === 'note');

/**
 * True when an op for the same task is still queued (the common empty queue costs one readdir), except
 * that a phase write merged by field passes queued appended notes of its task: an appended note never
 * goes into the journal, and a close behind one reached the Mac only after it had run the start kept
 * for the task (2026-12-16 review). Any other queued op of the task keeps its place ahead.
 */
async function queuedForSameTask(op: TaskOp): Promise<boolean> {
  const id = taskIdOf(op);
  if (!id) return false;
  if ((await queuedTaskOpCount()) === 0) return false;
  const phaseOnly = op.type === 'update' && !op.append && !!op.fields && Object.keys(op.fields).length > 0
    && Object.keys(op.fields).every((f) => PHASE_ONLY.has(f));
  return (await listQueuedOps()).some((q) => taskIdOf(q) === id && !(phaseOnly && isAppendedNote(q)));
}

/** The other tasks a write names: a parent it sets, the tasks it depends on. */
function namedTasks(op: TaskOp): string[] {
  if (op.type !== 'create' && op.type !== 'update') return [];
  const row = op.type === 'create' ? op.task
    : { parent_task_id: op.fields?.parent_task_id?.value, depends_on: op.fields?.depends_on?.value };
  const ids = [row.parent_task_id, ...(Array.isArray(row.depends_on) ? row.depends_on : [])];
  return [...new Set(ids.filter((id): id is string => typeof id === 'string' && id !== '' && id !== op.task.id))];
}

/** One of `named` waits in the queue to be made on the Mac: the write that names it waits behind it. */
export async function behindNamedCreate(named: readonly string[]): Promise<boolean> {
  if (!named.length || (await queuedTaskOpCount()) === 0) return false;
  return (await listQueuedOps()).some((q) => q.type === 'create' && named.includes(q.task.id));
}

/** Which order an order op sets, as the Mac groups it (task-manager.ts reorderTasks); none for a task's op. */
function orderOf(op: TaskOp): string | undefined {
  if (op.type === 'reorder-pins') return 'order:pins';
  if (op.type === 'reorder') return `order:project:${projectOrInbox(op.project).toLowerCase()}`;
  return undefined;
}

/**
 * A new order replaces the queued older ones it fully decides: sent after it, they would win (the Mac
 * takes an order by arrival). It does when it names every task they name: the tasks neither names keep
 * their order either way. True when the new one must go behind: an older one names a task it does not,
 * or a sweep is running and may have an older one on the wire.
 */
async function behindOlderOrder(op: TaskOp): Promise<boolean> {
  const order = orderOf(op);
  if (!order || !('taskIds' in op)) return false;
  const named = new Set(op.taskIds);
  let olderStays = false;
  for (const q of await listQueuedOps()) {
    if (orderOf(q) !== order || !('taskIds' in q)) continue;
    if (q.taskIds.every((id) => named.has(id))) await fsp.rm(queueFile(q.opId), { force: true });
    else olderStays = true;
  }
  return olderStays || flushing;
}

/**
 * Sweep cache/task-queue/ oldest-first: RPC each op, delete on success, keep on
 * transport failure. Single-flight (the 60s timer and a fresh op can both call
 * it). Stops early on the first bridge-offline outcome — if the link is down,
 * the remaining 99 ops will fail identically.
 */
export async function flushTaskQueue(): Promise<number> {
  if (!CLOUD_MODE) return 0;
  if (flushing) { flushAgain = true; return 0; }
  flushing = true;
  flushAgain = false;
  let sent = 0;
  let stopped = false;
  // One name for the ops this sweep sends: the Mac merges them as one drain, one letter.
  const flush = `f${Date.now().toString(36)}-${(flushSeq++).toString(36)}`;
  try {
    let names: string[];
    try {
      names = await queuedNames();
    } catch {
      return 0; // no queue dir yet — nothing has ever failed
    }
    const journaled = names.length ? await journaledTaskIds() : new Set<string>();
    // Tasks whose write this sweep holds: their later ones, and the ones that name them, wait too.
    const held = new Set<string>(journaled);
    for (const name of names.slice(0, FLUSH_BATCH_MAX)) {
      const file = path.join(TASK_QUEUE_DIR, name);
      let op: TaskOp;
      try {
        op = JSON.parse(await fsp.readFile(file, 'utf-8')) as TaskOp;
        if (!op || !op.opId || !op.type) throw new Error('malformed op');
      } catch (err) {
        // It was on its way when the names were read, and arrived since.
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') continue;
        // Unreadable/garbage — drop it, never wedge the queue behind it.
        log.task.warn('task-queue: unreadable queued op — removing', { file, err: String(err) });
        await fsp.rm(file, { force: true }).catch(() => {});
        continue;
      }
      // Its task's journal records are older: the Mac takes those first (the ack flushes again).
      const opTask = taskIdOf(op);
      if (opTask && (held.has(opTask) || namedTasks(op).some((id) => held.has(id)))) { held.add(opTask); continue; }
      const outcome = await sendOp(op, flush);
      if (outcome !== 'applied' && outcome !== 'rejected') stopped = true;
      if (outcome === 'retry') break; // bridge down — the rest would fail too
      // The primary's store is struggling (lock timeout / EIO). Keep the file
      // and stop the sweep: the remaining ops would contend for the same lock
      // and make it worse. The next sweep retries from here.
      if (outcome === 'primary_error') break;
      if (outcome === 'needs_upgrade') {
        // Keep the queue copy for the post-upgrade convergence, but make sure
        // the legacy lane carries it now.
        await writeLegacyOutboxFallback(op);
        break; // an old primary rejects every op — no point continuing
      }
      await fsp.rm(file, { force: true }).catch(() => {});
      sent++;
    }
    if (sent > 0) log.task.info('task-queue: flushed queued ops', { sent, queued: names.length });
    return sent;
  } finally {
    flushing = false;
    // An op queued behind this sweep (dispatchTaskOp's same-task rule) goes now, not in 60s.
    if (flushAgain && !stopped) { flushAgain = false; void flushTaskQueue(); }
  }
}

/** Pending queued ops (diagnostics/tests). */
export async function queuedTaskOpCount(): Promise<number> {
  try {
    return (await queuedNames()).length;
  } catch {
    return 0;
  }
}

/**
 * How many task writes the Mac has not taken from here yet: on their way, or queued. Undefined when the
 * queue cannot be read, which is not "none": the Mac ends a wait on this word (offline-merge/companion-read.ts).
 */
export async function undeliveredTaskOps(): Promise<number | undefined> {
  try {
    const files = (await fsp.readdir(TASK_QUEUE_DIR)).filter((n) => n.endsWith('.json')).length;
    return Math.max(files, liveOps);
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'ENOENT' ? liveOps : undefined;
  }
}

/** Read the queued ops (oldest-first). Used by the projection import to skip
 *  rows with an undelivered local write — same role listPendingOps plays for
 *  the legacy git outbox. Unreadable files are left alone here (the flush
 *  sweep owns removal). */
export async function listQueuedOps(): Promise<TaskOp[]> {
  let names: string[];
  try {
    names = await queuedNames();
  } catch {
    return [];
  }
  const out: TaskOp[] = [];
  for (const name of names) {
    try {
      const op = JSON.parse(await fsp.readFile(path.join(TASK_QUEUE_DIR, name), 'utf-8')) as TaskOp;
      if (op && op.opId && op.type) out.push(op);
    } catch { /* flush sweep drops it */ }
  }
  return out;
}

// ── Delete tombstones ────────────────────────────────────────────────────────
// The projection import is upsert-only, so a projection frame BUILT before the
// primary applied a replica-side delete but ARRIVING after the queue drained
// would resurrect the deleted row (the pending-op guard no longer covers it).
// A short-lived tombstone bridges that window; the next projection the primary
// exports post-delete no longer contains the row, so a TTL is enough.

const TOMBSTONE_TTL_MS = 15 * 60_000;
const deleteTombstones = new Map<string, number>();

/** When the replica last dispatched an order op ('reorder'/'reorder-pins').
 *  The projection import's order-alignment must stand down for a while after
 *  one: a projection frame built BEFORE the primary applied the reorder would
 *  otherwise re-impose the old order (the projection-lag echo family). */
let lastOrderOpAt = 0;

export function noteLocalOrderOp(): void {
  lastOrderOpAt = Date.now();
}

export function hasRecentOrderOp(ttlMs = TOMBSTONE_TTL_MS): boolean {
  return Date.now() - lastOrderOpAt < ttlMs;
}

export function recordDeleteTombstone(id: string): void {
  const now = Date.now();
  deleteTombstones.set(id, now);
  // Opportunistic sweep — the map only grows while deletes happen.
  for (const [k, at] of deleteTombstones) {
    if (now - at > TOMBSTONE_TTL_MS) deleteTombstones.delete(k);
  }
}

export function hasDeleteTombstone(id: string): boolean {
  const at = deleteTombstones.get(id);
  if (at === undefined) return false;
  if (Date.now() - at > TOMBSTONE_TTL_MS) {
    deleteTombstones.delete(id);
    return false;
  }
  return true;
}

/** Tests only. */
export function _resetDeleteTombstonesForTesting(): void {
  deleteTombstones.clear();
}

/**
 * CLOUD box: start the drain triggers, fastest first.
 *   1. The primary's bridge (re)connects — the whole banked outage drains within
 *      a round trip. bridge-registry fires this from registerBridge() through
 *      the setPrimaryBridgeConnectedHandler callback seam (the same shape as its
 *      mobile-event sink, so transport never imports core/).
 *   2. Any successful dispatch (inside dispatchTaskOp) — covers the case where
 *      the socket was already up while individual RPCs were failing.
 *   3. Once at the start, for what the last process left.
 *   4. This 60s interval — the floor for a quiet box. Unref'd: never holds the
 *      process open.
 */
export function startTaskQueueFlush(): { stop: () => void } {
  const timer = setInterval(() => { void flushTaskQueue(); }, FLUSH_INTERVAL_MS);
  timer.unref?.();
  let unhook: (() => void) | null = null;
  void (async () => {
    try {
      const { setPrimaryBridgeConnectedHandler } = await import('../web/ws/bridge-registry.js');
      setPrimaryBridgeConnectedHandler(() => {
        log.task.info('task-queue: primary bridge connected — draining queued ops');
        void flushTaskQueue();
      });
      unhook = () => setPrimaryBridgeConnectedHandler(null);
    } catch (err) {
      // Non-fatal: the other triggers still drain the queue.
      log.task.warn('task-queue: could not hook the bridge-connected trigger', { err: String(err) });
    }
    // What the last process left goes now: a bridge that connected before the hook fired nothing here.
    void flushTaskQueue();
  })();
  return {
    stop: () => {
      clearInterval(timer);
      unhook?.();
    },
  };
}
