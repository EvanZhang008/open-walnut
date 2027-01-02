/**
 * The companion's journal v2 (docs/plan/walnut-companion-unified-replica.md,
 * stage 3): the writes it takes while the Mac is away, in the same journal core a
 * host keeps (providers/offline-journal-core.ts), run in this server. The Mac
 * drains it with the handover a host gets (core/offline-handover.ts, host key
 * `companion`) through `POST /bridge/journal` (web/routes/bridge-journal.ts).
 *
 *   dir      cache/journal/ (never git): the journal, its state, its lock
 *   home     one fixed home: the companion has one Mac, so the door answers the
 *            Mac's `home` with this journal whatever path it names
 *   kinds    a record is written only for a kind the Mac said it drains (the
 *            `kinds` of its last `offline.drain`, kept in `drains.json`); before
 *            any drain, or for a kind it did not name, the caller keeps its old
 *            queue (an older Mac never sees a record it cannot take)
 *
 * Slice 3a writes `task-fields` (a task update whose fields the Mac merges), 3b
 * `session-meta` (a session's title, archive flag, note, output mode, thread
 * fields), 3c `inbox-state` (a letter's read, pinned or archived flag), 3d
 * `task-create` (a task born here), 4c `note` (a note saved here, its bodies as
 * blobs: companion-notes.ts), 3e `chat-turn` (a chat turn this box answered itself, its
 * texts as blobs: companion-chat-turns.ts), 4d `memory` (MEMORY.md or USER.md saved here:
 * companion-memory.ts), 4d `note-move` (a note moved or renamed here:
 * companion-note-paths.ts), 4d `note-attachment` (a picture pasted into a note here,
 * its bytes as a blob: companion-note-attachments.ts), 4d `conversation-edit` (a chat
 * made, renamed, pinned or deleted here: companion-conversations.ts), `inbox-reply` (the human's
 * reply to a letter, or the option picked on it, while the Mac was away: replica-state.ts
 * shows it at once, offline-merge/apply-inbox-reply.ts delivers it), `inbox-reply-pictures`
 * (the same with pictures, their bytes as blobs), `start-asked` (a start of a task born here, which
 * this box cannot run: leader/start-kept.ts writes it, offline-merge/asked-starts.ts runs it), `approval-state`
 * (the state of an ask this box keeps for a host it led, one record per change: approvals/led-state.ts
 * writes it, offline-merge/apply-approval-state.ts keeps the Mac's mirror by it); the other queues are unchanged until their slice. A record carries no device actor
 * yet: the companion's pairing ids are not always the Mac's, and the Mac drops a
 * record whose device it does not know.
 *
 * Cloud companion only: a call anywhere else is a programming error.
 */

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { WALNUT_HOME } from '../constants.js'
import { log } from '../logging/index.js'
import { createOfflineJournal, type AppendOpts, type AppendResult, type JournalRecord, type OfflineJournal } from '../providers/offline-journal-core.js'
import { writeJsonFile } from '../utils/fs.js'
import { noteDiskWrite } from './observability/disk-writes.js'
import { followerKind } from './server-role.js'
import type { NoteFrom } from './sessions/kept-session-patch.js'
import { COMPANION_FIELDS_KIND, CREATES_SAY_NOT_LOCAL } from './offline-merge/companion-task-fields.js'

/** The one home this journal keeps (its files are named by it). */
export const COMPANION_JOURNAL_HOME = 'mac'
/** The handover's host key on the Mac (offline-merge/companion-op.ts uses the same one). */
export const COMPANION_JOURNAL_HOST = 'companion'
/** A drain's batch, as a host's. */
export const COMPANION_DRAIN_BATCH = 200

export const companionJournalDir = (): string => path.join(WALNUT_HOME, 'cache', 'journal')
const drainsFile = (): string => path.join(companionJournalDir(), 'drains.json')
const idFile = (): string => path.join(companionJournalDir(), 'journal-id.txt')

/**
 * Which journal this is, made with it and kept beside it: a companion set up anew has another, so the Mac
 * never takes its empty journal for the word of the one before (offline-merge/companion-read.ts).
 */
async function journalId(): Promise<string | undefined> {
  const read = () => fs.promises.readFile(idFile(), 'utf8').then((t) => t.trim() || undefined, () => undefined)
  const have = await read()
  if (have) return have
  try {
    // `wx`: two drains at once keep one id.
    const id = crypto.randomUUID()
    await fs.promises.writeFile(idFile(), id, { flag: 'wx', mode: 0o600 })
    noteDiskWrite(idFile(), id.length)
  } catch { /* written meanwhile, or not writable: read again */ }
  return read()
}

const onCompanion = (): boolean => followerKind() === 'companion'

let journal: OfflineJournal | null = null
let drains: Set<string> | null = null
const listeners = new Set<() => void>()

function journalOf(): OfflineJournal {
  if (!onCompanion()) throw new Error('companion journal: not a cloud companion')
  if (!journal) {
    fs.mkdirSync(companionJournalDir(), { recursive: true, mode: 0o700 })
    journal = createOfflineJournal({
      fs, path, dir: companionJournalDir(),
      now: Date.now,
      randomHex: (bytes) => crypto.randomBytes(bytes).toString('hex'),
      keyOf: (home) => crypto.createHash('sha1').update(home).digest('hex').slice(0, 16),
      sha256: (body) => crypto.createHash('sha256').update(body).digest('hex'),
      log: (level, msg, data) => log.session[level](`companion ${msg}`, data),
      keepOpen: true,
      maxRecords: COMPANION_JOURNAL_MAX_RECORDS,
    })
    // Read from disk once: this process is the journal's one writer, so `records`
    // answers from memory after it (records left by the last process included).
    try { journal.pending(COMPANION_JOURNAL_HOME) } catch (err) {
      log.session.warn('companion journal: could not read the journal left on disk', { error: err instanceof Error ? err.message : String(err) })
    }
  }
  return journal
}

