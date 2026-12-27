/**
 * The reply requests this host's own sessions opened at a leader (its server, or the cloud companion
 * while that leads), known here from the moment the relayed call was answered.
 *
 * A request the leader opens reaches this host with the next slice (up to 3 minutes apart,
 * host-slice-pace.ts) or the next round of the requests copy. 2026-12-26: a leader went 1 to 2 seconds
 * after it opened two of them between two sessions of one host; both answers waited 17 minutes for it,
 * though asker and answerer ran here the whole time. The answer of the call named each request, its
 * asker is the caller, and its target is in the answer too: enough to deliver the reply here.
 *
 * What it is: a copy, as a slice's row is. The leader has the row, so an answer given here writes a
 * `settle` record, never a `row`. It is read last: this host's own row, then the slice, then this.
 *
 * It stands only until the leader's list can speak for the request (told): a slice made after it was
 * opened that does not name it (settled there), or one that stops naming it. A slice made before it
 * was opened, arriving late, says nothing. One the slice names stays, since the host's own Walnut
 * server reads its copy and this, never the slice (replica/away-replies.ts). It goes at once when:
 *   - an answer to it is relayed to the leader: from then on only the leader knows whether its asker
 *     has it, and a relay with no answer in time may have run;
 *   - an answer to it came through this host from a leader (leader.deliverText);
 *   - its asker's task was closed by a call relayed through this host (the leader withdraws it);
 *   - it is a day old, or the oldest past 200 of one Walnut.
 * One an answer ended is not brought back by its opening call's own answer, arriving after it.
 * Answered here it stays, marked in the journal (settledCopies), so a second answer is refused.
 *
 * In memory only. A restart of this process between a request and its answer is rare (the leader must
 * also have gone within the seconds before its next list), and what it costs is the behaviour of
 * before: the answer is held and the leader delivers it once. What must survive a restart, that an
 * answer was given here, is in the journal already.
 */
import { closesOfCall } from '../ops/close-call.js'

const RQ_RE = /^rq-[a-f0-9]{6,}$/
/** Kept per Walnut at most, the newest. */
export const OPENED_REQUESTS_MAX = 200
export const OPENED_REQUEST_MAX_AGE_MS = 24 * 60 * 60 * 1000

/**
 * Every op whose answer can carry the id of a reply request it opened for its caller, and the names of
 * the arguments that hold its words. tests/providers/opened-requests-ops.test.ts reads the op registry
 * and the routes: an op that can open one and is not here fails it. An approval's or a password ask's
 * `requestId` is another thing, and its id is no `rq-`.
 */
export const REQUEST_OPENING_OPS: Readonly<Record<string, readonly string[]>> = {
  task_send: ['text', 'message'],
  session_send: ['text', 'message'],
  task_start: ['message'],
  session_start: ['message'],
  task_create: ['message', 'start_message', 'description', 'title'],
  org_send: ['text'],
  api: ['text', 'message'],
}

/** The API writes that open one, for the `api` op (any prefix of the API's version). */
export const REQUEST_OPENING_PATHS = /^\/api\/(?:v1\/)?(?:messages|tasks\/[^/?]+\/start)\/?(?:\?|$)/

export interface OpenedRequest {
  id: string
  /** The calling session: the answer goes to it. */
  fromSessionId: string
  /** Its task, for a close that withdraws what it asked. */
  fromTaskId?: string
  toSessionId?: string
  toTaskId?: string
  preview: string
  status: 'pending'
  createdAt: string
  deadlineAt: number
  /** It carries another request (hands_on): its answer may go past its asker, so online the leader routes it. */
  carries?: true
  /** When the leader's answer came (createdAt), on the leader's clock as far as this host knows it now. */
  openedAt: number
  /** A slice named it: the first one that does not says it is settled. */
  listed?: true
}

/** As noted: `openedAt` is read from what is known of the leader's clock when it is asked. */
type Noted = Omit<OpenedRequest, 'openedAt'>
/** Two readings of the leader's clock this close, both CLOCK_SET_MS under the best one and taken this far apart, say a clock was set. */
const CLOCK_AGREE_MS = 5_000
const CLOCK_APART_MS = 10_000
const CLOCK_SET_MS = 60_000
/** Ids no answer of an opening call brings back, kept per Walnut at most, the newest. */
const GONE_MAX = 400

type Obj = Record<string, unknown>
const objOf = (v: unknown): Obj => (v && typeof v === 'object' && !Array.isArray(v) ? v as Obj : {})
const str = (v: unknown): string => (typeof v === 'string' ? v : '')

/** The arguments of a tools.call as the op's own words: the `api` op's are its body. */
function argsOfCall(payload: Obj): Obj {
  const args = objOf(payload.args)
  return payload.name === 'api' ? objOf(args.body) : args
}

/** The request a call's answer says it opened, with its target and its words, or null. */
export function openedByAnswer(payload: Obj, result: Obj): { id: string; toSessionId?: string; toTaskId?: string; words: string; args: Obj; carries?: true } | null {
  const name = str(payload.name)
  const wordKeys = Object.hasOwn(REQUEST_OPENING_OPS, name) ? REQUEST_OPENING_OPS[name]! : null
  const id = str(result.requestId)
  if (!wordKeys || !RQ_RE.test(id)) return null
  if (name === 'api') {
    const a = objOf(payload.args)
    if (str(a.method).toUpperCase() !== 'POST' || !REQUEST_OPENING_PATHS.test(str(a.path))) return null
  }
  // A send names targetSessionId / targetTaskId, a start sessionId / taskId, a create its task's id too.
  const toSessionId = str(result.targetSessionId) || str(result.sessionId)
  const toTaskId = str(result.targetTaskId) || str(result.taskId) || (name === 'task_create' ? str(result.id) : '')
  // With no target nobody here can be shown to be the one asked.
  if (!toSessionId && !toTaskId) return null
  const args = argsOfCall(payload)
  const words = wordKeys.map((k) => str(args[k]).trim()).find(Boolean) ?? ''
  return {
    id, words, args, ...(toSessionId ? { toSessionId } : {}), ...(toTaskId ? { toTaskId } : {}),
    ...(Array.isArray(result.handedOn) && result.handedOn.length ? { carries: true as const } : {}),
  }
}

