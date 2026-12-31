/**
 * The task writes the companion's own machine kept while nobody led, taken over once it leads there
 * (companion-own-server.ts: it is that machine's Walnut server, so there is one journal, the one the
 * phone reads). The process manager hands them (daemon-standalone.ts handTaskWrites) and drops from its
 * journal exactly those named in the answer; any other stays there for the primary.
 *
 * Each runs as the op that made it, as the session that made it, at the time it was made (withFieldTimes),
 * under a call id of its record: handed again after a lost answer, it is answered as it was and written once.
 * A task's writes keep their order: after one that is not taken, no later one of that task is.
 */
import { journalCallId } from '../../lib/op-call-id.js'
import { log } from '../../logging/index.js'
import { withFieldTimes } from '../task-queue.js'
import type { KeptOff } from './companion-own-server.js'

interface HandedWrite { seq: number; opId: string; rev: number; op: string; taskId: string; sid: string; fields: Record<string, { value: unknown; at: number }> }

type RunOp = (name: string, args: Record<string, unknown>, ctx: { callerSid: string; callerHost: string; callId: string }) => Promise<{ ok: boolean; message?: string }>

function isHanded(v: unknown): v is HandedWrite {
  const w = v as Partial<HandedWrite> | null
  return !!w && typeof w === 'object' && typeof w.seq === 'number' && typeof w.opId === 'string' && !!w.opId
    && (w.op === 'task_update' || w.op === 'task_complete') && typeof w.taskId === 'string' && !!w.taskId
    && typeof w.sid === 'string' && !!w.sid && !!w.fields && typeof w.fields === 'object'
}

/** The seqs this companion holds now. */
export async function takeOwnMachineWrites(writes: unknown, host: string, kept: KeptOff, run: RunOp): Promise<number[]> {
  const taken: number[] = []
  const stopped = new Set<string>()
  for (const w of Array.isArray(writes) ? writes : []) {
    if (!isHanded(w) || stopped.has(w.taskId)) continue
    const values = Object.fromEntries(Object.entries(w.fields).map(([k, f]) => [k, f.value]))
    const times = Object.fromEntries(Object.entries(w.fields).filter(([, f]) => typeof f.at === 'number' && f.at > 0).map(([k, f]) => [k, f.at]))
    const args = w.op === 'task_complete' ? { id: w.taskId } : { id: w.taskId, ...values }
    // A phase sets the status with it: one write, one time.
    if (times.phase && !times.status) times.status = times.phase
    const r = kept.tasks.has(w.taskId) ? { ok: false, message: 'kept off this machine' }
      : await withFieldTimes(w.taskId, times, () => run(w.op, args, { callerSid: w.sid, callerHost: host, callId: journalCallId(host, w.opId, w.rev) }))
    if (r.ok) taken.push(w.seq)
    else {
      stopped.add(w.taskId)
      log.leader.info('companion: a task write its own machine kept stays there for the primary', { op: w.op, taskId: w.taskId, fields: Object.keys(w.fields), why: r.message })
    }
  }
  return taken
}