function readDrains(): Set<string> {
  if (drains) return drains
  try {
    const raw = JSON.parse(fs.readFileSync(drainsFile(), 'utf8')) as { kinds?: unknown }
    drains = new Set(Array.isArray(raw?.kinds) ? raw.kinds.filter((k): k is string => typeof k === 'string') : [])
  } catch {
    drains = new Set()
  }
  return drains
}

/** True when the Mac said it drains `kind` (its last drain named it). */
export function macDrains(kind: string): boolean {
  return onCompanion() && readDrains().has(kind)
}

/**
 * True when the Mac said it merges the fields only this box writes (offline-merge/companion-task-fields.ts:
 * a watch, a Brief): its last drain named the word, and it drains `task-fields`, which carries them.
 * False on an older Mac: the routes that write them, and the gateway that answers a host's call of
 * them, take nothing, and the host holds the call for the Mac as before.
 */
export function macMergesCompanionFields(): boolean {
  return macDrains('task-fields') && macDrains(COMPANION_FIELDS_KIND)
}

/** Records the Mac has not acked yet (handed out or not). */
export function companionJournalRecords(): JournalRecord[] {
  if (!onCompanion()) return []
  // A box that never wrote a record has no journal: asking never makes one.
  if (!journal && !fs.existsSync(companionJournalDir())) return []
  try { return journalOf().records(COMPANION_JOURNAL_HOME) } catch { return [] }
}

/**
 * True when records wait for the Mac: of a kind its last drain named. A Mac taken back to a release
 * that does not drain a kind leaves those records here (never acked, the next Mac takes them): asking
 * that Mac to drain every sweep for them is asking it for nothing.
 */
export function companionJournalDue(): boolean {
  const records = companionJournalRecords()
  if (records.length === 0) return false
  const kinds = readDrains()
  return kinds.size === 0 || records.some((r) => kinds.has(r.kind))
}

/**
 * Tasks a record still names (their rows are held against copy rounds until the Mac has them, and
 * their queued ops wait behind them). Not a `start-asked`, a `start-dropped` or a `start-given`: they write no field of the task, and one a
 * rolled-back Mac leaves undrained would hold the task's row and its ops for good.
 */
export function companionJournalTaskIds(): Set<string> {
  const out = new Set<string>()
  for (const r of companionJournalRecords()) if (typeof r.taskId === 'string' && r.kind !== 'start-asked' && r.kind !== 'start-dropped' && r.kind !== 'start-given') out.add(r.taskId)
  return out
}

/** Called after every append (the trigger tells the Mac when it answers). Returns the stop. */
export function onCompanionJournal(fn: () => void): () => void {
  listeners.add(fn)
  return () => { listeners.delete(fn) }
}

/**
 * Save one task update the Mac merges by field: `task-fields`, op `task_update`.
 * `opId` is the writer's (the queue's op id); a retry with it is answered with the
 * first record. Null when the Mac does not drain the kind: the caller queues as before.
 */
export function journalTaskFields(input: {
  opId: string
  taskId: string
  fields: Record<string, { base: unknown; value: unknown; at?: number }>
  /** A person made the write (user-ask-park.ts TaskWriter): the Mac lets their park through. */
  person?: boolean
  /** What a close said (offline-merge/carried-report.ts): the Mac writes it on the task with the close. */
  report?: Record<string, unknown>
  /**
   * A record this machine's process manager held (leader/own-machine-writes.ts), moved here as it is: its
   * op, its revision, its time and the session that made it. No other write shares its record, so the Mac
   * knows it from the same record drained from there.
   */
  made?: { op: string; rev: number; at: number; sid: string }
}): AppendResult | null {
  if (!macDrains('task-fields')) return null
  const made = input.made
  const r = journalOf().append(COMPANION_JOURNAL_HOME, {
    kind: 'task-fields', op: made?.op ?? 'task_update', taskId: input.taskId, fields: input.fields,
    ...(input.person ? { person: true } : {}),
    ...(input.report ? { report: input.report } : {}),
  }, { opId: input.opId, coalesce: !made, limit: true, ...(made ? { rev: made.rev, at: made.at, actor: { kind: 'session' as const, sid: made.sid } } : {}) })
  if (r.ok) {
    log.task.info('companion journal: saved a task write for the Mac', { taskId: input.taskId, opId: r.opId, seq: r.seq, ...(r.coalesced ? { coalesced: true } : {}), ...(r.duplicate ? { duplicate: true } : {}) })
    for (const fn of listeners) { try { fn() } catch { /* a listener never loses the record */ } }
  } else {
    log.task.error('companion journal: a task write was refused', { taskId: input.taskId, opId: input.opId, code: r.code, why: r.why, error: r.message })
  }
  return r
}

/**
 * Save one task born here for the Mac: `task-create` (slice 3d), with the id this box
 * minted and the fields and placement of a host's create (offline-host-core.ts), so the
 * Mac's create rules place it (offline-merge/apply-v2.ts applyTaskCreate). `opId` is the
 * queue's: a live send that did land leaves the task with that `created_by_op`, and the
 * Mac then skips this record. Null when the Mac does not drain the kind: the caller
 * queues as before.
 */
export function journalTaskCreate(input: {
  opId: string
  taskId: string
  fields: Record<string, unknown>
  placement: { parentTaskId?: string; project?: string; groupId?: string; tier?: string }
  /**
   * What this box knew of outside services (offline-merge/kept-with.ts reads it). `notLocal`: its maker did not ask for
   * local only and no task above it is local. `localOnly`: one is. `asAbove`: its maker did not ask, and how
   * private the tasks above it are is for the Mac to say. None: kept off outside services.
   */
  says?: 'notLocal' | 'localOnly' | 'asAbove'
  /** Proven original human action, carried through the journal's replay. */
  humanTouchAt?: string
  /** The session whose create this was (a worker's, in its own project): the Mac's drain files it beside it. */
  actor?: { kind: 'session'; sid: string }
}): AppendResult | null {
  if (!macDrains('task-create')) return null
  const r = journalOf().append(COMPANION_JOURNAL_HOME, {
    kind: 'task-create', taskId: input.taskId, fields: input.fields, placement: input.placement,
    ...(input.says ? { [input.says]: true } : {}),
    ...(input.humanTouchAt ? { humanTouchAt: input.humanTouchAt } : {}),
  }, { opId: input.opId, limit: true, ...(input.actor ? { actor: input.actor } : {}) })
  if (r.ok) {
    log.task.info('companion journal: saved a new task for the Mac', { taskId: input.taskId, opId: r.opId, seq: r.seq, ...(r.duplicate ? { duplicate: true } : {}) })
    for (const fn of listeners) { try { fn() } catch { /* a listener never loses the record */ } }
  } else {
    log.task.error('companion journal: a new task was refused', { taskId: input.taskId, opId: input.opId, code: r.code, why: r.why, error: r.message })
  }
  return r
}

