/**
 * The write port of a host replica (docs/plan/walnut-replica-servers-impl.md,
 * sections 5 and 7; WP10): what a route's write becomes while the Mac is away.
 *
 * The replica never writes its copies. A route that the dispatcher marked as an
 * away write (req.replicaWrite, dispatch.ts) hands its write here, and the port
 * turns it into ONE follower command on the link to this host's daemon, which
 * journals it for the Mac:
 *
 *   follower.op {op, args, opId, base, actor}
 *     actor   who made the write: the paired device (its stable record id from the
 *             device copy, host-server/device-copy.ts), or, for this host's own
 *             `walnut` calls (local-calls.ts), the session or the plugin job that called
 *     opId    the request's x-walnut-op-id, minted by the dispatcher when the client
 *             sent none (the iOS app); a lost answer is asked again under the SAME id
 *             (dispatch.ts run), and the daemon answers a pending id with its first
 *             record, so a retry appends once
 *     base    per field, the value this replica showed when the write was made: the
 *             copy plus the overlay (pending records, overlay.ts), `'unknown'` when the
 *             copy has no such field; the Mac's drain merges by it (section 7)
 *     ids     minted here: a new task's id (timestamp plus 8 random bytes, so two
 *             writers never collide) and a Board post's id (the id this replica and
 *             the daemon show; the Mac's drain posts under an id of its own, and its
 *             applied-ops ledger is what keeps a replayed post from landing twice)
 *   all or nothing: a write naming ANY field outside the queueable set answers
 *     `needs_leader {why:'fields', fields}` and nothing of it is sent
 *   checked as the Mac checks it: the field rules the Mac's drain runs on the patch
 *     (core/offline-merge/patch-check.ts, the twin of the Mac's task routes) run here
 *     first, so a write the Mac would refuse answers 400 now and is never kept
 *   one op id, one change: the daemon answers a retry with its first record; an op
 *     id it holds for another kind of change answers `409 op_id_reused` (the Mac's
 *     op-id middleware answers the same), and a retry is shown and correlated as the
 *     first attempt (a create names the task the first attempt made)
 *
 *   follower.send {sid, text, messageId}     a message to a session that runs here
 *   follower.permission {sid, requestId, ...} an answer to that session's prompt
 *
 * Every answer the port gives is the route's: `{status, body}` (the away routes
 * send it as JSON), or `answered` when the dispatcher already answered the
 * request itself (forwarded to the Mac that came back, or a 503 it chose).
 */

import type { PeerHandOff } from '../core/sessions/send-rules.js'
import crypto from 'node:crypto'
import { messageIdOfOpId } from '../lib/op-call-id.js'
import { attachJudgeFirst } from '../core/session-channel/host-judged-lines.js'
import { sentWordsOut } from '../core/sessions/upstream-blocks.js'
import { boxHopRefusal, boxWire, pressWire, THREAD_BOX_CAP, type BoxRef, type PressRef } from '../core/org/box-ref.js'
import type { ReplicaWrite, ReplicaWriteResult } from './dispatch.js'
import { deriveStatusFromPhase, phaseDerivedFields, phaseFromStatus } from '../core/phase.js'
import { PIN_TIER_POLICY, type Task, type TaskPhase, type TaskStatus } from '../core/types.js'
import { RefusedWrite, checkResolvedPatch } from '../core/offline-merge/patch-check.js'
import { opWriteFields } from '../core/offline-merge/journal-actor.js'
import { createdRow, mintTaskId, type CreateMarks } from '../core/offline-merge/task-row-fold.js'
import type { CallerPlacement } from '../core/sessions/caller-placement.js'
import { projectOrInbox } from '../core/inbox-project.js'
import { localAbove, type AboveRow } from '../core/private-tasks/above.js'
import { namesSession } from '../core/plugins/plugin-caller.js'
import { CREATE_LOCAL_CAP, INHERITED_PROJECT_CAP, placeAwayCreate, plainCaller } from './away-create-placement.js'
import { KEYED_CREATE_CAP, sortCreateBody } from './away-create-fields.js'
import { createdByKey, createPayloadOf, isMailSourceKey, KEY_CONFLICT_WORDS, taskIdForKey, validateIdempotencyKey } from '../core/task-create-key.js'

/**
 * The fields a task write may queue (the task-outbox whitelist plus phase, parent,
 * pinned and focus tier), the same list the daemon checks (offline-host-core.ts
 * QUEUEABLE) and the Mac's drain applies (core/offline-merge/task-fields.ts).
 */
export const QUEUEABLE_TASK_FIELDS: readonly string[] = [
  'title', 'status', 'phase', 'priority', 'project', 'group_id', 'due_date', 'start_date', 'end_date', 'pinned', 'tags',
  'summary', 'description', 'note', 'sprint', 'unread', 'focus_tier', 'pin_order', 'depends_on', 'wait_until', 'parent_task_id', 'watched_at', 'background_at',
]
/** A create's placement keys: they place the new task and are no field write of their own. */
export const CREATE_PLACEMENT_KEYS: readonly string[] = ['parent_task_id', 'project', 'group_id', 'focus_tier', 'order', 'id']
/** Inputs a route accepts and drops (an older client's), never a reason to refuse. */
const DROPPED_INPUTS = new Set(['id', 'messageId', 'clientRequestId', 'wait_report'])

