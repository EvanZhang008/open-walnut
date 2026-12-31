/**
 * The task writes the companion's own machine kept while nobody led, taken over once it leads there
 * (companion-own-server.ts: it is that machine's Walnut server, so there is one journal, the one the
 * phone reads). The process manager hands them (daemon-standalone.ts handTaskWrites) and drops from its
 * journal exactly those named in the answer; any other stays there for the primary.
 *
 * A record moves as it is, never as a write made now: its op id, its session, the time and the base of
 * each field. The primary then judges it as it judges the same record from the process manager's journal,
 * and one that reaches it from both (an answer that was lost) is applied once (offline-merge/apply-fields.ts
 * tookOp). 2026-12-31: run here as new writes, each took the person's newer value as its base and went
 * over it on the primary: a task closed on the phone was open again.
 *
 * Why the record moves, and is not only shown here while it stays in the process manager's journal: the
 * primary would then drain two journals for one field, this one first. A later write here that sets the
 * field back to what it was before reads there as no change, and the older record, whose base it is, would
 * win. In one journal, each on the value of the one before it, the last one stands.
 *
 * A field written here after the record was made is newer than it: it is left out of the record and counts
 * as taken (`leftOut`), but for a text, which the primary merges with the newer one, as from any journal.
 * What the primary itself changed later goes along, for it to judge, and is not shown here.
 */
import { log } from '../../logging/index.js'
import { TEXT_TASK_FIELDS } from '../offline-merge/task-fields.js'
import type { FieldWrite } from '../offline-merge/task-fields.js'
import type { Task } from '../types.js'

interface HandedWrite { seq: number; opId: string; rev: number; at: number; op: 'task_update' | 'task_complete'; taskId: string; sid: string; fields: Record<string, Required<Pick<FieldWrite, 'base' | 'value' | 'at'>>> }

/** Why the call that made the write would take nothing here (a task kept on the primary, by any argument that names it); null: it may go. */
export type RefusesCall = (op: string, args: Record<string, unknown>, callerSid: string) => unknown

/** What this companion holds now: the records by seq, and the fields of one that a newer write here stands over. */
export interface OwnMachineWritesTaken { taken: number[]; leftOut?: Record<number, string[]> }

function isHanded(v: unknown): v is HandedWrite {
  const w = v as Partial<HandedWrite> | null
  return !!w && typeof w === 'object' && typeof w.seq === 'number' && typeof w.opId === 'string' && !!w.opId
    && typeof w.rev === 'number' && typeof w.at === 'number' && (w.op === 'task_update' || w.op === 'task_complete')
    && typeof w.taskId === 'string' && !!w.taskId && typeof w.sid === 'string' && !!w.sid && !!w.fields && typeof w.fields === 'object'
    && Object.values(w.fields).length > 0
    && Object.values(w.fields).every((f) => !!f && typeof f === 'object' && 'base' in f && 'value' in f && typeof f.at === 'number')
}

/**
 * The fields whose later write settles a field: its own, and those that are one choice with it. A phase
 * decides the status and ends a wait, a folder belongs to its project, a tier is a pin.
 */
const SETTLED_BY: Readonly<Record<string, readonly string[]>> = {
  phase: ['phase', 'status'], status: ['phase', 'status'], wait_until: ['wait_until', 'phase', 'status'],
  project: ['project', 'group_id'], group_id: ['project', 'group_id'],
  pinned: ['pinned', 'focus_tier'], focus_tier: ['pinned', 'focus_tier'],
}
const writtenAfter = (field: string, at: number, timeOf: (f: string) => number): boolean =>
  (SETTLED_BY[field] ?? [field]).some((f) => timeOf(f) > at)

/** The records this companion holds now, in the order they were made: after one of a task that is not taken, no later one of it is. */
export async function takeOwnMachineWrites(writes: unknown, refuses: RefusesCall): Promise<OwnMachineWritesTaken> {
  const taken: number[] = []
  const leftOut: Record<number, string[]> = {}
  const stopped = new Set<string>()
  for (const w of Array.isArray(writes) ? writes : []) {
    if (!isHanded(w)) {
      // Not to be read here: what follows it of the same task stays behind it.
      const id = (w as { taskId?: unknown } | null)?.taskId
      if (typeof id === 'string') stopped.add(id)
      continue
    }
    if (stopped.has(w.taskId)) continue
    const values = Object.fromEntries(Object.entries(w.fields).map(([k, f]) => [k, f.value]))
    const r = refuses(w.op, w.op === 'task_complete' ? { id: w.taskId } : { id: w.taskId, ...values }, w.sid) ? { why: 'kept off this machine' } : await take(w)
    if ('why' in r) {
      stopped.add(w.taskId)
      log.leader.info('companion: a task write its own machine kept stays there for the primary', { op: w.op, taskId: w.taskId, fields: Object.keys(w.fields), why: r.why })
      continue
    }
    taken.push(w.seq)
    if (r.leftOut.length) leftOut[w.seq] = r.leftOut
  }
  return { taken, ...(Object.keys(leftOut).length ? { leftOut } : {}) }
}