/**
 * The kinds whose writer lives in its own module, through appendForMac: each names its kind literally at
 * its call (`start-asked`: leader/start-kept.ts journalStartAsked; `start-dropped`: start-kept.ts dropKeptStartForMac; `session-send-direct`, a person's send
 * this box delivered without the Mac: sessions/sent-without-leader.ts; `approval-state`, the state of an
 * ask this box keeps for a host it led: approvals/led-state.ts; `start-given`, a start of the Mac's own task given to
 * one host: leader/start-given.ts; `approval-answer`, the person's answer to
 * an ask of the Mac's own: approvals/mac-asks-away.ts), where the class guard reads it
 * (tests/web/routes/v1-forward-held.test.ts).
 */
export type KindWrittenElsewhere = 'start-asked' | 'start-dropped' | 'start-given' | 'session-send-direct' | 'approval-state' | 'approval-answer'

/**
 * The kinds this build writes for the Mac that a Mac names only once this box said so: those the
 * Mac applies behind an experiment (offline-merge/apply-v2.ts SWITCHED_V2_KINDS). Every drain's
 * answer carries the list (`writes`). A Mac names such a kind only to a companion that said it
 * writes it, so a companion from before the kind's writer existed (its answer has no `writes`) is
 * never told the Mac drains it, and takes nothing that needs it: for `approval-state`, no ask it
 * could not hand back (approvals/led-asks.ts). The same list on both sides, kept by
 * tests/core/offline-merge/drain-kinds-confirmed.test.ts.
 */
export const SWITCHED_KINDS_WRITTEN: readonly KindWrittenElsewhere[] = ['approval-state']

const newlyNamed = new Map<string, () => Promise<unknown>>()
const stillHolds = new Map<string, () => Promise<boolean>>()

/**
 * Whether the writer of a switched kind still holds something open that the Mac must hear the end
 * of, whatever its switch says now (approvals/led-state.ts: a led ask that still waits for the
 * person, or whose yes its command has not taken yet). Every drain's answer names those kinds (`holds`), so a Mac whose switch is off, and
 * which has no copy of that ask yet, names the kind until it ended (offline-merge/apply-v2.ts
 * drainedV2Kinds). One per kind, set as its module loads.
 */
export function onDrainSaysHeld(kind: KindWrittenElsewhere, held: () => Promise<boolean>): void {
  stillHolds.set(kind, held)
}

/**
 * The switched kinds the Mac is still owed something of: a record of the kind waits in the journal
 * (handed out and not acked yet, left for the next batch, or written a moment ago), or its writer
 * still holds something open (onDrainSaysHeld). The records count so that the answer that says
 * "nothing held any more" is never the one whose last state is still on its way: a Mac that
 * stopped naming the kind on that word would leave the state here for good.
 */
async function kindsStillHeld(): Promise<string[]> {
  const waiting = new Set(companionJournalRecords().map((r) => r.kind))
  const out: string[] = []
  for (const kind of SWITCHED_KINDS_WRITTEN) {
    if (waiting.has(kind) || await stillHolds.get(kind)?.().catch(() => false)) out.push(kind)
  }
  return out
}

/**
 * What the writer of `kind` does when the Mac names the kind in a drain after a time it did not:
 * while it was not named nothing of the kind was written (appendForMac), so the writer writes its
 * state again (approvals/led-state.ts: every led ask). One writer per kind, set as its module loads.
 */
export function onMacNamesKind(kind: KindWrittenElsewhere, again: () => Promise<unknown>): void {
  newlyNamed.set(kind, again)
}

/**
 * Append one record for the Mac, of a kind whose words live in its own module, and tell the listeners.
 * Null when the Mac does not drain the kind. The caller logs what it saved.
 */
export function appendForMac(body: Record<string, unknown> & { kind: KindWrittenElsewhere }, opts: AppendOpts): AppendResult | null {
  if (!macDrains(body.kind)) return null
  const r = journalOf().append(COMPANION_JOURNAL_HOME, body, opts)
  if (r.ok) for (const fn of listeners) { try { fn() } catch { /* a listener never loses the record */ } }
  return r
}

/**
 * Keep a person's words on the newest `keep` waiting records of `kind` (offline-journal-core.ts
 * evictOldestWords, whole records: such a record holds nothing else): the oldest past it go, never
 * one a drain handed out. The records dropped, as they were (the caller logs them).
 */
export function evictOldestForMac(kind: KindWrittenElsewhere, field: string, keep: number): JournalRecord[] {
  if (!onCompanion()) return []
  try { return journalOf().evictOldestWords(COMPANION_JOURNAL_HOME, { kinds: [kind], field, keep, whole: true }) } catch { return [] }
}

/**
 * Save one note change for the Mac (slice 4c): a `note` record with its bodies as blobs
 * (offline-journal-core.ts appendNote, coalesced by path), merged on the Mac with the
 * notes merge. Null when the Mac does not drain the kind: the caller keeps the old path.
 * The checks (the lock hash, the size, the note's id) are the caller's (companion-notes.ts).
 */