/**
 * Who made an away write: a paired device by its stable id, or one of this host's own callers
 * (a session, a plugin job) through the replica's in-process credential (write-actor.ts).
 */
export type WriteActor =
  | { kind: 'device'; deviceId: string; name?: string }
  | { kind: 'session'; sid: string }
  | { kind: 'plugin-job'; plugin: string; job: string }

/** The actor as log fields. */
export function actorFields(actor: WriteActor): Record<string, string> {
  if (actor.kind === 'device') return { deviceId: actor.deviceId }
  if (actor.kind === 'session') return { sessionId: actor.sid }
  return { plugin: actor.plugin, job: actor.job }
}

/** What a route answers. */
export type PortAnswer =
  | { answered: false; status: number; body: Record<string, unknown> }
  | { answered: true }

/** A task row as a reader shows it (copy plus overlay). */
export type TaskRow = Record<string, unknown> & { id: string }

/** The Board document a write is checked against (copy plus overlay). */
export interface BoardBase {
  html: string
  version: number
  updated_by?: string
  updated_session_id?: string
  html_sources?: import('../providers/offline-board-core.js').OfflineHtmlSource[]
  threads?: Record<string, unknown>
  marks?: Record<string, unknown>
  projects?: Record<string, unknown>
  choices?: Record<string, unknown>
}

export interface WritePortDeps {
  /** The task as this replica shows it now (the copy plus pending records), or null. */
  task(id: string): Promise<TaskRow | null>
  /** The answer for a write on a task `task` has not (row-source.ts missing); absent: `not_found`. */
  missing?(id: string): PortAnswer
  /** Whether this host's journal made the task and its create is still pending, never taken by the Mac yet (overlay.ts createPending). */
  createdHere?(id: string): boolean
  /** The Board of a task as this replica shows it now, or null when it has none. */
  board(taskId: string): Promise<BoardBase | null>
  /** A write the daemon took: the overlay holds it from now on (and asks the daemon again soon). */
  noteWritten(entry: WrittenEntry): void
  /**
   * A task write's answer row as a read shows it right after (the reader fold, the Mac's session
   * enrichment: away-wiring.ts), so its `execution` is the one task_get reads; absent or failing:
   * the journal's row as it is.
   */
  forReaders?(row: TaskRow): Promise<TaskRow>
  /**
   * Who makes a create, as the leader's drain places it (journal-actor.ts createCaller), reading a
   * session's task as this replica shows it: away-create-placement.ts. Absent: a device is a person,
   * anyone else an unknown caller (nothing inherited, nothing refused).
   */
  createCaller?(actor: WriteActor): Promise<CallerPlacement>
  /** Whether the leader keeps this task on itself, its id alone here (kinds/local-tasks.ts): a key that names one made it there already. */
  keptLocal?(id: string): Promise<boolean>
  /** The follower link's daemon capabilities (null: not known yet): whether its journal keeps an inherited project. */
  capabilities?(): readonly string[] | null
  randomHex?(bytes: number): string
  now?(): number
  log?(level: 'info' | 'warn', msg: string, data?: Record<string, unknown>): void
}

/** What the overlay learns at once from a write the daemon took (before its next follower.pending). */
export interface WrittenEntry {
  opId: string
  seq: number
  rev: number
  kind: string
  at: number
  actor: WriteActor
  record: Record<string, unknown>
  /**
   * A create's `client_request_id` (POST /api/tasks): never stored, echoed on the
   * `task:created` event as the Mac does, so the creating page swaps its optimistic row.
   */
  clientRequestId?: string
}

/** A refusal code's HTTP status. `internal` (a failed delivery, a host exception) is transient: 503, never a 409 conflict. */
const STATUS_OF: Readonly<Record<string, number>> = {
  needs_leader: 503, queue_full: 503, journal_unwritable: 503, leader_unsure: 503, internal: 503,
  throttled: 429, not_found: 404, no_board: 404, bad_request: 400, bad_id: 400, message_too_long: 400,
  board_too_large: 413, board_version_conflict: 409, status_set_by_user: 409, not_running: 409, edit_not_found: 409,
  op_id_reused: 409, idempotency_conflict: 409, session_exists: 409, hub_timeout: 504, start_unconfirmed: 504, start_not_known: 503,
}

/** The built-in Focus tiers; a custom tier is checked by the Focus routes (away-writes.ts), which know the board's. */
const BUILTIN_TIERS: readonly string[] = PIN_TIER_POLICY.map((p) => p.tier as string)
/** A wait clock as a duration ("6h", "3d"): the drain turns it into a time (patch-check.ts normalizeQueuedFields). */
const DURATION_RE = /^\d+(?:\.\d+)?\s*(ms|s|m|h|d)$/i