/** One record into this companion's journal and onto its row, after the writes of its task made before now. */
async function take(w: HandedWrite): Promise<{ leftOut: string[] } | { why: string }> {
  const [q, bases, { exactTask }, { journalTaskFields }] = await Promise.all([
    import('../task-queue.js'), import('../companion-bases.js'), import('../offline-merge/apply-fields.js'), import('../companion-journal.js'),
  ])
  const parent = w.fields.parent_task_id?.value
  const needs = w.fields.depends_on?.value
  const named = [parent, ...(Array.isArray(needs) ? needs : [])].filter((id): id is string => typeof id === 'string' && !!id)
  return q.inTaskLine(w.taskId, named, async () => {
    // A task only the process manager's journal makes yet, or whose create still waits in the queue: the write would reach the primary before it.
    for (const id of [w.taskId, ...named]) if (!(await exactTask(id))) return { why: 'a task it names is not here' }
    if (await q.behindNamedCreate([w.taskId, ...named])) return { why: 'a task it names waits to be made on the primary' }
    const here = bases.writtenHereAt(w.taskId)
    const leftOut = Object.keys(w.fields).filter((f) => !TEXT_TASK_FIELDS.has(f) && writtenAfter(f, w.fields[f]!.at, (k) => here[k] ?? 0))
    const fields = Object.fromEntries(Object.entries(w.fields).filter(([f]) => !leftOut.includes(f)))
    if (Object.keys(fields).length === 0) return { leftOut }
    const r = journalTaskFields({ opId: w.opId, taskId: w.taskId, fields, made: { op: w.op, rev: w.rev, at: w.at, sid: w.sid } })
    if (!r?.ok) return { why: r ? r.message : 'the primary does not take such a record yet' }
    await show(w, fields)
    return { leftOut }
  })
}

/**
 * What the record says, on this companion's row, where the phone reads it: no new write, so nothing of it
 * is sent. Its values are the base of the next write here.
 */
async function show(w: HandedWrite, fields: HandedWrite['fields']): Promise<void> {
  const [tm, bases, { TASK_REPLICA_SOURCE }, { storedPatch }, { applyPinFields, hasPinFields }, { normalizeQueuedFields, RefusedWrite }, { phaseDerivedFields }] = await Promise.all([
    import('../task-manager.js'), import('../companion-bases.js'), import('../replication/task-replica-store.js'), import('../offline-merge/apply-fields.js'),
    import('../offline-merge/pin-fields.js'), import('../offline-merge/patch-check.js'), import('../phase.js'),
  ])
  try {
    const said = await normalizeQueuedFields(fields, (f) => f.at ?? w.at)
    const pins = hasPinFields(said)
    const customTiers = pins ? (await tm.getCustomTiers()).map((t) => t.id) : []
    const nextPinOrder = pins ? (await tm.getPinnedTasks()).reduce((max, t) => Math.max(max, t.pin_order ?? 0), -1) + 1 : 0
    let shown: string[] = []
    const { task } = await tm.updateTaskRaw(w.taskId, (cur) => {
      const here = bases.writtenHereAt(w.taskId)
      const at = (k: string): number => Math.max(here[k] ?? 0, Date.parse(cur.field_at?.[k] ?? '') || 0)
      // `waiting_on` is the words of a park, no field of the task (offline-merge/journal-actor.ts).
      shown = Object.keys(said).filter((f) => f !== 'waiting_on' && !writtenAfter(f, said[f]!.at ?? w.at, at))
      if (!shown.length) return null
      const stored = storedPatch(Object.fromEntries(shown.map((f) => [f, said[f]!.value])))
      const phase = typeof stored.phase === 'string' ? stored.phase as Task['phase'] : undefined
      applyPinFields(cur as Task, stored, { customTiers, nextPinOrder, completing: phase === 'COMPLETE' })
      if (phase) {
        const derived = phaseDerivedFields(cur, phase, new Date(said.phase!.at ?? w.at).toISOString())
        for (const [f, v] of Object.entries(derived.set)) if (!(f in stored)) stored[f] = v
        for (const f of derived.clear) if (!(f in stored) && cur[f] !== undefined) stored[f] = null
      }
      return stored as Partial<Task>
    }, { emitEvent: true, source: TASK_REPLICA_SOURCE, reopenTerminal: true, leaveHeld: true, actorSid: w.sid })
    if (task) (await import('../task-queue.js')).noteShownFields(task, shown)
  } catch (err) {
    // It is in the journal: the primary takes it, and this row reads as it did until then.
    log.leader.warn('companion: a task write its own machine kept is held here but could not be shown', { taskId: w.taskId, fields: Object.keys(fields), refused: err instanceof RefusedWrite, error: err instanceof Error ? err.message : String(err) })
  }
}