export function journalNote(note: Parameters<OfflineJournal['appendNote']>[1], opts: { coalesce?: boolean } = {}): AppendResult | null {
  if (!macDrains('note')) return null
  // `coalesce: false`: a save on a path a pending move names (it must land after the move).
  const r = journalOf().appendNote(COMPANION_JOURNAL_HOME, note, { limit: true, ...(opts.coalesce === false ? { coalesce: false } : {}) })
  if (r.ok) {
    log.session.info('companion journal: saved a note change for the Mac', { path: note.path, mode: note.mode, opId: r.opId, seq: r.seq, ...(r.coalesced ? { coalesced: true } : {}), ...(r.dropped ? { dropped: true } : {}) })
    for (const fn of listeners) { try { fn() } catch { /* a listener never loses the record */ } }
  } else {
    log.session.error('companion journal: a note change was refused', { path: note.path, code: r.code, why: r.why, error: r.message })
  }
  return r
}

/**
 * Save one MEMORY.md or USER.md change for the Mac (stage 4d): a `memory` record naming
 * the text it was made on and the new text as blobs, merged on the Mac three-way
 * (offline-merge/apply-memory.ts). Never coalesced (the core folds notes and task fields
 * only): each save is a record whose base is the one before it. Null when the Mac does
 * not drain the kind: the caller keeps the old path. The lock check is the caller's
 * (companion-memory.ts).
 */
export function journalMemory(input: { doc: 'global' | 'user'; baseHash: string | null; base: Buffer | null; ours: Buffer; oursHash: string }): AppendResult | null {
  if (!macDrains('memory')) return null
  const j = journalOf()
  // A body stored before its record is safe from the orphan sweep for an hour.
  const base = input.base ? j.putBlob(COMPANION_JOURNAL_HOME, input.base) : null
  if (base && !base.ok) return base
  const ours = j.putBlob(COMPANION_JOURNAL_HOME, input.ours)
  if (!ours.ok) return ours
  const r = j.append(COMPANION_JOURNAL_HOME, {
    kind: 'memory', doc: input.doc, baseHash: input.baseHash, baseBlob: base ? base.sha : null, oursBlob: ours.sha, oursHash: input.oursHash,
  }, { limit: true })
  if (r.ok) {
    log.memory.info('companion journal: saved a memory change for the Mac', { doc: input.doc, opId: r.opId, seq: r.seq })
    for (const fn of listeners) { try { fn() } catch { /* a listener never loses the record */ } }
  } else {
    log.memory.error('companion journal: a memory change was refused', { doc: input.doc, code: r.code, why: r.why, error: r.message })
  }
  return r
}

/**
 * Save one note moved or renamed here for the Mac (stage 4d): a `note-move` record naming
 * both vault paths and the note's id, applied on the Mac where the note is now
 * (offline-merge/apply-note-move.ts). Null when the Mac does not drain the kind: the
 * caller keeps the old path. The checks are the caller's (companion-note-paths.ts).
 */
export function journalNoteMove(input: { from: string; to: string; noteId?: string }): AppendResult | null {
  if (!macDrains('note-move')) return null
  const r = journalOf().append(COMPANION_JOURNAL_HOME, {
    kind: 'note-move', from: input.from, to: input.to, ...(input.noteId ? { noteId: input.noteId } : {}),
  }, { limit: true, coalesce: false })
  if (r.ok) {
    log.session.info('companion journal: saved a note move for the Mac', { from: input.from, to: input.to, opId: r.opId, seq: r.seq })
    for (const fn of listeners) { try { fn() } catch { /* a listener never loses the record */ } }
  } else {
    log.session.error('companion journal: a note move was refused', { from: input.from, to: input.to, code: r.code, why: r.why, error: r.message })
  }
  return r
}

/**
 * Save one picture pasted into a note here for the Mac (stage 4d): a `note-attachment`
 * record naming its vault path, its bytes as a blob. The Mac writes it there unless a
 * file is already at that path (offline-merge/apply-note-attachment.ts). Null when the
 * Mac does not drain the kind: the caller keeps the old path.
 */
export function journalNoteAttachment(input: { path: string; body: Buffer; notePath?: string }): AppendResult | null {
  if (!macDrains('note-attachment')) return null
  const j = journalOf()
  const blob = j.putBlob(COMPANION_JOURNAL_HOME, input.body)
  if (!blob.ok) return blob
  const r = j.append(COMPANION_JOURNAL_HOME, {
    kind: 'note-attachment', path: input.path, oursBlob: blob.sha, size: input.body.length,
    ...(input.notePath ? { notePath: input.notePath } : {}),
  }, { limit: true, coalesce: false })
  if (r.ok) {
    log.session.info('companion journal: saved a picture for the Mac', { path: input.path, bytes: input.body.length, opId: r.opId, seq: r.seq })
    for (const fn of listeners) { try { fn() } catch { /* a listener never loses the record */ } }
  } else {
    log.session.error('companion journal: a picture was refused', { path: input.path, code: r.code, why: r.why, error: r.message })
  }
  return r
}

/** Unacked records the journal takes at most (the core's per-home limit). */
export const COMPANION_JOURNAL_MAX_RECORDS = 1000

/** A note body the journal keeps, by its sha256 (a pending save's text), or null. */
export function companionJournalBlobBody(sha: unknown): Buffer | null {
  if (!onCompanion() || (!journal && !fs.existsSync(companionJournalDir()))) return null
  try { return journalOf().blobBody(sha) } catch { return null }
}

/**
 * The fields a session metadata record carries: the v1 PATCH's metadata (never `mode`,
 * which acts on the live CLI and only the session's host can accept).
 */
export const SESSION_META_FIELDS: ReadonlySet<string> = new Set(['title', 'archived', 'human_note', 'output_mode', 'thread_anchors', 'thread_meta'])

/**
 * Save one session metadata patch for the Mac: `session-meta` (slice 3b). Null when the
 * Mac does not drain the kind, or the patch names a field it does not carry: the caller
 * queues as before (control-queue.ts). `noteFrom`: the note the patch's note was made from; it stands
 * beside the patch, so a Mac from before it reads past it (that Mac refuses a patch with an unknown field).
 */