/**
 * The Mac's field rules on a write, before anything is sent (patch-check.ts, which the
 * drain runs on the same patch): null when the Mac would take it, else its sentence.
 * `row` is the task as this replica shows it (the rules that read the row, a wait clock
 * on a task that is not waiting or an end date with no start, read it too). A custom
 * Focus tier and a wait duration are left to the routes and the drain that know them.
 */
export function macRefusalOf(row: Record<string, unknown>, values: Record<string, unknown>): string | null {
  const patch = { ...values }
  if (typeof patch.focus_tier === 'string' && !BUILTIN_TIERS.includes(patch.focus_tier)) delete patch.focus_tier
  if (typeof patch.wait_until === 'string' && DURATION_RE.test(patch.wait_until.trim())) delete patch.wait_until
  try {
    checkResolvedPatch(row as unknown as Task, patch)
    return null
  } catch (err) {
    if (err instanceof RefusedWrite) return err.message
    throw err
  }
}

/** The fields of `values` a task write may not queue (empty: all of them may). */
export function unqueueableFields(values: Record<string, unknown>): string[] {
  return Object.keys(values).filter((k) => !QUEUEABLE_TASK_FIELDS.includes(k))
}

/**
 * A field write's base: what this replica shows for it now, `'unknown'` when the row has no
 * such field. `whole`: the row is one this host's journal made (its create still pending),
 * so a field it lacks is unset (null), never unknown: the Mac makes the same row, and an edit
 * of it is taken whatever else the drain touched first (a base 'unknown' loses to the Mac's
 * newer row time, and the edit of a task made and edited away was dropped).
 */
export function fieldBases(row: Record<string, unknown> | null, values: Record<string, unknown>, whole = false): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const k of Object.keys(values)) {
    const v = row && Object.prototype.hasOwnProperty.call(row, k) ? row[k] : undefined
    out[k] = v === undefined ? (whole ? null : 'unknown') : v
  }
  return out
}

// A new task's id (its time, then 8 random bytes: two writers never collide; today's generateId has
// 16 random bits), the created row and its pin default: the journal fold (task-row-fold.ts).
export { mintTaskId, createdRow } from '../core/offline-merge/task-row-fold.js'

/** A Board post's id, minted by the writer: the one shown here until the Mac's copy of the post comes back. */
export function mintPostId(randomHex: (bytes: number) => string): string {
  return `bm-host-${randomHex(8)}`
}

/** A refusal in the route's shape: `needs_leader` the dispatcher's (`{code, why, retryAfter, message}`), the rest `{code, message}`. */
export function refusalAnswer(code: string, message: string, detail?: unknown, retryAfterMs?: number): PortAnswer {
  const d = (detail && typeof detail === 'object' ? detail : {}) as { why?: unknown; fields?: unknown }
  const status = STATUS_OF[code] ?? 409
  const retryAfter = retryAfterMs !== undefined ? Math.max(1, Math.ceil(retryAfterMs / 1000)) : status === 503 ? 5 : undefined
  return {
    answered: false, status,
    body: {
      error: {
        code, message,
        ...(typeof d.why === 'string' ? { why: d.why } : {}),
        ...(Array.isArray(d.fields) ? { fields: d.fields } : {}),
        ...(retryAfter !== undefined ? { retryAfter } : {}),
      },
    },
  }
}

/** The write needs the Mac, nothing of it was sent. */
export function needsLeaderAnswer(why: string, message: string, extra: Record<string, unknown> = {}): PortAnswer {
  return { answered: false, status: 503, body: { error: { code: 'needs_leader', why, retryAfter: 5, message, ...extra } } }
}

function inputs(patch: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(patch)) if (!DROPPED_INPUTS.has(k) && v !== undefined) out[k] = v
  return out
}

