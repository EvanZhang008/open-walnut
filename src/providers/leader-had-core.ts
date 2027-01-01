/**
 * The calls this host relayed to its leader that make something: a caller whose answer was lost asks the
 * same call again, and when the leader is gone by then, this host answers it. It looks for what the first
 * one did (the message's line in its session, the task's session in the spawn journal); where nothing
 * shows it, this says whether the leader had the call at all: then it may have done it, or may yet.
 *
 * Silence on the link after the call went is no proof it never ran: a leader stopped between making a task
 * and starting its session had said nothing, this host started one, and the leader went on with its own
 * when it woke (2027-01-01, two sessions of one task). So each forward of the call counts on its own, a
 * resend of one relay too: the call is forgotten only when every one of them was refused with nothing done
 * (one the leader slept on, gateway-core.ts relayCameLateMs, answers for that one alone).
 *
 * In memory, the last `max` calls: a daemon restarted in between knows none, and goes by what it finds alone.
 */
import { messageIdOfCall } from '../lib/op-call-id.js'

/** The ops whose second run makes a second thing. */
const MAKES = ['task_create', 'task_send', 'session_send', 'task_start', 'session_start']

/** The call a write's op id was made from (op-call-id.ts writeOpId, a start's own `-session` record too), or ''. */
export function callOfOpId(opId: unknown): string {
  return typeof opId === 'string' ? /^(oc-[A-Za-z0-9_-]{8,48})-[0-9a-f]{8}-\d+(?:-session)?$/.exec(opId)?.[1] ?? '' : ''
}

const idIn = (x: unknown): boolean => {
  const o = (x && typeof x === 'object' ? x : {}) as { id?: unknown; taskId?: unknown; task?: { id?: unknown } | null }
  return [o.id, o.taskId, o.task?.id].some((id) => typeof id === 'string' && id !== '')
}

/**
 * Whether the leader's answer to a forward says nothing of the call was done. An answer with a result did
 * it; `hub_timeout`, and its API's own 504, do not know; a create's error that names the task it made did
 * that much (its start failed: ops/tasks.ts puts the task in the error's detail).
 */
export function didNothing(name: unknown, r: { error?: unknown; errorCode?: unknown; apiStatus?: unknown; detail?: unknown }): boolean {
  if (!r.error) return false
  if (r.errorCode === 'hub_timeout' || r.apiStatus === 504) return false
  return !(name === 'task_create' && idIn(r.detail))
}

export function createLeaderHad(max = 500) {
  /** By the message id each call names: its op, the forwards of each relay not refused yet, and whether one of them did it (or may have). */
  const calls = new Map<string, { name: string; open: Map<number, number>; did: boolean }>()
  return {
    /** One forward of relay `relayId` goes to the leader: its first, or a resend. */
    sent(relayId: number, capability: string, payload: Record<string, unknown>): void {
      const callId = typeof payload.callId === 'string' && /^oc-[A-Za-z0-9_-]{8,48}$/.test(payload.callId) ? payload.callId : ''
      if (!callId || capability !== 'tools.call' || MAKES.indexOf(String(payload.name)) === -1) return
      const key = messageIdOfCall(callId)
      const call = calls.get(key) ?? { name: String(payload.name), open: new Map<number, number>(), did: false }
      call.open.set(relayId, (call.open.get(relayId) ?? 0) + 1)
      calls.delete(key)
      calls.set(key, call)
      while (calls.size > max) calls.delete(calls.keys().next().value as string)
    },
    /** The leader's answer to one forward of that relay, a late one too. */
    settled(relayId: number, answer: { error?: unknown; errorCode?: unknown; apiStatus?: unknown; detail?: unknown }): void {
      for (const [key, c] of calls) {
        const left = c.open.get(relayId)
        if (left === undefined) continue
        if (!didNothing(c.name, answer)) c.did = true
        else if (left > 1) c.open.set(relayId, left - 1)
        else c.open.delete(relayId)
        if (!c.did && c.open.size === 0) calls.delete(key)
        return
      }
    },
    /** By the message id its call names (op-call-id.ts messageIdOfCall). */
    message: (messageId: string): boolean => calls.has(messageId),
    /** Whether two writes are one call's (a create, and the start it makes). */
    sameCall: (a: unknown, b: unknown): boolean => callOfOpId(a) !== '' && callOfOpId(a) === callOfOpId(b),
    /** By the op id of a write the call makes. */
    write: (opId: unknown): boolean => { const callId = callOfOpId(opId); return callId !== '' && calls.has(messageIdOfCall(callId)) },
  }
}

export type LeaderHadBook = ReturnType<typeof createLeaderHad>