export function journalSessionMeta(input: { sessionId: string; patch: Record<string, unknown>; noteFrom?: NoteFrom }): AppendResult | null {
  if (!macDrains('session-meta')) return null
  const keys = Object.keys(input.patch)
  if (keys.length === 0 || keys.some((k) => !SESSION_META_FIELDS.has(k))) return null
  const r = journalOf().append(COMPANION_JOURNAL_HOME, {
    kind: 'session-meta', sid: input.sessionId, patch: input.patch, ...(input.noteFrom ? { noteFrom: input.noteFrom } : {}),
  }, { limit: true })
  if (r.ok) {
    log.session.info('companion journal: saved a session change for the Mac', { sessionId: input.sessionId, opId: r.opId, seq: r.seq, fields: keys })
    for (const fn of listeners) { try { fn() } catch { /* a listener never loses the record */ } }
    // A Mac that answers drains it at once (a patch kept behind its session's while it answers).
    void tellMacJournalDue('session-meta')
  } else {
    log.session.error('companion journal: a session change was refused', { sessionId: input.sessionId, code: r.code, why: r.why, error: r.message })
  }
  return r
}

/**
 * Save one inbox flag the human set (slice 3c): `inbox-state`, `madeAt` the human's
 * moment on this box's clock (the Mac judges it against its own later changes, as a
 * relayed replay's `since`). Null when the Mac does not drain the kind: the caller
 * queues as before (human-inbox/replica-state.ts).
 */
export function journalInboxState(input: { letterId: string; field: 'read' | 'pinned' | 'archived'; value: boolean; madeAt: number }): AppendResult | null {
  if (!macDrains('inbox-state')) return null
  const r = journalOf().append(COMPANION_JOURNAL_HOME, {
    kind: 'inbox-state', letterId: input.letterId, field: input.field, value: input.value, madeAt: input.madeAt,
  }, { limit: true })
  if (r.ok) {
    log.notif.info('companion journal: saved an inbox change for the Mac', { letterId: input.letterId, field: input.field, value: input.value, opId: r.opId, seq: r.seq })
    for (const fn of listeners) { try { fn() } catch { /* a listener never loses the record */ } }
  } else {
    log.notif.error('companion journal: an inbox change was refused', { letterId: input.letterId, field: input.field, code: r.code, why: r.why, error: r.message })
  }
  return r
}

/**
 * A picture sent with a human turn: its file name in this box's images folder (the name the
 * Mac saves it under too, so the turn names the same file on both) and its bytes.
 */
export interface InboxReplyPicture { name: string; bytes: Buffer }

/**
 * A turn this box already handed to the letter's session itself (replica takeover,
 * replica-takeover.ts): the Mac records it on the letter and never delivers it again.
 * `unconfirmed`: the delivery went out and its answer was lost, so it may or may not have
 * reached the CLI; the Mac records it as not confirmed, and only a person's Retry on the Mac sends it again.
 */
export interface InboxTurnDirect { sessionId: string; messageId: string; at: number; unconfirmed?: true }

/** A human turn on a letter, as the companion takes it while the Mac is away (`inbox-reply`). */
export type InboxReplyInput =
  | { letterId: string; op: 'reply'; text: string; clientId: string; madeAt: number; pictures?: InboxReplyPicture[]; direct?: InboxTurnDirect }
  | { letterId: string; op: 'answer'; actionId: string; freeText?: string; madeAt: number; pictures?: InboxReplyPicture[]; direct?: InboxTurnDirect }

/** The kinds of a human turn on a letter: words only, words with pictures, or one this box delivered itself (newer Macs). */
export const INBOX_TURN_KINDS: readonly string[] = ['inbox-reply', 'inbox-reply-pictures', 'inbox-reply-direct']

/** The journal kind a turn needs: a Mac that drains `inbox-reply` only would drop its pictures, or deliver a direct one again. */
export function inboxTurnKind(input: { pictures?: readonly unknown[]; direct?: InboxTurnDirect }): 'inbox-reply' | 'inbox-reply-pictures' | 'inbox-reply-direct' {
  if (input.direct) return 'inbox-reply-direct'
  return input.pictures?.length ? 'inbox-reply-pictures' : 'inbox-reply'
}

const shortSha = (text: string): string => crypto.createHash('sha256').update(text, 'utf8').digest('hex').slice(0, 24)

/**
 * The op id of one human turn: the same human action is one record whatever retries it
 * (a double tap, the phone's resend of its draft). A reply is named by its letter and
 * `clientId` (the Mac dedupes the turn by it too); an answer by its letter, option and
 * words (the Mac takes one answer per letter).
 */
export function inboxReplyOpId(input: InboxReplyInput): string {
  return input.op === 'reply'
    ? `ir-${shortSha(`${input.letterId}\n${input.clientId}`)}`
    : `ia-${shortSha(`${input.letterId}\n${input.actionId}\n${shortSha((input.freeText ?? '').trim())}`)}`
}

/**
 * Save one human turn on a letter for the Mac (2026-11-05: a voice reply to a letter on the
 * phone, while the Mac slept, answered 503 and reached the Mac only 1h45m later when the
 * phone resent its draft): `inbox-reply`, op `reply` (`text`, `clientId`) or `answer`
 * (`actionId`, `freeText?`), `madeAt` the human's moment on this box's clock. A retry of the
 * same action is the first record (`duplicate`, inboxReplyOpId). The Mac records the turn
 * and delivers it to the letter's session (offline-merge/apply-inbox-reply.ts). Null when
 * the Mac does not drain the kind: the caller keeps its 503 (an older Mac never gets a
 * record it cannot take). The checks (the letter in this box's copy, the human's own turn)
 * are the caller's (web/routes/human-inbox-replica.ts).
 *
 * With pictures the kind is `inbox-reply-pictures` (a Mac that drains only `inbox-reply`
 * would deliver the words and drop the pictures): `images` names them in order, each one's
 * bytes a blob named by `image<i>` (appendBlobs: the bodies stay while the record waits).
 */