export interface WritePort {
  /** An edit (a reopen is a phase): `task_update`. */
  taskUpdate(w: ReplicaWrite, actor: WriteActor, taskId: string, patch: Record<string, unknown>): Promise<PortAnswer>
  /** A complete: `task_complete` (the phase field, base the phase shown); `body`, the route's, says more only online. */
  taskComplete(w: ReplicaWrite, actor: WriteActor, taskId: string, body?: Record<string, unknown>): Promise<PortAnswer>
  /**
   * A new task under an id minted here: `task_create`. `localOnly`: its maker's launch keeps it off
   * outside services (local by default online). Any other create is not that, and its record says so:
   * the leader holds one that says neither (apply-v2.ts localChoiceOf).
   */
  taskCreate(w: ReplicaWrite, actor: WriteActor, input: Record<string, unknown>, opts?: { localOnly?: boolean; check?: boolean }): Promise<PortAnswer>
  /**
   * Why a create asked `local` under an `idempotency_key` would be refused here now (null: it would be
   * made): `taskCreate` itself run on made-up words (`check`), up to the process manager's own checks
   * (`w` asks its `follower.op` with `check`), so what this says and what a create gets are one decision.
   */
  createRefusal(w: Pick<ReplicaWrite, 'submit'>, actor: WriteActor): Promise<{ code: string; message: string } | null>
  /** A move next to `anchor` (null: the end of its tier): `task_move`. */
  taskMove(w: ReplicaWrite, actor: WriteActor, taskId: string, anchor: { after?: string; before?: string } | null, tier?: string): Promise<PortAnswer>
  /** A Board write (`board_set`, `board_edit`, `board_post`, `board_project_set`), checked against the Board shown here. */
  board(w: ReplicaWrite, actor: WriteActor, op: string, taskId: string, args: Record<string, unknown>): Promise<PortAnswer>
  /**
   * A message to a session that runs on this host: `follower.send`. A person's text is
   * escaped as the Mac's queue escapes it; `framed`: text already in its sender's envelope
   * (a local call's, away-starts.ts) goes as it is. `handOff`: the work a session's task start hands
   * on with it, by session `handOff.by` (away-starts.ts), journaled with the delivery for the leader's
   * drain (send-rules.ts PeerHandOff; an older daemon drops it). `ownOpId`: the record carries this write's op
   * id, so the same call made to the leader later is answered from its ledger, never delivered again.
   */
  send(w: ReplicaWrite, sid: string, text: string, messageId?: string, opts?: { framed?: boolean; threadId?: string; person?: boolean; threadBox?: BoxRef; threadPress?: PressRef; handOff?: PeerHandOff & { by: string }; ownOpId?: boolean }): Promise<PortAnswer>
  /** A person's answer to that session's prompt: `follower.permission`. */
  permission(w: ReplicaWrite, sid: string, answer: Record<string, unknown>): Promise<PortAnswer>
  /** A paired device revoked while away: `device_revoke` (applied to this replica's device copy by the caller). */
  deviceRevoke(w: ReplicaWrite, actor: WriteActor, deviceId: string, name: string): Promise<PortAnswer>
}