const idsIn = (v: unknown): string[] => (Array.isArray(v) ? v : [v]).filter((x): x is string => typeof x === 'string' && RQ_RE.test(x))

/** The requests a call answers (in_reply_to, however its caller spelled the key). */
export function answeredByCall(payload: Obj): string[] {
  if (!Object.hasOwn(REQUEST_OPENING_OPS, str(payload.name))) return []
  return Object.entries(argsOfCall(payload)).filter(([k]) => k.replace(/[_-]/g, '').toLowerCase() === 'inreplyto').flatMap(([, v]) => idsIn(v))
}

export function createOpenedRequests(deps: { now(): number }) {
  const byHome = new Map<string, Map<string, Noted>>()
  /** The leader's clock minus this host's, per Walnut (heardAt). */
  const offsets = new Map<string, number>()
  /** The last reading far under the best one, until another agrees with it. */
  const low = new Map<string, { heard: number; at: number }>()
  /** Requests answered through the leader (forget): their opening call's answer may still be on its way. */
  const gone = new Map<string, Set<string>>()

  /**
   * The leader said something it stamped `at` (a list, a probe of one, an ack), just now. The way here
   * makes each reading short, never long, so the largest is the best one, unless a clock was set since: one
   * far under it may only have come late (a link that stalled), so it counts once a later one agrees (two that waited in one queue arrive together).
   */
  function heardAt(home: string, at: unknown): void {
    if (typeof at !== 'number' || !Number.isFinite(at)) return
    const heard = Math.round(at - deps.now())
    const best = offsets.get(home)
    const far = best !== undefined && best - heard > CLOCK_SET_MS
    const before = low.get(home)
    const agrees = far && before !== undefined && Math.abs(before.heard - heard) <= CLOCK_AGREE_MS
    const set = agrees && deps.now() - before.at >= CLOCK_APART_MS
    if (!far || set) low.delete(home)
    else if (!agrees) low.set(home, { heard, at: deps.now() })
    if (best === undefined || heard > best || set) offsets.set(home, heard)
  }
  const openedAt = (home: string, r: Noted): number => Date.parse(r.createdAt) + (offsets.get(home) ?? 0)

  /** The entries of `home` that still stand by age. */
  function entries(home: string): Map<string, Noted> | undefined {
    const m = byHome.get(home)
    if (!m) return undefined
    for (const [id, r] of m) if (deps.now() - Date.parse(r.createdAt) > OPENED_REQUEST_MAX_AGE_MS) m.delete(id)
    if (!m.size) { byHome.delete(home); return undefined }
    return m
  }

  function note(home: string, r: Noted): void {
    const m = byHome.get(home) ?? new Map<string, Noted>()
    // The same call answered again (a retry): what a slice said of it since stands.
    if (m.has(r.id) || gone.get(home)?.has(r.id)) return
    m.set(r.id, r)
    while (m.size > OPENED_REQUESTS_MAX) m.delete(m.keys().next().value as string)
    byHome.set(home, m)
  }

  function forget(home: string, ids: readonly string[]): void {
    const m = byHome.get(home)
    if (m) for (const id of ids) m.delete(id)
    const g = gone.get(home) ?? new Set<string>()
    for (const id of ids) g.add(id)
    while (g.size > GONE_MAX) g.delete(g.values().next().value as string)
    if (g.size) gone.set(home, g)
  }

  /** The leader's list of the pending requests, made at `asOf` (its clock): see the header. */
  function told(home: string, list: { asOf: number; pending: ReadonlySet<string> }): void {
    for (const [id, r] of entries(home) ?? []) {
      if (list.pending.has(id)) r.listed = true
      else if (r.listed || list.asOf > openedAt(home, r)) byHome.get(home)?.delete(id)
    }
  }

  /** A call relayed to a leader was done: what it closed withdraws what those tasks had asked. `names`: whether a reference names a task. */
  function closedBy(home: string, payload: Obj, names: (ref: string, taskId: string) => boolean): void {
    const m = entries(home)
    const rows = m ? closesOfCall(str(payload.name), objOf(payload.args))?.rows ?? [] : []
    if (!m || !rows.length) return
    for (const [id, r] of m) if (r.fromTaskId && rows.some((x) => names(x.ref, r.fromTaskId!))) m.delete(id)
  }

  return {
    note, forget, told, heardAt, closedBy, openedByAnswer, answeredByCall,
    find: (home: string, id: string): OpenedRequest | undefined => {
      const r = entries(home)?.get(id)
      return r && { ...r, openedAt: openedAt(home, r) }
    },
    list: (home: string): OpenedRequest[] => [...(entries(home)?.values() ?? [])].map((r) => ({ ...r, openedAt: openedAt(home, r) })),
    /** `from` became an alias of `to`. */
    foldHome(from: string, to: string): void {
      const m = byHome.get(from)
      byHome.delete(from)
      const offset = offsets.get(from)
      offsets.delete(from)
      low.delete(from)
      if (offset !== undefined && !offsets.has(to)) offsets.set(to, offset)
      forget(to, [...(gone.get(from) ?? [])])
      gone.delete(from)
      for (const r of m?.values() ?? []) note(to, r)
    },
  }
}