export function journalInboxReply(input: InboxReplyInput): AppendResult | null {
  const kind = inboxTurnKind(input)
  if (!macDrains(kind)) return null
  // A turn delivered here carries no pictures: the takeover leaves those for the Mac.
  const pictures = kind === 'inbox-reply-direct' ? [] : input.pictures ?? []
  const body = input.op === 'reply'
    ? { letterId: input.letterId, op: 'reply', text: input.text, clientId: input.clientId, madeAt: input.madeAt }
    : { letterId: input.letterId, op: 'answer', actionId: input.actionId, ...(input.freeText ? { freeText: input.freeText } : {}), madeAt: input.madeAt }
  const opts = { opId: inboxReplyOpId(input), limit: true, coalesce: false }
  const r = pictures.length
    ? journalOf().appendBlobs(COMPANION_JOURNAL_HOME, { kind: 'inbox-reply-pictures', ...body, images: pictures.map((p) => p.name) },
      Object.fromEntries(pictures.map((p, i) => [`image${i}`, p.bytes])), opts)
    : input.direct
      ? journalOf().append(COMPANION_JOURNAL_HOME, { kind: 'inbox-reply-direct', ...body, direct: { ...input.direct } }, opts)
      : journalOf().append(COMPANION_JOURNAL_HOME, { kind: 'inbox-reply', ...body }, opts)
  if (r.ok) {
    log.notif.info('companion journal: saved a reply to a letter for the Mac', { letterId: input.letterId, op: input.op, opId: r.opId, seq: r.seq, kind, ...(pictures.length ? { pictures: pictures.length } : {}), ...(r.duplicate ? { duplicate: true } : {}) })
    for (const fn of listeners) { try { fn() } catch { /* a listener never loses the record */ } }
    // A Mac that answers drains it at once (a turn held behind earlier ones while it answers).
    if (!r.duplicate) void tellMacJournalDue('inbox-reply')
  } else {
    log.notif.error('companion journal: a reply to a letter was refused', { letterId: input.letterId, op: input.op, code: r.code, why: r.why, error: r.message })
  }
  return r
}

/**
 * Save one chat turn this box answered itself while the Mac did not answer (slice 3e):
 * `chat-turn`, the user's words and the answer as blobs (`userBlob`, `answerBlob`), op id
 * `chat-<turnId>` (a retry is answered with the first record). The Mac adopts it as it
 * adopted an outbox turn (offline-merge/apply-chat-turn.ts). Null when the Mac does not
 * drain the kind: the caller keeps the turn in the outbox (cloud-chat-outbox.ts).
 */
export function journalChatTurn(input: {
  turnId: string; agentId: string; conversationId: string; userText: string; userAt: string; engine: string
  answerText?: string; answeredAt?: string; error?: string
}): AppendResult | null {
  if (!macDrains('chat-turn')) return null
  const texts: Record<string, Uint8Array> = { userBlob: Buffer.from(input.userText, 'utf8') }
  if (input.answerText) texts.answerBlob = Buffer.from(input.answerText, 'utf8')
  const r = journalOf().appendBlobs(COMPANION_JOURNAL_HOME, {
    kind: 'chat-turn', turnId: input.turnId, agentId: input.agentId, conversationId: input.conversationId,
    userAt: input.userAt, engine: input.engine,
    ...(input.answerText ? { answeredAt: input.answeredAt ?? input.userAt } : { error: input.error ?? '' }),
  }, texts, { opId: `chat-${input.turnId}`, limit: true })
  if (r.ok) {
    log.agent.info('companion journal: saved a chat turn for the Mac', { turnId: input.turnId, conversationId: input.conversationId, answered: !!input.answerText, opId: r.opId, seq: r.seq, ...(r.duplicate ? { duplicate: true } : {}) })
    for (const fn of listeners) { try { fn() } catch { /* a listener never loses the record */ } }
  } else {
    log.agent.error('companion journal: a chat turn was refused', { turnId: input.turnId, conversationId: input.conversationId, code: r.code, why: r.why, error: r.message })
  }
  return r
}

/**
 * Save one list change of a chat made here (stage 4d): `conversation-edit`, applied on the
 * Mac with its own conversation calls (offline-merge/apply-conversation-edit.ts). `base` is
 * what this box showed before the change. Null when the Mac does not drain the kind: the
 * change reaches it through the box's own list and git sync, as before.
 */
export function journalConversationEdit(input: {
  agentId: string; conversationId: string; op: 'create' | 'rename' | 'pin' | 'delete'
  title?: string; pinned?: boolean; base?: { title?: string; pinned?: boolean }
}): AppendResult | null {
  if (!macDrains('conversation-edit')) return null
  const r = journalOf().append(COMPANION_JOURNAL_HOME, { kind: 'conversation-edit', ...input }, { limit: true, coalesce: false })
  if (r.ok) {
    log.agent.info('companion journal: saved a chat list change for the Mac', { agentId: input.agentId, conversationId: input.conversationId, op: input.op, opId: r.opId, seq: r.seq })
    for (const fn of listeners) { try { fn() } catch { /* a listener never loses the record */ } }
    // The Mac drains it at once when it answers (one ask at a time).
    void tellMacJournalDue('conversation-edit')
  } else {
    log.agent.error('companion journal: a chat list change was refused', { agentId: input.agentId, conversationId: input.conversationId, op: input.op, code: r.code, why: r.why, error: r.message })
  }
  return r
}

/** Sessions a record still names (their queued patches wait behind them). */
export function companionJournalSessionIds(): Set<string> {
  const out = new Set<string>()
  for (const r of companionJournalRecords()) if (r.kind === 'session-meta' && typeof r.sid === 'string') out.add(r.sid)
  return out
}

// --- the trigger ---