export function createWritePort(deps: WritePortDeps): WritePort {
  const hex = deps.randomHex ?? ((n: number) => crypto.randomBytes(n).toString('hex'))
  const now = deps.now ?? Date.now
  const log = deps.log ?? (() => {})
  const missing = (id: string): PortAnswer => (deps.missing ? deps.missing(id) : refusalAnswer('not_found', `Task ${id} not found`))

  /** The daemon's answer as the route's: the overlay learns a write it took at once. */
  function settle(r: ReplicaWriteResult, actor: WriteActor, record: Record<string, unknown>, ok: (reply: Record<string, unknown>) => PortAnswer, clientRequestId?: string): PortAnswer {
    if (r.kind === 'answered') return { answered: true }
    if (r.kind === 'refused') {
      log('info', 'replica: an away write was refused', { code: r.code, op: record.op ?? record.kind, error: r.message })
      return refusalAnswer(r.code, r.message, r.detail, r.retryAfterMs)
    }
    const reply = r.reply
    const seq = typeof reply.seq === 'number' ? reply.seq : 0
    const opId = typeof reply.opId === 'string' ? reply.opId : ''
    const duplicate = reply.duplicate === true
    // The daemon holds this op id for another kind of change (a client that reused it):
    // the Mac's op-id middleware refuses the same, and nothing of this write was kept.
    if (duplicate && typeof reply.kind === 'string' && typeof record.kind === 'string' && reply.kind !== record.kind) {
      log('warn', 'replica: an away write reused the op id of another change', { opId, kind: record.kind, heldKind: reply.kind, ...actorFields(actor) })
      return refusalAnswer('op_id_reused', 'This op id was already used for another change; nothing of this one was saved.')
    }
    // A retry's answer names the first attempt's record (a create, the task it made). The
    // overlay is told either way: its first answer may be the one that was lost, so neither
    // the row nor the page's correlation id (task:created) reached anyone yet.
    if (opId && seq > 0 && typeof reply.kind === 'string') {
      const firstTask = typeof reply.taskId === 'string' && reply.taskId ? reply.taskId : undefined
      const noted = reply.kind === 'task-create' && firstTask ? { ...record, taskId: firstTask } : record
      deps.noteWritten({ opId, seq, rev: typeof reply.rev === 'number' ? reply.rev : 1, kind: reply.kind, at: now(), actor, record: { ...noted, kind: reply.kind }, ...(clientRequestId ? { clientRequestId } : {}) })
    }
    log('info', 'replica: an away write was journaled', { opId, seq, kind: reply.kind, duplicate, ...actorFields(actor) })
    return ok(reply)
  }

  async function fieldsWrite(w: ReplicaWrite, actor: WriteActor, taskId: string, op: 'task_update' | 'task_complete', values: Record<string, unknown>): Promise<PortAnswer> {
    const row = await deps.task(taskId)
    if (!row) return missing(taskId)
    const refused = macRefusalOf(row, values)
    if (refused) return refusalAnswer('bad_request', refused)
    // The drain holds a session's (or a plugin job's) write to what its op takes online
    // (journal-actor.ts opWriteFields): one it would refuse waits for the Mac now, never kept
    // and answered "saved" (2026-11-23: a task_note_write answered "replaced" here was refused
    // later). Not a final refusal: the same write through a route the Mac takes (the `api` op's
    // PUT /tasks/:id/summary) works once it answers.
    try { await opWriteFields({ kind: 'task-fields', op, actor }, values) } catch (err) {
      if (err instanceof RefusedWrite) return needsLeaderAnswer('fields', `Away from your Mac, ${err.message.replace(/; nothing of this write was applied$/, '')}: this write needs your Mac to answer, and nothing of it was saved.`)
      throw err
    }
    const base = fieldBases(row, values, deps.createdHere?.(taskId) === true)
    const args = op === 'task_complete' ? { id: taskId } : { id: taskId, ...values }
    const r = await w.submit(op, args, base, actor)
    const fields: Record<string, { base: unknown; value: unknown }> = {}
    for (const [k, v] of Object.entries(values)) fields[k] = { base: base[k], value: v }
    const answer = settle(r, actor, { kind: 'task-fields', op, taskId, fields }, (reply) => ({
      answered: false, status: 200,
      body: { task: { ...withValues(row, values, new Date(now()).toISOString()), replica_sync: 'pending' }, queued: true, offline: true, opId: reply.opId },
    }))
    if (answer.answered || answer.status !== 200 || !deps.forReaders) return answer
    const task = answer.body.task as TaskRow
    const shown = await deps.forReaders(task).catch(() => task)
    return { ...answer, body: { ...answer.body, task: { ...shown, replica_sync: 'pending' } } }
  }

  /**
   * What a create that asked for nothing says about outside services, by what this host shows of the tasks
   * above it now (private-tasks/above.ts): a parent can be gone or moved by the drain. A session whose task
   * this host does not see, a task above with no copy here (or one without its source, on a host that keeps no
   * full copy, or made away and not taken yet), or one still being checked: nothing, and the leader decides.
   */
  async function asWhatIsAbove(actor: WriteActor, placement: { parentTaskId?: string; project?: string; inheritedProject?: string }): Promise<{ local_only?: true; not_local?: true }> {
    if (!placement.parentTaskId) return actor.kind === 'session' && namesSession(actor.sid) ? {} : { not_local: true }
    const row = async (id: string) => { const r = await deps.task(id); return typeof r?.source === 'string' ? r as AboveRow : null }
    const above = await localAbove([placement.parentTaskId], row)
    if (above === 'unknown' || above === 'checking') return {}
    const parent = await deps.task(placement.parentTaskId)
    // A parent no check could judge yet is local for now: its subtask takes that from it at the leader, and goes with it.
    if (above === 'kept') return (parent?.sync_hold as { state?: string } | undefined)?.state === 'unjudged' ? {} : { local_only: true }
    // A local parent with no mark of its own: a subtask in its project is local as it is (task-manager.ts addTask parentHere).
    const project = (v: unknown) => projectOrInbox(typeof v === 'string' ? v : undefined).trim().toLowerCase()
    const named = placement.project ?? placement.inheritedProject
    return parent?.source === 'local' && parent.org_role !== 'lead' && (named === undefined || project(named) === project(parent.project)) ? { local_only: true } : { not_local: true }
  }

  /**
   * The task a key made already, here or on the leader before it stopped answering: the same payload is
   * answered as that task, another one conflicts, as online (task-create-idempotency.ts). Null: none is
   * known here, so this create makes it, under the id the leader's own create of that key has.
   */
  async function madeUnderKey(key: { id: string; mark: string }): Promise<PortAnswer | null> {
    const row = await deps.task(key.id)
    if (!row) {
      if (!(await deps.keptLocal?.(key.id))) return null
      return needsLeaderAnswer('task_kept_local', 'Your Mac made the task of that key already and keeps it to itself; it goes on once your Mac answers. No second one was made.')
    }
    // A row without its maker's mark cannot say what it was asked with.
    if (typeof row.created_by_op !== 'string') return needsLeaderAnswer('fields', 'This host cannot tell what the task of that key was made with; your Mac can. No second one was made.', { fields: ['idempotency_key'] })
    if (row.created_by_op !== key.mark) return refusalAnswer('idempotency_conflict', KEY_CONFLICT_WORDS)
    const pending = deps.createdHere?.(key.id) === true
    return { answered: false, status: 200, body: { task: { ...row, ...(pending ? { replica_sync: 'pending' } : {}) }, reused: true, offline: true, ...(pending ? { queued: true } : {}) } }
  }

  const port: WritePort = {
    async createRefusal(w, actor) {
      const a = await port.taskCreate(w as ReplicaWrite, actor, { title: 'Start check', local: true, idempotency_key: `start-check:${hex(16)}` }, { check: true })
      if (!a.answered && a.status < 300) return null
      const e = (a.answered ? {} : a.body.error ?? {}) as { code?: unknown; message?: unknown }
      return { code: String(e.code ?? 'refused'), message: String(e.message ?? 'This host would not make a task now.') }
    },
    async taskUpdate(w, actor, taskId, patch) {
      const values = inputs(patch)
      if (!Object.keys(values).length) return refusalAnswer('bad_request', 'The write names no field to change.')
      const bad = unqueueableFields(values)
      if (bad.length) {
        return needsLeaderAnswer('fields', `${bad.join(', ')} can only be changed while your Mac answers; nothing of this change was saved.`, { fields: bad })
      }
      return fieldsWrite(w, actor, taskId, 'task_update', values)
    },
    async taskComplete(w, actor, taskId, body = {}) {
      // What a close says beyond the phase (task_complete's result, evidence, not_done and score,
      // its force, reason and user_words for the close gate: every input of the op but its id) is
      // no field the away record keeps: such a close waits for the Mac, never answered "completed"
      // with them dropped. A device's close button sends none of them.
      // The score too: this away record carries none (the daemon's own away close keeps it,
      // offline-host-core.ts). An empty text or list and a false flag say nothing.
      const { getOp } = await import('../ops/index.js')
      const says = (v: unknown) => v !== undefined && v !== null && v !== '' && v !== false && !(Array.isArray(v) && v.length === 0)
      const said = Object.keys(getOp('task_complete')?.input ?? {}).filter((k) => k !== 'id' && says(body[k]))
      if (said.length) {
        return needsLeaderAnswer('fields', `A close with its ${said.join(', ')} can only be made while your Mac answers; the task was not completed.`, { fields: said })
      }
      return fieldsWrite(w, actor, taskId, 'task_complete', { phase: 'COMPLETE' })
    },
    async taskCreate(w, actor, input, opts) {
      // The console's correlation id for this create (tasks.ts POST /api/tasks): checked
      // as the Mac checks it, never a field, never stored.
      const crid = input.client_request_id
      if (crid !== undefined && (typeof crid !== 'string' || crid.length > 64)) {
        return refusalAnswer('bad_request', 'client_request_id must be a string of at most 64 characters')
      }
      const rest = { ...input }
      delete rest.client_request_id
      // Each field of the body as the one table says (away-create-fields.ts).
      const said = sortCreateBody(rest, actor.kind === 'device')
      const all = inputs(said.inputs)
      const fields: Record<string, unknown> = {}
      for (const [k, v] of Object.entries(all)) if (!CREATE_PLACEMENT_KEYS.includes(k)) fields[k] = v
      if (typeof fields.title !== 'string' || !fields.title.trim()) return refusalAnswer('bad_request', 'title must be a non-empty string')
      if (input.local !== undefined && typeof input.local !== 'boolean') return refusalAnswer('bad_request', 'local must be a boolean')
      if (input.idempotency_key !== undefined) {
        try { validateIdempotencyKey(input.idempotency_key) } catch (err) { return refusalAnswer('bad_request', (err as Error).message) }
      }
      const { asks } = said
      const keyedCap = deps.capabilities?.()?.includes(KEYED_CREATE_CAP) === true
      const asked = [...(asks.private ? ['local'] : []), ...(asks.key !== undefined ? ['idempotency_key'] : [])]
      const bad = [...unqueueableFields(fields), ...said.refused.map((r) => r.field), ...(keyedCap ? [] : asked)]
      if (bad.length) {
        const why = said.refused.map((r) => `${r.field}: ${r.why}`).join('; ')
        return needsLeaderAnswer('fields', `${bad.join(', ')} can only be set while your Mac answers; the task was not made.${why ? ` (${why})` : ''}`, { fields: bad })
      }
      // A mail's key says nothing of `local` (task-create-key.ts), so the task your Mac holds under it may be one that syncs.
      if (asks.private && asks.key !== undefined && isMailSourceKey(asks.key)) {
        return needsLeaderAnswer('fields', 'local with a mail\'s idempotency_key can only be set while your Mac answers; the task was not made.', { fields: ['local', 'idempotency_key'] })
      }
      const key = asks.key === undefined ? undefined : {
        id: taskIdForKey(asks.key),
        mark: createdByKey(asks.key, createPayloadOf(input), { title: fields.title, project: all.project as string | undefined, description: fields.description as string | undefined, tags: fields.tags as string[] | undefined }),
      }
      const made0 = key ? await madeUnderKey(key) : null
      if (made0) return made0
      // Placed by the leader's own rules on this host's copy of the caller (away-create-placement.ts):
      // a session's create with no project lands in its caller's project as its subtask, in its tier
      // (2026-11-22: it landed in the Inbox here, and its start was refused for the Inbox's host). A
      // create the leader refuses is refused now, never kept and answered "created" (2026-11-21 real
      // host run: a create in another project was refused unheard at the drain).
      const str = (v: unknown) => (typeof v === 'string' ? v : undefined)
      // A session's and a plugin job's parent comes from the caller rule alone, as online
      // (offline-merge/apply-v2.ts createTask): a named one is a paired device's only.
      const namedParent = actor.kind === 'device' ? str(all.parent_task_id) || undefined : undefined
      const caller = deps.createCaller ? await deps.createCaller(actor).catch(() => plainCaller(actor)) : plainCaller(actor)
      const placed = await placeAwayCreate(all, caller, namedParent)
      if ('refused' in placed) return refusalAnswer(placed.refused.code, placed.refused.message)
      // A project taken from the caller rides the record for this host's own readers only, on a
      // daemon that keeps it (INHERITED_PROJECT_CAP); an older one gets none, as before the caller
      // rule ran here, and the drain still files the task under its caller.
      const placement = { ...placed.placement }
      if (placement.inheritedProject !== undefined && deps.capabilities?.()?.includes(INHERITED_PROJECT_CAP) !== true) delete placement.inheritedProject
      const made = { ...fields, ...placed.fields }
      const at = now()
      const id = key?.id ?? mintTaskId(at, hex)
      // The new task's fields by the same rules, on the row the Mac's create starts from.
      const refused = macRefusalOf(createdRow(id, {}, placement, at, actor), made)
      if (refused) return refusalAnswer('bad_request', refused)
      const args: Record<string, unknown> = {
        id, ...made,
        ...(placement.parentTaskId ? { parent_task_id: placement.parentTaskId } : {}),
        ...(placement.project !== undefined ? { project: placement.project } : {}),
        ...(placement.inheritedProject !== undefined ? { inherited_project: placement.inheritedProject } : {}),
        ...(placement.groupId ? { group_id: placement.groupId } : all.group_id !== undefined ? { group_id: all.group_id } : {}),
        ...(placement.tier ? { focus_tier: placement.tier } : all.focus_tier !== undefined ? { focus_tier: all.focus_tier } : {}),
        ...(all.order !== undefined ? { order: all.order } : {}),
        // An older daemon refuses a field it does not know: it gets no word, and the leader holds the task.
        // One asked private says so itself (KEYED_CREATE_CAP, checked above), whatever its parent is.
        ...(asks.private ? { private: true } : deps.capabilities?.()?.includes(CREATE_LOCAL_CAP) === true ? opts?.localOnly ? { local_only: true } : await asWhatIsAbove(actor, placement) : {}),
        // The key itself proves to the leader that this host asked with it (task-create-key.ts); no reader is given it.
        ...(key ? { created_by_key: key.mark, create_key: asks.key } : {}),
      }
      const marks: CreateMarks = {
        ...(asks.private ? { localOnly: true, private: true } : args.local_only === true ? { localOnly: true } : args.not_local === true ? { notLocal: true } : {}),
        ...(key ? { createdByKey: key.mark } : {}),
      }
      const r = await w.submit('task_create', args, undefined, actor)
      // Asked ahead (createRefusal): nothing was kept, so there is nothing to show.
      if (opts?.check) return r.kind === 'refused' ? refusalAnswer(r.code, r.message, r.detail) : { answered: false, status: 200, body: { checked: true } }
      return settle(r, actor, { kind: 'task-create', taskId: id, fields: made, placement, ...marks, ...(all.order !== undefined ? { order: all.order } : {}) }, (reply) => ({
        // `reused`: the process manager held a create of this key already (two asked at once).
        answered: false, status: reply.reused === true ? 200 : 201,
        body: {
          task: { ...createdRow(typeof reply.taskId === 'string' ? reply.taskId : id, made, placed.placement, at, actor, marks), replica_sync: 'pending' },
          placement: placed.answer, queued: true, offline: true, opId: reply.opId, ...(reply.reused === true ? { reused: true } : {}),
        },
      }), typeof crid === 'string' && crid ? crid : undefined)
    },
    async taskMove(w, actor, taskId, anchor, tier) {
      const row = await deps.task(taskId)
      if (!row) return missing(taskId)
      const base = tier !== undefined ? { focus_tier: row.focus_tier ?? 'unknown' } : undefined
      const r = await w.submit('task_move', { id: taskId, anchor, ...(tier !== undefined ? { tier } : {}) }, base, actor)
      return settle(r, actor, { kind: 'task-move', taskId, anchor, ...(tier !== undefined ? { tier } : {}) }, (reply) => ({
        answered: false, status: 200, body: { ok: true, queued: true, offline: true, opId: reply.opId },
      }))
    },
    async board(w, actor, op, taskId, args) {
      // The daemon decides whether the Board exists (its copy, or this base when it keeps none).
      const base = await deps.board(taskId)
      const postId = op === 'board_post' ? mintPostId(hex) : undefined
      const full = { ...args, task: taskId, ...(postId ? { postId } : {}) }
      const r = await w.submit(op, full, base ?? undefined, actor)
      const { postId: _p, ...recordArgs } = full
      return settle(r, actor, { kind: 'board', op, args: recordArgs, ...(postId ? { postId } : {}) }, (reply) => ({
        answered: false, status: op === 'board_post' ? 201 : 200,
        body: { queued: true, offline: true, opId: reply.opId, ...(postId ? { message: { id: postId, author: 'user', text: args.text, ts: new Date(now()).toISOString() } } : {}) },
      }))
    },
    async send(w, sid, text, messageId, opts) {
      const typed = text.trim()
      if (!typed) return refusalAnswer('bad_request', 'text must be a non-empty string')
      // The host delivers it as it is, so it is escaped here as the Mac's queue would
      // (core/hints/hint-format.ts); only the voice and sent-from blocks the send composed stay (sessions/upstream-blocks.ts).
      const body = opts?.framed ? typed : sentWordsOut(typed)
      // A Follow up typed in one box goes only to a daemon that keeps its box on the record (org/box-ref.ts
      // THREAD_BOX_CAP; not known yet counts as not): an older one would drop it, and the leader would read the whole card.
      if (opts?.threadId && opts.threadBox && deps.capabilities?.()?.includes(THREAD_BOX_CAP) !== true) return refusalAnswer('host_updating', boxHopRefusal('This host'))
      // A session this host judges: its runner watches the CLI before the line goes in (host-judged-lines.ts).
      await attachJudgeFirst(sid, 'write-port.send')
      // The person's words and the Follow up's thread ride the daemon's record of it, for the leader's Threads (an older daemon drops both).
      const r = await w.call('follower.send', { sid, text: body, messageId: sendMessageId(messageId, w.opId), ...(opts?.threadId ? { threadId: opts.threadId, ...boxWire(opts.threadBox), ...pressWire(opts.threadPress) } : pressWire(opts?.threadPress)), ...(opts?.person ? { person: true } : {}), ...(opts?.handOff ? { handOff: opts.handOff, handOffFrom: opts.handOff.by } : {}), ...(opts?.ownOpId ? { ownOpId: true } : {}) })
      if (r.kind === 'answered') return { answered: true }
      if (r.kind === 'refused') return refusalAnswer(r.code, r.message, r.detail, r.retryAfterMs)
      // The process manager started it again itself: nobody reads that CLI yet, and its row would go on saying stopped.
      if (r.reply.resumed === true) await attachJudgeFirst(sid, 'write-port.resume')
      log('info', 'replica: a message went to a session on this host while the Mac is away', { sessionId: sid, messageId: r.reply.messageId, opId: w.opId })
      return {
        answered: false, status: 202,
        // `resumed`: its session was stopped, and started again with the message; `duplicate`: this message went before.
        body: { delivered: true, messageId: r.reply.messageId ?? sendMessageId(messageId, w.opId), offline: true, ...(r.reply.resumed === true ? { resumed: true } : {}), ...(r.reply.duplicate === true ? { duplicate: true } : {}) },
      }
    },
    async permission(w, sid, answer) {
      await attachJudgeFirst(sid, 'write-port.permission')
      const r = await w.call('follower.permission', { sid, ...answer })
      if (r.kind === 'answered') return { answered: true }
      if (r.kind === 'refused') return refusalAnswer(r.code, r.message, r.detail, r.retryAfterMs)
      log('info', 'replica: a prompt of a session on this host was answered while the Mac is away', { sessionId: sid, requestId: answer.requestId, opId: w.opId })
      return { answered: false, status: 200, body: { status: 'resolved', requestId: r.reply.requestId ?? answer.requestId, allow: r.reply.allow, offline: true } }
    },
    async deviceRevoke(w, actor, deviceId, name) {
      const r = await w.submit('device_revoke', { deviceId, name }, undefined, actor)
      return settle(r, actor, { kind: 'device-revoke', deviceId, name }, (reply) => ({
        answered: false, status: 200, body: { ok: true, queued: true, offline: true, opId: reply.opId },
      }))
    },
  }
  return port
}