/** The queues' sweep: records that still wait are announced again this often. */
export const JOURNAL_DUE_SWEEP_MS = 60_000
let telling = false
/**
 * An ask that came while one was out, asked once that one ends: its records may be newer than
 * what that drain read, and an ask a sleeping Mac never answered held the next one off for its
 * whole timeout (2026-11-22: a reply waited 15 s on the companion after the Mac woke).
 */
let askAgain: { why: string; always: boolean } | null = null
/**
 * The Mac's bridge connected and it has not read the journal since: asked again like a waiting record, though none
 * waits. Its "taken" says only that a read began: one that failed as the Mac booted (its modules still loading, a
 * connection cut) was never tried again, so for as long as that link lasted the Mac named no kinds here, and what
 * waits for this read on either side waited on (2026-12-31).
 */
let readOwed = false

/**
 * Tell the Mac that records wait (`server.journal.due` over the primary relay, the
 * queues' path); it drains them over /bridge/journal. False when nothing waits or
 * the Mac did not answer (the next sweep asks again). One ask at a time; one that
 * comes meanwhile goes right after it (askAgain).
 *
 * `always`: ask with nothing waiting too. The bridge connecting asks so: the drain
 * is how this box learns which kinds the Mac drains (a Mac that never drained gets
 * no record, so it would never be asked), and a Mac that updated may drain more.
 * It is asked again until it has read (readOwed). An older Mac refuses the action; nothing else happens.
 */
export async function tellMacJournalDue(why: string, always = false): Promise<boolean> {
  if (!onCompanion()) return false
  if (always) readOwed = true
  if (!readOwed && !companionJournalDue()) return false
  if (telling) {
    askAgain = { why, always: always || askAgain?.always === true }
    return false
  }
  telling = true
  try {
    const { callPrimaryControl } = await import('../web/routes/v1-control-relay.js')
    const r = await callPrimaryControl('server.journal.due', '__server__', { records: companionJournalRecords().length }, 15_000)
    if (r.ok) log.session.info('companion journal: asked the Mac to drain', { why, records: companionJournalRecords().length })
    else if (r.failure.kind === 'needs_upgrade') readOwed = false
    else if (why !== 'sweep') log.session.info('companion journal: the Mac did not take the ask', { why, kind: r.failure.kind })
    return r.ok
  } catch {
    return false
  } finally {
    telling = false
    const next = askAgain
    askAgain = null
    if (next) void tellMacJournalDue(next.why, next.always)
  }
}

/**
 * The bridge to the Mac connecting, a frame from the Mac (at most every 15 s: a Mac
 * that slept wakes on a socket that never closed), the Mac answering again (this box's
 * view of it, core/server-role.ts), and the 60 s sweep. Returns the stop.
 */
export function startCompanionJournalDue(): { stop: () => void } {
  const timer = setInterval(() => { void tellMacJournalDue('sweep') }, JOURNAL_DUE_SWEEP_MS)
  timer.unref?.()
  const unhooks: Array<() => void> = []
  let stopped = false
  void import('../web/ws/bridge-registry.js').then(({ addPrimaryBridgeConnectedHandler, addPrimaryBridgeActivityHandler }) => {
    if (stopped) return
    unhooks.push(addPrimaryBridgeConnectedHandler(() => { void tellMacJournalDue('bridge-connected', true) }))
    unhooks.push(addPrimaryBridgeActivityHandler(() => { void tellMacJournalDue('bridge-activity') }))
  }).catch(() => { /* the sweep still asks */ })
  void import('./server-role.js').then(({ onLeaderPresence }) => {
    if (stopped) return
    unhooks.push(onLeaderPresence((answers) => { if (answers) void tellMacJournalDue('leader-back') }))
  }).catch(() => { /* the bridge's frames still ask */ })
  // A boot with records left: ask once the bridge had a moment to connect.
  const first = setTimeout(() => { void tellMacJournalDue('boot') }, 10_000)
  first.unref?.()
  return {
    stop: () => {
      stopped = true
      clearInterval(timer)
      clearTimeout(first)
      for (const u of unhooks.splice(0)) u()
      // The server is going down: let go of the journal's file (a later write opens it again).
      try { journal?.close() } catch { /* closed */ }
      journal = null
    },
  }
}

// --- the door's side (web/routes/bridge-journal.ts) ---

let readAt = 0
/** When the Mac last asked for this journal (0: not since this process started; the Mac's silence counts from that start too). */
export const primaryReadAt = (): number => readAt

/**
 * The Mac's next batch; `kinds` (what it applies) is kept for the writers. `writes`: the switched
 * kinds this build writes (SWITCHED_KINDS_WRITTEN), which the Mac reads before it names one.
 * `holds`: those of them the Mac is still owed something of (kindsStillHeld), read after the batch
 * was taken, so a record of this very batch counts until it is acked. `taskQueue`: how many task writes
 * the Mac has not taken from the task queue (offline-merge/companion-read.ts). `after`: the records past that seq alone.
 * `journalId`: which journal this is (journalId above). `starts`: what became of the starts it was handed before
 * (leader/start-settle.ts startsSettledByPrimary): heard first, so none of them is written for it again.
 */
export async function drainCompanionJournal(kinds: string[] | null, after?: number, starts?: unknown): Promise<{ ok: boolean; records: JournalRecord[]; more: boolean; now: number; journalId?: string; writes: string[]; holds: string[]; taskQueue?: number; startsHeard?: true; error?: string; why?: string }> {
  // Before the first await: a start given to a host is in this read, or is given no more (leader/start-given.ts).
  readAt = Date.now()
  if (kinds) {
    const next = [...new Set(kinds)].sort()
    const have = [...readDrains()].sort()
    if (next.join(',') !== have.join(',')) {
      await writeJsonFile(drainsFile(), { v: 1, kinds: next, at: Date.now() }, { mode: 0o600 })
      drains = new Set(next)
      // The Mac names a kind after a time it did not (a switch turned on in its settings, a newer
      // build): the kind's writer writes again what changed meanwhile (onMacNamesKind). In this same batch.
      for (const kind of next) {
        if (have.includes(kind)) continue
        await newlyNamed.get(kind)?.().catch((err) => log.session.warn('companion journal: what changed while the Mac did not drain a kind was not written again', { kind, error: err instanceof Error ? err.message : String(err) }))
      }
    }
  }
  // A start this box still owes goes with it (leader/starts-owed-pay.ts): the primary is here to make it.
  let startsHeard = false
  await import('./leader/starts-owed-pay.js').then(async (m) => {
    if (starts !== undefined) await (await import('./leader/start-settle.js')).startsSettledByPrimary(starts)
    startsHeard = starts !== undefined
    await m.handOwedToPrimary()
  }).catch((err: unknown) => log.session.warn('companion journal: the starts it owes were not handed over; they go with the next read', { error: err instanceof Error ? err.message : String(err) }))
  // Counted before the journal is read: a write that goes from the queue into the journal is seen in one of them.
  const taskQueue = await import('./task-queue.js').then((m) => m.undeliveredTaskOps()).catch(() => undefined)
  const out = journalOf().drain(COMPANION_JOURNAL_HOME, { kinds, batch: COMPANION_DRAIN_BATCH, ...(after !== undefined ? { after } : {}) })
  const writes = [...SWITCHED_KINDS_WRITTEN, CREATES_SAY_NOT_LOCAL]
  const holds = await kindsStillHeld()
  if (out.error) return { ok: false, ...out, writes, holds }
  readOwed = false
  if (out.records.length) log.session.info('companion journal: drained', { records: out.records.length, more: out.more, firstSeq: out.records[0].seq, lastSeq: out.records[out.records.length - 1].seq })
  // A yes he took back is handed out as that (approvals/mac-asks-away.ts).
  if (out.records.some((r) => r.kind === 'approval-answer')) out.records = (await import('./approvals/mac-asks-away.js')).markWithdrawnYes(out.records, companionJournalRecords())
  const id = await journalId()
  return { ok: true, ...out, writes, holds, ...(startsHeard ? { startsHeard } : {}), ...(taskQueue !== undefined ? { taskQueue } : {}), ...(id ? { journalId: id } : {}) }
}

/** `macNow`: the Mac's clock after it applied them (the handover sends it with the ack). */
export async function ackCompanionJournal(seqs: unknown, macNow?: unknown): Promise<{ ok: boolean; remaining: number; ignored?: number[]; error?: string }> {
  // An inbox flag the Mac took stays on the box's inbox until its copy shows it
  // (replica-state.ts): written before the record goes, so a read between the two
  // never shows the flag as it was.
  const named = new Set(Array.isArray(seqs) ? seqs : [])
  const acked = companionJournalRecords().filter((x) => named.has(x.seq))
  const flags = acked.filter((x) => x.kind === 'inbox-state')
  const at = typeof macNow === 'number' ? macNow : Date.now()
  if (flags.length) {
    const { noteJournalStateAcked } = await import('./human-inbox/replica-state.js')
    await noteJournalStateAcked(flags, at)
  }
  // A reply to a letter the same way: shown on the box's inbox until its copy holds the turn
  // (replica-state.ts), so it never blinks out between the ack and the next copy round.
  const replies = acked.filter((x) => INBOX_TURN_KINDS.includes(x.kind))
  if (replies.length) {
    const { noteJournalTurnsAcked } = await import('./human-inbox/replica-state.js')
    await noteJournalTurnsAcked(replies)
  }
  // A note the Mac took stays over the copy until a copy round from after the ack (4c).
  const notes = acked.filter((x) => x.kind === 'note' || x.kind === 'note-move')
  if (notes.length) (await import('./companion-notes.js')).companionNotesAcked(notes, at)
  // A chat turn the Mac took stays in the box's reads until its copy names it (3e); its
  // texts are read here, before the ack frees them.
  const turns = acked.filter((x) => x.kind === 'chat-turn')
  if (turns.length) (await import('./companion-chat-turns.js')).companionChatTurnsAcked(turns)
  // A memory doc the same way (4d).
  const memory = acked.filter((x) => x.kind === 'memory')
  if (memory.length) (await import('./companion-memory.js')).companionMemoryAcked(memory, at)
  // A pasted picture the same way (4d): its bytes stay in the box's attachments copy, read before the ack frees them.
  const pictures = acked.filter((x) => x.kind === 'note-attachment')
  if (pictures.length) await (await import('./companion-attachment-copy.js')).companionAttachmentsAcked(pictures, at)
  // A chat list change the same way, kept on disk (4d).
  const chats = acked.filter((x) => x.kind === 'conversation-edit')
  if (chats.length) await (await import('./companion-conversations.js')).companionConversationEditsAcked(chats, at)
  // His answer to an ask of the Mac's own shows here until a copy round from after the ack says what the ask is now.
  const answers = acked.filter((x) => x.kind === 'approval-answer')
  if (answers.length) (await import('./approvals/mac-asks-away.js')).macAskAnswersAcked(answers)
  const r = journalOf().ack(COMPANION_JOURNAL_HOME, { seqs })
  if (r.error) return { ok: false, remaining: r.remaining, error: r.error }
  if (r.acked.length) {
    log.session.info('companion journal: the Mac took records', { acked: r.acked.length, remaining: r.remaining })
    // Queued ops held behind those records (task-queue.ts, control-queue.ts) go now.
    void import('./task-queue.js').then((m) => m.flushTaskQueue()).catch(() => {})
    void import('./control-queue.js').then((m) => m.flushControlQueue()).catch(() => {})
  }
  return { ok: true, remaining: r.remaining, ...(r.ignored.length ? { ignored: r.ignored } : {}) }
}

export function readCompanionJournalBlob(sha: unknown, offset: unknown): ReturnType<OfflineJournal['readBlob']> {
  return journalOf().readBlob(sha, offset)
}

/** Tests only. */
export function _resetCompanionJournalForTesting(): void {
  try { journal?.close() } catch { /* closed */ }
  journal = null
  drains = null
  readAt = 0
  readOwed = false
  listeners.clear()
}