/**
 * The message id of a send (the daemon takes `qm-...` ids and delivers a repeated one
 * once): the client's own when it is one, else its call's, the id the leader writes it
 * under too (op-call-id.ts messageIdOfOpId), else one made from the op id, so a lost
 * answer asked again names the same message.
 */
export function sendMessageId(given: unknown, opId: string): string {
  if (typeof given === 'string' && /^qm-[A-Za-z0-9-]{1,64}$/.test(given)) return given
  return messageIdOfOpId(opId) ?? `qm-${opId.replace(/[^A-Za-z0-9-]/g, '-')}`.slice(0, 67)
}

/**
 * A row with an away write's values on it, and what a phase write derives with them
 * (status, completed_at, the read marker: core/phase.ts, the rule the Mac's drain
 * applies), so a task completed here shows as done, with its completion time, as on
 * the Mac (the console keeps a just-completed row in view by that time). A status
 * written without a phase is the phase it names when it moves the task's, as the Mac
 * stores it (task-manager.ts updateTask, offline-merge/apply-fields.ts phaseWritten);
 * a status the phase already shows changes nothing.
 */
export function withValues(row: Record<string, unknown>, values: Record<string, unknown>, atIso: string): Record<string, unknown> {
  const out: Record<string, unknown> = { ...row, ...values }
  let phase = values.phase
  if ((typeof phase !== 'string' || !phase) && typeof values.status === 'string' && values.status) {
    const shown = typeof row.phase === 'string' && row.phase ? deriveStatusFromPhase(row.phase as TaskPhase) : row.status
    if (values.status === shown) { out.status = shown; return out }
    phase = phaseFromStatus(values.status as TaskStatus)
  }
  if (typeof phase !== 'string' || !phase) return out
  out.phase = phase
  out.status = deriveStatusFromPhase(phase as TaskPhase)
  const derived = phaseDerivedFields(out as Partial<Task>, phase as TaskPhase, atIso)
  Object.assign(out, derived.set)
  for (const f of derived.clear) delete out[f]
  return out
}
